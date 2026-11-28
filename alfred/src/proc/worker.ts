/**
 * The worker process: runs one job. It holds no credentials, reaches stores only through the
 * gateway, heartbeats to keep its lease, and is killed if it does not stop when asked.
 */
import { jobs } from '../agent/jobs.ts';
import { JOB_DEFS } from '../agent/registry.ts';
import { AgentRuntime, type WorkerCommand, type WorkerStart } from '../agent/runtime.ts';
import { LEASE_MS } from '../config.ts';
import { Db } from '../core/db.ts';

const HEARTBEAT_MS = LEASE_MS / 5;
const DRAIN_MS = 1000;

/** What a run reports for its `run_finished` summary. */
export interface RunSummary { tier?: string; usedModel: boolean; signalsIn: number; signalsOut: number; outcome?: 'nothing_new' }

/** Worker to supervisor. Bus events arrive separately, sent by `core/bus.ts`. */
export type WorkerEvent = { kind: 'heartbeat' } | { kind: 'summary'; summary: RunSummary } | { kind: 'done' };

const send = (event: WorkerEvent) => { if (process.connected) process.send?.(event, () => { /* a closed channel at shutdown is not an error */ }); };

let runtime: AgentRuntime | undefined;
const orphaned = () => process.exit(0);

async function run(start: WorkerStart): Promise<void> {
  runtime = new AgentRuntime(start);
  const heartbeat = setInterval(() => send({ kind: 'heartbeat' }), HEARTBEAT_MS);
  // Sent first, so a run killed before it finishes still has its tier.
  const tier = JOB_DEFS.find((d) => d.name === start.job)?.tier;
  send({ kind: 'summary', summary: { tier, usedModel: false, signalsIn: 0, signalsOut: 0 } });
  const { dbPath, dataDir, capPerOrder, capPerWeek } = start.cfg;
  const db = new Db(dbPath);
  const result = await runtime.execute(Object.hasOwn(jobs, start.job) ? jobs[start.job] : undefined,
    { db, dataDir, caps: { perStore: capPerOrder, combo: capPerWeek, budget: capPerWeek } });
  db.close();
  const { usedModel = false, signalsIn = 0, signalsOut = 0, outcome } = result;
  send({ kind: 'summary', summary: { tier, usedModel, signalsIn, signalsOut, outcome } });
  clearInterval(heartbeat);
  // Let the process drain instead of calling exit: on Windows, exiting while fetch handles are
  // still closing trips a libuv assertion. The timer covers a job that leaves something open.
  process.off('disconnect', orphaned);
  setTimeout(() => process.exit(0), DRAIN_MS).unref();
  // Disconnect only once the queued bus events have reached the supervisor.
  process.send?.({ kind: 'done' }, undefined, undefined, () => process.disconnect?.());
}

process.on('SIGINT', () => { /* the supervisor decides when a worker stops */ });
process.on('disconnect', orphaned);
process.on('message', (m: WorkerCommand) => {
  if (m.type === 'start') {
    run(m).catch((e: unknown) => {
      console.error(`worker failed: ${e instanceof Error ? e.stack : String(e)}`);
      process.exit(1);
    });
  } else if (m.type === 'lease') {
    if (runtime) runtime.leaseExpiresAt = m.expiresAt;
  } else if (runtime) runtime.stop(m.reason);
  else process.exit(0);
});
