import { canonicalJson, round2, sha256 } from '../core/util.ts';
import type { CartLine, StoreCart } from './schemas.ts';

/** Hash of exactly what one store would sell: store, lines, quantities, unit prices and total. */
export function cartHash(storeId: string, lines: CartLine[], total: number): string {
  const rows = lines
    .map((l) => ({ p: l.productId, q: l.qty, u: round2(l.unitPrice) }))
    .sort((a, b) => a.p.localeCompare(b.p) || a.q - b.q);
  return sha256(canonicalJson({ s: storeId, rows, t: round2(total) })).slice(0, 32);
}

/** Builds a store cart from lines, computing total and hash. */
export function storeCart(storeId: string, lines: CartLine[]): StoreCart {
  const total = round2(lines.reduce((sum, l) => sum + l.qty * l.unitPrice, 0));
  return { storeId, lines, total, hash: cartHash(storeId, lines, total) };
}

/** One hash over all store carts, independent of store order: what "Approve all" approves. */
export function comboHash(carts: StoreCart[]): string {
  const parts = carts.map((c) => `${c.storeId}:${c.hash}:${round2(c.total).toFixed(2)}`).sort();
  return sha256(parts.join('|')).slice(0, 32);
}
