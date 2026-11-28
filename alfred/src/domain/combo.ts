// Pure rules for a combo cart: several store carts approved together, re-approved per store.
import { round2 } from '../core/util.ts';
import { comboHash, storeCart } from './cart.ts';
import type { CartLine, Session, StoreCart } from './schemas.ts';

export interface CapCheck {
  ok: boolean;
  rule?: 'spend_cap_store' | 'spend_cap_combo';
  reason: string;
}

/** Spend caps per store cart and across the combo. Fails closed: a missing or NaN cap denies. */
export function checkCaps(carts: StoreCart[], caps: { perStore: number; combo: number }): CapCheck {
  for (const c of carts) {
    if (!(c.total <= caps.perStore)) {
      return { ok: false, rule: 'spend_cap_store', reason: `${c.storeId} cart ₹${c.total} is over the per-store cap ₹${caps.perStore}` };
    }
  }
  const sum = round2(carts.reduce((s, c) => s + c.total, 0));
  if (!(sum <= caps.combo)) return { ok: false, rule: 'spend_cap_combo', reason: `combo ₹${sum} is over the combo cap ₹${caps.combo}` };
  return { ok: true, reason: `every store under ₹${caps.perStore}, combo ₹${sum} under ₹${caps.combo}` };
}

/**
 * Stores whose current (non-empty) cart hash differs from the hash the user approved.
 * Empty before any approval; a submitted store is never stale.
 */
export function staleStores(session: Session): string[] {
  const approved = new Map(session.results.map((r) => [r.storeId, r.approvedHash]));
  if (![...approved.values()].some(Boolean)) return [];
  const current = new Map(session.carts.filter((c) => c.lines.length > 0).map((c) => [c.storeId, c.hash]));
  const done = new Set(session.results.filter((r) => r.status === 'submitted').map((r) => r.storeId));
  return [...new Set([...approved.keys(), ...current.keys()])]
    .filter((id) => !done.has(id) && approved.get(id) !== current.get(id));
}

/**
 * A pending decision with no options (nothing in budget, or a failed search) can never be
 * answered, so it is settled as "could not find an option" instead of blocking Approve all.
 * Its need has no cart line: with no option there was nothing to choose.
 */
export function settleUnanswerable(session: Session): Session {
  return { ...session, decisions: session.decisions.map((d) => (d.status === 'pending' && d.options.length === 0
    ? { ...d, status: 'auto' as const, rule: 'no_option_found', reason: `Alfred could not find an option. ${d.reason}` } : d)) };
}

/**
 * Answers a decision and swaps the need's line for the picked option's product (an option
 * without a product drops it). Only the stores that lost or gained a line are rebuilt, so
 * only their hashes change.
 */
export function applyPick(session: Session, decisionId: string, optionId: string): Session {
  const decision = session.decisions.find((d) => d.id === decisionId);
  const option = decision?.options.find((o) => o.id === optionId);
  if (!decision || !option) throw new Error(`unknown decision ${decisionId} or option ${optionId}`);
  const decisions = session.decisions.map((d) => (d.id === decisionId ? { ...d, chosenId: optionId, status: 'answered' as const } : d));
  // Re-picking the current option only confirms it: the cart already holds that line.
  if (decision.chosenId === optionId) return { ...session, decisions };
  const ofNeed = (l: CartLine) => decision.needId !== undefined && l.needId === decision.needId;
  const qty = option.qty ?? session.carts.flatMap((c) => c.lines).find(ofNeed)?.qty ?? 1;
  // Option.price is for the whole line, so one pack costs price / qty.
  const candidateLine: CartLine | null = option.productId && option.storeId && option.price !== undefined
    ? { storeId: option.storeId, productId: option.productId, name: option.label, qty, unitPrice: round2(option.price / qty), needId: decision.needId }
    : null;
  const touched = new Set<string>(candidateLine ? [candidateLine.storeId] : []);
  for (const c of session.carts) if (c.lines.some(ofNeed)) touched.add(c.storeId);
  if (candidateLine && !session.carts.some((c) => c.storeId === candidateLine.storeId)) {
    session = { ...session, carts: [...session.carts, storeCart(candidateLine.storeId, [])] };
  }
  const carts = session.carts.map((c) => {
    if (!touched.has(c.storeId)) return c;
    const lines = c.lines.filter((l) => !ofNeed(l));
    return storeCart(c.storeId, candidateLine?.storeId === c.storeId ? [...lines, candidateLine] : lines);
  });
  const next: Session = {
    ...session,
    carts,
    comboHash: comboHash(carts),
    decisions,
  };
  const stale = staleStores(next);
  const results = next.results.map((r) => (stale.includes(r.storeId) ? { ...r, status: 'needs_reapproval' as const, detail: 'cart changed since approval' } : r));
  for (const id of stale) if (!results.some((r) => r.storeId === id)) results.push({ storeId: id, status: 'needs_reapproval', detail: 'new cart since approval' });
  return { ...next, results };
}
