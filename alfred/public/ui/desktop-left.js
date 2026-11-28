// The left column: what Alfred noticed recently, then every job it ran.
import { el } from './api.js';
import { money, clock, words, plural } from './format.js';

const SHOWN_JOBS = 40;
const SHOWN_SIGNALS = 30;
const KEPT_SIGNALS = 100;
const MODEL_PROVIDERS = ['anthropic', 'openai', 'google', 'openrouter'];
const SCRIPT_SIGNALS = { 'fitness.sync': 'Workload spike', 'calendar.sync': 'Calendar changed', 'deals.watch': 'Deal hit', 'pantry.tick': 'Runs out soon' };
/** 29 Nov in local time, so it always matches the clock beside it. */
const localDay = (iso) => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
const OUTCOME_TONE = { done: 'ok', nothing_new: '', failed: 'warn', killed: 'bad' };

/** One trace step as a signal row { key, tag, title, detail, tone }; null when the step is not a signal. Repeats share a key. */
function signalOf(ev) {
  if (ev.type !== 'trace.step') return null;
  const d = ev.data ?? {};
  switch (d.title) {
    case 'deal_checked':
      return d.targetMet ? { key: `deal:${d.wishId}:${d.price}`, tag: 'Deal hit', title: words(d.wishId ?? 'wishlist item'), detail: `${money(d.price)} · your target ${money(d.targetPrice)}`, tone: 'ok' } : null;
    case 'fake_discount_guard':
      return { key: `fake:${d.productId}`, tag: 'Skipped', title: 'Fake discount', detail: d.reason ?? '', tone: 'warn' };
    case 'script':
      return d.signals > 0 ? { key: `script:${ev.id}`, tag: (Object.hasOwn(SCRIPT_SIGNALS, String(d.name)) ? SCRIPT_SIGNALS[d.name] : null) ?? words(d.name ?? 'signal'), title: plural(d.signals, 'new signal'), detail: words(d.name ?? ''), tone: 'pick' } : null;
    case 'signal_noted': case 'signal_handled':
      return { key: `handled:${d.signalId}`, tag: words(d.kind ?? 'signal'), title: `Alfred chose to ${words(d.action ?? 'note')}`, detail: words(d.rule ?? ''), tone: '' };
    case 'midweek_ready':
      return { key: `midweek:${d.sessionId}`, tag: 'Top-up', title: `Mid-week cart staged · ${money(d.total ?? 0)}`, detail: words(d.storeId ?? ''), tone: 'warn' };
    default: return null;
  }
}

// Kept beyond the recent-events window so a signal stays listed, but only the newest KEPT_SIGNALS.
const rows = new Map();

function signals(events) {
  for (const ev of events) {
    const s = signalOf(ev);
    if (s && rows.get(s.key)?.ts !== ev.ts) { rows.delete(s.key); rows.set(s.key, { ...s, ts: ev.ts }); }
  }
  for (const key of [...rows.keys()].slice(0, Math.max(0, rows.size - KEPT_SIGNALS))) rows.delete(key);
  const list = [...rows.values()].reverse().slice(0, SHOWN_SIGNALS);
  return el('article', { className: 'card' },
    el('div', { className: 'card-head' }, el('h3', {}, 'Recent signals'), el('span', { className: 'chip' }, String(list.length))),
    list.length ? el('ul', { className: 'signals' }, list.map((s) => el('li', {},
      el('div', { className: 'row' }, el('span', { className: `chip ${s.tone}` }, s.tag), el('span', { className: 'muted small num' }, clock(s.ts))),
      el('strong', {}, s.title),
      s.detail ? el('span', { className: 'muted small' }, s.detail) : null)))
      : el('p', { className: 'muted' }, 'Nothing new yet. Alfred checks the calendar, fitness and deals on every sync.'));
}

function jobRow(job, time, state, tone, usedModel) {
  return el('li', {},
    el('span', { className: `dot ${tone}` }),
    el('span', { className: 'job' }, el('strong', {}, job), el('span', { className: 'muted small num' }, time)),
    el('span', { className: 'job-end' },
      el('span', { className: `chip ${usedModel ? 'pick' : ''}` }, usedModel ? 'model' : 'rules'),
      el('span', { className: `small ${tone}` }, state)));
}

function jobs(status, timeline) {
  const live = (status?.runs ?? []).filter((r) => r.state === 'running')
    .map((r) => jobRow(r.kind, `now · ${clock(r.started_at)}`, 'running', 'pick', MODEL_PROVIDERS.includes(r.provider)));
  const done = [...(timeline?.runs ?? [])].reverse().slice(0, SHOWN_JOBS)
    .map((r) => jobRow(r.job, `${localDay(r.startedAt)} · ${clock(r.startedAt)} · ${r.ms} ms`, words(r.outcome), OUTCOME_TONE[r.outcome] ?? '', r.usedModel));
  return el('article', { className: 'card' },
    el('div', { className: 'card-head' }, el('h3', {}, 'Job timeline'), el('span', { className: 'muted small' }, 'newest first')),
    el('ul', { className: 'jobs' }, live, done));
}

/** Renders the left column from the bus events, `/api/status` and `/api/timeline`. */
export function renderLeft(root, { events, status, timeline }) {
  root.replaceChildren(signals(events), jobs(status, timeline));
}
