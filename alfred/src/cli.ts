#!/usr/bin/env node
import { loadConfig } from './config.ts';
import { Db } from './core/db.ts';

type Handler = (args: string[]) => Promise<number | void> | number | void;

const commands: Record<string, { summary: string; run: Handler }> = {
  doctor: { summary: 'Check the setup (node, sqlite, .env, port, data files)', run: async (a) => (await import('./commands/doctor.ts')).doctor(a) },
  status: { summary: 'Show recent runs and control flags', run: status },
  help: { summary: 'Show this help', run: help },
};

export function register(name: string, summary: string, run: Handler): void {
  commands[name] = { summary, run };
}

function help(): number {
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

async function main(): Promise<void> {
  const [name = 'help', ...rest] = process.argv.slice(2).filter((a) => a !== '--live');
  await import('./commands/index.ts').catch(() => undefined);
  const cmd = commands[name];
  if (!cmd) {
    console.error(`unknown command: ${name}\n`);
    help();
    process.exit(2);
  }
  const code = await cmd.run(rest);
  if (typeof code === 'number') process.exitCode = code;
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('cli.ts')) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.stack : e);
    process.exit(1);
  });
}
