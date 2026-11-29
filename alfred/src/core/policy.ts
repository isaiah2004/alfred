import { canonicalJson } from './util.ts';
import type { RunState } from './db.ts';
import type { ToolSpec, PolicyHints } from './tools.ts';

export type Verdict = 'allow' | 'deny' | 'needs_approval';
export type Tripwire = 'tool_loop' | 'spending_anomaly' | 'injection' | 'cost_budget';

export interface Decision {
  verdict: Verdict;
  rule: string;
  reason: string;
  tripwire?: Tripwire;
}

/** The weekly cap counts orders placed in this rolling wall-clock window. */
export const SPEND_WINDOW_MS = 7 * 86_400_000;

/** Live facts the policy engine reads. Supplied by the runtime, never by the model. */
export interface PolicyContext {
  runId: string;
  runState: () => RunState | undefined;
  killAll: () => boolean;
  leaseValid: () => boolean;
  costUsd: () => number;
  costBudgetUsd: number;
  capPerOrder: number;
  capPerWeek: number;
  weekSpend: () => number;
  quarantined: (productId: string) => boolean;
  /** Verifies a single-use approval token against the exact cart. */
  verifyApproval: (token: string | undefined, hints: PolicyHints) => { ok: boolean; reason: string };
  live: boolean;
  /** The run's tool-call budget, if it has one. */
  toolBudget?: number;
  /** Only the order follow-up sets it: its polled reads may repeat up to their own `maxRepeats`. */
  polling?: boolean;
}

export interface PolicyLimits {
  maxCallsPerRun: number;
  maxIdenticalCalls: number;
}

const DEFAULT_LIMITS: PolicyLimits = { maxCallsPerRun: 120, maxIdenticalCalls: 3 };

const allow = (rule: string, reason: string): Decision => ({ verdict: 'allow', rule, reason });
const deny = (rule: string, reason: string, tripwire?: Tripwire): Decision => ({ verdict: 'deny', rule, reason, tripwire });

/**
 * The policy engine. Every tool call passes through `evaluate` before it can
 * execute. Rules run in order; the first non-null decision wins. This is code,
 * not a prompt: the model cannot talk its way past it.
 */
export class PolicyEngine {
  private calls = new Map<string, { total: number; byKey: Map<string, number> }>();
  private limits: PolicyLimits;
  constructor(limits: Partial<PolicyLimits> = {}) {
    this.limits = { ...DEFAULT_LIMITS, ...limits };
  }

  async evaluate(tool: ToolSpec | undefined, name: string, rawArgs: unknown, ctx: PolicyContext, approvalToken?: string, signal?: AbortSignal): Promise<Decision & { args?: unknown; hints?: PolicyHints }> {
    if (!tool) return deny('registered_tools_only', `tool "${name}" is not registered`);

    const state = ctx.runState();
    if (ctx.killAll()) return deny('kill_switch', 'kill-all is engaged');
    if (state === 'killed') return deny('kill_switch', 'run was killed');
    if (state === 'paused') return deny('run_paused', 'run is paused');
    if (state && state !== 'running') return deny('run_not_active', `run is ${state}`);

    const parsed = tool.args.safeParse(rawArgs);
    if (!parsed.success) return deny('schema', `invalid arguments: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
    const args = parsed.data;

    // Loop detection: same call repeated, or too many calls in one run.
    const key = `${name}:${canonicalJson(args)}`;
    const rec = this.calls.get(ctx.runId) ?? { total: 0, byKey: new Map() };
    this.calls.set(ctx.runId, rec);
    rec.total++;
    const repeats = (rec.byKey.get(key) ?? 0) + 1;
    rec.byKey.set(key, repeats);
    // A write may repeat a few times and a read three times as often. Only in the follow-up may a polled read repeat up to its own limit.
    const maxRepeats = tool.kind !== 'read' ? this.limits.maxIdenticalCalls : (ctx.polling && tool.maxRepeats) || this.limits.maxIdenticalCalls * 3;
    if (repeats > maxRepeats) return deny('tool_loop', `identical ${name} call repeated ${repeats} times`, 'tool_loop');
    if (ctx.toolBudget !== undefined && rec.total > ctx.toolBudget) return deny('tool_budget', `run used its budget of ${ctx.toolBudget} tool calls`);
    if (rec.total > this.limits.maxCallsPerRun) return deny('tool_loop', `run exceeded ${this.limits.maxCallsPerRun} tool calls`, 'tool_loop');

    if (ctx.costUsd() >= ctx.costBudgetUsd) return deny('cost_budget', `model spend $${ctx.costUsd().toFixed(4)} reached budget $${ctx.costBudgetUsd}`, 'cost_budget');

    const hints: PolicyHints = tool.hints ? await tool.hints(args, signal) : {};

    for (const pid of hints.productIds ?? []) {
      if (ctx.quarantined(pid)) return deny('injection_quarantine', `product ${pid} is quarantined (suspected prompt injection in its listing)`);
    }

    if (hints.live && !ctx.live) return deny('mock_only', 'real stores need --live');

    if (tool.kind === 'read') return { ...allow('read_ok', 'read-only tool'), args, hints };

    // Writes and irreversible actions need a live supervisor lease (dead man's switch).
    if (!ctx.leaseValid()) return deny('lease', 'no valid supervisor lease: writes are disabled');

    // Caps cannot be checked on an unknown price, so the write fails closed.
    if (hints.unpriced) return deny('unpriced_item', `no price read from the store for something in this cart${hints.unpricedReason ? `: ${hints.unpricedReason}` : ''}`);

    if (hints.projectedCartTotal !== undefined) {
      if (hints.projectedCartTotal > ctx.capPerOrder * 2) {
        return deny('spend_cap_order', `cart would reach ₹${hints.projectedCartTotal}, over 2× the per-order cap`, 'spending_anomaly');
      }
      if (hints.projectedCartTotal > ctx.capPerOrder) {
        return deny('spend_cap_order', `cart would reach ₹${hints.projectedCartTotal}, over the per-order cap ₹${ctx.capPerOrder}`);
      }
    }

    if (tool.kind === 'write') return { ...allow('write_ok', 'reversible write under lease and caps'), args, hints };

    // Irreversible: spend caps, then an approval token bound to the exact cart.
    const amount = hints.spendAmount ?? Infinity;
    if (amount > ctx.capPerOrder) return deny('spend_cap_order', `order ₹${amount} is over the per-order cap ₹${ctx.capPerOrder}`, amount > ctx.capPerOrder * 2 ? 'spending_anomaly' : undefined);
    if (ctx.weekSpend() + amount > ctx.capPerWeek) return deny('spend_cap_week', `week spend would reach ₹${ctx.weekSpend() + amount}, over the weekly cap ₹${ctx.capPerWeek}`);
    const v = ctx.verifyApproval(approvalToken, hints);
    if (!v.ok) return { verdict: 'needs_approval', rule: 'approval_token', reason: v.reason, args, hints };
    return { ...allow('approved', 'single-use token matches the exact cart'), args, hints };
  }

  reset(runId: string): void {
    this.calls.delete(runId);
  }
}
