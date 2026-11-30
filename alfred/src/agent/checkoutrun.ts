// Approve all against the real gateway. It runs in the main process, which alone holds approval
// tokens: each pick, approval or submit is its own traced run, and store calls go through policy.
import type { Bus } from '../core/bus.ts';
import { CLOCK_MARK, followClock } from '../core/clock.ts';
import type { Db, RunState } from '../core/db.ts';
import { ToolError, asToolError } from '../core/errors.ts';
import { IntentJournal } from '../core/journal.ts';
import { PolicyEngine, SPEND_WINDOW_MS } from '../core/policy.ts';
import { ToolRunner } from '../core/runner.ts';
import type { ApprovalTokens } from '../core/tokens.ts';
import { ToolRegistry } from '../core/tools.ts';
import { TraceWriter } from '../core/trace.ts';
import { newId } from '../core/util.ts';
import { searchQuery } from '../domain/cartplan.ts';
import { Session } from '../domain/schemas.ts';
import { istDate } from '../domain/signals.ts';
import type { StoreConfig } from '../domain/stores.ts';
import type { GatewayClient } from '../proc/gatewayclient.ts';
import { createSessionActions, type SessionActions } from './checkout.ts';
import { JOB_DEFS } from './registry.ts';
import { PriceBook, storeTools } from './storetools.ts';

const RUN_DEADLINE_MS = 60_000;

interface Lease { client: Pick<GatewayClient, 'call'>; valid(): boolean; release(): Promise<void> }

/** The slice of the supervisor checkout needs; `Supervisor` satisfies it. */
export interface CheckoutHost {
  readonly bus: Bus;
  readonly tokens: ApprovalTokens;
  readonly stores: StoreConfig[];
  lease(runId: string): Promise<Lease>;
  startRun(job: string, params: Record<string, unknown>, trigger: string): Promise<{ runId: string }>;
}

export interface CheckoutDeps {
  supervisor: CheckoutHost;
  db: Db;
  cfg: { tracesDir: string; approvalMode: 'token' | 'handoff'; capPerOrder: number; capPerWeek: number; costBudgetUsd: number; live: boolean };
  /** Called after a submit that placed an order. Defaults to starting the follow-up job. */
  followUp?: (sessionId: string) => Promise<{ runId: string }>;
}

/** The Session page's actions, plus a checkout under a signed mandate (agent/mandaterun.ts decides when). */
export interface CheckoutActions extends SessionActions {
  /** In the queue: `authorize` names the authority for the session as it stands (or none: it asks); then approve, `link` the tokens, check out. */
  underMandate(sessionId: string, authorize: (s: Session) => string | undefined, link: (tokenIds: string[]) => void): Promise<Session>;
}

interface Run { id: string; action: string; trace: TraceWriter; orders: number; runner?: ToolRunner; signal?: AbortSignal }

