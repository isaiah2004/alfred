// Turns each store's own search and cart shapes into the shared Candidate and back. One small
// mapping per store id; store text (descriptions) is never copied into a candidate.
import { z } from 'zod';
import { ToolError } from '../core/errors.ts';
import type { Candidate, StoreCart, Unit } from '../domain/schemas.ts';

const DEFAULT_MAX_QTY = 10;
const PACK = /^(\d+(?:\.\d+)?)\s*(g|kg|ml|l|pc)$/i;
const SCALE: Record<string, [number, Unit]> = { g: [1, 'g'], kg: [1000, 'g'], ml: [1, 'ml'], l: [1000, 'ml'], pc: [1, 'pc'] };

const InstamartSearch = z.object({ products: z.array(z.object({
  variations: z.array(z.object({
    spinId: z.string(), skuId: z.string(), displayName: z.string(), brandName: z.string(), quantityDescription: z.string(),
    price: z.object({ mrp: z.number(), offerPrice: z.number() }), isInStockAndAvailable: z.boolean(), maxQuantity: z.number().int().optional(),
  })),
})) });

const DealsSearch = z.object({ products: z.array(z.object({
  productId: z.string(), title: z.string(), brand: z.string(), price: z.number(), mrp: z.number(), stock: z.number().int(),
})) });

/** "500 g", "1 kg", "1 L", "6 pc" in canonical units; undefined for packs Alfred cannot measure. */
function pack(text: string): { packQty: number; unit: Unit } | undefined {
  const m = PACK.exec(text.trim());
  if (!m) return undefined;
  const [factor, unit] = SCALE[m[2]!.toLowerCase()]!;
  return { packQty: Number(m[1]) * factor, unit };
}

function build(storeId: string, result: unknown): Array<Candidate | undefined> {
  if (storeId === 'instamart') {
    return InstamartSearch.parse(result).products.flatMap((p) => p.variations).map((v) => {
      const size = pack(v.quantityDescription);
      return size && { storeId, productId: `${v.spinId}:${v.skuId}`, name: v.displayName, brand: v.brandName, ...size,
        price: v.price.offerPrice, mrp: v.price.mrp, inStock: v.isInStockAndAvailable, maxQty: v.maxQuantity ?? DEFAULT_MAX_QTY };
    });
  }
  if (storeId === 'dealsmart') {
    return DealsSearch.parse(result).products.map((p) => ({ storeId, productId: p.productId, name: p.title, brand: p.brand,
      packQty: 1, unit: 'pc' as const, price: p.price, mrp: p.mrp, inStock: p.stock > 0, maxQty: Math.max(1, p.stock) }));
  }
  throw new ToolError('INVALID_ARGS', `no search mapping for store ${storeId}`);
}

/**
 * Maps a store search result to candidates. Listings with an unmeasurable pack, a non-positive price
 * or a bad max quantity are dropped and counted, so a broken catalog row never reaches a cart.
 */
export function toCandidates(storeId: string, result: unknown): { candidates: Candidate[]; dropped: number } {
  const all = build(storeId, result);
  const candidates = all.filter((c): c is Candidate =>
    c !== undefined && c.price > 0 && c.mrp >= 0 && c.packQty > 0 && Number.isInteger(c.maxQty) && c.maxQty > 0);
  return { candidates, dropped: all.length - candidates.length };
}

/**
 * The store's own `update_cart` arguments for a planned cart (both stores replace the whole cart).
 * Two needs can pick the same product; stores take each product once, so quantities are summed.
 */
export function cartArgs(cart: StoreCart): unknown {
  const qty = new Map<string, number>();
  for (const l of cart.lines) qty.set(l.productId, (qty.get(l.productId) ?? 0) + l.qty);
  const items = [...qty];
  if (cart.storeId === 'instamart') {
    return { items: items.map(([id, quantity]) => {
      const [spinId, skuId] = id.split(':');
      return { spinId, skuId, quantity };
    }) };
  }
  if (cart.storeId === 'dealsmart') return { items: items.map(([productId, quantity]) => ({ productId, quantity })) };
  throw new ToolError('INVALID_ARGS', `no cart mapping for store ${cart.storeId}`);
}
