// What a job runs inside: one runner for every side effect, one trace, one abort signal.
import { Bus } from '../core/bus.ts';
import { Db, type RunState } from '../core/db.ts';
import { ToolError, asToolError } from '../core/errors.ts';
import { IntentJournal } from '../core/journal.ts';
import { PolicyEngine } from '../core/policy.ts';
import { ToolRunner, type ToolOutcome } from '../core/runner.ts';
import { ToolRegistry } from '../core/tools.ts';
import { TraceWriter } from '../core/trace.ts';
import type { StoreConfig } from '../domain/stores.ts';
import { GatewayClient } from '../proc/gatewayclient.ts';
import { PriceBook, storeTools } from './storetools.ts';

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
  cfg: { dbPath: string; tracesDir: string; live: boolean; capPerOrder: number; capPerWeek: number; costBudgetUsd: number };
}

export type WorkerCommand = WorkerStart | { type: 'lease'; expiresAt: number } | { type: 'abort'; reason: string };

export interface JobResult { state: RunState; reason: string }
export type Job = (rt: AgentRuntime) => Promise<JobResult>;

export class AgentRuntime {
  readonly runId: string;
  readonly params: Record<string, unknown>;
  readonly stores: StoreConfig[];
  readonly prices = new PriceBook();
  /** Product ids a job has flagged as unsafe; policy refuses any write naming one. */
  readonly quarantine = new Set<string>();
  leaseExpiresAt: number;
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
    const db = (this.db = new Db(cfg.dbPath));
    const bus = new Bus(db);
    this.trace = new TraceWriter(cfg.tracesDir, runId, bus);
    const registry = new ToolRegistry();
    const gateway = new GatewayClient(start.gatewayUrl, runId, start.capability);
    for (const tool of storeTools(gateway, start.stores, this.prices)) registry.register(tool);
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
      },
    });
  }

  get signal(): AbortSignal {
    return this.abort.signal;
  }

  /** The only way a job touches a store: policy, trace, journal and read-back apply. */
  call(name: string, args: Record<string, unknown>, why: string): Promise<ToolOutcome> {
    return this.runner.call(name, args, { signal: this.signal, why });
  }

  step(title: string, data: Record<string, unknown> = {}): void {
    this.trace.write('step', { title, ...data });
  }

  /** Cooperative stop: cancels the call in progress and refuses later ones. */
  stop(reason: string): void {
    this.trace.write('abort_received', { reason });
    this.abort.abort(new ToolError('ABORTED', reason));
  }

  /** Runs one job to a final state. After a stop, the state belongs to the supervisor. */
  async execute(job: Job | undefined): Promise<void> {
    const { job: name, trigger, params } = this.start;
    this.trace.write('run_start', { job: name, trigger, params });
    let result: JobResult;
    try {
      if (!job) throw new ToolError('NOT_FOUND', `unknown job ${name}`);
      result = await job(this);
    } catch (e) {
      result = { state: 'failed_safe', reason: asToolError(e).message };
    }
    const killed = this.signal.aborted || this.db.getControl('kill_all') === 'on' || this.db.getRun(this.runId)?.state === 'killed';
    if (killed) result = { state: 'killed', reason: 'stopped by the kill switch' };
    else this.db.setRunState(this.runId, result.state, result.reason);
    this.trace.write('run_end', { ...result });
    this.db.close();
  }
}
