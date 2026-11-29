import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, ROOT } from '../src/config.ts';
import { Db } from '../src/core/db.ts';
import type { Intent, IntentStatus } from '../src/core/journal.ts';
import { reconcile } from '../src/core/reconcile.ts';
import { readTrace, verifyTrace } from '../src/core/trace.ts';
import { sleep } from '../src/core/util.ts';
import { monotonicMs } from '../src/proc/clock.ts';
import { requestKill } from '../src/proc/killrequest.ts';
import { Supervisor } from '../src/proc/supervisor.ts';

const tempDir = () => mkdtempSync(join(tmpdir(), 'alfred-test-'));
const remove = (dir: string) => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });

/** A supervisor with one cartchurn run that has already written to the store twice. */
async function churning(t: TestContext, params: Record<string, unknown> = {}) {
  const dir = tempDir();
  const cfg = loadConfig({ varDir: dir, tracesDir: dir, dbPath: join(dir, 'alfred.db'), live: false, capPerOrder: 4000 });
  const sup = new Supervisor(cfg);
  const others: Db[] = [];
  t.after(async () => {
    await sup.stop();
    for (const db of others) db.close();
    remove(dir);
  });
  /** A second connection, as the dashboard or the CLI would hold. */
  const connect = () => {
    const db = new Db(cfg.dbPath);
    others.push(db);
    return db;
  };
  await sup.start();
  const run = await sup.startRun('cartchurn', { pauseMs: 40, ...params });
  while (sup.writes.length < 2) await sleep(20);
  const writesAfter = (ms: number) => sup.writes.filter((w) => w.acceptedMs > ms).length;
  return { sup, connect, ...run, writesAfter, trace: join(dir, `${run.runId}.jsonl`) };
}

test('a kill mid-run stops the worker within 3 s and no write is accepted after it starts', { timeout: 30_000 }, async (t) => {
  const { sup, runId, done, writesAfter, trace } = await churning(t);
  const token = sup.tokens.mint(runId, 'cart', 100);
  const events: string[] = [];
  sup.bus.on('event', (e: { type: string }) => events.push(e.type));
  const killing = sup.kill(runId, 'test');
  // `kill` marks the run killed before it returns its promise.
  const killedMs = monotonicMs();
  const [report] = await killing;
  assert.equal((await done).state, 'killed');
  assert.ok(report.stopMs < 3000, `stopped in ${report.stopMs} ms`);
  assert.equal(report.hardKilled, false);
  assert.equal(report.tokensRevoked, 1);
  assert.match(sup.tokens.verify(token, { cartHash: 'cart', total: 100 }).reason, /revoked/);
  assert.equal(sup.db.getControl('scheduler'), 'paused');
  await sleep(100);
  assert.equal(writesAfter(killedMs), 0);
  assert.ok(events.includes('run_killed'));
  assert.equal(readTrace(trace).at(-1)?.type, 'kill');
  assert.equal(verifyTrace(trace).ok, true);
});

test('a killed run stays killed', { timeout: 30_000 }, async (t) => {
  const { sup, runId, done } = await churning(t);
  await sup.kill(runId, 'test');
  await done;
  assert.equal(sup.db.setRunState(runId, 'running'), false);
  assert.deepEqual(await sup.kill(runId, 'again'), []);
  assert.equal(sup.db.getRun(runId)?.state, 'killed');
  assert.equal(sup.db.getRun(runId)?.reason, 'killed: test');
});

test('setting the kill_all control stops a running run and blocks new ones', { timeout: 30_000 }, async (t) => {
  const { sup, connect, done, writesAfter, trace } = await churning(t);
  const dashboard = connect();
  dashboard.setControl('kill_all', 'on');
  const setMs = monotonicMs();
  assert.equal((await done).state, 'killed');
  assert.ok(monotonicMs() - setMs < 3000);
  assert.equal(writesAfter(setMs), 0);
  assert.equal(readTrace(trace).at(-1)?.data.trigger, 'kill_all_flag');
  await assert.rejects(sup.startRun('cartchurn'), { code: 'POLICY_DENIED' });
});

test('a kill requested through the database, as `alfred kill` does, stops that run', { timeout: 30_000 }, async (t) => {
  const { connect, runId, done, writesAfter, trace } = await churning(t);
  const cli = connect();
  const { effectiveMs } = requestKill(cli, runId, 'cli');
  assert.deepEqual(await done, { runId, state: 'killed', reason: 'killed: cli' });
  assert.equal(writesAfter(effectiveMs), 0);
  assert.equal(readTrace(trace).at(-1)?.type, 'kill');
});

