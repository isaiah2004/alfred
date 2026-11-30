// What a job runs inside: one runner for every side effect, one trace, one abort signal.
import { z } from 'zod';
import { Bus } from '../core/bus.ts';
import { Db, type RunState } from '../core/db.ts';
import { ToolError, asToolError } from '../core/errors.ts';
import { IntentJournal } from '../core/journal.ts';
import { PolicyEngine } from '../core/policy.ts';
import { ToolRunner, type ToolOutcome } from '../core/runner.ts';
import { ToolRegistry } from '../core/tools.ts';
import { TraceWriter } from '../core/trace.ts';
import type { StoreConfig } from '../domain/stores.ts';
import { GatewayClient, ModelAnswer, ModelAsk } from '../proc/gatewayclient.ts';
import { recipeTool } from './recipes.ts';
import { PlanArgs } from '../domain/occasion.ts';
import { PriceBook, storeTools } from './storetools.ts';
import { researchTool } from './research.ts';
import { tregTools } from './tregtools.ts';

/** What the supervisor hands a worker. The only secret is this run's gateway capability. */
export interface WorkerStart {
  type: 'start';
  runId: string;
  job: string;
  trigger: string;
  params: Record<string, unknown>;
  gatewayUrl: string;
  capability: string;
  leaseExpiresAt: number;
  stores: StoreConfig[];
  cfg: { dbPath: string; dataDir: string; tracesDir: string; live: boolean; capPerOrder: number; capPerWeek: number; costBudgetUsd: number; model?: boolean; research?: boolean };
}

export type WorkerCommand = WorkerStart | { type: 'lease'; expiresAt: number } | { type: 'abort'; reason: string };

/** What a run may use; the scheduler passes its JobDef budget as `params.budget`. */
export const Budget = z.object({ deadlineMs: z.number().positive(), toolCalls: z.number().int().nonnegative(), tokens: z.number().nonnegative() });
export type Budget = z.infer<typeof Budget>;

/** Local state a job may use besides `rt`: never a store, which is reached only through `rt.call`. */
export interface JobEnv {
  /** Opened on the agent database for local tables only: signals, sessions, control. */
  db: Db;
  dataDir: string;
  caps: { perStore: number; combo: number; budget: number };
}

export interface JobResult {
  state: RunState;
  reason: string;
  usedModel?: boolean;
  signalsIn?: number;
  signalsOut?: number;
  outcome?: 'nothing_new';
}
export type Job = (rt: AgentRuntime, env: JobEnv) => Promise<JobResult>;

export class AgentRuntime {
  readonly runId: string;
  readonly params: Record<string, unknown>;
  readonly stores: StoreConfig[];
  /** With --live and a Keenable key (never the key itself), the front page may search the web through the gateway. */
  readonly research: boolean;
  readonly prices = new PriceBook();
  /** Product ids a job has flagged as unsafe; policy refuses any write naming one. */
  readonly quarantine = new Set<string>();
  leaseExpiresAt: number;
  /** The run's budget, if it has one. An invalid `params.budget` fails the run before the job starts. */
  readonly budget?: Budget;
  private budgetInvalid: boolean;
  /** Present only when the gateway holds a model key: the model picks one of `choices`, through the runner. */
  readonly choose?: (task: string, facts: ModelAsk['facts'], choices: string[]) => Promise<z.infer<typeof ModelAnswer>>;
  private costBudgetUsd: number;
  private start: WorkerStart;
  private abort = new AbortController();
  private db: Db;
  private trace: TraceWriter;
  private runner: ToolRunner;

