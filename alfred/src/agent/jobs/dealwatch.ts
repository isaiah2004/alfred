import { z } from 'zod';
import { dealNote, dealSignal, fakeDiscountGuard, wishNeedId } from '../../domain/deals.ts';
import type { WishItem } from '../../domain/schemas.ts';

/** The slice of the job runtime this job uses. The real runtime lands with the process PRs. */
export interface Rt {
  readonly signal: AbortSignal;
  call(name: string, args: Record<string, unknown>, why: string): Promise<CallOutcome>;
  step(title: string, data: Record<string, unknown>): void | Promise<void>;
}

export type CallOutcome =
  | { ok: true; result: unknown }
  | { ok: false; error: { code: string; message: string } };

export interface DealHit {
  wishId: string;
  productId: string;
  price: number;
  targetMet: boolean;
  note: string;
}

const SearchResult = z.object({ products: z.array(z.unknown()) });
// Out-of-stock and broken rows (such as a negative price) fail to parse and are never considered.
const Listing = z.object({
  productId: z.string().regex(/^[\w-]{1,64}$/),
  price: z.number().positive(),
  mrp: z.number().positive().optional(),
  stock: z.number().int().positive(),
  priceHistory: z.array(z.object({ date: z.iso.date(), price: z.number().positive() })).default([]),
});

/** Checks each wishlist item's best current deal against its target. Reads only. */
export async function dealWatch(rt: Rt, items: WishItem[]): Promise<{ hits: DealHit[] }> {
  const hits: DealHit[] = [];
  for (const item of items) {
    rt.signal.throwIfAborted();
    const storeId = item.storeId ?? 'dealsmart';
    const r = await rt.call(`${storeId}.search`, { query: item.query }, `check the price of wishlist item ${item.id}`);
    // A call cut short by an abort is the abort, not a store failure.
    rt.signal.throwIfAborted();
    const reply = r.ok ? SearchResult.safeParse(r.result) : undefined;
    const [best] = (reply?.data?.products ?? [])
      .flatMap((p) => Listing.safeParse(p).data ?? [])
      .sort((a, b) => a.price - b.price || a.productId.localeCompare(b.productId));
    if (!best) {
      const code = !r.ok ? r.error.code : reply?.success ? 'NOT_FOUND' : 'INTERNAL';
      await rt.step('deal_check_failed', { wishId: item.id, storeId, code });
      continue;
    }
    const { productId, price } = best;
    const signal = dealSignal(best.priceHistory, price, best.mrp);
    const targetMet = price <= item.targetPrice;
    await rt.step('deal_checked', {
      wishId: item.id, storeId, productId, price, targetPrice: item.targetPrice, targetMet, ...signal,
    });
    const flag = fakeDiscountGuard(signal, wishNeedId(item.id));
    if (flag) await rt.step(flag.rule, { ...flag, productId });
    const note = flag ? `${dealNote(signal)}; ${flag.reason}` : dealNote(signal);
    hits.push({ wishId: item.id, productId, price, targetMet, note });
  }
  return { hits };
}
