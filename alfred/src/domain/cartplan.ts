import { storeCart } from './cart.ts';
import { decide, packsFor } from './decide.ts';
import type { Adjustment, Candidate, CartLine, Decision, Need, StoreCart, TasteMemory } from './schemas.ts';

export function searchQuery(need: Need): string {
  return need.source === 'gift' || need.source === 'wishlist' ? need.item : need.item.replaceAll('_', ' ');
}

/** Drop lower-priority lines until every store and combined spend cap holds. */
export function planCarts(input: {
  needs: Need[]; candidates: Record<string, Candidate[]>; memory: TasteMemory;
  caps: { perStore: number; combo: number; budget: number };
}): { carts: StoreCart[]; decisions: Decision[]; adjustments: Adjustment[] } {
  const decisions: Decision[] = [];
  const adjustments: Adjustment[] = [];
  const rows: { need: Need; line: CartLine }[] = [];
  for (const need of [...input.needs].sort((a, b) => a.id.localeCompare(b.id))) {
    const candidates = input.candidates[need.id] ?? [];
    const decision = decide(need, candidates, input.memory);
    decisions.push(decision);
    const chosen = decision.options.find((o) => o.id === decision.chosenId);
    const c = candidates.filter((c) => c.inStock && c.productId === decision.chosenId && c.storeId === chosen?.storeId)
      .sort((a, b) => a.storeId.localeCompare(b.storeId))[0];
    if (c) rows.push({ need, line: { storeId: c.storeId, productId: c.productId,
      name: c.name, qty: packsFor(need, c), unitPrice: c.price, needId: need.id } });
  }
  const build = (): StoreCart[] => [...new Set(rows.map((r) => r.line.storeId))].sort()
    .map((id) => storeCart(id, rows.filter((r) => r.line.storeId === id).map((r) => r.line)));
  const priority = (n: Need): number => n.source === 'wishlist' ? 0 : n.source === 'gift' ? 1
    : n.source === 'pantry' && !n.perishable ? 2 : n.source === 'diet' && n.perishable ? 4 : 3;
  const cost = (line: CartLine): number => line.qty * line.unitPrice;
  let carts = build();
  while (rows.length) {
    const overCombo = carts.reduce((sum, c) => sum + c.total, 0) > Math.min(input.caps.budget, input.caps.combo);
    const overStores = new Set(carts.filter((c) => c.total > input.caps.perStore).map((c) => c.storeId));
    if (!overCombo && !overStores.size) break;
    const removable = [...rows]
      .sort((a, b) => priority(a.need) - priority(b.need) || cost(b.line) - cost(a.line)
        || a.need.id.localeCompare(b.need.id));
    const drop = removable[0]!;
    rows.splice(rows.indexOf(drop), 1);
    adjustments.push({ rule: 'budget_trim', needId: drop.need.id, before: cost(drop.line), after: 0,
      reason: `Removed ${drop.line.qty} packs costing ₹${cost(drop.line)} to meet spending caps.` });
    carts = build();
  }
  return { carts, decisions, adjustments };
}

export function summary(decisions: Decision[]): { auto: number; taste: number; total: number } {
  return { auto: decisions.filter((d) => d.status === 'auto' && d.chosenId !== undefined).length,
    taste: decisions.filter((d) => d.kind === 'taste').length, total: decisions.length };
}
