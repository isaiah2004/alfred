// The Sunday session: taste picks as option cards, rules as done steps, the budget and Approve all.
import { el } from './api.js';
import { day, minutes, money, plural, storeName, words } from './format.js';
import { button, chip, decided, div, fold, icon, span, storeRows, sum, thumb, tidy, topic } from './mobile-kit.js';
import { lineFor, resultFor, standing, trims } from './mobile-model.js';

/** What choosing this option would mean for the cart, as the status pill. */
function verdict(s, d, o) {
  if (d.chosenId === undefined && s.status === 'ready') return chip('pick', 'Tap to choose');
  const line = lineFor(s, d.needId);
  if (line?.productId === o.productId) return chip('ok', icon('check'), 'In your cart');
  if (!line) return trims(s).some((a) => a.needId === d.needId) ? chip('warn', 'Left out') : chip('', 'Not in cart');
  if (o.price === undefined) return chip('', 'Drops it');
  const more = o.price - line.qty * line.unitPrice;
  return more > 0 ? chip('warn', `${money(more)} more`) : chip('ok', more < 0 ? `${money(-more)} less` : 'Same price');
}

function optionCard(s, d, o, ctx) {
  const chosen = o.id === d.chosenId;
  const need = s.needs.find((n) => n.id === d.needId);
  const cheapest = d.options.length > 1 && o.price === Math.min(...d.options.map((x) => x.price));
  const card = button(`${d.id} ${o.id}`, 'card option', () => ctx.pick(s, d, o),
    span('top', thumb(o.storeId ?? '', 'cover'), span('info',
      chosen && chip('pick', icon('spark'), d.status === 'answered' ? 'Your pick' : 'Best pick'),
      span('title', o.label),
      span('sub', [o.storeId && storeName(o.storeId), o.qty && plural(o.qty, 'pack')].filter(Boolean).join(' · ')),
      span('tags', need && chip('', topic(need.source)), cheapest && chip('', 'Lowest price')))),
    span('verdict', span('', el('b', { className: 'num' }, o.price === undefined ? '—' : money(o.price)), el('small', {}, o.qty > 1 ? `for ${o.qty} packs` : 'for the pack')), verdict(s, d, o)));
  card.setAttribute('aria-pressed', String(chosen));
  card.disabled = ctx.busy || s.status !== 'ready';
  return card;
}

/** The chosen option up front and the rest behind a disclosure; every option when nothing is chosen. */
export function choice(s, d, ctx) {
  const chosen = d.options.find((o) => o.id === d.chosenId);
  const need = s.needs.find((n) => n.id === d.needId);
  const gift = need?.source === 'gift';
  const rest = d.options.filter((o) => o !== chosen).map((o) => optionCard(s, d, o, ctx));
  return div('stack choice',
    div('why', el('h3', {}, gift ? `A gift: ${words(d.topic)}` : topic(d.topic)), el('p', { className: 'sub' }, tidy(gift ? need.reason : d.reason))),
    !d.options.length && div('card', 'I couldn’t find an option for this one.'),
    chosen ? [optionCard(s, d, chosen, ctx), rest.length > 0 && fold(ctx, d.id, plural(rest.length, 'other option'), ...rest)] : rest);
}

function budget(s, weekLeft) {
  const total = sum(s.carts);
  const out = trims(s).reduce((n, a) => n + (a.before ?? 0), 0);
  const fill = span('');
  fill.style.width = `${total + out ? (100 * total) / (total + out) : 0}%`;
  const items = s.carts.reduce((n, c) => n + c.lines.length, 0);
  return div('card total', div('between', span('sub', 'Cart total'), span('sub', plural(items, 'item'))),
    div('figure num', money(total)), div('bar', fill),
    Number.isFinite(weekLeft) && el('p', { className: 'num' }, el('strong', {}, `${money(weekLeft)} left this week`)),
    el('p', { className: 'sub' }, out ? `${money(out)} left out to stay under your spending caps` : 'Nothing was left out to fit your spending caps'));
}

function approval(s, now, ctx) {
  const again = now.left.filter((c) => ['failed', 'needs_reapproval'].includes(resultFor(s, c.storeId)?.status));
  let note = 'Approving accepts the picks above.';
  if (ctx.killed) note = 'Alfred is stopped. Resume to approve.';
  else if (now.blocked.length) note = `Pick an option for ${now.blocked.map((d) => words(d.topic)).join(' and ')} first.`;
  else if (again.length) note = `Not every order went through. This covers ${again.map((c) => storeName(c.storeId)).join(' and ')} again.`;
  const approve = button('approve', 'btn grad', () => ctx.approve(s), ctx.busy ? 'Working…' : `Approve all · ${money(sum(now.left))}`);
  approve.disabled = ctx.busy || ctx.killed || now.blocked.length > 0;
  const status = el('p', { className: 'sub' }, note);
  status.setAttribute('role', 'status');
  return div('cta', status, approve);
}

/** "All orders are placed": the order per store, the total and the time saved. */
function finished(s, now, ctx) {
  return [
    el('h1', { className: 'done' }, now.title),
    div('card total', div('between', span('sub', 'Total'), span('sub', plural(now.filled.length, 'store'))), div('figure num', money(sum(s.carts)))),
    div('stack', ...storeRows(s)),
    div('saved grain', icon('clock'), el('strong', {}, `That’s ${minutes(s.minutesSaved)}.`)),
    fold(ctx, 'decided', 'See what Alfred decided', ...decided(s)),
  ];
}

export function sessionView(ctx) {
  const s = ctx.data.week;
  const head = div('head', button('back', 'back', () => { location.hash = 'today'; }, icon('back')),
    div('', el('h2', {}, 'Your week'), s && div('sub', `Week of ${day(s.weekStart)} · ${plural(s.decisions.length, 'decision')}`)));
  head.firstChild.setAttribute('aria-label', 'Back to Today');
  if (!s) return [head, div('card', 'No session yet.')];
  const now = standing(s);
  if (now.finished) return [head, ...finished(s, now, ctx)];
  const tastes = s.decisions.filter((d) => d.kind === 'taste');
  const out = new Set(trims(s).map((a) => a.needId));
  const left = tastes.filter((d) => d.chosenId !== undefined && out.has(d.needId));
  const shown = tastes.filter((d) => !left.includes(d)).sort((a, b) => Number(a.rule !== 'gift_needs_you') - Number(b.rule !== 'gift_needs_you'));
  const rules = s.decisions.filter((d) => d.kind === 'rule').length;
  return [head,
    ...shown.map((d) => choice(s, d, ctx)),
    left.length > 0 && fold(ctx, 'left', `${left.length} left out to stay under your caps`, ...left.map((d) => choice(s, d, ctx))),
    fold(ctx, 'decided', `${rules} settled by rule · ${plural(s.adjustments.length, 'change')}`, ...decided(s)),
    budget(s, ctx.weekLeft),
    now.open ? approval(s, now, ctx) : el('p', { className: 'card' }, now.title)];
}
