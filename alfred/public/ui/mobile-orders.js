// Orders: what happened to each store's order after you approved, and where it is now.
import { el } from './api.js';
import { clock, money, plural, storeName } from './format.js';
import { div, hero, icon, pill, span, stats } from './kit.js';
import { thumb } from './mobile-kit.js';

// The follow-up times come from their own read-only route: fetched at most every 15 s, and after a failure not for a minute.
const EVERY_MS = 15_000;
const BACKOFF_MS = 60_000;
const cache = { next: 0, orders: [] };
const usable = (o) => o && typeof o === 'object' && typeof o.sessionId === 'string' && typeof o.storeId === 'string';
function refresh(paint) {
  if (Date.now() < cache.next) return;
  cache.next = Date.now() + EVERY_MS;
  fetch('/api/orders', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : Promise.reject()))
    .then((body) => { cache.orders = (Array.isArray(body?.orders) ? body.orders : []).filter(usable); paint(); })
    .catch(() => { cache.next = Date.now() + BACKOFF_MS; });
}

const when = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : `${d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}, ${clock(iso)}`;
};

/** Where one store's order stands, in words: [tone, label, line]. */
function standing(r, store, tracking) {
  if (r.status === 'handed_off') return ['warn', 'Handed off to you to pay', `Your cart is ready in ${store}. Pay there to place it.`];
  if (r.status === 'needs_reapproval') return ['warn', 'Needs your OK again', 'The cart changed, so I need you to approve it again.'];
  if (r.detail?.startsWith('unknown_outcome')) return ['warn', 'Check with the store', `I couldn’t tell if ${store} took it, so I won’t pay again.`];
  if (r.status === 'failed') return ['bad', 'Didn’t go through', `${store} didn’t take this order. Nothing more was sent.`];
  if (tracking === 'delivered') return ['ok', 'Delivered', `${store} says it’s delivered.`];
  if (tracking === 'cancelled' || tracking === 'canceled') return ['bad', 'Didn’t go through', `${store} cancelled this order.`];
  return ['info', 'Placed', tracking ? `Latest from ${store}: ${tracking}.` : 'I’m following it until it’s delivered.'];
}

/** One row per store result that was sent, newest first. */
function rows(ctx) {
  const sessions = [ctx.data.week, ...(ctx.data.recentMidweek ?? [])].filter((s) => s && typeof s === 'object');
  const seen = new Map(cache.orders.map((o) => [`${o.sessionId}\n${o.storeId}`, o]));
  const all = sessions.flatMap((s) => (s.results ?? []).filter((r) => r && r.status !== 'pending').map((r) => {
    const cart = (s.carts ?? []).find((c) => c.storeId === r.storeId);
    const follow = seen.get(`${s.id}\n${r.storeId}`);
    const [tone, label, line] = standing(r, storeName(r.storeId), follow?.orderId === r.orderId ? follow?.tracking : undefined);
    return { s, r, cart, items: cart?.lines?.length ?? 0, tone, label, line, at: typeof follow?.at === 'string' ? follow.at : '' };
  }));
  // A row with no time yet was most likely just placed, so it goes first; ties keep the sessions' newest-first order.
  const key = (o) => o.at || '￿';
  return all.map((o, i) => ({ o, i })).sort((a, b) => key(b.o).localeCompare(key(a.o)) || a.i - b.i).map(({ o }) => o);
}

function card({ s, r, cart, items, tone, label, line, at }) {
  const what = s.id.startsWith('mid_') ? 'Mid-week top-up' : 'Sunday order';
  const node = div('card order', div('row', thumb(r.storeId),
    div('grow', el('strong', {}, `${storeName(r.storeId)} · ${plural(items, 'item')}`), el('small', {}, [what, when(at)].filter(Boolean).join(' · '))),
    div('end', el('b', { className: 'price num' }, money(cart?.total ?? 0)), pill(tone, tone === 'ok' && icon('check'), label))),
  el('p', { className: 'sub' }, line));
  if (r.status === 'needs_reapproval') node.append(el('a', { href: '#session', className: 'raise white' }, 'Review and approve'));
  return node;
}

function summary(all) {
  const placed = all.filter((o) => o.label === 'Placed' || o.label === 'Delivered');
  const delivered = all.filter((o) => o.label === 'Delivered').length;
  const title = placed.length ? `${plural(placed.length, 'order')} placed` : all.some((o) => o.label.startsWith('Handed')) ? 'Your carts are ready to pay' : 'Your orders need a look';
  return hero(div('eyebrow', 'Alfred follows up · Orders'), el('h2', {}, title),
    el('p', {}, delivered === placed.length && placed.length ? 'Everything I ordered has arrived.' : 'I keep checking each store until your order arrives.'),
    stats([['bag', 'Placed', String(placed.length)], ['wallet', 'Spent', money(placed.reduce((t, o) => t + (o.cart?.total ?? 0), 0))], ['check', 'Delivered', `${delivered} of ${placed.length}`]]));
}

function body(ctx) {
  const all = rows(ctx);
  if (!all.length) return [div('card empty', 'No orders yet. After you approve your week, each store’s order shows up here with where it is.')];
  return [summary(all), div('stack', ...all.map(card))];
}

export function ordersView(ctx) {
  const back = el('a', { href: '#today', className: 'back' }, icon('back'));
  back.setAttribute('aria-label', 'Back to Home');
  back.dataset.key = 'back';
  const box = div('orders');
  const paint = () => box.replaceChildren(...body(ctx));
  paint();
  refresh(() => { if (box.isConnected) paint(); });
  return [div('head', back, div('', span('sub', 'After you approve'), el('h2', {}, 'Orders'))), box];
}
