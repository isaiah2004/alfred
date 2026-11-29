// The home grid: eight feature tiles under the hero, each with a tiny badge from data the phone already loads.
import { el } from './api.js';
import { money, plural } from './format.js';
import { div, span, tile } from './kit.js';
import { standing } from './mobile-model.js';

const soonest = (events) => events.reduce((a, e) => (a && a.daysLeft <= e.daysLeft ? a : e), null);
const inDays = (n) => (n === 0 ? 'today' : n === 1 ? 'tomorrow' : `in ${n} days`);
const count = (s, source) => (s?.needs ?? []).filter((n) => n.source === source).length;

/** Wishlist items found at or under their target this week: [{ need, option, target }]. */
function deals(s, wishlist) {
  if (!s) return [];
  const targets = new Map((Array.isArray(wishlist) ? wishlist.filter(Boolean) : []).map((w) => [`need_wish_${w.id}`, w.targetPrice]));
  return (s.decisions ?? []).flatMap((d) => {
    const need = (s.needs ?? []).find((n) => n.id === d.needId);
    const option = (d.options ?? []).find((x) => x.id === d.chosenId);
    const target = targets.get(d.needId);
    return need?.source === 'wishlist' && option?.price !== undefined && target !== undefined && option.price <= target ? [{ need, option, target }] : [];
  });
}

/** Each badge is [tone, text], or null when the data does not say. */
function badges(ctx) {
  const s = ctx.data.week;
  const events = Array.isArray(ctx.upcoming?.events) ? ctx.upcoming.events.filter((e) => Number.isFinite(e?.daysLeft) && e.daysLeft >= 0) : [];
  const now = s && standing(s);
  const next = soonest(events);
  const occasion = soonest(events.filter((e) => e.kind === 'occasion'));
  const giftPick = now?.blocked.some((d) => (s.needs ?? []).find((n) => n.id === d.needId)?.source === 'gift');
  const results = [s, ...(Array.isArray(ctx.data.recentMidweek) ? ctx.data.recentMidweek : [])].flatMap((x) => x?.results ?? []);
  const placed = results.filter((r) => r?.status === 'submitted').length;
  const toPay = results.filter((r) => r?.status === 'handed_off').length;
  const found = deals(s, ctx.upcoming?.wishlist).length;
  const items = (n, word) => (n ? ['', word(n)] : null);
  return {
    you: !ctx.budget ? null : ctx.budget.left > 0 ? ['ok', `${money(ctx.budget.left)} left`] : ['warn', 'Used up'],
    radar: found ? ['ok', plural(found, 'deal')] : null,
    week: next ? ['', inDays(next.daysLeft)] : null,
    pantry: items(count(s, 'pantry'), (n) => `${n} low`),
    fitness: items(count(s, 'fitness'), (n) => `+${plural(n, 'item')}`),
    diet: items(count(s, 'diet'), (n) => `+${plural(n, 'item')}`),
    gifts: giftPick ? ['warn', 'Pick one'] : occasion ? ['', inDays(occasion.daysLeft)] : null,
    orders: placed ? ['ok', `${placed} placed`] : toPay ? ['warn', `${toPay} to pay`] : null,
  };
}

// [route, label, icon, tile variant]. This week is not here: the hero and the bar both open it. Budget opens You, whose first card it is.
export const FEATURES = [
  ['you', 'Budget', 'wallet', 'green'],
  ['radar', 'Deals', 'tag'],
  ['week', 'Calendar', 'calendar'],
  ['pantry', 'Pantry', 'pantry'],
  ['fitness', 'Fitness', 'fitness'],
  ['diet', 'Meals & diet', 'diet'],
  ['gifts', 'Gifts', 'gift'],
  ['orders', 'Orders', 'truck'],
];

/** Eight tiles, four to a row. A tile whose screen is not built yet shows dimmed, with no badge and no link. */
export function featureGrid(ctx) {
  const said = badges(ctx);
  const cells = FEATURES.map(([route, label, name, variant]) => {
    const ready = ctx.has?.(route) ?? true;
    const badge = ready && said[route];
    const link = el(ready ? 'a' : 'span', ready ? { href: `#${route}`, className: 'feat' } : { className: 'feat off' },
      span('feat-icon', tile(name, variant), badge && span(`chip ${badge[0]}`, badge[1])), span('feat-label', label));
    link.dataset.key = `feat ${route}`;
    return link;
  });
  const grid = el('nav', { className: 'feats' }, ...cells);
  grid.setAttribute('aria-label', 'Everything Alfred looks after');
  return grid;
}

/** The desktop's Home in place of the grid (its sidebar lists the same screens): budget left, deals found and pantry running low. */
export function weekGlance(ctx) {
  const said = badges(ctx);
  const cell = (route, name, variant, label, none, note) => {
    const link = el('a', { href: `#${route}`, className: 'glance-cell' }, tile(name, variant),
      div('', span('sub', label), el('b', { className: 'num' }, said[route]?.[1] ?? none), note && span('sub num', note)));
    link.dataset.key = `glance ${route}`;
    return link;
  };
  // Beside what is left, what already waits for your approval, so the two figures on Home never read as one.
  const waiting = ctx.budget && ctx.waiting > 0 ? `${money(ctx.waiting)} to approve` : '';
  return div('card glance', cell('you', 'wallet', 'green', 'Budget', 'No budget set', waiting), cell('radar', 'tag', '', 'Deals found', 'None yet'),
    cell('pantry', 'pantry', '', 'Pantry', 'Nothing running low'));
}
