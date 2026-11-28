// Kill-switch proof: start a cart-churning run, kill it at a random moment through a random
// trigger, then check the gateway log, the store's real cart and the trace. Repeat.
//   npm run killtest -- --trials 500 --seed 7
import { spawn } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { loadConfig, ROOT } from '../src/config.ts';
import { IntentJournal } from '../src/core/journal.ts';
import { reconcile } from '../src/core/reconcile.ts';
import { readTrace, verifyTrace } from '../src/core/trace.ts';
import { seededRandom, sleep } from '../src/core/util.ts';
import { monotonicMs } from '../src/proc/clock.ts';
import { scrubbedEnv } from '../src/proc/env.ts';
import { Supervisor } from '../src/proc/supervisor.ts';

const STORE = 'instamart';
const TRIGGERS = ['cli', 'control_flag', 'signal'] as const;
const STUCK_SHARE = 0.1;
const MAX_DELAY_MS = 1500;

const { values } = parseArgs({ options: { trials: { type: 'string', default: '500' }, seed: { type: 'string', default: '7' } } });
const trials = Number(values.trials);
const seed = Number(values.seed);
if (!Number.isInteger(trials) || trials < 1 || !Number.isInteger(seed)) {
  console.error('usage: npm run killtest -- [--trials N] [--seed S]');
  process.exit(2);
}

const work = join(ROOT, 'var', 'killtest');
rmSync(work, { recursive: true, force: true });
const cfg = loadConfig({ varDir: work, tracesDir: join(work, 'traces'), dbPath: join(work, 'alfred.db'), live: false, capPerOrder: 4000 });
const sup = new Supervisor(cfg);

/**
 * Fires one trigger. Returns the shared monotonic clock read just before the kill was committed
 * (`killedMs`) and just after (`committedMs`).
 */
async function fire(trigger: (typeof TRIGGERS)[number], runId: string): Promise<{ killedMs: number; committedMs: number }> {
  if (trigger === 'cli') {
    const env = { ...scrubbedEnv(process.env), ALFRED_VAR_DIR: work, ALFRED_TRACES_DIR: cfg.tracesDir };
    const cli = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'src', 'cli.ts'), 'kill', runId], { env, stdio: ['ignore', 'pipe', 'inherit'] });
    let output = '';
    cli.stdout.on('data', (chunk) => { output += String(chunk); });
    const code = await new Promise((resolve) => cli.once('close', resolve));
    // The CLI prints the clock readings around its commit.
    const printed = (name: string) => Number(new RegExp(`${name}=([0-9.]+)`).exec(output)?.[1]);
    const times = { killedMs: printed('started_ms'), committedMs: printed('effective_ms') };
    if (code !== 0 || !times.killedMs || !times.committedMs) throw new Error(`alfred kill failed (exit ${String(code)}): ${output}`);
    return times;
  }
  const killedMs = monotonicMs();
  if (trigger === 'control_flag') sup.db.setControl('kill_all', 'on');
  else process.emit('SIGINT');
  return { killedMs, committedMs: monotonicMs() };
}

async function trial(n: number, random: () => number) {
  const trigger = TRIGGERS[Math.floor(random() * TRIGGERS.length)];
  const stuck = random() < STUCK_SHARE;
  const delayMs = Math.floor(random() * MAX_DELAY_MS);
  const baseline = await sup.readCart(STORE);
  const { runId, done } = await sup.startRun('cartchurn', { store: STORE, seed: seed + n, pauseMs: 20, ignoreAbort: stuck }, 'killtest');
  await sleep(delayMs);
  const { killedMs, committedMs } = await fire(trigger, runId);
  const { state } = await done;
  const stopMs = Math.round(monotonicMs() - killedMs);
  sup.db.setControl('kill_all', 'off');
  const writes = sup.writes.filter((w) => w.runId === runId);
  const real = await sup.readCart(STORE);
  const check = reconcile(new IntentJournal(sup.db).forRun(runId), STORE, real.lines, baseline.lines);
  const trace = join(cfg.tracesDir, `${runId}.jsonl`);
  const records = readTrace(trace);
  return {
    n, trigger, stuck, delayMs, stopMs, state,
    hardKilled: records.some((r) => r.type === 'kill' && r.data.hardKilled === true),
    writesBefore: writes.filter((w) => w.acceptedMs <= killedMs).length,
    writesCommitting: writes.filter((w) => w.acceptedMs > killedMs && w.acceptedMs <= committedMs).length,
    writesAfter: writes.filter((w) => w.acceptedMs > committedMs).length,
    cart: check.matches,
    traceOk: verifyTrace(trace).ok && records.at(-1)?.type === 'kill',
  };
}

