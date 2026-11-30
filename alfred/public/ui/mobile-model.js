// What a session and its orders mean for the pages. Pure functions over the session JSON and the follow-up's word.
import { plural, weekday } from './format.js';

export const resultFor = (s, storeId) => s.results.find((r) => r.storeId === storeId);
/** Ordered, or maybe ordered: the server never pays for such a store again. */
const settled = (r) => r?.status === 'submitted' || r?.status === 'handed_off' || !!r?.detail?.startsWith('unknown_outcome');

/** Where a session stands: the carts still to approve, the picks blocking it, and the headline. */
export function standing(s) {
  const filled = s.carts.filter((c) => c.lines.length);
  const left = filled.filter((c) => !settled(resultFor(s, c.storeId)));
  const open = ['ready', 'approved', 'partial', 'failed'].includes(s.status) && left.length > 0;
  const blocked = s.decisions.filter((d) => d.kind === 'taste' && d.status === 'pending' && d.chosenId === undefined && d.options.length);
  const finished = !open && s.results.length > 0 && s.status !== 'killed';
  const all = (status) => filled.every((c) => resultFor(s, c.storeId)?.status === status);
  let title = 'Nothing to order this week';
  if (s.status === 'killed') title = 'Stopped by the kill switch';
  else if (s.status === 'expired') title = 'Expired unanswered: nothing was bought';
  else if (s.status === 'draft') title = 'I’m still preparing your week';
  else if (finished) title = all('submitted') ? 'All orders are placed' : all('handed_off') ? 'Your carts are ready to pay' : 'Check a store before paying again';
  else if (open && s.results.some((r) => r.status === 'failed' || r.status === 'needs_reapproval')) title = 'Some orders need another look';
  else if (blocked.length) title = `${plural(blocked.length, 'pick')} ${blocked.length === 1 ? 'needs' : 'need'} you`;
  else if (open) title = 'Your week is ready to approve';
  return { filled, left, open, blocked, finished, title };
}

/** Under the headline of a session still to approve: what was settled, and the suggested picks to check. */
export function reviewNote(s, now) {
  const yours = s.decisions.filter((d) => d.kind === 'taste' && d.status === 'pending').length - now.blocked.length;
  const rules = s.decisions.filter((d) => d.kind === 'rule').length;
  return `I settled ${rules} by rule${yours > 0 ? ` and suggested ${plural(yours, 'pick')} for you to check` : ''}. Nothing is ordered until you approve.`;
}

/** The cart line that covers a need, if any. */
export const lineFor = (s, needId) => s.carts.flatMap((c) => c.lines).find((l) => needId && l.needId === needId);
/** Needs dropped to fit a spending cap and still not in a cart (a later pick can bring one back). */
export const trims = (s) => s.adjustments.filter((a) => a.rule === 'budget_trim' && !lineFor(s, a.needId));

/** Where one store's order stands, in words: [tone, label, line]. `follow` is the follow-up's word on it, if any. */
export function orderStanding(r, store, follow = {}) {
  const { tracking, dueAt } = follow;
  if (r.status === 'handed_off') return ['warn', 'Handed off to you to pay', `Your cart is ready in ${store}. Pay there to place it.`];
  if (r.status === 'needs_reapproval') return ['warn', 'Needs your OK again', 'The cart changed, so I need you to approve it again.'];
  if (r.detail?.startsWith('unknown_outcome')) return ['warn', 'Check with the store', `I couldn’t tell if ${store} took it, so I won’t pay again.`];
  if (r.status === 'failed') return ['bad', 'Didn’t go through', `${store} didn’t take this order. Nothing more was sent.`];
  if (tracking === 'delivered') return ['ok', 'Delivered', `${store} says it’s delivered.`];
  if (tracking === 'cancelled' || tracking === 'canceled') return ['bad', 'Didn’t go through', `${store} cancelled this order.`];
  const latest = tracking ? `Latest from ${store}: ${tracking}. ` : '';
  if (weekday(dueAt)) return ['info', 'On its way', `${latest}It arrives by ${weekday(dueAt)}.`];
  return ['info', 'Placed', latest ? latest.trim() : 'I’m following it until it’s delivered.'];
}

/** The labels of an order that went through. */
export const PLACED = ['Placed', 'On its way', 'Delivered'];

/** The hero's promise, kept true: still checking, or, once the follow-up has ended, watching until the last order is due. */
export function promise(placed) {
  const open = placed.filter((o) => o.label !== 'Delivered');
  if (!open.length) return 'Everything I ordered has arrived.';
  const watched = open.filter((o) => o.stillOpen);
  if (!watched.length) return 'I keep checking each store until your order arrives.';
  const last = watched.map((o) => o.dueAt).filter(weekday).sort().at(-1);
  const one = watched.length === 1;
  if (!last) return one ? 'I’ll keep an eye on it until it arrives.' : 'I’ll keep an eye on them until they arrive.';
  return `I’ll keep an eye on ${one ? 'it; it’s' : 'them; the last is'} due by ${weekday(last)}.`;
}
