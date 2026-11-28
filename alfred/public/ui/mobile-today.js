// Today: the week's status in the hero, then one card per store, before and after approval.
import { day, money, plural, storeName, words } from './format.js';
import { el } from './api.js';
import { button, chip, decided, div, fold, heading, icon, span, sum, thumb, tidy } from './mobile-kit.js';
import { resultFor, standing } from './mobile-model.js';

const BADGES = { submitted: ['ok', 'Ordered'], handed_off: ['pick', 'Ready to pay'], failed: ['bad', 'Failed'], needs_reapproval: ['warn', 'Approve again'], pending: ['', 'Pending'] };

function line(s, now) {
  if (s.status === 'killed') return 'Nothing else will be ordered until you resume.';
  if (now.finished) return s.status === 'submitted' ? `Your week of ${day(s.weekStart)} is sorted.` : 'Each store’s result is listed below.';
  const yours = s.decisions.filter((d) => d.kind === 'taste' && d.status === 'pending').length - now.blocked.length;
  const rules = s.decisions.filter((d) => d.kind === 'rule').length;
  return `I settled ${rules} by rule${yours > 0 ? ` and suggested ${plural(yours, 'pick')} for you to check` : ''}. Nothing is ordered until you approve.`;
}

function hero(s, now) {
  const stat = (name, label, value) => div('', span('', icon(name), label), el('b', { className: 'num' }, value));
  return div('hero grain',
    div('eyebrow', `Alfred ${now.finished ? 'finished' : 'noticed'} · Sunday session`),
    el('h2', { className: 'big' }, now.title), el('p', {}, line(s, now)),
    div('stats', stat('total', 'Total', money(sum(s.carts))), stat('stores', now.filled.length === 1 ? 'Store' : 'Stores', String(now.filled.length)), stat('clock', 'Saved', `${Math.round(s.minutesSaved)} min`)),
    // The review itself is still the classic page.
    !now.finished && button('review', 'btn white', () => location.assign('/classic'), icon('arrow'), 'Review your week'));
}

/** One row per store: what is in the cart and, after approval, what happened to it. */
export const storeRows = (s) => s.carts.filter((c) => c.lines.length || resultFor(s, c.storeId)).map((c) => {
  const r = resultFor(s, c.storeId);
  const [tone, label] = r ? (Object.hasOwn(BADGES, r.status) ? BADGES[r.status] : ['', words(r.status)]) : ['', 'In cart'];
  return div('card row', thumb(c.storeId),
    div('grow', el('strong', {}, `${storeName(c.storeId)} · ${plural(c.lines.length, 'item')}`),
      el('small', {}, r?.orderId ? `Order ${r.orderId}` : r?.detail ? tidy(words(r.detail)) : c.lines.map((l) => l.name).join(', '))),
    div('end', el('b', { className: 'price num' }, money(c.total)), chip(tone, label)));
});

export function todayView(ctx) {
  const s = ctx.data.week;
  const now = new Date();
  const hour = now.getHours();
  const top = el('header', {}, div('sub', now.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })),
    el('h1', {}, hour < 12 ? 'Morning' : hour < 17 ? 'Afternoon' : 'Evening'));
  if (!s) return [top, div('card', 'No session yet. Your week will show up here when it’s ready.')];
  const state = standing(s);
  return [top, hero(s, state),
    state.filled.length > 0 && heading(state.finished ? 'Your orders' : 'In your cart', money(sum(s.carts))),
    div('stack', ...storeRows(s)),
    state.finished && fold(ctx, 'decided', 'See what Alfred decided', ...decided(s))];
}
