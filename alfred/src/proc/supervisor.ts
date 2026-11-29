/**
 * The supervisor: the only process that forks. It runs the gateway and one worker per run,
 * renews a run's lease while its worker heartbeats, and owns the kill switch.
 */
import type { ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { COOPERATIVE_STOP_MS, LEASE_MS, type Config } from '../config.ts';
import { Bus, type BusEvent } from '../core/bus.ts';
import { Db, type RunState } from '../core/db.ts';
import { ToolError, asToolError } from '../core/errors.ts';
import { IntentJournal } from '../core/journal.ts';
import { withTimeout } from '../core/reliability.ts';
import { ApprovalTokens } from '../core/tokens.ts';
import { TraceWriter } from '../core/trace.ts';
import { newId } from '../core/util.ts';
import { StoreCart } from '../domain/schemas.ts';
import { parseStores, type StoreConfig } from '../domain/stores.ts';
import { monotonicMs } from './clock.ts';
import { forkModule, killTree, post } from './fork.ts';
import { runFinished } from './runsummary.ts';
import { scrubbedEnv } from './env.ts';
import { GatewayClient } from './gatewayclient.ts';
import type { GatewayCommand, GatewayEvent, WriteRecord } from './gateway.ts';
import type { RunSummary, WorkerEvent } from './worker.ts';

const CONTROL_POLL_MS = 250;
const GATEWAY_REPLY_MS = 1000;
const CART_READ_MS = 8000;
const GATEWAY_START_MS = 15_000;
const GATEWAY_EXIT_MS = 2000;

export interface RunResult { runId: string; state: RunState; reason: string }
export interface KillReport { runId: string; trigger: string; startedAt: number; stopMs: number; hardKilled: boolean; tokensRevoked: number; unknownIntents: number }
interface Worker {
  child: ChildProcess; capability: string; tokens?: number; exited: Promise<void>; done: Promise<RunResult>;
  job: string; startedAt: string; startedMs: number; summary?: RunSummary;
}
export interface Lease { client: GatewayClient; valid(): boolean; release(): Promise<void> }

/**
 * The kill steps that need only the database: mark runs `killed` (sticky), latch `kill_all` for
 * 'all', and revoke approval tokens. `startedMs` and `effectiveMs` are read just before and just
 * after that commit; the gateway refuses writes from `effectiveMs` on.
 */
export function requestKill(db: Db, target: string, trigger: string, runIds: string[] = [target]): { startedMs: number; effectiveMs: number; tokensRevoked: number } {
  const startedMs = monotonicMs();
  if (target === 'all') db.setControl('kill_all', 'on');
  for (const id of runIds) {
    const state = db.getRun(id)?.state;
    if (state === 'running' || state === 'paused') db.setRunState(id, 'killed', `killed: ${trigger}`);
  }
  // Read after the commits above, so any write accepted later than this saw the kill.
  const effectiveMs = monotonicMs();
  // Revoking needs no signing key, so any key will do.
  return { startedMs, effectiveMs, tokensRevoked: new ApprovalTokens(db, randomBytes(32)).revokeAll(target === 'all' ? undefined : target) };
}

/** Workers kept booted ahead of need. Runs come every few hundred ms in the demo week; a boot takes ~400 ms. */
const SPARE_WORKERS = 2;

export class Supervisor {
  readonly db: Db;
  readonly bus: Bus;
  readonly tokens: ApprovalTokens;
  readonly writes: WriteRecord[] = [];
  private cfg: Config;
  private storesPath: string;
  readonly stores: StoreConfig[];
  private secret = randomBytes(32);
  private gateway?: ChildProcess;
  private gatewayUrl = '';
  private workers = new Map<string, Worker>();
  private own = new Map<string, { capability: string; expiresAt: number }>(); // leases for runs executed here
  private killing = new Map<string, Promise<KillReport>>();
  private replies = new Map<string, () => void>();
  private poller?: NodeJS.Timeout;
  private spares: ChildProcess[] = []; // workers already booted, each waiting for its one start message
  /** Settles once every kill so far has revoked its leases and paused the scheduler. */
  private revoking: Promise<unknown> = Promise.resolve();
  private flagWasOn = false;
  private onSigint = () => this.interrupt();

  constructor(cfg: Config) {
    this.cfg = cfg;
    this.storesPath = join(cfg.dataDir, 'stores.json');
    this.stores = parseStores(JSON.parse(readFileSync(this.storesPath, 'utf8')));
    this.db = new Db(cfg.dbPath);
    this.bus = new Bus(this.db);
    this.tokens = new ApprovalTokens(this.db, this.secret);
  }

  async start(): Promise<void> {
    // The gateway is the one child that inherits the environment, with its credentials.
    const gateway = (this.gateway = forkModule('./gateway.ts', process.env));
    const ready = new Promise<number>((resolve, reject) => {
      gateway.once('exit', () => reject(new ToolError('UNAVAILABLE', 'the gateway exited during startup')));
      gateway.on('message', (m: GatewayEvent) => {
        if (m.kind === 'ready') resolve(m.port);
        else if (m.kind === 'failed') reject(new ToolError('UNAVAILABLE', `the gateway failed to start: ${m.message}`));
        else if (m.kind === 'ack') this.replies.get(m.reqId)?.();
        else {
          const i = this.writes.findIndex((w) => w.id === m.record.id);
          this.writes[i < 0 ? this.writes.length : i] = m.record;
        }
      });
    });
    const { dbPath, varDir, live } = this.cfg;
    post(gateway, { type: 'init', approvalSecret: this.secret.toString('hex'), options: { storesPath: this.storesPath, dbPath, varDir, live }, llm: this.cfg });
    this.gatewayUrl = `http://127.0.0.1:${await withTimeout(GATEWAY_START_MS, undefined, () => ready)}`;
    this.poller = setInterval(() => this.poll(), CONTROL_POLL_MS);
    process.on('SIGINT', this.onSigint);
  }

  /** Starts a job in a fresh worker. `done` resolves once the worker is gone and the state is final. */
  async startRun(job: string, params: Record<string, unknown> = {}, trigger = 'manual'): Promise<{ runId: string; done: Promise<RunResult> }> {
    if (this.db.getControl('kill_all') === 'on') throw new ToolError('POLICY_DENIED', 'kill_all is on: no run can start');
    const runId = newId('run');
    const { dbPath, tracesDir, live, capPerOrder, capPerWeek, costBudgetUsd, provider, model } = this.cfg;
    this.db.createRun({ id: runId, kind: job, trigger, provider, model });
    const child = this.takeWorker();
    const capability = randomBytes(24).toString('hex');
    const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
    const done = exited.then(() => this.finish(runId));
    // Summaries are in simulated time: a scheduled run starts at its `params.now`.
    const startedAt = typeof params.now === 'string' && !Number.isNaN(Date.parse(params.now)) ? params.now : new Date().toISOString();
    const tokens = (params.budget as { tokens?: unknown } | undefined)?.tokens;
    const worker: Worker = { child, capability, tokens: typeof tokens === 'number' ? tokens : undefined, exited, done, job, startedAt, startedMs: Date.now() };
    this.workers.set(runId, worker);
    child.on('message', async (m: WorkerEvent | { kind: 'bus'; event: BusEvent }) => {
      if (m.kind === 'bus') this.bus.relay(m.event);
      else if (m.kind === 'summary') worker.summary = m.summary;
      else if (m.kind === 'heartbeat') {
        const expiresAt = await this.renew(runId);
        if (expiresAt) post(child, { type: 'lease', expiresAt });
      }
    });
    const leaseExpiresAt = await this.renew(runId);
    if (leaseExpiresAt) {
      post(child, {
        type: 'start', runId, job, trigger, params, capability, leaseExpiresAt, gatewayUrl: this.gatewayUrl, stores: this.stores,
        cfg: { dbPath, dataDir: this.cfg.dataDir, tracesDir, live, capPerOrder, capPerWeek, costBudgetUsd, model: provider !== 'offline' && provider !== 'replay' },
      });
      this.bus.publish('run_started', { job, trigger }, runId);
    } else if (this.db.getRun(runId)?.state === 'running' && this.db.getControl('kill_all') !== 'on') {
      // Not a kill, so the gateway did not answer.
      this.db.setRunState(runId, 'failed_safe', 'no lease from the gateway');
      killTree(child);
    }
    return { runId, done };
  }

  /**
   * A fresh worker process for one run. Booting one (node plus its modules) is most of a short run, so
   * the next ones are forked now and boot while this run works. A spare holds nothing until its start message.
   */
  private takeWorker(): ChildProcess {
    const fresh = () => forkModule('./worker.ts', scrubbedEnv(process.env));
    this.spares = this.spares.filter((c) => c.connected && c.exitCode === null && c.signalCode === null);
    const child = this.spares.shift() ?? fresh();
    while (this.spares.length < SPARE_WORKERS) this.spares.push(fresh());
    return child;
  }

  /** A gateway lease for a run executed here. Like a worker's, it lapses once the run stops or is killed. */
  async lease(runId: string): Promise<Lease> {
    const held = { capability: randomBytes(24).toString('hex'), expiresAt: 0 };
    this.own.set(runId, held);
    held.expiresAt = (await this.renew(runId)) ?? 0;
    const release = () => { this.own.delete(runId); return this.ask({ type: 'revoke', reqId: newId('req'), target: runId }).catch(() => { /* a dead gateway holds no lease */ }); };
    return { client: new GatewayClient(this.gatewayUrl, runId, held.capability), valid: () => Date.now() < held.expiresAt, release };
  }

  /** The kill switch. Resolves when every targeted worker this supervisor owns is dead. */
  async kill(target: string, trigger: string): Promise<KillReport[]> {
    const startedAt = Date.now();
    const ids = target === 'all' ? [...this.workers.keys()] : [target].filter((id) => this.workers.has(id));
    const fresh = ids.filter((id) => !this.killing.has(id));
    const { tokensRevoked } = requestKill(this.db, target, trigger, target === 'all' ? fresh : [target]);
    // A lease held by the main process lapses at once; the gateway revoke below makes it final.
    for (const [id, held] of this.own) if (target === 'all' || id === target) { held.expiresAt = 0; this.own.delete(id); }
    const revoked = this.ask({ type: 'revoke', reqId: newId('req'), target })
      .catch(() => { /* no reply: the gateway also refuses writes from the database state */ })
      .then(() => this.db.setControl('scheduler', 'paused'));
    this.revoking = Promise.allSettled([this.revoking, revoked]);
    for (const runId of fresh) {
      const worker = this.workers.get(runId)!;
      this.killing.set(runId, revoked.then(() => this.stopWorker(worker, { runId, trigger, startedAt, tokensRevoked })));
    }
    return revoked.then(() => Promise.all(ids.map((id) => this.killing.get(id)!)));
  }

  /**
   * Reads a store's real cart through the gateway, to reconcile it with the journal. Proof only,
   * on the kill report path: it bypasses `ToolRunner`, so no job may use it.
   */
  async readCart(storeId: string): Promise<StoreCart> {
    const reader = newId('reader');
    const capability = randomBytes(24).toString('hex');
    await this.ask({ type: 'grant', reqId: newId('req'), runId: reader, capability });
    try {
      const client = new GatewayClient(this.gatewayUrl, reader, capability);
      return StoreCart.parse(await client.call(`${storeId}.get_cart`, {}, AbortSignal.timeout(CART_READ_MS)));
    } finally {
      await this.ask({ type: 'revoke', reqId: newId('req'), target: reader });
    }
  }

  async stop(): Promise<void> {
    clearInterval(this.poller);
    process.off('SIGINT', this.onSigint);
    // A spare exits once its channel closes; killing the tree also covers one still booting.
    for (const spare of this.spares.splice(0)) killTree(spare);
    const pending = [...this.workers.values()].map((w) => w.done);
    await Promise.all([...this.workers.keys(), ...this.own.keys()].map((id) => this.kill(id, 'supervisor_stop')));
    await Promise.all(pending);
    const gateway = this.gateway;
    if (gateway && gateway.exitCode === null && gateway.signalCode === null) {
      const exited = new Promise((resolve) => gateway.once('exit', resolve));
      if (gateway.connected) gateway.disconnect();
      await withTimeout(GATEWAY_EXIT_MS, undefined, () => exited).catch(() => killTree(gateway));
    }
    await this.revoking;
    this.db.close();
  }

  private async stopWorker(worker: Worker, kill: Pick<KillReport, 'runId' | 'trigger' | 'startedAt' | 'tokensRevoked'>): Promise<KillReport> {
    post(worker.child, { type: 'abort', reason: `kill: ${kill.trigger}` });
    const hardKilled = await withTimeout(COOPERATIVE_STOP_MS, undefined, () => worker.exited).then(() => false, () => true);
    if (hardKilled) killTree(worker.child);
    await worker.exited;
    const stopMs = Date.now() - kill.startedAt;
    const unknownIntents = new IntentJournal(this.db).markInFlightUnknown(kill.runId);
    const report: KillReport = { ...kill, stopMs, hardKilled, unknownIntents };
    // The worker is gone, so the trace has a single writer again.
    new TraceWriter(this.cfg.tracesDir, kill.runId, this.bus).write('kill', { ...report });
    this.bus.publish('run_killed', { ...report }, kill.runId);
    return report;
  }

  /** Extends a lease, only for a run that is still meant to be running. */
  private async renew(runId: string): Promise<number | undefined> {
    const holder = this.workers.get(runId) ?? this.own.get(runId);
    if (!holder || this.killing.has(runId) || this.db.getControl('kill_all') === 'on' || this.db.getRun(runId)?.state !== 'running') return undefined;
    const expiresAt = Date.now() + LEASE_MS;
    // No grant means the lease lapses and writes stop, which is the safe outcome.
    return this.ask({ type: 'grant', reqId: newId('req'), runId, capability: holder.capability, tokens: this.workers.get(runId)?.tokens }).then(() => expiresAt, () => undefined);
  }

  private ask(command: Exclude<GatewayCommand, { type: 'init' }>): Promise<void> {
    return withTimeout(GATEWAY_REPLY_MS, undefined, () => new Promise<void>((resolve) => {
      this.replies.set(command.reqId, resolve);
      if (this.gateway) post(this.gateway, command);
    })).finally(() => this.replies.delete(command.reqId));
  }

  private async finish(runId: string): Promise<RunResult> {
    // A worker may stop on a policy denial before the next poll has seen the kill request.
    this.honourKill(runId);
    await this.killing.get(runId);
    const state = this.db.getRun(runId)?.state;
    if (state === 'running' || state === 'paused') {
      this.db.setRunState(runId, 'failed_safe', 'the worker exited unexpectedly');
      new IntentJournal(this.db).markInFlightUnknown(runId);
      // A crashed worker's approvals die with it. A run that ended normally keeps them: its session's
      // Approve all mints tokens under the run id, often while the run is still finishing.
      this.tokens.revokeAll(runId);
    }
    await this.ask({ type: 'revoke', reqId: newId('req'), target: runId }).catch(() => { /* a dead gateway holds no lease */ });
    const run = this.db.getRun(runId)!;
    this.bus.publish('run_finished', runFinished(this.workers.get(runId)!, run.state), runId);
    this.workers.delete(runId);
    return { runId, state: run.state, reason: run.reason ?? '' };
  }

  /** For chaos tests only: the gateway process and URL, a worker and the spares, so a test can kill one. */
  chaosHandles(runId = ''): { gateway?: ChildProcess; gatewayUrl: string; worker?: { child: ChildProcess; capability: string }; spares: ChildProcess[] } {
    return { gateway: this.gateway, gatewayUrl: this.gatewayUrl, worker: this.workers.get(runId), spares: [...this.spares] };
  }

  /** Picks up kills asked for through the database: the dashboard button and `alfred kill`. */
  private poll(): void {
    const flagOn = this.db.getControl('kill_all') === 'on';
    // Even with no active run, turning the flag on must revoke approval tokens.
    if (flagOn && !this.flagWasOn) this.triggerKill('all', 'kill_all_flag');
    this.flagWasOn = flagOn;
    for (const runId of this.workers.keys()) this.honourKill(runId);
    for (const [runId, held] of this.own) void this.renew(runId).then((t) => { held.expiresAt = t ?? held.expiresAt; });
  }

  private honourKill(runId: string): void {
    if (this.killing.has(runId)) return;
    const run = this.db.getRun(runId);
    if (this.db.getControl('kill_all') === 'on') this.triggerKill(runId, 'kill_all_flag');
    else if (run?.state === 'killed') this.triggerKill(runId, run.reason?.replace('killed: ', '') ?? 'database');
  }

  /** A kill nobody is waiting for: a failure is recorded, never dropped. */
  private triggerKill(target: string, trigger: string): void {
    this.kill(target, trigger).catch((e: unknown) => {
      this.bus.publish('kill_failed', { target, trigger, error: asToolError(e).message }, target === 'all' ? null : target);
    });
  }

  /** Ctrl-C kills the active runs. With none left, it ends the process as usual. */
  private interrupt(): void {
    const active = [...this.workers.keys(), ...this.own.keys()];
    if (active.length) {
      for (const id of active) this.triggerKill(id, 'sigint');
    } else {
      process.off('SIGINT', this.onSigint);
      process.kill(process.pid, 'SIGINT');
    }
  }
}
