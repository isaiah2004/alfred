// Workers booted ahead of need. Booting node and the worker's modules is most of a short run, so a run
// starts in a process that has already loaded. A spare is forked exactly like a fresh worker (allowlisted
// environment) and holds no run id, capability, config, caps or lease until the supervisor's start
// message, so it can do nothing. Each serves one run, then exits.
import type { ChildProcess } from 'node:child_process';
import { ToolError } from '../core/errors.ts';
import { forkModule, killTree } from './fork.ts';

const SPARE_WORKERS = 2;

const usable = (c: ChildProcess) => c.connected && c.exitCode === null && c.signalCode === null;
const gone = (c: ChildProcess) => c.exitCode !== null || c.signalCode !== null;

export class Spares {
  private ready: ChildProcess[] = [];
  private closed = false;
  private blocked: () => boolean;
  private env: () => NodeJS.ProcessEnv;

  /**
   * `blocked` is read on every take: while it is true (the kill switch is on) nothing is refilled. `env` is
   * the allowlisted environment every worker gets, read at each fork.
   */
  constructor(blocked: () => boolean, env: () => NodeJS.ProcessEnv) {
    this.blocked = blocked;
    this.env = env;
  }

  /** A worker for one run: the oldest usable spare, else a fresh fork. Refuses once closed. */
  take(): ChildProcess {
    if (this.closed) throw new ToolError('POLICY_DENIED', 'the supervisor is stopping: no run can start');
    this.prune();
    const child = this.ready.shift() ?? this.fork();
    while (!this.blocked() && this.ready.length < SPARE_WORKERS) this.ready.push(this.fork());
    return child;
  }

  /** Kills every spare without blocking: a spare has no children, so no tree kill is needed. */
  drain(): void {
    for (const child of this.ready.splice(0)) child.kill('SIGKILL');
  }

  /** Stops for good: no spare is handed out or forked again. */
  close(): void {
    this.closed = true;
    this.prune();
    this.drain();
  }

  get list(): readonly ChildProcess[] {
    return this.ready;
  }

  /** Drops spares that cannot take a run; one that lost its channel but still runs is killed. */
  private prune(): void {
    for (const child of this.ready.filter((c) => !usable(c) && !gone(c))) killTree(child);
    this.ready = this.ready.filter(usable);
  }

  private fork(): ChildProcess {
    const child = forkModule('./worker.ts', this.env());
    // A spawn failure must not crash the supervisor; the dead spare is pruned, or its run fails safe on exit.
    child.on('error', () => { /* pruned as dead, or its run's exit is handled */ });
    return child;
  }
}
