import { inrExact, inrPer, round2 } from '../core/util.ts';
import type { Candidate, Decision, Need, Option, TasteMemory } from './schemas.ts';

/** A remembered pick still settles its need up to this rise in its price per unit. */
export const USUAL_PRICE_RISE = 0.1;
const shortDate = (iso: string) => new Date(`${iso}T00:00:00Z`).toUTCString().slice(5, 11).replace(/^0/, '');
/** "18%", or "10.1%" just over the line: a rise that fails the rule never reads as 10%. */
function risePercent(rise: number): string {
  const whole = Math.round(rise * 100);
  return `${whole > USUAL_PRICE_RISE * 100 ? whole : Math.ceil(rise * 1000 - 1e-6) / 10}%`;
}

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
    storeId: c.storeId, label: c.name, qty: packsFor(need, c), price: round2(packsFor(need, c) * c.price), packQty: c.packQty });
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
  // A remembered brand is not asked again while it is a fair buy; when it is not, say why.
  const usual = memory[need.item];
  if (usual) {
    const listed = candidates.find((c) => c.storeId === usual.storeId && c.productId === usual.productId);
    const same = listed?.inStock ? listed : undefined;
    const rise = same ? unitPrice(same) / usual.unitPrice - 1 : 0;
    const samePack = same?.packQty === usual.packQty;
    if (same && samePack && rise <= USUAL_PRICE_RISE + 1e-9) return result('remembered_pick', `Your usual · picked ${shortDate(usual.pickedOn)}`, same);
    const why = !listed ? 'Your usual isn’t available at that store.' : !same ? 'Your usual is out of stock.'
      : !samePack ? 'Your usual now comes in a different pack size.'
      : `Your usual is up ${risePercent(rise)} (${inrPer(usual.unitPrice, same.unit)} to ${inrPer(unitPrice(same), same.unit)}).`;
    // Approve all accepts the suggestion, so a changed usual is never the silent default unless it is all there is.
    const others = stock.filter((c) => c !== same);
    return result('usual_changed', why, others[0] ?? same, true, same ? [same, ...others] : stock);
  }
  const first = stock[0]!;
  if (stock.length === 1) return result('single_option', `1 in-stock option costs ${inrExact(option(first).price!)}.`, first);
  const next = stock[1]!;
  if (unitPrice(first) < unitPrice(next) && unitPrice(first) <= unitPrice(next) * 0.85) {
    return result('clear_unit_price_winner', `${inrPer(unitPrice(first), first.unit)} is at least 15% below ${inrPer(unitPrice(next), next.unit)}.`, first);
  }
  return result('taste_brand_choice', `${Math.min(3, stock.length)} brand options start at ${inrPer(unitPrice(first), first.unit)}.`, first, true);
}
