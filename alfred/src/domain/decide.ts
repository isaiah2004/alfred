import { inrExact, inrPer, round2 } from '../core/util.ts';
import type { Candidate, Decision, Need, Option, TasteMemory } from './schemas.ts';

export function packsFor(need: Need, c: Candidate): number {
  return Math.max(1, Math.min(c.maxQty, Math.ceil(need.qty / c.packQty)));
}

export function unitPrice(c: Candidate): number {
  return c.price / c.packQty;
}

/** Stock and explicit price targets constrain automatic purchase choices. */
export function decide(need: Need, candidates: Candidate[], memory: TasteMemory): Decision {
  const stock = candidates.filter((c) => c.inStock).sort((a, b) =>
    unitPrice(a) - unitPrice(b) || a.storeId.localeCompare(b.storeId) || a.productId.localeCompare(b.productId));
  const option = (c: Candidate): Option => ({ id: c.productId, productId: c.productId,
    storeId: c.storeId, label: c.name, qty: packsFor(need, c), price: round2(packsFor(need, c) * c.price) });
  const result = (rule: string, reason: string, chosen?: Candidate, taste = false, choices = stock): Decision => ({
    id: `dec_${need.id}`, needId: need.id, topic: need.item, rule, reason,
    kind: taste ? 'taste' : 'rule', status: taste ? 'pending' : 'auto',
    options: (chosen && !taste ? [chosen, ...choices.filter((c) => c !== chosen)] : choices).slice(0, 3).map(option),
    ...(chosen ? { chosenId: chosen.productId } : {}),
  });
  if (!stock.length) return result('no_candidates', 'not available at any store this week');
  if (need.source === 'gift') {
    const choices = stock.filter((c) => need.maxPrice === undefined || option(c).price! <= need.maxPrice);
    return result('gift_needs_you', `${choices.length} gift options fit the ${need.maxPrice === undefined ? 'open' : inrExact(need.maxPrice)} budget.`, undefined, true, choices);
  }
  if (need.source === 'wishlist') {
    const cheapest = [...stock].sort((a, b) => a.price - b.price || a.storeId.localeCompare(b.storeId) || a.productId.localeCompare(b.productId))[0]!;
    return cheapest.price <= (need.maxPrice ?? -1)
      ? result('wishlist_target', `${inrExact(cheapest.price)} meets your ${inrExact(need.maxPrice!)} target.`, cheapest)
      : result('wishlist_target', `above your target ${need.maxPrice === undefined ? 'unset' : inrExact(need.maxPrice)} (now ${inrExact(cheapest.price)})`);
  }
  const remembered = stock.find((c) => c.productId === memory[need.item]);
  if (remembered) return result('remembered_pick', `Your previous pick costs ${inrExact(option(remembered).price!)} for ${packsFor(need, remembered)} packs.`, remembered);
  const first = stock[0]!;
  if (stock.length === 1) return result('single_option', `1 in-stock option costs ${inrExact(option(first).price!)}.`, first);
  const next = stock[1]!;
  if (unitPrice(first) < unitPrice(next) && unitPrice(first) <= unitPrice(next) * 0.85) {
    return result('clear_unit_price_winner', `${inrPer(unitPrice(first), first.unit)} is at least 15% below ${inrPer(unitPrice(next), next.unit)}.`, first);
  }
  return result('taste_brand_choice', `${Math.min(3, stock.length)} brand options start at ${inrPer(unitPrice(first), first.unit)}.`, first, true);
}
