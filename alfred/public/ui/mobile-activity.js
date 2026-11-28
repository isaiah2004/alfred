// Activity is the live trace as steps, newest first. Rules is everything code settled this week.
import { el } from './api.js';
import { clock, words } from './format.js';
import { decided, div, steps, tidy, topic } from './mobile-kit.js';

const SHOWN = 80;
const ALARMS = new Set(['kill_requested', 'kill_failed', 'run_killed', 'run_start_failed', 'scheduler_error', 'tripwire', 'request_refused']);

/** One event as `{ title, note, state }`, or null for bookkeeping nobody needs to read. */
function describe({ type, data = {} }) {
  data ??= {};
  const say = (value) => tidy(String(value ?? ''));
  if (type === 'trace.tool_call') return { state: 'done', title: say(data.why || data.tool), note: data.tool };
  if (type === 'trace.tool_result') return data.ok === false ? { state: 'bad', title: `${data.tool} failed`, note: say(data.error?.message) } : null;
  if (type === 'trace.policy') return data.verdict === 'allow' ? null : { state: 'bad', title: `Blocked ${data.tool}`, note: say(data.reason) };
  if (type === 'trace.step') {
    if (data.title === 'script' || data.title === 'budget') return null;
    return { state: /failed|refused|stopped/.test(data.title) ? 'bad' : 'done', title: topic(say(data.title)), note: say(data.reason ?? data.status) };
  }
  if (type.startsWith('trace.')) return null;
  if (type === 'run_started') return { state: 'done', title: `Started ${data.job}` };
  if (type === 'run_finished') return { state: data.outcome === 'failed' ? 'bad' : 'done', title: `Finished ${data.job}`, note: words(data.outcome ?? '') };
  return { state: ALARMS.has(type) ? 'bad' : 'done', title: topic(type), note: say(data.reason ?? data.error ?? data.rule) };
}

export function activityView(ctx) {
  const newest = [...ctx.events.values()].sort((a, b) => b.id - a.id);
  const rows = newest.flatMap((e) => {
    const row = describe(e);
    if (!row) return [];
    // The start of a run that is still running is the step in progress.
    if (e.type === 'run_started' && ctx.data.running.includes(e.runId)) row.state = 'wait';
    return [{ ...row, note: [clock(e.ts), row.note].filter(Boolean).join(' · ') }];
  }).slice(0, SHOWN);
  const title = ctx.killed ? 'Alfred is stopped' : ctx.data.running.length ? 'Alfred is working' : 'Alfred is idle';
  return [el('header', {}, div('sub', 'The live trace, newest first'), el('h1', {}, 'Activity')),
    rows.length ? steps(title, rows) : div('card', 'Nothing has happened yet.')];
}

export function rulesView(ctx) {
  const s = ctx.data.week;
  const cards = s ? decided(s).filter(Boolean) : [];
  return [el('header', {}, div('sub', 'What I settled without asking you'), el('h1', {}, 'Rules')),
    ...(cards.length ? cards : [div('card', 'No rules have been applied yet.')])];
}
