// The CLI command registry. Each command module is loaded only when its command runs.
import { loadConfig } from '../config.ts';
import { Db } from '../core/db.ts';

export type Handler = (args: string[]) => Promise<number | void> | number | void;

export const commands: Record<string, { summary: string; run: Handler }> = {};

export function register(name: string, summary: string, run: Handler): void {
  if (commands[name]) throw new Error(`command ${name} is already registered`);
  commands[name] = { summary, run };
}

export function help(): number {
  console.log('alfred <command> [options]\n');
  for (const [name, c] of Object.entries(commands)) console.log(`  ${name.padEnd(10)} ${c.summary}`);
  console.log('\nOptions: --live (real stores; off by default)');
  return 0;
}

function status(): number {
  const cfg = loadConfig();
  const db = new Db(cfg.dbPath);
  const runs = db.listRuns(10);
  console.log(`provider=${cfg.provider} model=${cfg.model} approval=${cfg.approvalMode} live=${cfg.live}`);
  console.log(`kill_all=${db.getControl('kill_all') ?? 'off'} scheduler=${db.getControl('scheduler') ?? 'on'}`);
  if (!runs.length) console.log('no runs yet');
  for (const r of runs) console.log(`${r.id}  ${r.state.padEnd(18)} ${r.kind.padEnd(10)} ${r.trigger}  ${r.reason ?? ''}`);
  db.close();
  return 0;
}

register('doctor', 'Check the setup (node, sqlite, .env, port, data files)', async (a) => (await import('./doctor.ts')).doctor(a));
register('status', 'Show recent runs and control flags', status);
register('verify', 'Check the hash chain of every trace (or the given run ids)', async (a) => (await import('./verify.ts')).verify(a));
register('help', 'Show this help', help);
register('serve', 'Run the live dashboard', async () => { await (await import('./serve.ts')).serve(); });
register('run', 'Run a job under the supervisor', async (a) => (await import('./run.ts')).run(a));
register('kill', 'Stop a run, or everything (default: all)', async (a) => (await import('./kill.ts')).kill(a));
register('start', 'Run Alfred: stores, dashboard and the job scheduler (Ctrl-C stops)', async (a) => (await import('./start.ts')).start(a));
register('demo', 'Run one simulated week end to end on the mock stores (keyless)', async (a) => (await import('./demo.ts')).demo(a));
register('replay', 'Replay a run trace: verify, show the timeline, re-check policy', async (a) => (await import('./replay.ts')).replay(a));
