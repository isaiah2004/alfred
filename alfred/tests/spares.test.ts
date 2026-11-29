import { mock, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import cp, { type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.ts';
import { ToolError } from '../src/core/errors.ts';
import { scrubbedEnv } from '../src/proc/env.ts';
import { Supervisor } from '../src/proc/supervisor.ts';

const CHURN = { writes: 1, pauseMs: 5 };

async function boot(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'alfred-test-'));
  const cfg = loadConfig({ varDir: dir, tracesDir: dir, dbPath: join(dir, 'alfred.db'), live: false, capPerOrder: 4000 });
  const sup = new Supervisor(cfg);
  t.after(async () => {
    await sup.stop();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  await sup.start();
  return { sup, cfg };
}

const exited = (c: ChildProcess) => (c.exitCode !== null || c.signalCode !== null ? Promise.resolve() : new Promise((resolve) => c.once('exit', resolve)));
const refused = (e: unknown) => e instanceof ToolError && e.code === 'POLICY_DENIED';

test('no worker process ever serves two runs, and each run after the first starts in a booted spare', { timeout: 60_000 }, async (t) => {
  const { sup } = await boot(t);
  const pids: number[] = [];
  for (let i = 0; i < 4; i++) {
    const spare = sup.chaosHandles().spares[0];
    const { runId, done } = await sup.startRun('cartchurn', CHURN);
    const pid = sup.chaosHandles(runId).worker!.child.pid!;
    if (spare) assert.equal(pid, spare.pid);
    pids.push(pid);
    assert.equal((await done).state, 'completed');
  }
  assert.equal(new Set(pids).size, pids.length);
});

test('the kill switch stops the spares in the same pass, and none boots until it is cleared', { timeout: 30_000 }, async (t) => {
  const { sup } = await boot(t);
  assert.equal((await (await sup.startRun('cartchurn', CHURN)).done).state, 'completed');
  const spares = sup.chaosHandles().spares;
  assert.equal(spares.length, 2);
  const kill = sup.kill('all', 'test');
  // Before the gateway revoke settles: the drain is part of the kill's first, synchronous step.
  assert.equal(sup.chaosHandles().spares.length, 0);
  await kill;
  await Promise.all(spares.map(exited));
  await assert.rejects(sup.startRun('cartchurn', CHURN), refused);
  assert.equal(sup.chaosHandles().spares.length, 0);
  sup.db.setControl('kill_all', 'off'); // what the dashboard's resume does
  const next = await sup.startRun('cartchurn', CHURN);
  assert.equal(sup.chaosHandles().spares.length, 2);
  assert.equal((await next.done).state, 'completed');
});

test('stopping refuses new runs and leaves no spare alive, even with a run in flight', { timeout: 30_000 }, async (t) => {
  const { sup } = await boot(t);
  const run = await sup.startRun('cartchurn', { writes: 50, pauseMs: 20 });
  const spares = sup.chaosHandles().spares;
  const stopping = sup.stop();
  await assert.rejects(sup.startRun('cartchurn', CHURN), refused);
  await stopping;
  await run.done;
  await Promise.all(spares.map(exited));
  assert.equal(sup.chaosHandles().spares.length, 0);
});

test('a spare booted before a cap change runs with the new cap, handed over at start', { timeout: 30_000 }, async (t) => {
  const { sup, cfg } = await boot(t);
  assert.equal((await (await sup.startRun('cartchurn', CHURN)).done).state, 'completed');
  const spare = sup.chaosHandles().spares[0]!;
  cfg.capPerOrder = 1;
  const { runId, done } = await sup.startRun('cartchurn', CHURN);
  assert.equal(sup.chaosHandles(runId).worker!.child.pid, spare.pid);
  // cartchurn ends failed safe on the first refused write, naming the policy's reason. Under the old
  // ₹4000 cap the same small cart was allowed (the first run above).
  const result = await done;
  assert.equal(result.state, 'failed_safe');
  assert.match(result.reason, /^write 1 stopped: cart would reach ₹\d+, over .*the per-order cap/);
});

test('spares are forked with the same stripped environment as any worker, so no store token', { timeout: 30_000 }, async (t) => {
  const envs: NodeJS.ProcessEnv[] = [];
  const real = cp.fork;
  mock.method(cp, 'fork', (path: string, args: string[], options: cp.ForkOptions) => {
    if (String(path).endsWith('worker.ts')) envs.push(options.env ?? {});
    return real(path, args, options);
  });
  syncBuiltinESMExports();
  const saved = process.env.MOCK_INSTAMART_TOKEN;
  process.env.MOCK_INSTAMART_TOKEN = 'held-by-the-gateway-only';
  t.after(() => {
    mock.restoreAll();
    syncBuiltinESMExports();
    if (saved === undefined) delete process.env.MOCK_INSTAMART_TOKEN;
    else process.env.MOCK_INSTAMART_TOKEN = saved;
  });
  const { sup } = await boot(t);
  assert.equal((await (await sup.startRun('cartchurn', CHURN)).done).state, 'completed');
  assert.equal(envs.length, 3); // the first run's own fork, then two spares
  for (const env of envs) {
    assert.deepEqual(env, scrubbedEnv(process.env));
    assert.equal(Object.values(env).includes('held-by-the-gateway-only'), false);
  }
});
