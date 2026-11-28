import { jobs } from '../agent/jobs.ts';
import { loadConfig } from '../config.ts';
import { Supervisor } from '../proc/supervisor.ts';

/** alfred run <job> : runs one job under the supervisor. Ctrl-C kills it. */
export async function run(args: string[]): Promise<number> {
  const [job = ''] = args;
  if (!Object.hasOwn(jobs, job)) {
    console.log(`usage: alfred run <job>\njobs: ${Object.keys(jobs).join(', ')}`);
    return 2;
  }
  const supervisor = new Supervisor(loadConfig());
  try {
    await supervisor.start();
    const { runId, done } = await supervisor.startRun(job, { now: new Date().toISOString() }, 'cli');
    console.log(`started ${runId}  (stop it with: alfred kill ${runId})`);
    const result = await done;
    console.log(`${result.runId}  ${result.state}  ${result.reason}`);
    return result.state === 'completed' || result.state === 'awaiting_approval' ? 0 : 1;
  } finally {
    await supervisor.stop();
  }
}
