// What Alfred did: the trace as a checklist in plain words, newest last. Rules is everything code settled this week.
import { api, el } from './api.js';
import { activitySteps, openPicks } from './activity-words.js';
import { clock, usd } from './format.js';
import { liveRun } from './liverun.js';
import { div, icon, span } from './kit.js';
import { decided } from './mobile-kit.js';

const SHOWN = 6;
const EARLIER = 'activity earlier';
// Older run summaries: fetched at start, then once a minute, backing off to 16 minutes while it fails.
let runs = [];
let runsAt = 0;
let gap = 60_000;
let runsSettled = false;
function loadRuns() {
  if (Date.now() - runsAt < gap) return;
  runsAt = Date.now();
  api.timeline().then((t) => { runs = Array.isArray(t?.runs) ? t.runs : []; gap = 60_000; }).catch(() => { gap = Math.min(gap * 2, 960_000); })
    .finally(() => { runsSettled = true; });
}
loadRuns();

// Each row's state and place at the last draw, by its text. Only a row that is new, said again (it moved past
// rows that were after it) or that just finished moves; the first draw and every plain redraw stay still.
const seen = new Map();
let primed = false;
function moves(rows) {
  const first = !primed;
  // Older run rows arrive with the first timeline answer; until then every draw is a first draw, so history never slides in.
  if (runsSettled) primed = true;
  const was = new Map(seen);
  seen.clear();
  let n = 0;
  let furthest = -1;
  return rows.map((r, at) => {
    seen.set(r.text, { state: r.state, at });
    const before = was.get(r.text);
    const again = before !== undefined && before.at < furthest;
    furthest = Math.max(furthest, before?.at ?? -1);
    const kind = first ? '' : !before || again ? 'new' : before.state !== r.state && r.state === 'done' ? 'ticked' : '';
    return kind && { kind, i: Math.min(n++, 5) };
  });
}

const box = (state) => span(`box ${state === 'done' ? 'grain' : state}`, state === 'done' && icon('check'), state === 'bad' && icon('x'));

/** The checklist card: the newest rows, with the older ones behind "+N earlier". The toggle needs no redraw. */
function checklist(ctx, title, rows) {
  const hidden = Math.max(0, rows.length - SHOWN);
  const card = div(`card did${ctx.open.has(EARLIER) ? ' all' : ''}`);
  const label = () => (card.classList.contains('all') ? 'Show less' : `+${hidden} earlier`);
  const more = el('button', { type: 'button', className: 'earlier', onclick: () => {
    ctx.open[card.classList.toggle('all') ? 'add' : 'delete'](EARLIER);
    Object.assign(more, { textContent: label() }).setAttribute('aria-expanded', String(card.classList.contains('all')));
  } }, label());
  more.dataset.key = EARLIER;
  more.setAttribute('aria-expanded', String(ctx.open.has(EARLIER)));
  const move = moves(rows);
  card.append(div('', span('eyebrow', title), hidden > 0 && more),
    el('ul', {}, ...rows.map((r, i) => {
      const li = el('li', { className: [i < hidden && 'old', move[i]?.kind].filter(Boolean).join(' ') }, box(r.state), span('', r.text));
      if (move[i]) li.style.setProperty('--i', String(move[i].i)); // a burst of rows comes in one after another
      return li;
    })));
  return card;
}

const fact = (label, ...value) => div('live-line', span('sub', label), span('', ...value));

/** The run being watched: its current step, tool calls, decisions and cost so far, redrawn with every event. */
function monitor(ctx) {
  const run = liveRun([...ctx.events.values()], ctx.data.runs ?? [], [...(ctx.pinned?.values() ?? [])]);
  if (!run) return null;
  // A long run's start may have left the page's window: its counts are then only what is in view.
  const seen = run.partial ? ' (in view)' : '';
  return div('card live',
    div('', span('eyebrow', run.running ? 'Running now' : 'Latest run'), span(`chip ${run.tone}`, run.state)),
    fact('Step', run.step),
    fact('Tool calls', `${run.toolCalls}${seen}`, run.lastCall && ` · last: ${run.lastCall}`),
    fact('Decisions', `${run.rule} settled by rule, ${run.forYou} for you${seen}`),
    fact('Cost so far', el('b', { className: 'num' }, usd(run.costUsd)), ` this run${run.paidUsd > 0 ? ` (Treg and Keenable ${usd(run.paidUsd)})` : ''} · ${usd(run.totalUsd)} across recent runs`),
    run.paid && fact(run.paid.here ? 'Paid data' : `Last paid call, ${clock(run.paid.ts)}`, run.paid.text));
}

export function activityView(ctx) {
  loadRuns();
  const working = ctx.data.running.length > 0;
  const rows = activitySteps([...ctx.events.values()], { runs, asks: openPicks(ctx.data.week), running: ctx.data.running, pinned: [...(ctx.pinned?.values() ?? [])] });
  const title = working ? 'Alfred is working' : `What I did · ${rows.length} ${rows.length === 1 ? 'step' : 'steps'}`;
  const line = ctx.killed ? 'I’m off right now, so I’m not doing anything until you turn me back on.' : 'Everything I did for you, in plain words. The newest is at the bottom.';
  return [el('header', { className: 'page' }, span('sub', 'Your week so far'), el('h1', {}, 'What Alfred did'), el('p', { className: 'lede' }, line)),
    monitor(ctx),
    rows.length ? checklist(ctx, title, rows) : div('card empty', 'Nothing yet. I’ll list each thing I do here.'),
    el('p', { className: 'nerds' }, el('a', { href: '/classic' }, 'Details for nerds'))].filter(Boolean);
}

export function rulesView(ctx) {
  const s = ctx.data.week;
  const cards = s ? decided(s).filter(Boolean) : [];
  return [el('header', {}, div('sub', 'What I settled without asking you'), el('h1', {}, 'Rules')),
    ...(cards.length ? cards : [div('card', 'No rules have been applied yet.')])];
}
