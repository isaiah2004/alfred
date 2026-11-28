// Mid-week top-ups: each is its own card beside the Sunday session, never in place of it.
import { el } from './api.js';
import { money, words } from './format.js';
import { BADGES, button, chip, div, fold, heading, sum, thumb, tidy, topic } from './mobile-kit.js';
import { standing } from './mobile-model.js';
import { choice } from './mobile-session.js';

function card(s, ctx) {
  const now = standing(s);
  const amount = money(sum(now.open ? now.left : s.carts));
  const outcome = s.results.flatMap((r) => (r.orderId ? [`Order ${r.orderId}`] : r.detail ? [tidy(words(r.detail))] : []));
  const lines = s.carts.flatMap((c) => c.lines.map((l) => `${l.qty} × ${l.name}`));
  const tastes = s.decisions.filter((d) => d.kind === 'taste');
  let status = chip('warn', 'Waiting');
  if (!now.open) status = chip(...(Object.hasOwn(BADGES, String(s.results[0]?.status)) ? BADGES[s.results[0].status] : ['', topic(s.status)]));
  let label = `Approve · ${amount}`;
  if (now.blocked.length) label = 'Pick an option first';
  if (ctx.killed) label = 'Resume Alfred to approve';
  const approve = now.open && button(`approve ${s.id}`, 'btn grad', () => ctx.approve(s), ctx.busy ? 'Working…' : label);
  if (approve) approve.disabled = ctx.busy || ctx.killed || now.blocked.length > 0;
  return div('card mid',
    div('row', thumb(s.carts[0]?.storeId ?? ''),
      div('grow', el('strong', {}, 'Mid-week top-up'), el('small', {}, outcome.join(' · ') || lines.join(', '))),
      div('end', el('b', { className: 'price num' }, amount), status)),
    now.open && el('p', { className: 'sub' }, s.needs.map((n) => tidy(n.reason)).join('. ')),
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
