// The right rail: model cost so far, per run against the budget, then the live trace stream.
import { el } from './api.js';
import { usd, clock, words, plural } from './format.js';

const SHOWN_RUNS = 6;
const MAX_LINES = 200;
let cost, list;

/** Builds the two rail slots once; the trace list keeps its own lines between refreshes. */
export function renderTrace(rail) {
  cost = el('div', { className: 'card cost' });
  list = el('ol', { className: 'trace' });
  rail.replaceChildren(cost, el('div', { className: 'card stream' },
    el('div', { className: 'stream-head' }, el('h3', {}, 'Live trace'), el('span', { className: 'chip ok' }, '● live')), list));
}

export function renderCost(status) {
  if (!status) return;
  const runs = status.runs;
  const budget = status.costBudgetUsd;
  const total = runs.reduce((sum, r) => sum + (r.cost_usd ?? 0), 0);
  const rows = runs.slice(0, SHOWN_RUNS).map((r) => {
    const share = budget ? Math.min(1, (r.cost_usd ?? 0) / budget) : 0;
    return el('li', {},
      el('span', { className: 'run-name' }, r.kind),
      el('span', { className: 'muted num' }, clock(r.started_at)),
      el('span', { className: 'bar' }, el('i', { style: `width:${(share * 100).toFixed(1)}%` })),
      el('span', { className: 'num' }, usd(r.cost_usd ?? 0)));
  });
  cost.replaceChildren(
    el('p', { className: 'eyebrow muted' }, 'Cost so far'),
    el('p', { className: 'big num' }, usd(total)),
    el('p', { className: 'muted' }, `Model spend over the last ${plural(runs.length, 'run')}.`,
      budget === null || budget === undefined ? '' : ` Each run may spend up to ${usd(budget)}.`),
    el('ul', { className: 'runs' }, rows),
    runs.length > SHOWN_RUNS ? el('p', { className: 'muted small' }, `Showing the newest ${SHOWN_RUNS} of ${runs.length}.`) : null,
  );
}

/** One trace event as [label, detail, tone]; null for events the stream does not show. */
function describe(ev) {
  const d = ev.data ?? {};
  switch (ev.type) {
    case 'run_started': case 'run_finished': return null;
    case 'trace.run_start': return [`${d.job} started`, words(d.trigger ?? ''), 'run'];
    case 'trace.run_end': return [`run ${words(d.state ?? 'ended')}`, d.reason ?? '', d.state === 'completed' ? 'run' : 'bad'];
    case 'trace.tool_call': return [d.tool, d.why ?? '', ''];
    case 'trace.policy': return [`${d.verdict} · ${words(d.rule ?? '')}`, d.reason ?? '', d.verdict === 'allow' ? 'ok' : 'bad'];
    case 'trace.tool_result': return [`${d.tool} ${d.ok ? 'ok' : 'failed'}`, d.ok ? '' : words(d.error?.code ?? ''), d.ok ? '' : 'warn'];
    case 'trace.step': return [words(d.title ?? 'step'), d.reason ?? d.name ?? d.kind ?? '', ''];
    default: return [words(ev.type.replace(/^trace\./, '')), d.reason ?? d.source ?? '', /kill|tripwire|refused/.test(ev.type) ? 'bad' : ''];
  }
}

/** Adds one event to the top of the stream, newest first. Untrusted text stays text. */
export function pushTrace(ev) {
  const line = describe(ev);
  if (!line || !list) return;
  const [label, detail, tone] = line;
  list.prepend(el('li', { className: tone },
    el('span', { className: 'muted num' }, clock(ev.ts)),
    el('span', { className: 'label' }, String(label)),
    detail ? el('span', { className: 'muted detail' }, String(detail)) : null));
  while (list.children.length > MAX_LINES) list.lastChild.remove();
}
