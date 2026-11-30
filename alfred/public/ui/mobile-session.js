// The Sunday session in the chat style: a summary, what Alfred did, the picks, the carts and Approve all.
import { el } from './api.js';
import { day, money, plural, storeName, words } from './format.js';
import { raised, section, settle } from './kit.js';
import { button, chip, div, fold, icon, span, sum, thumb, tidy, topic } from './mobile-kit.js';
import { lineFor, resultFor, reviewNote, standing, trims } from './mobile-model.js';
import { bubble, eyebrow, storeCarts, totalCard, whatIDid } from './mobile-review-kit.js';
import { mandateCard } from './mandate.js';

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
      chosen && chip('pick', icon('spark'), d.status === 'answered' ? 'Your pick' : d.rule === 'remembered_pick' ? 'Your usual' : 'Best pick'),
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
    div('why', eyebrow(gift ? `A gift for ${need.reason.split(' on ')[0]}` : topic(d.topic)), el('p', { className: 'sub' }, tidy(gift ? need.reason : d.reason))),
    !d.options.length && div('card', 'I couldn’t find an option for this one.'),
    chosen ? [optionCard(s, d, chosen, ctx), rest.length > 0 && fold(ctx, d.id, plural(rest.length, 'other option'), ...rest)] : rest);
}

/** What a pick is about, in words: "the gift for Meera's birthday", "rolled oats". */
function about(s, d) {
  const need = s.needs.find((n) => n.id === d.needId);
  return need?.source === 'gift' ? `the gift for ${need.reason.split(' on ')[0]}` : words(d.topic);
}

function approval(s, now, ctx) {
  const again = now.left.filter((c) => ['failed', 'needs_reapproval'].includes(resultFor(s, c.storeId)?.status));
  let note = 'Approving accepts the picks above.';
  if (ctx.killed) note = 'Alfred is off. Turn him on to approve.';
  else if (now.blocked.length) note = `Choose ${now.blocked.map((d) => about(s, d)).join(' and ')} first.`;
  else if (again.length) note = `Not every order went through. This covers ${again.map((c) => storeName(c.storeId)).join(' and ')} again.`;
  const approve = raised('approve', 'green', () => ctx.approve(s), ctx.busy ? 'Working…' : `Approve all · ${money(sum(now.left))}`);
  approve.disabled = ctx.busy || ctx.killed || now.blocked.length > 0;
  const status = el('p', { className: 'sub' }, note);
  status.setAttribute('role', 'status');
  return div('cta', status, approve);
}

/** What Alfred says first, under the honest headline. */
function intro(s, now) {
  const items = now.filled.reduce((n, c) => n + c.lines.length, 0);
  if (now.open) return [`I’ve put your week together: ${plural(items, 'item')} from ${plural(now.filled.length, 'store')}.`, reviewNote(s, now)];
  if (s.status === 'draft') return ['It shows up here as soon as it’s ready.'];
  if (s.status === 'killed') return ['Nothing from this week will be ordered.'];
  return ['There’s nothing for you to approve right now.'];
}

/** "All orders are placed": the orders per store, the total and the time saved. */
function finished(s, now, ctx) {
  // Only stores that actually ordered count toward the total, so a failed store never inflates it.
  const placed = s.carts.filter((c) => c.lines.length && ['submitted', 'handed_off'].includes(resultFor(s, c.storeId)?.status));
  return [
    settle(bubble(now.title, `${plural(placed.length, 'order')} for ${money(sum(placed))}. That’s about ${Math.round(s.minutesSaved)}\u00a0min of shopping you didn’t have to do.`), 'session', 'done'),
    section('Your orders'), div('stack', ...storeCarts(s)),
    ...whatIDid(s, ctx),
  ];
}

export function sessionView(ctx) {
  const s = ctx.data.week;
  const filled = s ? s.carts.filter((c) => c.lines.length) : [];
  const head = div('head', button('back', 'back', () => { location.hash = 'today'; }, icon('back')),
    div('', el('h2', {}, 'Your week'), s && div('sub', `Week of ${day(s.weekStart)} · ${plural(filled.length, 'store')} · ${money(sum(filled))}`),
      s?.choices && div('sub', `You decide ${s.choices.yours} of ${s.choices.total}${s.choices.lastWeek === undefined ? '' : `, last week ${s.choices.lastWeek}`}`)));
  head.firstChild.setAttribute('aria-label', 'Back to Today');
  if (!s) return [head, bubble('Your week is on its way', 'I’m putting your Sunday session together. It shows up here when it’s ready.')];
  const now = standing(s);
  if (now.finished) return [head, ...finished(s, now, ctx)];
  // A remembered pick is shown with the picks, so one tap changes it (and the memory).
  const tastes = s.decisions.filter((d) => d.kind === 'taste' || d.rule === 'remembered_pick');
  const out = new Set(trims(s).map((a) => a.needId));
  const left = tastes.filter((d) => d.chosenId !== undefined && out.has(d.needId));
  const shown = tastes.filter((d) => !left.includes(d)).sort((a, b) => Number(a.rule !== 'gift_needs_you') - Number(b.rule !== 'gift_needs_you'));
  // Gifts stay up front once chosen; the picks Alfred made wait behind a disclosure.
  const yours = shown.filter((d) => d.chosenId === undefined || d.rule === 'gift_needs_you');
  const mine = shown.filter((d) => !yours.includes(d));
  return [head,
    settle(bubble(now.title, ...intro(s, now)), 'session', 'open'),
    ...whatIDid(s, ctx),
    yours.length > 0 && section(now.blocked.length ? 'Picks that need you' : 'Your picks'),
    ...yours.map((d) => choice(s, d, ctx)),
    mine.length > 0 && section('Picks I made for you'),
    mine.length > 0 && fold(ctx, 'mine', `Check ${plural(mine.length, 'pick')}`, ...mine.map((d) => choice(s, d, ctx))),
    left.length > 0 && fold(ctx, 'left', `${left.length} left out to stay under your caps`, ...left.map((d) => choice(s, d, ctx))),
    filled.length > 0 && section('Your carts'), div('stack', ...storeCarts(s)),
    totalCard(s, now, ctx.weekLeft),
    ...mandateCard(ctx),
    now.open && approval(s, now, ctx)];
}
