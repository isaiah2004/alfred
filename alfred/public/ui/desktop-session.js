// The centre column: mid-week top-ups above the Sunday session, which stays visible once its orders are placed.
import { api, el } from './api.js';
import { money, storeName, minutes, plural, day, words } from './format.js';

const OPEN = ['draft', 'ready'];
const RESULT_TONE = { submitted: 'ok', handed_off: 'ok', pending: 'warn', needs_reapproval: 'warn', failed: 'bad' };
let busy = false;
let note = '';

const total = (s) => s.carts.reduce((sum, c) => sum + c.total, 0);
const chosen = (d) => d.options.find((o) => o.id === d.chosenId);

/** Runs one pick or approval, shows the server's error as text, then asks the page to refresh. */
async function act(call, refresh) {
  busy = true; note = '';
  const res = await call().catch(() => ({ ok: false, body: { error: 'Alfred could not be reached.' } }));
  if (!res.ok) note = String(res.body?.error ?? `request failed (${res.status})`);
  busy = false;
  await refresh();
}

function midweekCard(s, refresh) {
  const open = OPEN.includes(s.status);
  const lines = s.carts.flatMap((c) => c.lines.map((l) => `${l.name} × ${l.qty}`));
  return el('article', { className: 'card topup' },
    el('div', { className: 'topup-head' },
      el('h3', {}, `Mid-week top-up · ${money(total(s))}`),
      el('span', { className: `chip ${open ? 'warn' : s.status === 'submitted' ? 'ok' : ''}` }, open ? 'Needs you' : words(s.status))),
    el('p', { className: 'muted' }, s.carts.map((c) => storeName(c.storeId)).join(' · '), ' — ', lines.join(', ')),
    open ? el('button', { className: 'btn btn-primary', disabled: busy, onclick: () => act(() => api.approve(s.id, s.comboHash), refresh) }, `Approve · ${money(total(s))}`) : null);
}

function hero(eyebrow, headline, text, tiles, action) {
  return el('section', { className: 'hero' },
    el('p', { className: 'eyebrow' }, eyebrow),
    el('h1', {}, headline),
    el('p', { className: 'hero-text' }, text),
    el('div', { className: 'tiles' }, tiles.map(([label, value]) => el('div', { className: 'tile' }, el('span', {}, label), el('strong', { className: 'num' }, value)))),
    action);
}

function optionCard(s, d, o, refresh) {
  const picked = o.id === d.chosenId;
  const store = storeName(o.storeId ?? '');
  return el('button', { className: `option${picked ? ' picked' : ''}`, disabled: busy || picked, onclick: () => act(() => api.pick(s.id, d.id, o.id), refresh) },
    el('span', { className: 'thumb' }, store.slice(0, 1)),
    picked ? el('span', { className: 'chip pick' }, d.status === 'answered' ? '✓ Your pick' : '✦ Best pick') : null,
    el('span', { className: 'option-body' },
      el('strong', {}, o.label),
      el('span', { className: 'muted small' }, `${store}${o.qty ? ` · ${plural(o.qty, 'pack')}` : ''}`)),
    el('span', { className: 'num price' }, o.price === undefined ? '' : money(o.price)));
}

function tasteCard(s, d, refresh) {
  return el('article', { className: 'card taste' },
    el('div', { className: 'taste-head' }, el('h3', {}, words(d.topic)), el('span', { className: `chip ${d.status === 'pending' ? 'warn' : 'ok'}` }, d.status === 'pending' ? 'Your call' : 'Picked')),
    el('p', { className: 'muted' }, d.reason),
    el('div', { className: 'options' }, d.options.map((o) => optionCard(s, d, o, refresh))));
}

function ruleList(decisions) {
  return el('ul', { className: 'steps' }, decisions.map((d) => el('li', {},
    el('span', { className: 'check' }, '✓'),
    el('span', {}, el('strong', {}, chosen(d)?.label ?? words(d.topic)), el('span', { className: 'muted small' }, d.reason)),
    d.rule ? el('span', { className: 'chip' }, words(d.rule)) : null)));
}

