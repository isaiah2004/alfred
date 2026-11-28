// Turns each store's own search and cart shapes into the shared Candidate and back. One small
// mapping per store id; store text (descriptions) is never copied into a candidate.
import { z } from 'zod';
import { ToolError } from '../core/errors.ts';
import type { Candidate, StoreCart, Unit } from '../domain/schemas.ts';

const DEFAULT_MAX_QTY = 10;
const PACK = /^(\d+(?:\.\d+)?)\s*(g|kg|ml|l|pc)$/i;
const SCALE: Record<string, [number, Unit]> = { g: [1, 'g'], kg: [1000, 'g'], ml: [1, 'ml'], l: [1000, 'ml'], pc: [1, 'pc'] };

const Variation = z.object({
  spinId: z.string(), skuId: z.string(), displayName: z.string(), brandName: z.string(), quantityDescription: z.string(),
  price: z.object({ mrp: z.number(), offerPrice: z.number() }), isInStockAndAvailable: z.boolean(), maxQuantity: z.number().int().optional(),
});
const DealRow = z.object({
  productId: z.string(), title: z.string(), brand: z.string(), price: z.number(), mrp: z.number(), stock: z.number().int(),
});
// Only the envelope must be well formed; each listing is checked on its own so one bad row is dropped, not fatal.
const Listings = z.object({ products: z.array(z.unknown()) });
const InstamartProduct = z.object({ variations: z.array(z.unknown()) });
const each = <T>(schema: z.ZodType<T>, rows: unknown[]): Array<T | undefined> => rows.map((r) => schema.safeParse(r).data);

/** "500 g", "1 kg", "1 L", "6 pc" in canonical units; undefined for packs Alfred cannot measure. */
function pack(text: string): { packQty: number; unit: Unit } | undefined {
  const m = PACK.exec(text.trim());
  if (!m) return undefined;
  const [factor, unit] = SCALE[m[2]!.toLowerCase()]!;
  return { packQty: Number(m[1]) * factor, unit };
}

function build(storeId: string, result: unknown, skus: Record<string, string>): Array<Candidate | undefined> {
  if (storeId === 'instamart') {
    const rows = Listings.parse(result).products.flatMap((p) => InstamartProduct.safeParse(p).data?.variations ?? [undefined]);
    return each(Variation, rows).map((v) => {
      if (!v) return undefined;
      const size = pack(v.quantityDescription);
      skus[v.spinId] = v.skuId;
      return size && { storeId, productId: v.spinId, name: v.displayName, brand: v.brandName, ...size,
        price: v.price.offerPrice, mrp: v.price.mrp, inStock: v.isInStockAndAvailable, maxQty: v.maxQuantity ?? DEFAULT_MAX_QTY };
    });
  }
  if (storeId === 'dealsmart') {
    return each(DealRow, Listings.parse(result).products).map((p) => p && ({ storeId, productId: p.productId, name: p.title, brand: p.brand,
      packQty: 1, unit: 'pc' as const, price: p.price, mrp: p.mrp, inStock: p.stock > 0, maxQty: Math.max(1, p.stock) }));
  }
  throw new ToolError('INVALID_ARGS', `no search mapping for store ${storeId}`);
}

/**
 * Maps a store search result to candidates. Listings with an unmeasurable pack, a non-positive price
 * or a bad max quantity are dropped and counted, so a broken catalog row never reaches a cart.
 * Instamart products are keyed by spinId, as the gateway keys carts; `skus` keeps the skuId its cart needs.
 */
export function toCandidates(storeId: string, result: unknown): { candidates: Candidate[]; dropped: number; skus: Record<string, string> } {
  const skus: Record<string, string> = {};
  const all = build(storeId, result, skus);
  const candidates = all.filter((c): c is Candidate =>
    c !== undefined && c.price > 0 && c.mrp >= 0 && c.packQty > 0 && Number.isInteger(c.maxQty) && c.maxQty > 0);
  return { candidates, dropped: all.length - candidates.length, skus };
}

/**
 * The store's own `update_cart` arguments for a planned cart (both stores replace the whole cart).
 * Two needs can pick the same product; stores take each product once, so quantities are summed.
 */
export function cartArgs(cart: StoreCart, skus: Record<string, string>): unknown {
  const qty = new Map<string, number>();
  for (const l of cart.lines) qty.set(l.productId, (qty.get(l.productId) ?? 0) + l.qty);
  const items = [...qty];
  if (cart.storeId === 'instamart') {
    return { items: items.map(([spinId, quantity]) => {
      if (!skus[spinId]) throw new ToolError('NOT_FOUND', `no skuId seen for ${spinId}`);
      return { spinId, skuId: skus[spinId], quantity };
    }) };
  }
  if (cart.storeId === 'dealsmart') return { items: items.map(([productId, quantity]) => ({ productId, quantity })) };
  throw new ToolError('INVALID_ARGS', `no cart mapping for store ${cart.storeId}`);
}
