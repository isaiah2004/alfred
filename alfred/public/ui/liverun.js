// The live run, for the monitoring card: the current step, the tool calls, the decisions and the cost so far.
// Pure, no DOM. `runs` are /api/status runs, whose cost_usd the gateway adds to as each AI, Treg or Keenable call is paid.
import { activitySteps, workingOn } from './activity-words.js';
import { STORES } from './format.js';
import { callCost, callName, isPaid, paidOutcome, paidSentence } from './paidcalls.js';

const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
/** A run's stored state as a chip: [text, tone]. */
const STATES = { running: ['live', 'info'], paused: ['paused', 'warn'], completed: ['finished', 'ok'], awaiting_approval: ['waiting for you', 'warn'],
  needs_input: ['waiting for you', 'warn'], blocked_by_policy: ['blocked', 'bad'], failed_safe: ['failed safely', 'bad'], killed: ['stopped', 'bad'] };

/**
 * The run to watch: one still running, else the newest one in the trace. Null before any run.
 * Counts are complete only when the run's start is still in view; otherwise `partial` says they are what is in view.
 * `costUsd` is the run's own cost so far: the stored total, or the paid calls in its trace while the stored one lags.
 */
export function liveRun(events, runs = [], pinned = []) {
  const recent = (events ?? []).filter((e) => e?.runId);
  const all = [...new Map([...pinned, ...recent].filter((e) => e?.runId).map((e) => [e.id, e])).values()].sort((a, b) => a.id - b.id);
  const running = new Set(runs.filter((r) => r?.state === 'running').map((r) => r.id));
  const runId = all.findLast((e) => running.has(e.runId))?.runId ?? all.at(-1)?.runId;
  if (!runId) return null;
  const mine = all.filter((e) => e.runId === runId);
  const results = mine.filter((e) => e.type === 'trace.tool_result');
  const decided = mine.filter((e) => e.type === 'trace.step' && /^(decision|deal_vs_market)$/.test(e.data?.title));
  const row = runs.find((r) => r?.id === runId);
  const paidUsd = results.filter((e) => isPaid(e.data?.tool)).reduce((t, e) => t + callCost(e.data), 0);
  const costUsd = Math.max(n(row?.cost_usd), paidUsd);
  const last = results.at(-1)?.data;
  // The newest paid call anywhere in view, with the product it priced, and whether it was this run's.
  const paid = all.findLast((e) => e.type === 'trace.tool_result' && isPaid(e.data?.tool));
  const call = paid && all.findLast((e) => e.id < paid.id && e.runId === paid.runId && e.type === 'trace.tool_call' && e.data?.tool === paid.data.tool);
  const job = mine.find((e) => e.type === 'run_started')?.data?.job ?? row?.kind;
  const isRunning = running.has(runId);
  const [state, tone] = STATES[row?.state] ?? (isRunning ? STATES.running : STATES.completed);
  return {
    runId, job, running: isRunning, state, tone,
    // Every run writes run_start to its trace; a checkout started from the session publishes no run_started.
    partial: !recent.some((e) => e.runId === runId && /^(run_started|trace\.run_start)$/.test(e.type)),
    step: activitySteps(mine).at(-1)?.text ?? (isRunning ? `${workingOn(job)}…` : 'Finished.'),
    toolCalls: mine.filter((e) => e.type === 'trace.tool_call').length,
    lastCall: typeof last?.tool === 'string' ? `${callName(last.tool, STORES)}${isPaid(last.tool) ? `: ${paidOutcome(last)}` : last.ok ? '' : ': failed'}` : null,
    rule: decided.filter((e) => e.data.kind !== 'taste').length, forYou: decided.filter((e) => e.data.kind === 'taste').length,
    costUsd, paidUsd,
    // Recent runs as stored, with this run's live figure in place of its stored one.
    totalUsd: runs.reduce((t, r) => t + (r?.id === runId ? 0 : n(r?.cost_usd)), 0) + costUsd,
    paid: paid ? { ...paidSentence(paid.data, call?.data), here: paid.runId === runId, ts: paid.ts } : null,
  };
}