function storeTotals(s) {
  return el('article', { className: 'card totals' },
    el('h3', {}, 'Totals per store'),
    s.carts.map((c) => el('div', { className: 'row' }, el('span', {}, storeName(c.storeId), el('span', { className: 'muted small' }, ` · ${plural(c.lines.length, 'item')}`)), el('strong', { className: 'num' }, money(c.total)))),
    el('div', { className: 'row grand' }, el('span', {}, 'Total'), el('strong', { className: 'num' }, money(total(s)))));
}

function review(s, refresh) {
  const taste = s.decisions.filter((d) => d.kind === 'taste');
  const rules = s.decisions.filter((d) => d.kind === 'rule');
  const waiting = taste.filter((d) => d.status === 'pending').length;
  const approve = (kind) => el('button', { className: `btn ${kind}`, disabled: busy, onclick: () => act(() => api.approve(s.id, s.comboHash), refresh) }, `Approve all · ${money(total(s))}`);
  return [
    hero('Alfred noticed · Sunday session', waiting ? `${plural(waiting, 'choice')} need you` : 'Your week is ready to approve',
      `I settled ${plural(rules.length, 'decision')} by rule and built ${plural(s.carts.length, 'cart')}. Pick what you like, then approve once.`,
      [['Total', money(total(s))], ['Stores', String(s.carts.length)], ['Time saved', `${Math.round(s.minutesSaved)} min`]], approve('btn-light')),
    note ? el('p', { className: 'card error' }, note) : null,
    taste.length ? el('h2', { className: 'col-title' }, 'Your calls') : null,
    taste.map((d) => tasteCard(s, d, refresh)),
    el('details', { className: 'card rules' }, el('summary', {}, el('h3', {}, `Alfred decided ${plural(rules.length, 'thing')} by rule`)), ruleList(rules)),
    storeTotals(s),
    approve('btn-primary'),
  ];
}

const FINISHED = { submitted: 'All orders are placed', partial: 'Some orders are placed', approved: 'Placing your orders…', failed: 'The orders did not go through', killed: 'Stopped before ordering' };

function finished(s) {
  return [
    hero(`Sunday session · week of ${day(s.weekStart)}`, FINISHED[s.status] ?? words(s.status),
      `${minutes(s.minutesSaved)} this week.`,
      [['Total', money(total(s))], ['Stores', String(s.carts.length)], ['Decisions', String(s.decisions.length)]], null),
    el('article', { className: 'card totals' },
      el('h3', {}, 'Orders'),
      s.carts.map((c) => {
        const r = s.results.find((x) => x.storeId === c.storeId);
        return el('div', { className: 'row' },
          el('span', {}, storeName(c.storeId), r?.orderId ? el('span', { className: 'muted small' }, ` · ${r.orderId}`) : null),
          el('span', { className: 'row-end' }, el('span', { className: `chip ${RESULT_TONE[r?.status] ?? ''}` }, words(r?.status ?? 'pending')), el('strong', { className: 'num' }, money(c.total))));
      }),
      el('div', { className: 'row grand' }, el('span', {}, 'Total'), el('strong', { className: 'num' }, money(total(s))))),
    el('details', { className: 'card rules' }, el('summary', {}, el('h3', {}, 'See what Alfred decided')), ruleList(s.decisions)),
  ];
}

/** Renders the centre column from `/api/session`. A top-up never takes the Sunday session's place. */
export function renderCentre(root, sessions, refresh) {
  if (!sessions) return;
  const keepOpen = root.querySelector('details.rules')?.open ?? false;
  const week = sessions.week;
  root.replaceChildren(
    ...(sessions.recentMidweek ?? []).map((s) => midweekCard(s, refresh)),
    ...(week ? (OPEN.includes(week.status) ? review(week, refresh) : finished(week)) : [el('p', { className: 'card muted' }, 'No Sunday session yet. Alfred builds one on Sunday morning.')]).flat().filter(Boolean),
  );
  const details = root.querySelector('details.rules');
  if (details) details.open = keepOpen;
}
