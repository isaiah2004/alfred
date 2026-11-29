// One typed tool per configured store capability. Nothing here knows a particular store.
import { z } from 'zod';
import { ToolError, asToolError } from '../core/errors.ts';
import { cartTally } from '../core/reconcile.ts';
import type { PolicyHints, ToolSpec } from '../core/tools.ts';
import { storeCart } from '../domain/cart.ts';
import { StoreCart } from '../domain/schemas.ts';
import type { Capability, StoreConfig } from '../domain/stores.ts';
import type { GatewayClient } from '../proc/gatewayclient.ts';

const HINT_TIMEOUT_MS = 8000;
/** An order's status is polled until it arrives; the run's tool budget still caps every call together. */
const ORDER_STATUS_REPEATS = 60;
const Item = z.looseObject({ spinId: z.string().optional(), productId: z.string().optional(), quantity: z.number().int().min(0).max(99) });
const CartArgs = z.looseObject({ items: z.array(Item).max(80) });
type Items = z.infer<typeof CartArgs>['items'];

const lineId = (i: Items[number]): string => i.spinId ?? i.productId ?? '';

export interface Quote { price: number; ref: Record<string, string> }

/** Prices read from store replies, never from model output. Cap checks use only these. */
export class PriceBook {
  private books = new Map<string, Map<string, Quote>>();

  of(storeId: string): Map<string, Quote> {
    const book = this.books.get(storeId) ?? new Map<string, Quote>();
    this.books.set(storeId, book);
    return book;
  }

  /** Records every in-stock, positively priced row anywhere in a reply. */
  learn(storeId: string, reply: unknown): void {
    if (!reply || typeof reply !== 'object') return;
    for (const child of Object.values(reply)) this.learn(storeId, child);
    const row = reply as Record<string, unknown>;
    const id = row.spinId ?? row.productId;
    const price = (row.price as { offerPrice?: unknown } | undefined)?.offerPrice ?? row.discountedFinalPrice ?? row.unitPrice ?? row.price;
    if (typeof id !== 'string' || typeof price !== 'number' || !(price > 0)) return;
    if (row.isInStockAndAvailable === false || (typeof row.stock === 'number' && row.stock <= 0)) return;
    const ref: Record<string, string> = {};
    for (const key of ['spinId', 'skuId', 'productId']) if (typeof row[key] === 'string') ref[key] = row[key];
    // A cart line renames ids, so the first (search) reference is the one the store accepts back.
    this.of(storeId).set(id, { price, ref: this.of(storeId).get(id)?.ref ?? ref });
  }
}

function project(storeId: string, items: Items, prices: PriceBook): PolicyHints {
  const wanted = items.filter((i) => i.quantity > 0);
  const productIds = wanted.map(lineId);
  const book = prices.of(storeId);
  if (productIds.some((id) => !book.has(id))) return { productIds, unpriced: true };
  const lines = wanted.map((i) => ({ storeId, productId: lineId(i), name: lineId(i), qty: i.quantity, unitPrice: book.get(lineId(i))!.price }));
  return { productIds, projectedCartTotal: storeCart(storeId, lines).total };
}

function storeTool(gw: Pick<GatewayClient, 'call'>, store: StoreConfig, cap: Capability, kind: ToolSpec['kind'], prices: PriceBook): ToolSpec {
  const name = `${store.id}.${cap}`;
  const base: PolicyHints = { live: !store.mock };
  const readCart = async (signal: AbortSignal): Promise<StoreCart> => {
    const cart = StoreCart.parse(await gw.call(`${store.id}.get_cart`, {}, signal));
    prices.learn(store.id, cart);
    return cart;
  };
  const spec: ToolSpec = {
    name, kind, dependency: store.id, description: `${cap} at ${store.name}`,
    ...(cap === 'order_status' && { maxRepeats: ORDER_STATUS_REPEATS }),
    args: cap === 'update_cart' ? CartArgs : z.looseObject({}),
    hints: async (args, signal) => {
      if (cap === 'clear_cart') return { ...base, projectedCartTotal: 0 };
      if (cap !== 'update_cart' && cap !== 'checkout') return base;
      try {
        const timeout = AbortSignal.timeout(HINT_TIMEOUT_MS);
        const cart = await readCart(signal ? AbortSignal.any([signal, timeout]) : timeout);
        if (cap === 'update_cart') return { ...base, ...project(store.id, args.items, prices) };
        return { ...base, productIds: cart.lines.map((l) => l.productId), spendAmount: cart.total, cartHash: cart.hash };
      } catch (e) {
        // A hint must not throw. With no cart read there is no verified price, so policy denies.
        return { ...base, unpriced: true, unpricedReason: `cart read failed: ${asToolError(e).message}` };
      }
    },
    execute: async (args, ctx) => {
      const reply = await gw.call(name, args, ctx.signal, ctx.approvalToken);
      if (cap === 'search' || cap === 'get_cart') prices.learn(store.id, reply);
      return reply;
    },
  };
  if (cap === 'update_cart' || cap === 'clear_cart') {
    spec.idempotent = true;
    spec.readBack = async (args, _result, ctx) => {
      const wanted: Items = cap === 'clear_cart' ? [] : args.items;
      const real = await readCart(ctx.signal).catch((e: unknown) => {
        // The write went through but cannot be confirmed (a revoked lease, say), so the journal must
        // record its effect as unknown. ABORTED is what the runner treats that way.
        throw new ToolError('ABORTED', `write unconfirmed: ${asToolError(e).message}`);
      });
      return cartTally(wanted.map((i) => [lineId(i), i.quantity])) === cartTally(real.lines.map((l) => [l.productId, l.qty]));
    };
  }
  return spec;
}

export function storeTools(gw: Pick<GatewayClient, 'call'>, stores: StoreConfig[], prices: PriceBook): ToolSpec[] {
  return stores.flatMap((store) =>
    Object.entries(store.capabilities).map(([cap, c]) => storeTool(gw, store, cap as Capability, c.kind, prices)));
}
