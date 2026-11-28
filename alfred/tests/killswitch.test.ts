import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.ts';
import { Db } from '../src/core/db.ts';
import { readTrace, verifyTrace } from '../src/core/trace.ts';
import { sleep } from '../src/core/util.ts';
import { monotonicMs } from '../src/proc/clock.ts';
import { requestKill, Supervisor } from '../src/proc/supervisor.ts';
import { writeStores } from './helpers/fakestore.ts';

/** A supervisor with one cartchurn run that has already written to the store twice. */
async function churning(t: TestContext, params: Record<string, unknown> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'alfred-test-'));
  const cfg = loadConfig({ varDir: dir, tracesDir: dir, dbPath: join(dir, 'alfred.db'), live: false, capPerOrder: 4000 });
  const sup = new Supervisor(cfg, writeStores(dir));
  t.after(() => sup.stop());
  await sup.start();
  const run = await sup.startRun('cartchurn', { pauseMs: 40, ...params });
  while (sup.writes.length < 2) await sleep(20);
  const writesAfter = (ms: number) => sup.writes.filter((w) => w.acceptedMs > ms).length;
  return { sup, cfg, ...run, writesAfter, trace: join(dir, `${run.runId}.jsonl`) };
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
  const { sup, cfg, done, writesAfter, trace } = await churning(t);
  const dashboard = new Db(cfg.dbPath);
  t.after(() => dashboard.close());
  dashboard.setControl('kill_all', 'on');
  const setMs = monotonicMs();
  assert.equal((await done).state, 'killed');
  assert.ok(monotonicMs() - setMs < 3000);
  assert.equal(writesAfter(setMs), 0);
  assert.equal(readTrace(trace).at(-1)?.data.trigger, 'kill_all_flag');
  await assert.rejects(sup.startRun('cartchurn'), { code: 'POLICY_DENIED' });
});

test('a kill requested through the database, as `alfred kill` does, stops that run', { timeout: 30_000 }, async (t) => {
  const { cfg, runId, done, writesAfter, trace } = await churning(t);
  const cli = new Db(cfg.dbPath);
  t.after(() => cli.close());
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