  constructor(start: WorkerStart) {
    const { runId, cfg } = start;
    this.start = start;
    this.runId = runId;
    this.params = start.params;
    this.stores = start.stores;
    this.leaseExpiresAt = start.leaseExpiresAt;
    const budget = start.params.budget === undefined ? undefined : Budget.safeParse(start.params.budget);
    this.budget = budget?.data;
    this.budgetInvalid = budget?.success === false;
    const db = (this.db = new Db(cfg.dbPath));
    const bus = new Bus(db);
    this.trace = new TraceWriter(cfg.tracesDir, runId, bus);
    const registry = new ToolRegistry();
    const gateway = new GatewayClient(start.gatewayUrl, runId, start.capability);
    for (const tool of [...storeTools(gateway, start.stores, this.prices), ...tregTools(gateway)]) registry.register(tool);
    registry.register(recipeTool(gateway));
    registry.register({ name: 'occasion.plan', kind: 'read', dependency: 'planner', description: 'the gateway plans an occasion: typed plans only',
      args: PlanArgs, timeoutMs: 25_000, retries: 0, execute: (args, ctx) => gateway.occasionPlan(args, ctx.signal) });
    if ((this.research = cfg.research === true)) registry.register(researchTool(gateway));
    this.costBudgetUsd = cfg.costBudgetUsd;
    if (cfg.model) {
      // No retries: a repeated model call spends twice. The gateway's own timeout is shorter.
      registry.register({ name: 'model.choose', kind: 'read', description: 'the gateway model picks one allowed choice', args: ModelAsk,
        timeoutMs: 12_000, retries: 0, execute: (ask: ModelAsk, ctx) => gateway.choose(ask, ctx.signal) });
      this.choose = async (task, facts, choices) => {
        const r = await this.call('model.choose', { task, facts, choices }, `the model picks a ${task} choice`);
        if (!r.ok) throw new ToolError(r.error.code, r.error.message);
        return ModelAnswer.parse(r.result);
      };
    }
    this.runner = new ToolRunner({
      registry, bus, trace: this.trace, journal: new IntentJournal(db), policy: new PolicyEngine(),
      policyCtx: {
        runId,
        runState: () => db.getRun(runId)?.state,
        killAll: () => db.getControl('kill_all') === 'on',
        leaseValid: () => Date.now() < this.leaseExpiresAt,
        costUsd: () => db.getRun(runId)?.cost_usd ?? 0,
        costBudgetUsd: cfg.costBudgetUsd,
        capPerOrder: cfg.capPerOrder,
        capPerWeek: cfg.capPerWeek,
        // No spend ledger yet, so the week counts as used up: checkout fails closed until one exists.
        weekSpend: () => cfg.capPerWeek,
        quarantined: (productId) => this.quarantine.has(productId),
        verifyApproval: () => ({ ok: false, reason: 'a worker cannot authorise a payment' }),
        live: cfg.live,
        // A bad budget allows no calls at all: the limit fails closed.
        toolBudget: this.budgetInvalid ? 0 : this.budget?.toolCalls,
        polling: start.job === 'followup',
      },
    });
  }

  get signal(): AbortSignal {
    return this.abort.signal;
  }

  /** The only way a job touches a store: policy, trace, journal and read-back apply. */
  call(name: string, args: unknown, why: string): Promise<ToolOutcome> {
    return this.runner.call(name, args, { signal: this.signal, why });
  }

  /** Model spend left in this run's USD budget. */
  costLeft(): number {
    return this.costBudgetUsd - (this.db.getRun(this.runId)?.cost_usd ?? 0);
  }

  step(title: string, data: Record<string, unknown> = {}): void {
    this.trace.write('step', { title, ...data });
  }

  /** Cooperative stop: cancels the call in progress and refuses later ones. */
  stop(reason: string): void {
    this.trace.write('abort_received', { reason });
    this.abort.abort(new ToolError('ABORTED', reason));
  }

  /**
   * Runs one job to a final state, inside its budget: past the deadline the job is aborted and the
   * run fails safe. After a kill, the state belongs to the supervisor.
   */
  async execute(job: Job | undefined, env: JobEnv): Promise<JobResult> {
    const { job: name, trigger, params } = this.start;
    this.trace.write('run_start', { job: name, trigger, params });
    let result: JobResult;
    let deadline: NodeJS.Timeout | undefined;
    try {
      if (!job) throw new ToolError('NOT_FOUND', `unknown job ${name}`);
      if (this.budgetInvalid) throw new ToolError('INVALID_ARGS', 'params.budget is not a valid budget');
      const budget = this.budget;
      if (budget) {
        this.step('budget', { ...budget });
        deadline = setTimeout(() => this.abort.abort(new ToolError('BUDGET_DEADLINE', `budget deadline of ${budget.deadlineMs} ms passed`)), budget.deadlineMs);
      }
      result = await job(this, env);
    } catch (e) {
      result = { state: 'failed_safe', reason: asToolError(e).message };
    } finally {
      clearTimeout(deadline);
    }
    const why = this.signal.aborted ? asToolError(this.signal.reason) : undefined;
    const overDeadline = why?.code === 'BUDGET_DEADLINE';
    const killed = (this.signal.aborted && !overDeadline) || this.db.getControl('kill_all') === 'on' || this.db.getRun(this.runId)?.state === 'killed';
    if (killed) result = { state: 'killed', reason: 'stopped by the kill switch' };
    else {
      if (overDeadline) result = { ...result, state: 'failed_safe', reason: `BUDGET_DEADLINE: ${why.message}` };
      this.db.setRunState(this.runId, result.state, result.reason);
    }
    this.trace.write('run_end', { ...result });
    this.db.close();
    return result;
  }
}
