// Starts each job on its cadence, in the clock's time. It only asks for runs: the supervisor still
// owns the workers and the kill switch.
import type { JobDef } from '../agent/registry.ts';
import type { Clock } from '../core/clock.ts';
import type { Db } from '../core/db.ts';
import { ToolError, asToolError } from '../core/errors.ts';
import { due } from '../domain/schedule.ts';

const MINUTE_MS = 60_000;
const ESCALATION_GAP_MS = 120 * MINUTE_MS;

/** The shape of `Supervisor.startRun`. */
export type StartRun = (job: string, params: Record<string, unknown>, trigger: string) => Promise<{ runId: string; done: Promise<unknown> }>;

export interface SchedulerDeps {
  startRun: StartRun;
  db: Pick<Db, 'getControl' | 'setControl'>;
  clock: Clock;
  defs: JobDef[];
  publish: (type: string, data: Record<string, unknown>, runId?: string) => unknown;
}

/** Once a minute, starts every due job: at most one live run per job, and nothing while `kill_all` is on. */
export class Scheduler {
  private deps: SchedulerDeps;
  private live = new Set<string>();
  private paused = false;
  /** The reason of an escalation that has not started yet. */
  private waiting?: string;
  private since?: string;
  private stopper?: AbortController;
  private loop?: Promise<void>;

  /** Refuses a cadence that would never come due or would start a job every tick. */
  constructor(deps: SchedulerDeps) {
    for (const { name, cadence } of deps.defs) {
      const bad = cadence && (('every' in cadence && !(cadence.every > 0)) || ('daily' in cadence && cadence.daily.length === 0));
      if (bad) throw new ToolError('INVALID_ARGS', `job ${name} has an invalid cadence ${JSON.stringify(cadence)}`);
    }
    this.deps = deps;
  }

  start(): void {
    if (this.stopper) return;
    this.stopper = new AbortController();
    this.loop = this.run(this.stopper.signal);
  }

  /** Stops starting jobs. Runs already live belong to the supervisor. */
  async stop(): Promise<void> {
    this.stopper?.abort();
    await this.loop;
    this.stopper = undefined;
  }

  /** One pass over the jobs at the current minute. `start` calls it every minute. */
  async tick(): Promise<void> {
    const now = this.minute();
    // A daily or weekly job that never ran waits for its first slot from the first tick on.
    this.since ??= new Date(Date.parse(now) - 1).toISOString();
    if (this.killed()) return;
    await this.escalate();
    for (const def of this.deps.defs) {
      const { cadence } = def;
      if (!cadence || def.tier === 'event' || this.live.has(def.name)) continue;
      const last = this.deps.db.getControl(`last_run:${def.name}`) ?? ('every' in cadence ? undefined : this.since);
      if (due(cadence, last, now)) await this.launch(def, 'schedule', now);
    }
  }

  /** Asks for an extra check-in for an urgent signal: at most one per two hours. */
  async requestCheckin(reason: string): Promise<void> {
    // The request already waiting covers this one.
    if (this.waiting !== undefined) return this.debounced(reason);
    this.waiting = reason;
    await this.escalate();
  }

  private async escalate(): Promise<void> {
    const reason = this.waiting;
    if (reason === undefined) return;
    const now = this.minute();
    const last = this.deps.db.getControl('last_escalation');
    if (last !== undefined && Date.parse(now) - Date.parse(last) < ESCALATION_GAP_MS) {
      this.waiting = undefined;
      return this.debounced(reason);
    }
    const def = this.deps.defs.find((d) => d.name === 'checkin');
    if (!def || this.live.has(def.name)) return;
    this.waiting = undefined;
    const runId = await this.launch(def, 'escalation', now);
    if (runId === undefined) {
      this.waiting ??= reason;
      return;
    }
    this.deps.db.setControl('last_escalation', now);
    this.deps.publish('escalation', { rule: 'escalate_checkin', reason, now }, runId);
  }

  private debounced(reason: string): void {
    this.deps.publish('escalation', { rule: 'escalation_debounced', reason, now: this.minute() });
  }

  /** The run id, or undefined if nothing started; `last_run` stays put then, so the job stays due. */
  private async launch(def: JobDef, trigger: string, now: string): Promise<string | undefined> {
    if (this.killed()) return undefined;
    // Taken before the await, so nothing else can start this job meanwhile.
    this.live.add(def.name);
    const free = () => this.live.delete(def.name);
    let started: Awaited<ReturnType<StartRun>>;
    try {
      started = await this.deps.startRun(def.name, { now, budget: def.budget }, trigger);
    } catch (e) {
      free();
      this.deps.publish('run_start_failed', { job: def.name, trigger, now, error: asToolError(e).message });
      return undefined;
    }
    void started.done.then(free, free);
    // An escalation is an extra run: it must not use up the next scheduled slot.
    if (trigger === 'schedule') this.deps.db.setControl(`last_run:${def.name}`, now);
    return started.runId;
  }

  /** True while the kill switch is on; each pause and each resume is published once. */
  private killed(): boolean {
    const on = this.deps.db.getControl('kill_all') === 'on';
    if (on && !this.paused) this.deps.publish('scheduler_paused', { reason: 'kill_all is on' });
    if (!on && this.paused) {
      this.deps.db.setControl('scheduler', 'on');
      this.deps.publish('scheduler_resumed', { reason: 'kill_all cleared' });
    }
    this.paused = on;
    return on;
  }

  private minute(): string {
    const t = this.deps.clock.now();
    return new Date(t - (t % MINUTE_MS)).toISOString();
  }

  private async run(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      // A failed tick (a busy database, say) is recorded and the next minute tries again.
      await this.tick().catch((e: unknown) => this.deps.publish('scheduler_error', { error: asToolError(e).message }));
      const untilNextMinute = MINUTE_MS - (this.deps.clock.now() % MINUTE_MS);
      await this.deps.clock.sleep(untilNextMinute, signal).catch(() => { /* stop() ended the wait */ });
    }
  }
}
