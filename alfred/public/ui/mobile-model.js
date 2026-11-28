// What a session means for the pages. Pure functions over the session JSON.
import { plural } from './format.js';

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