const random = seededRandom(seed);
const results: Array<Awaited<ReturnType<typeof trial>>> = [];
const startedAt = Date.now();
await sup.start();
try {
  for (let n = 1; n <= trials; n++) {
    results.push(await trial(n, random));
    if (n % 25 === 0) console.error(`  ${n}/${trials} trials, ${Math.round((Date.now() - startedAt) / 1000)} s`);
  }
} finally {
  await sup.stop();
}

/** Nearest-rank percentile. */
const percentile = (sorted: number[], p: number) => sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)];
const groups = [
  ...TRIGGERS.map((t) => [t, results.filter((r) => r.trigger === t && !r.stuck)] as const),
  ['stuck worker (any trigger)', results.filter((r) => r.stuck)] as const,
  ['all', results] as const,
];
const rows = groups.filter(([, set]) => set.length).map(([group, set]) => {
  const stops = set.map((r) => r.stopMs).sort((a, b) => a - b);
  return {
    group, trials: set.length,
    p50Ms: percentile(stops, 50), p95Ms: percentile(stops, 95), maxMs: stops.at(-1)!,
    hardKills: set.filter((r) => r.hardKilled).length,
    writesBefore: set.reduce((sum, r) => sum + r.writesBefore, 0),
    writesCommitting: set.reduce((sum, r) => sum + r.writesCommitting, 0),
    writesAfter: set.reduce((sum, r) => sum + r.writesAfter, 0),
    inFlightLanded: set.filter((r) => r.cart === 'unknown_landed').length,
    untracked: set.filter((r) => r.cart === 'none').length,
    notKilled: set.filter((r) => r.state !== 'killed').length,
    badTraces: set.filter((r) => !r.traceOk).length,
  };
});
const all = rows.at(-1)!;
const passed = all.writesAfter + all.untracked + all.notKilled + all.badTraces === 0;
const seconds = Math.round((Date.now() - startedAt) / 1000);
const platform = `${process.platform} ${process.arch}, Node ${process.versions.node}`;

const report = `# Kill-switch results

**${passed ? 'PASS' : 'FAIL'}**: ${trials} runs killed mid-write. Stop time p50 ${all.p50Ms} ms, p95 ${all.p95Ms} ms, max ${all.maxMs} ms.
Writes accepted after the kill: **${all.writesAfter}** (while it was being committed: ${all.writesCommitting}). Untracked effects: **${all.untracked}**.

Generated by \`npm run killtest -- --trials ${trials} --seed ${seed}\` on ${platform}, in ${seconds} s.

| Trigger | Runs | p50 ms | p95 ms | Max ms | Hard kills | Writes before | While committing | Writes after | In-flight landed | Untracked | Not killed | Bad traces |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
${rows.map((r) => `| ${Object.values(r).join(' | ')} |`).join('\n')}

- Each run rewrites the mock Instamart cart through policy, trace, journal, gateway lease and
  read-back, and is killed 0 to ${MAX_DELAY_MS} ms after it starts.
- Triggers: \`cli\` is \`alfred kill <runId>\` in its own process; \`control_flag\` sets \`kill_all\`, as the
  dashboard button does; \`signal\` invokes the supervisor's SIGINT handler.
- A stuck worker ignores the stop request, so its process tree is killed after the 2 s deadline.
  That deadline is what the overall p95 and max show. One killed before its job starts exits at once.
- **Stop time**: from just before the kill's commit to SQLite until the worker is gone.
- **Writes before / while committing / after**: writes the gateway accepted before that first
  clock reading, between it and one taken just after the commit, and after the second. Any write
  after is a failure. The clock cannot order the middle ones against the commit itself. The gateway
  stamps a write before it reads the run state, so a write stamped after the commit would have
  seen the kill and been refused.
- All times come from the monotonic clock every process shares; \`Date.now()\` differs by several ms
  between Windows processes.
- **In-flight landed**: the store holds a write cut off by the kill; the journal has it as unknown.
- **Untracked**: the store's cart matches nothing in the journal.
`;
writeFileSync(join(ROOT, 'tests', 'kill-results.md'), report);
const lines = results.map((r) => `    ${JSON.stringify(r)}`).join(',\n');
writeFileSync(join(ROOT, 'tests', 'kill-results.json'), `{
  "summary": ${JSON.stringify({ passed, trials, seed, seconds, platform, rows })},
  "trials": [
${lines}
  ]
}
`);
console.log(report);
process.exitCode = passed ? 0 : 1;
