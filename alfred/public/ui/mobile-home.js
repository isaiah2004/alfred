// The home grid: eight feature tiles under the hero, each with a tiny badge from data the phone already loads.
import { el } from './api.js';
import { plural } from './format.js';
import { span, tile } from './kit.js';
import { standing } from './mobile-model.js';

const DONE = new Set(['submitted', 'handed_off']);
const soonest = (events) => events.reduce((a, e) => (a && a.daysLeft <= e.daysLeft ? a : e), null);
const inDays = (n) => (n === 0 ? 'today' : n === 1 ? 'tomorrow' : `in ${n} days`);
const count = (s, source) => (s?.needs ?? []).filter((n) => n.source === source).length;

/** Wishlist items found at or under their target this week: [{ need, option, target }]. */
function deals(s, wishlist) {
  if (!s) return [];
  const targets = new Map((wishlist ?? []).map((w) => [`need_wish_${w.id}`, w.targetPrice]));
  return (s.decisions ?? []).flatMap((d) => {
    const need = (s.needs ?? []).find((n) => n.id === d.needId);
    const option = (d.options ?? []).find((x) => x.id === d.chosenId);
    const target = targets.get(d.needId);
    return need?.source === 'wishlist' && option?.price !== undefined && !(option.price > target) ? [{ need, option, target }] : [];
  });
}

/** Each badge is [tone, text], or null when the data does not say. */
function badges(ctx) {
  const s = ctx.data.week;
  const events = Array.isArray(ctx.upcoming?.events) ? ctx.upcoming.events.filter((e) => Number.isFinite(e?.daysLeft)) : [];
  const now = s && standing(s);
  const next = soonest(events);
  const occasion = soonest(events.filter((e) => e.kind === 'occasion'));
  const giftPick = now?.blocked.some((d) => s.needs.find((n) => n.id === d.needId)?.source === 'gift');
  const results = [s, ...(ctx.data.recentMidweek ?? [])].flatMap((x) => x?.results ?? []);
  const placed = results.filter((r) => DONE.has(r.status)).length;
  const found = deals(s, ctx.upcoming?.wishlist).length;
  const items = (n, word) => (n ? ['', word(n)] : null);
  return {
    session: !now ? null : now.blocked.length ? ['warn', plural(now.blocked.length, 'pick')] : now.finished ? ['ok', 'Done'] : now.open ? ['ok', 'Ready'] : null,
    radar: found ? ['ok', plural(found, 'deal')] : null,
    week: next ? ['', inDays(next.daysLeft)] : null,
    pantry: items(count(s, 'pantry'), (n) => `${n} low`),
    fitness: items(count(s, 'fitness'), (n) => `+${plural(n, 'item')}`),
    diet: items(count(s, 'diet'), (n) => `+${plural(n, 'item')}`),
    gifts: giftPick ? ['warn', 'Pick one'] : occasion ? ['', inDays(occasion.daysLeft)] : null,
    orders: placed ? ['ok', `${placed} placed`] : null,
  };
}

// [route, label, icon, tile variant]. The TODO names land with the new icon set; until then a close existing glyph stands in.
const FEATURES = [
  ['session', 'This week', 'list', 'green'],
  ['radar', 'Deals', 'tag'],
  ['week', 'Calendar', 'calendar'],
  ['pantry', 'Pantry', 'bag'], // TODO: icon 'pantry'
  ['fitness', 'Fitness', 'pulse'], // TODO: icon 'fitness'
  ['diet', 'Meal plan & diet', 'spark'], // TODO: icon 'diet'
  ['gifts', 'Gifts', 'gift'],
  ['orders', 'Orders', 'store'], // TODO: icon 'truck'
];

/** Eight tiles, four to a row. A screen not built yet falls back to Today in mobile.js. */
export function featureGrid(ctx) {
  const said = badges(ctx);
  const cells = FEATURES.map(([route, label, name, variant]) => {
    const badge = said[route];
    const link = el('a', { href: `#${route}`, className: 'feat' },
      span('feat-icon', tile(name, variant), badge && span(`chip ${badge[0]}`, badge[1])), span('feat-label', label));
    link.dataset.key = `feat ${route}`;
    return link;
  });
  const grid = el('nav', { className: 'feats' }, ...cells);
  grid.setAttribute('aria-label', 'Everything Alfred looks after');
  return grid;
}
