// Radar: the wishlist Alfred watches, how often he checks prices, and the deals he found this week.
import { el } from './api.js';
import { money, plural, storeName } from './format.js';
import { div, icon, pill, section, span, tile } from './kit.js';
import { lineFor } from './mobile-model.js';
import { page } from './mobile-tabs.js';

const MINUTE_MS = 60_000;
const DONE = new Set(['done', 'nothing_new']);
const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/** Wishlist items Alfred found at or under their target this week, one card each. */
function findRows(s, wishlist) {
  if (!s) return [];
  const targets = new Map((Array.isArray(wishlist) ? wishlist.filter(Boolean) : []).map((w) => [`need_wish_${w.id}`, w.targetPrice]));
  const finds = (s.decisions ?? []).flatMap((d) => {
    const need = (s.needs ?? []).find((n) => n.id === d.needId);
    const o = (d.options ?? []).find((x) => x.id === d.chosenId);
    const target = targets.get(d.needId);
    return need?.source === 'wishlist' && o?.price !== undefined && !(o.price > target) ? [{ need, o, target }] : [];
  });
  return finds.map(({ need, o, target }) => div('card find', tile('tag'),
    div('grow', el('strong', {}, `${capital(need.item)} · ${storeName(o.storeId ?? '')}`),
      span('sub', target ? `${money(o.price)}, under your ${money(target)} target.` : `Found at ${money(o.price)}.`),
      lineFor(s, need.id) ? pill('ok', icon('check'), 'In your cart') : pill('warn', 'Left out to fit your budget')),
    el('b', { className: 'price num' }, money(o.price))));
}


/** When the last price check that ran to the end finished, on the page clock. Each one looks at every wishlist item. */
function lastCheck(events) {
  let last;
  for (const e of events.values()) {
    const at = Date.parse(e.ts);
    if (e.type === 'run_finished' && e.data?.job === 'sync' && DONE.has(e.data.outcome) && Number.isFinite(at) && !(at <= last)) last = at;
  }
  return last;
}

/** "just now", "12 min ago", "3 h ago", "2 days ago"; undefined before the first check. */
function ago(at, now) {
  if (!Number.isFinite(at)) return undefined;
  const min = Math.max(0, Math.floor((now - at) / MINUTE_MS));
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  return min < 1440 ? `${Math.floor(min / 60)} h ago` : `${plural(Math.floor(min / 1440), 'day')} ago`;
}

const sayAgo = (node, at, now) => {
  const when = ago(at, now);
  node.textContent = when ? `${node.dataset.prefix} ${when}` : node.dataset.none;
  return node;
};

/** A "looked 2 min ago" line the ticker below keeps current. */
function agoText(prefix, none, at, now) {
  const node = span('ago');
  Object.assign(node.dataset, { prefix, none });
  return sayAgo(node, at, now);
}

// A simulated clock redraws the page on every poll. On the real one, nothing may change for half
// an hour, so the "min ago" lines are moved on here between redraws.
let shown;
let ticker;
function keepCurrent(ctx) {
  shown = ctx;
  ticker ??= setInterval(() => {
    if (shown.sim || location.hash !== '#radar') return;
    const at = lastCheck(shown.events);
    for (const node of document.querySelectorAll('#app .ago')) sayAgo(node, at, Date.now());
  }, 15_000);
}

function watching(wishlist, at, now) {
  const items = Array.isArray(wishlist) ? wishlist.filter((w) => typeof w?.query === 'string' && Number.isFinite(w.targetPrice)) : [];
  if (!items.length) return [section('Watching'), div('card empty', 'Nothing on your watch list yet.')];
  return [section(`Watching ${items.length}`), div('stack', ...items.map((w) => div('card find watch', tile('tag'),
    div('grow', el('strong', {}, capital(w.query)), span('sub', `${storeName(w.storeId ?? 'dealsmart')} · `, agoText('looked', 'not checked yet', at, now))),
    pill('info', `Under ${money(w.targetPrice)}`))))];
}

function monitor(ctx, at, now) {
  const every = ctx.upcoming?.checkEveryMinutes;
  const title = ctx.killed ? 'Alfred is off, so I’m not checking prices'
    : Number.isFinite(every) ? `I check prices every ${every} min` : 'I check prices around the clock';
  return div('card find monitor', tile('radar', ctx.killed ? '' : 'green'),
    div('grow', el('strong', {}, title), span('sub', agoText('Last check', 'No check yet', at, now))),
    pill(ctx.killed ? '' : 'ok', ctx.killed ? 'Off' : 'On'));
}

function dealsFound(ctx) {
  const s = ctx.data.week;
  const rows = findRows(s, ctx.upcoming?.wishlist);
  const empty = s ? 'Nothing under your targets yet. I’ll tell you when a price drops.' : 'Deals I find for your week show up here.';
  return [section('Deals found'), rows.length ? div('stack', ...rows) : div('card empty', empty)];
}

export function radarView(ctx) {
  keepCurrent(ctx);
  const now = ctx.sim ? Date.parse(ctx.sim) : Date.now();
  const at = lastCheck(ctx.events);
  return page('Always on', 'Radar', 'What I’m watching for you around the clock. I only ping you when a price is worth it.',
    ...watching(ctx.upcoming?.wishlist, at, now), monitor(ctx, at, now), ...dealsFound(ctx));
}