test('a worker that ignores the stop request has its process tree killed', { timeout: 30_000 }, async (t) => {
  const { sup, runId, done, trace } = await churning(t, { ignoreAbort: true });
  const [report] = await sup.kill(runId, 'test');
  assert.equal((await done).state, 'killed');
  assert.equal(report.hardKilled, true);
  // The deadline is the floor; the ceiling leaves room for a slow process-tree kill on a loaded machine.
  assert.ok(report.stopMs >= 2000 && report.stopMs < 10_000, `stopped in ${report.stopMs} ms`);
  assert.equal(verifyTrace(trace).ok, true);
});

test('SIGINT kills the active run', { timeout: 30_000 }, async (t) => {
  const { done, trace } = await churning(t);
  // Call the supervisor's own listener: emitting SIGINT would also stop the test runner.
  (process.listeners('SIGINT').at(-1) as () => void)();
  assert.equal((await done).state, 'killed');
  assert.equal(readTrace(trace).at(-1)?.data.trigger, 'sigint');
});

/** A started supervisor with no run, its own SIGINT listener, and a count of the SIGINTs it raised. */
async function idle(t: TestContext) {
  const dir = tempDir();
  const sup = new Supervisor(loadConfig({ varDir: dir, tracesDir: dir, dbPath: join(dir, 'alfred.db'), live: false }));
  const kill = process.kill;
  const raised = { count: 0 };
  process.kill = () => { raised.count++; return true; };
  t.after(async () => { process.kill = kill; await sup.stop(); remove(dir); });
  const before = process.listeners('SIGINT');
  await sup.start();
  const onSigint = process.listeners('SIGINT').find((l) => !before.includes(l)) as () => void;
  return { onSigint, raised };
}

test('with no active run, SIGINT is left to the command that handles it instead of raised again', { timeout: 30_000 }, async (t) => {
  const ours = () => {};
  process.on('SIGINT', ours);
  t.after(() => { process.off('SIGINT', ours); });
  const { onSigint, raised } = await idle(t);
  onSigint();
  assert.deepEqual([raised.count, process.listeners('SIGINT').includes(onSigint)], [0, false]);
});

test('with no active run and no other SIGINT listener, the supervisor raises SIGINT again to end the process', { timeout: 30_000 }, async (t) => {
  // Whatever else listens (the test runner, say) is set aside, as a command without its own handler would have none.
  const others = process.listeners('SIGINT');
  for (const l of others) process.off('SIGINT', l);
  t.after(() => { for (const l of others) process.on('SIGINT', l); });
  const { onSigint, raised } = await idle(t);
  onSigint();
  assert.deepEqual([raised.count, process.listenerCount('SIGINT')], [1, 0]);
});

test('a kill that fails after a trigger is recorded, not dropped', { timeout: 30_000 }, async (t) => {
  const { sup } = await churning(t);
  const kill = sup.kill;
  sup.kill = () => Promise.reject(new Error('disk full'));
  const failure = new Promise<{ data: Record<string, unknown> }>((resolve) =>
    sup.bus.on('event', (e: { type: string; data: Record<string, unknown> }) => { if (e.type === 'kill_failed') resolve(e); }));
  (process.listeners('SIGINT').at(-1) as () => void)();
  assert.equal((await failure).data.error, 'disk full');
  sup.kill = kill;
});

test('`alfred kill` marks running runs killed even when no supervisor is polling', { timeout: 30_000 }, (t) => {
  const dir = tempDir();
  const db = new Db(join(dir, 'alfred.db'));
  t.after(() => { db.close(); remove(dir); });
  for (const id of ['active', 'finished']) db.createRun({ id, kind: 'cartchurn', trigger: 'test' });
  db.setRunState('finished', 'completed');
  const env = { ...process.env, ALFRED_VAR_DIR: dir, ALFRED_TRACES_DIR: dir };
  const cli = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'src', 'cli.ts'), 'kill'], { env, encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  assert.deepEqual(['active', 'finished'].map((id) => db.getRun(id)?.state), ['killed', 'completed']);
  assert.equal(db.getControl('kill_all'), 'on');
});

const write = (qty: number, status: IntentStatus) =>
  ({ tool: 'instamart.update_cart', args: JSON.stringify({ items: [{ spinId: 'a', quantity: qty }] }), status }) as Intent;
const cart = (qty: number) => [{ productId: 'a', qty }];

test('reconciliation accepts only a cart the journal can account for', () => {
  const journal = [write(1, 'committed'), write(2, 'failed'), write(3, 'unknown')];
  const match = (held: number) => reconcile(journal, 'instamart', cart(held), []).matches;
  assert.deepEqual([match(1), match(3), match(2)], ['last_committed', 'unknown_landed', 'none']);
  assert.equal(reconcile([write(3, 'unknown')], 'instamart', [], []).matches, 'baseline');
  assert.equal(reconcile([], 'instamart', cart(1), []).consistent, false);
  assert.equal(reconcile(journal, 'dealsmart', cart(1), []).consistent, false);
});