/** The Session page's actions. An order needs policy and an unused token; `kill_all` stops everything. */
export function createCheckout({ supervisor, db, cfg, followUp }: CheckoutDeps): CheckoutActions {
  const { tokens, bus } = supervisor;
  // With its budget, so the runtime enforces the job's call cap and deadline. `now` is the week's time: the run summary's start.
  const budget = JOB_DEFS.find((d) => d.name === 'followup')?.budget;
  const clock = followClock(() => db.getControl(CLOCK_MARK));
  const follow = followUp ?? ((sessionId: string) => supervisor.startRun('followup', { sessionId, budget, now: new Date(clock.now()).toISOString() }, 'checkout'));
  // The run whose trace and runner the session actions use right now.
  let current: Run | undefined;
  // Picks and submits run one at a time, so two cannot both pass the weekly cap.
  let queue: Promise<unknown> = Promise.resolve();

  const call = (name: string, args: unknown, approvalToken?: string) =>
    current!.runner!.call(name, args, { signal: current!.signal!, approvalToken, why: `the user's ${current!.action} on the Session page` });

  const actions = createSessionActions({
    db, tokens, approvalMode: cfg.approvalMode,
    caps: { perStore: cfg.capPerOrder, combo: cfg.capPerWeek },
    call: (name, args, ctx) => call(name, args, ctx.approvalToken),
    step: (type, data) => current!.trace.write(type, data),
    ordered: (orderId, amount) => {
      db.addSpend(current!.id, orderId, amount);
      current!.orders++;
    },
    unknown: (key, amount) => db.addSpend(current!.id, key, amount),
    today: () => istDate(new Date(clock.now()).toISOString()),
  });

  const begin = (action: string, sessionId: string): Run => {
    if (db.getControl('kill_all') === 'on') throw new ToolError('POLICY_DENIED', 'kill_all is on: nothing can be picked, approved or ordered');
    const id = newId('run');
    db.createRun({ id, kind: 'checkout', trigger: 'session' });
    const trace = new TraceWriter(cfg.tracesDir, id, bus);
    trace.write('run_start', { job: 'checkout', trigger: 'session', params: { action, sessionId } });
    return { id, action, trace, orders: 0 };
  };

  const end = (run: Run, state: RunState, reason: string): void => {
    db.setRunState(run.id, db.getControl('kill_all') === 'on' ? 'killed' : state, reason);
    run.trace.write('run_end', { state: db.getRun(run.id)!.state, reason });
  };

  const finish = (run: Run, session: Session): Session => {
    end(run, run.action === 'submit' && session.status === 'failed' ? 'failed_safe' : 'completed', `session ${session.status}`);
    return session;
  };

  const abandon = (run: Run, e: unknown): never => {
    const { code, message } = asToolError(e);
    end(run, code === 'POLICY_DENIED' || code === 'CAP_EXCEEDED' ? 'blocked_by_policy' : 'failed_safe', message);
    throw e;
  };

  const runnerFor = (run: Run, lease: Lease): ToolRunner => {
    const registry = new ToolRegistry();
    for (const tool of storeTools(lease.client, supervisor.stores, new PriceBook())) registry.register(tool);
    return new ToolRunner({
      registry, bus, trace: run.trace, journal: new IntentJournal(db), policy: new PolicyEngine(),
      policyCtx: {
        runId: run.id,
        runState: () => db.getRun(run.id)?.state,
        killAll: () => db.getControl('kill_all') === 'on',
        leaseValid: () => lease.valid(),
        costUsd: () => 0,
        costBudgetUsd: cfg.costBudgetUsd,
        capPerOrder: cfg.capPerOrder,
        capPerWeek: cfg.capPerWeek,
        weekSpend: () => db.spendSince(new Date(Date.now() - SPEND_WINDOW_MS).toISOString()),
        quarantined: () => false,
        // Verify only: the gateway consumes the token in the tick it sends the order.
        verifyApproval: (token, hints) => tokens.verify(token, { cartHash: hints.cartHash, total: hints.spendAmount }),
        live: cfg.live,
      },
    });
  };

  /** One queued action that reaches the stores, as its own run under its own lease. */
  const online = (action: string, sessionId: string, work: (run: Run) => Promise<Session>): Promise<Session> => {
    const next = queue.then(async () => {
      const run = begin(action, sessionId);
      try {
        const lease = await supervisor.lease(run.id);
        try {
          Object.assign(run, { runner: runnerFor(run, lease), signal: AbortSignal.timeout(RUN_DEADLINE_MS) });
          current = run;
          return finish(run, await work(run));
        } finally {
          await lease.release();
        }
      } catch (e) {
        return abandon(run, e);
      }
    });
    queue = next.catch(() => { /* the caller of `next` gets the error; the queue only waits */ });
    return next;
  };

  return {
    pick: (sessionId, decisionId, optionId) => online('pick', sessionId, async () => {
      const session = Session.safeParse(db.getSession(sessionId)).data;
      const decision = session?.decisions.find((d) => d.id === decisionId);
      const storeId = decision?.options.find((o) => o.id === optionId)?.storeId;
      const need = session?.needs.find((n) => n.id === decision?.needId);
      // Policy writes only items a store has priced in this run. A failed search leaves it unpriced.
      if (storeId && need) await call(`${storeId}.search`, { query: searchQuery(need) });
      return actions.pick(sessionId, decisionId, optionId);
    }),

    // Synchronous, so it may run while a queued action is waiting: that action's run is put back.
    approveAll(sessionId) {
      const run = begin('approval', sessionId);
      const outer = current;
      current = run;
      try {
        return finish(run, actions.approveAll(sessionId));
      } catch (e) {
        return abandon(run, e);
      } finally {
        current = outer;
      }
    },

    underMandate: (sessionId, authorize, link) => online('mandate', sessionId, async (run) => {
      const now = Session.parse(db.getSession(sessionId));
      const authority = authorize(now);
      if (!authority) return now;
      const approved = actions.approveAll(sessionId, authority);
      link(approved.results.flatMap((r) => (r.status === 'pending' && r.tokenId ? [r.tokenId] : [])));
      return submitted(run, sessionId);
    }),

    submit: (sessionId) => online('submit', sessionId, (run) => submitted(run, sessionId)),
  };

  /** Checks out, then starts following any order placed. */
  async function submitted(run: Run, sessionId: string): Promise<Session> {
    const session = await actions.submit(sessionId);
    if (run.orders > 0) {
      try {
        run.trace.write('followup_started', { sessionId, runId: (await follow(sessionId)).runId });
      } catch (e) {
        // The orders are placed whatever happens to following them.
        run.trace.write('followup_not_started', { sessionId, reason: asToolError(e).message });
      }
    }
    return session;
  }
}
