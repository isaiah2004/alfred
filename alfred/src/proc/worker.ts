/**
 * The worker process: runs one job. It holds no credentials, reaches stores only through the
 * gateway, heartbeats to keep its lease, and is killed if it does not stop when asked.
 */
import { jobs } from '../agent/jobs.ts';
import { AgentRuntime, type WorkerCommand, type WorkerStart } from '../agent/runtime.ts';
import { LEASE_MS } from '../config.ts';

const HEARTBEAT_MS = LEASE_MS / 5;

/** Worker to supervisor. Bus events arrive separately, sent by `core/bus.ts`. */
export type WorkerEvent = { kind: 'heartbeat' } | { kind: 'done' };

let runtime: AgentRuntime | undefined;

async function run(start: WorkerStart): Promise<void> {
  runtime = new AgentRuntime(start);
  const heartbeat = setInterval(() => { if (process.connected) process.send?.({ kind: 'heartbeat' }); }, HEARTBEAT_MS);
  await runtime.execute(Object.hasOwn(jobs, start.job) ? jobs[start.job] : undefined);
  clearInterval(heartbeat);
  // Exit only once the queued bus events have reached the supervisor.
  process.send?.({ kind: 'done' }, undefined, undefined, () => process.exit(0));
}

process.on('SIGINT', () => { /* the supervisor decides when a worker stops */ });
process.on('disconnect', () => process.exit(0));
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
