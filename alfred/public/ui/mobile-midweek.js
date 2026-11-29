// Mid-week top-ups: each is its own card beside the Sunday session, never in place of it.
import { el } from './api.js';
import { money, plural, storeName, words } from './format.js';
import { raised } from './kit.js';
import { chip, div, fold, heading, span, sum, thumb, topic } from './mobile-kit.js';
import { resultFor, standing } from './mobile-model.js';
import { cartLines, outcome, say } from './mobile-review-kit.js';
import { choice } from './mobile-session.js';

/** One store's part of a top-up: its lines and, once settled, the order or what went wrong. */
function storePart(s, c) {
  const r = resultFor(s, c.storeId);
  const note = r?.orderId ? 'Order total' : r?.detail ? say(words(r.detail)) : 'Store total';
  return [cartLines(c), div('between cart-total', span('sub', note), el('b', { className: 'num' }, money(c.total)))];
}

function card(s, ctx) {
  const now = standing(s);
  const amount = money(sum(now.open ? now.left : s.carts));
  const carts = s.carts.filter((c) => c.lines.length || resultFor(s, c.storeId));
  const tastes = s.decisions.filter((d) => d.kind === 'taste');
  const status = now.open ? chip('warn', 'Waiting for you') : (outcome(s, carts[0]?.storeId) ?? chip('', topic(s.status)));
  let label = `Approve · ${amount}`;
  if (now.blocked.length) label = 'Pick an option first';
  if (ctx.killed) label = 'Turn Alfred on to approve';
  const approve = now.open && raised(`approve ${s.id}`, 'green', () => ctx.approve(s), ctx.busy ? 'Working…' : label);
  if (approve) approve.disabled = ctx.busy || ctx.killed || now.blocked.length > 0;
  return div('card mid',
    div('cart-head', thumb(carts[0]?.storeId ?? ''),
      div('grow', el('strong', {}, 'Mid-week top-up'), span('sub', [carts.map((c) => storeName(c.storeId)).join(' and '), plural(carts.reduce((n, c) => n + c.lines.length, 0), 'item')].filter(Boolean).join(' · '))),
      status),
    now.open && el('p', { className: 'said' }, s.needs.map((n) => `${topic(n.item)}: ${say(n.reason)}`).join('. ')),
    ...carts.flatMap((c) => storePart(s, c)),
    now.open && tastes.length > 0 && fold(ctx, `mid ${s.id}`, 'Change the pick', ...tastes.map((d) => choice(s, d, ctx))),
    approve);
}

/** Pending top-ups first, then the recent ones that are already settled. */
export function midweekCards(ctx) {
  const { midweek, recentMidweek } = ctx.data;
  const pending = new Set(midweek.map((s) => s.id));
  const all = [...midweek, ...recentMidweek.filter((s) => !pending.has(s.id))];
  if (!all.length) return [];
  return [heading('Mid-week top-ups', midweek.length > 0 && `${midweek.length} waiting`), div('stack', ...all.map((s) => card(s, ctx)))];
}
