import { ToolError, asToolError } from './errors.ts';
import { CircuitBreaker, retry, withTimeout } from './reliability.ts';
import type { PolicyContext, PolicyEngine, Decision } from './policy.ts';
import type { ToolRegistry } from './tools.ts';
import type { TraceWriter } from './trace.ts';
import type { IntentJournal } from './journal.ts';
import type { Bus } from './bus.ts';

export type ToolOutcome =
  | { ok: true; result: unknown; replayed?: boolean }
  | { ok: false; error: ReturnType<ToolError['toJSON']>; decision?: Decision };

const MAYBE_SENT: readonly string[] = ['TIMEOUT', 'ABORTED', 'BUDGET_DEADLINE', 'UNAVAILABLE', 'INTERNAL'];

/**
 * Whether a failed call may still have reached the store, so a write's effect is unknown until
 * reconciled. Errors raised before the send are tagged `details: { sent: false }`.
 */
export function maybeSent(err: { code: string; details?: Record<string, unknown> }): boolean {
  return MAYBE_SENT.includes(err.code) && err.details?.sent !== false;
}

export interface RunnerDeps {
  registry: ToolRegistry;
  policy: PolicyEngine;
  policyCtx: PolicyContext;
  trace: TraceWriter;
  journal: IntentJournal;
  bus: Bus;
  onTripwire?: (kind: string, reason: string) => void;
  /** Called when a tool needs a cost-free deterministic delay hook (tests, chaos). */
  breakers?: Map<string, CircuitBreaker>;
}

/**
 * The one path every tool call takes:
 *   policy engine -> trace -> (intent journal) -> executor (timeout, retry,
 *   circuit breaker, AbortSignal) -> trace -> (read back, commit).
 * Returns an outcome instead of throwing, so the planner sees denials and
 * failures as data and can recover.
 */
export class ToolRunner {
  private d: RunnerDeps;
  private breakers: Map<string, CircuitBreaker>;
  constructor(deps: RunnerDeps) {
    this.d = deps;
    this.breakers = deps.breakers ?? new Map();
  }

  private breaker(name: string): CircuitBreaker {
    let b = this.breakers.get(name);
    if (!b) {
      b = new CircuitBreaker(name);
      this.breakers.set(name, b);
    }
    return b;
  }

  async call(name: string, rawArgs: unknown, opts: { signal: AbortSignal; approvalToken?: string; why?: string }): Promise<ToolOutcome> {
    const { registry, policy, policyCtx, trace, journal, bus } = this.d;
    const tool = registry.get(name);
    trace.write('tool_call', { tool: name, kind: tool?.kind ?? 'unknown', args: rawArgs as Record<string, unknown>, why: opts.why });

    if (opts.signal.aborted) {
      const err = new ToolError('ABORTED', 'run aborted before call', { sent: false });
      trace.write('tool_result', { tool: name, ok: false, error: err.toJSON() });
      return { ok: false, error: err.toJSON() };
    }

    const decision = await policy.evaluate(tool, name, rawArgs, policyCtx, opts.approvalToken, opts.signal);
    trace.write('policy', { tool: name, verdict: decision.verdict, rule: decision.rule, reason: decision.reason, tripwire: decision.tripwire });
    if (decision.tripwire) {
      bus.publish('tripwire', { kind: decision.tripwire, reason: decision.reason, tool: name }, policyCtx.runId);
      this.d.onTripwire?.(decision.tripwire, decision.reason);
    }
    if (decision.verdict !== 'allow' || !tool) {
      const code = decision.verdict === 'needs_approval' ? 'NEEDS_APPROVAL' : 'POLICY_DENIED';
      const err = new ToolError(code, decision.reason, { rule: decision.rule });
      trace.write('tool_result', { tool: name, ok: false, error: err.toJSON() });
      return { ok: false, error: err.toJSON(), decision };
    }
    const args = decision.args;

    let intentId: string | undefined;
    let idemKey: string | undefined;
    if (tool.kind !== 'read') {
      idemKey = journal.keyFor(policyCtx.runId, name, args);
      const { intent, replay } = journal.begin(policyCtx.runId, name, args, idemKey);
      intentId = intent.id;
      trace.write('intent', { id: intent.id, tool: name, idemKey, status: replay ? 'already_committed' : 'pending' });
      if (replay) {
        const result = intent.result ? JSON.parse(intent.result) : null;
        trace.write('tool_result', { tool: name, ok: true, replayed: true, result });
        return { ok: true, result, replayed: true };
      }
    }

    const canRetry = tool.kind === 'read' || (tool.kind === 'write' && tool.idempotent === true);
    const started = Date.now();
    // Set once any attempt may have reached the store: a later refusal does not undo that attempt.
    let sent = false;
    try {
      const exec = () => withTimeout(tool.timeoutMs ?? 8000, opts.signal, (signal) =>
        tool.execute(args, { runId: policyCtx.runId, signal, idemKey, approvalToken: opts.approvalToken }))
        .catch((e: unknown) => { sent ||= maybeSent(asToolError(e)); throw e; });
      const result = await retry(
        () => (tool.dependency ? this.breaker(tool.dependency).exec(exec) : exec()),
        {
          retries: canRetry ? tool.retries ?? 2 : 0,
          baseMs: 150,
          maxMs: 1500,
          signal: opts.signal,
          onRetry: (attempt, err, delayMs) => trace.write('retry', { tool: name, attempt, code: err.code, delayMs }),
        },
      );
      sent = true;
      if (intentId) journal.acted(intentId, result);
      if (intentId && tool.readBack) {
        const ok = await withTimeout(tool.timeoutMs ?? 8000, opts.signal, (signal) =>
          tool.readBack!(args, result, { runId: policyCtx.runId, signal, idemKey }));
        trace.write('read_back', { tool: name, intent: intentId, ok });
        if (!ok) {
          journal.fail(intentId, { reason: 'read-back mismatch' });
          const err = new ToolError('INTERNAL', 'write did not land: read-back mismatch');
          trace.write('tool_result', { tool: name, ok: false, error: err.toJSON(), ms: Date.now() - started });
          return { ok: false, error: err.toJSON() };
        }
      }
      if (intentId) journal.commit(intentId);
      trace.write('tool_result', { tool: name, ok: true, result: result as Record<string, unknown>, ms: Date.now() - started });
      return { ok: true, result };
    } catch (e) {
      const err = asToolError(e);
      // A write that may have reached the store has an unknown effect until reconciled.
      if (intentId) {
        if (sent) journal.markInFlightUnknown(policyCtx.runId);
        else journal.fail(intentId, err.toJSON());
      }
      trace.write('tool_result', { tool: name, ok: false, error: err.toJSON(), ms: Date.now() - started });
      return { ok: false, error: err.toJSON() };
    }
  }
}
