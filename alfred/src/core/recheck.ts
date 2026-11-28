// Replays a trace's policy decisions through today's rules, using only what the trace recorded.
import { PolicyEngine, type PolicyContext } from './policy.ts';
import type { ToolKind, ToolRegistry } from './tools.ts';
import type { TraceRecord } from './trace.ts';
import { canonicalJson } from './util.ts';

/** `today` is today's decision, set when it differs. */
export interface Recheck { status: 'same' | 'differs' | 'not_rechecked'; today?: string }

/** Rules that depend only on this call, the calls before it, the run's budget and the tool table. */
const FROM_TRACE = ['registered_tools_only', 'schema', 'tool_loop', 'tool_budget'];
/** Decided from live run state, before the engine reads or counts the call. */
const RUN_STATE = ['kill_switch', 'run_paused', 'run_not_active'];
const SPENDS: ToolKind[] = ['write', 'irreversible'];
/** The tool kinds each later rule can be reached by. */
const KINDS: Record<string, ToolKind[]> = {
  read_ok: ['read'], write_ok: ['write'], lease: SPENDS, unpriced_item: SPENDS, spend_cap_order: SPENDS,
  spend_cap_week: ['irreversible'], approval_token: ['irreversible'], approved: ['irreversible'],
};

/** Every live fact set so that it passes: only the rules in FROM_TRACE can then deny. */
const PASSING: PolicyContext = {
  runId: 'replay', runState: () => 'running', killAll: () => false, leaseValid: () => true, costUsd: () => 0,
  costBudgetUsd: Infinity, capPerOrder: Infinity, capPerWeek: Infinity, weekSpend: () => 0, quarantined: () => false,
  verifyApproval: () => ({ ok: false, reason: 'not re-checked' }), live: false,
};

interface Call { tool: string; args: unknown; policy?: TraceRecord; unsure?: boolean }

/**
 * One result per `policy` record, keyed by its seq. It never guesses: a decision that rests on facts
 * the trace does not hold is `not_rechecked`. Tool hints are removed, so no store is ever called.
 */
export async function recheckPolicy(records: TraceRecord[], tools: ToolRegistry): Promise<Map<number, Recheck>> {
  const calls: Call[] = [];
  const waiting = new Map<string, Call[]>();
  const results = new Map<number, Recheck>();
  let toolBudget: number | undefined;
  for (const r of records) {
    const tool = typeof r.data.tool === 'string' ? r.data.tool : '';
    const open = waiting.get(tool) ?? [];
    waiting.set(tool, open);
    if (r.type === 'step' && r.data.title === 'budget' && typeof r.data.toolCalls === 'number') toolBudget = r.data.toolCalls;
    if (r.type === 'tool_call') {
      const call = { tool, args: r.data.args };
      calls.push(call);
      open.push(call);
    }
    if (r.type !== 'policy') continue;
    results.set(r.seq, { status: 'not_rechecked' });
    // Concurrent calls of one tool with different arguments: which one was decided is unknown.
    if (new Set(open.map((c) => canonicalJson(c.args))).size > 1) for (const c of open) c.unsure = true;
    const call = open.shift();
    if (call) call.policy = r;
  }

  // In call order, because that is the order in which the engine counts calls.
  const engine = new PolicyEngine();
  for (const { tool, args, policy, unsure } of calls) {
    const rule = typeof policy?.data.rule === 'string' ? policy.data.rule : '';
    if (!policy || RUN_STATE.includes(rule)) continue;
    const spec = tools.get(tool);
    const now = await engine.evaluate(spec && { ...spec, hints: undefined }, tool, args, { ...PASSING, toolBudget });
    if (unsure) continue;
    const decidedNow = FROM_TRACE.includes(now.rule);
    const differs = decidedNow
      ? now.rule !== rule || now.verdict !== policy.data.verdict
      : FROM_TRACE.includes(rule) || (spec !== undefined && Object.hasOwn(KINDS, rule) && !KINDS[rule].includes(spec.kind));
    if (differs) results.set(policy.seq, { status: 'differs', today: `${now.verdict} (${now.rule})` });
    else if (decidedNow) results.set(policy.seq, { status: 'same' });
  }
  return results;
}
