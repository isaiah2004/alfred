// Taste memory: which product the user settled on for each grocery need, read back next week by decide().
import { round2 } from '../core/util.ts';
import type { RememberedPick, Session } from './schemas.ts';

/** Gifts and wishlist items are chosen fresh every time, so they are never remembered. */
const REMEMBERED_SOURCES = new Set(['pantry', 'diet', 'calendar', 'fitness']);

/** The chosen product of every decided grocery need in the session, as of `pickedOn` (an IST date). */
export function picksToRemember(session: Session, pickedOn: string): Array<RememberedPick & { item: string }> {
  return session.decisions.flatMap((d) => {
    const need = session.needs.find((n) => n.id === d.needId);
    const chosen = d.options.find((o) => o.id === d.chosenId);
    if (!need || !REMEMBERED_SOURCES.has(need.source) || !chosen?.productId || !chosen.storeId || chosen.price === undefined) return [];
    return [{ item: need.item, storeId: chosen.storeId, productId: chosen.productId, unitPrice: round2(chosen.price / (chosen.qty ?? 1)), pickedOn }];
  });
}
