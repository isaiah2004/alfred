// Pieces of the review screens in the chat style: a summary bubble, what Alfred did, store carts and the total.
import { el } from './api.js';
import { day, money, plural, storeName, words } from './format.js';
import { BADGES, chip, div, fold, span, sum, thumb, tidy, topic } from './mobile-kit.js';
import { checklist, ring } from './kit.js';
import { resultFor, trims } from './mobile-model.js';

/** Server sentences in plain words: tidy money and timestamps, bare dates as "3 Dec", "1.33 days" as "about 1 day". */
export const say = (text) => tidy(String(text)).replace(/\b\d{4}-\d{2}-\d{2}\b/g, day)
  .replace(/\b(\d+\.\d+) days\b/g, (_, n) => `about ${plural(Math.max(1, Math.round(Number(n))), 'day')}`);

/** Alfred talking: a white bubble with a bold first line. */
export const bubble = (title, ...lines) => div('card bubble', el('strong', {}, title), ...lines.filter(Boolean).map((t) => el('p', {}, t)));

export const eyebrow = (text) => div('eyebrow review-eyebrow', text);

/** Everything settled without you: the week's changes, then the rule picks, newest last. */
function did(s) {
  const item = (id) => s.needs.find((n) => n.id === id)?.item;
  const changes = s.adjustments.map((a) => (item(a.needId) ? `${topic(item(a.needId))}: ${say(a.reason)}` : say(a.reason)));
  const rules = s.decisions.filter((d) => d.kind === 'rule')
    .map((d) => `${topic(d.topic)}: ${d.options.find((o) => o.id === d.chosenId)?.label ?? 'skipped'}`);
  return [...changes, ...rules].map((text) => ({ text, state: 'done' }));
}

/** "What I did · N steps", the last five, and every step behind a disclosure. */
export function whatIDid(s, ctx) {
  const rows = did(s);
  if (!rows.length) return [];
  const title = `What I did · ${plural(rows.length, 'step')}`;
  return [checklist(title, rows), rows.length > 5 && fold(ctx, `did ${s.id}`, `See all ${plural(rows.length, 'step')}`, checklist('Everything I did', rows, rows.length))];
}

/** The lines of one store cart: qty, name and line price. */
export const cartLines = (c) => el('ul', { className: 'lines' }, ...c.lines.map((l) => el('li', {},
  span('qty num', `${l.qty}×`), span('name', l.name), span('num', money(l.qty * l.unitPrice)))));

/** What happened at a store after approval, as a pill, or null before. */
export function outcome(s, storeId) {
  const r = resultFor(s, storeId);
  if (!r) return null;
  const [tone, label] = Object.hasOwn(BADGES, r.status) ? BADGES[r.status] : ['', topic(r.status)];
  return chip(tone, label);
}

/** One card per store with something in it: the store, its lines, its total and, after approval, the outcome. */
export const storeCarts = (s) => s.carts.filter((c) => c.lines.length || resultFor(s, c.storeId)).map((c) => {
  const r = resultFor(s, c.storeId);
  return div('card cart',
    div('cart-head', thumb(c.storeId), div('grow', el('strong', {}, storeName(c.storeId)), span('sub', plural(c.lines.length, 'item'))),
      outcome(s, c.storeId) ?? chip('', 'In cart')),
    cartLines(c),
    r?.detail && !r.orderId && el('p', { className: 'sub' }, say(words(r.detail))),
    div('between cart-total', span('sub', r?.orderId ? 'Order total' : 'Store total'), el('b', { className: 'num' }, money(c.total))));
});

/** The total, how much of this week's money it uses, and what was left out to stay under the caps. */
export function totalCard(s, now, weekLeft) {
  const total = sum(s.carts);
  const out = trims(s).reduce((n, a) => n + (a.before ?? 0), 0);
  const items = s.carts.reduce((n, c) => n + c.lines.length, 0);
  const share = Number.isFinite(weekLeft) && weekLeft > 0 && now.open ? sum(now.left) / weekLeft : null;
  return div('card total',
    div('total-top', div('grow', span('sub', `Total for your week · ${plural(items, 'item')}`), div('figure num', money(total)),
      Number.isFinite(weekLeft) && el('p', { className: 'sub num' }, `${money(weekLeft)} left to spend this week`)),
    share !== null && ring(share, `${Math.round(Math.min(1, share) * 100)}%`, `of ${money(weekLeft)}`)),
    el('p', { className: 'sub left-out' }, out ? `${money(out)} left out to stay under your spending caps` : 'Nothing was left out to fit your spending caps'));
}
