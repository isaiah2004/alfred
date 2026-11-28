// Today: the week's status in the hero, then one card per store, before and after approval.
import { day, money, plural } from './format.js';
import { el } from './api.js';
import { button, decided, div, fold, heading, icon, span, storeRows, sum } from './mobile-kit.js';
import { standing } from './mobile-model.js';
import { midweekCards } from './mobile-midweek.js';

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
    !now.finished && button('review', 'btn white', () => { location.hash = 'session'; }, icon('arrow'), 'Review your week'));
}

export function todayView(ctx) {
  const s = ctx.data.week;
  const now = new Date();
  const hour = now.getHours();
  const top = el('header', {}, div('sub', now.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })),
    el('h1', {}, hour < 12 ? 'Morning' : hour < 17 ? 'Afternoon' : 'Evening'));
  if (!s) return [top, div('card', 'No session yet. Your week will show up here when it’s ready.'), ...midweekCards(ctx)];
  const state = standing(s);
  return [top, hero(s, state), ...midweekCards(ctx),
    state.filled.length > 0 && heading(state.finished ? 'Your orders' : 'In your cart', money(sum(s.carts))),
    div('stack', ...storeRows(s)),
    state.finished && fold(ctx, 'decided', 'See what Alfred decided', ...decided(s))];
}
