import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.ts';
import { IntentJournal } from '../src/core/journal.ts';
import { readTrace, verifyTrace } from '../src/core/trace.ts';
import { Supervisor } from '../src/proc/supervisor.ts';

async function boot(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'alfred-test-'));
  const cfg = loadConfig({ varDir: dir, tracesDir: dir, dbPath: join(dir, 'alfred.db'), live: false, capPerOrder: 4000 });
  const sup = new Supervisor(cfg);
  t.after(async () => {
    await sup.stop();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  await sup.start();
  return { sup, trace: (runId: string) => join(dir, `${runId}.jsonl`) };
}

test('a run completes, its cart writes land and its trace verifies', { timeout: 30_000 }, async (t) => {
  const { sup, trace } = await boot(t);
  const { runId, done } = await sup.startRun('cartchurn', { writes: 3, pauseMs: 5 });
  assert.deepEqual(await done, { runId, state: 'completed', reason: '3 cart writes' });
  assert.deepEqual(new IntentJournal(sup.db).forRun(runId).map((i) => i.status), ['committed', 'committed', 'committed']);
  assert.deepEqual(sup.writes.map((w) => [w.runId, w.ok]), [[runId, true], [runId, true], [runId, true]]);
  assert.equal(verifyTrace(trace(runId)).ok, true);
  assert.deepEqual(readTrace(trace(runId)).filter((r) => r.type === 'step').length, 1);
});

test('an unknown job ends failed safe without touching a store', { timeout: 30_000 }, async (t) => {
  const { sup } = await boot(t);
  const result = await (await sup.startRun('__proto__')).done;
  assert.equal(result.state, 'failed_safe');
  assert.match(result.reason, /unknown job/);
  assert.equal(sup.writes.length, 0);
});

test('stopping waits for a kill that is still in flight', { timeout: 30_000 }, async (t) => {
  const { sup } = await boot(t);
  const kill = sup.kill('all', 'test');
  await sup.stop();
  assert.deepEqual(await kill, []);
});
