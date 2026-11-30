// Taste memory: which product the user settled on for each grocery need, read back next week by decide().
import { RememberedPick, type Session, type TasteMemory } from './schemas.ts';

/** Gifts and wishlist items are chosen fresh every time, so they are never remembered. */
const REMEMBERED_SOURCES = new Set(['pantry', 'diet', 'calendar', 'fitness']);

/** Stored rows by need item. A row that no longer parses is left out, so that need is asked again. */
export function parseMemory(rows: Array<Record<string, unknown> & { item: string }>): TasteMemory {
  return Object.fromEntries(rows.flatMap(({ item, ...row }) => { const p = RememberedPick.safeParse(row); return p.success ? [[item, p.data]] : []; }));
}

/**
 * The chosen product of every decided grocery need, as of `pickedOn` (an IST date). A choice that is
 * already the remembered product is left out, so its first price and date stay the reference:
 * otherwise the 10% allowance would compound week after week.
 */
export function picksToRemember(session: Session, pickedOn: string, memory: TasteMemory = {}): Array<RememberedPick & { item: string }> {
  return session.decisions.flatMap((d) => {
    const need = session.needs.find((n) => n.id === d.needId);
    const chosen = d.options.find((o) => o.id === d.chosenId);
    if (!need || !REMEMBERED_SOURCES.has(need.source) || !chosen?.productId || !chosen.storeId || !chosen.price || !chosen.packQty) return [];
    const usual = memory[need.item];
    if (usual?.storeId === chosen.storeId && usual.productId === chosen.productId && usual.packQty === chosen.packQty) return [];
    const unitPrice = chosen.price / (chosen.qty ?? 1) / chosen.packQty;
    return [{ item: need.item, storeId: chosen.storeId, productId: chosen.productId, packQty: chosen.packQty, unitPrice, pickedOn }];
  });
}
