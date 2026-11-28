import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { jobs, signalStore } from '../src/agent/jobs.ts';
import { JOB_DEFS } from '../src/agent/registry.ts';
import { loadConfig } from '../src/config.ts';
import type { BusEvent } from '../src/core/bus.ts';
import { Db } from '../src/core/db.ts';
import { readTrace, verifyTrace } from '../src/core/trace.ts';
import { Supervisor } from '../src/proc/supervisor.ts';

async function boot(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'alfred-test-'));
  const sup = new Supervisor(loadConfig({ varDir: dir, tracesDir: dir, dbPath: join(dir, 'alfred.db'), live: false, capPerOrder: 4000 }));
  t.after(async () => {
    await sup.stop();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  await sup.start();
  const finished: BusEvent[] = [];
  sup.bus.on('event', (e: BusEvent) => { if (e.type === 'run_finished') finished.push(e); });
  const trace = (runId: string) => join(dir, `${runId}.jsonl`);
  return { sup, finished, trace };
}

const budget = (deadlineMs: number, toolCalls: number) => ({ deadlineMs, toolCalls, tokens: 0 });

test('every scheduled job has a registered job function', () => {
  for (const def of JOB_DEFS) assert.equal(typeof jobs[def.name], 'function', `no job for ${def.name}`);
});

test('signal rows that fail the schema are dropped', (t) => {
  const db = new Db(':memory:');
  t.after(() => db.close());
  const at = '2026-11-30T03:00:00.000Z';
  db.addSignal({ id: 'sig_ok', at, kind: 'workload_spike', source: 'fitness.sync', key: 'a', urgent: false, data: { date: '2026-11-30', exerciseMinutes: 90, meanMinutes: 30 } });
  db.addSignal({ id: 'sig_bad', at, kind: 'workload_spike', source: 'fitness.sync', key: 'b', urgent: false, data: { date: 'soon' } });
  assert.deepEqual(signalStore(db).unhandled().map((s) => s.id), ['sig_ok']);
});

test('a run stops at its tool budget, records the budget first and still verifies', { timeout: 30_000 }, async (t) => {
  const { sup, finished, trace } = await boot(t);
  const { runId, done } = await sup.startRun('cartchurn', { writes: 1, pauseMs: 5, budget: budget(20_000, 2) });
  const result = await done;
  assert.equal(result.state, 'failed_safe');
  assert.match(result.reason, /budget of 2 tool calls/);
  const records = readTrace(trace(runId));
  assert.deepEqual(records.find((r) => r.type === 'step')?.data, { title: 'budget', deadlineMs: 20_000, toolCalls: 2, tokens: 0 });
  // The two calls inside the budget pass; every call after them is refused by rule tool_budget.
  assert.deepEqual(records.filter((r) => r.type === 'policy').map((r) => r.data.rule), ['read_ok', 'read_ok', 'tool_budget', 'tool_budget', 'tool_budget']);
  assert.equal(verifyTrace(trace(runId)).ok, true);
  assert.equal(finished.length, 1);
  assert.equal(finished[0].data.outcome, 'failed');
  assert.equal(finished[0].data.job, 'cartchurn');
});

test('a run past its deadline is aborted and fails safe with BUDGET_DEADLINE', { timeout: 30_000 }, async (t) => {
  const { sup, finished } = await boot(t);
  const { done } = await sup.startRun('cartchurn', { writes: 100, pauseMs: 10_000, budget: budget(1500, 50) });
  const result = await done;
  assert.equal(result.state, 'failed_safe');
  assert.match(result.reason, /^BUDGET_DEADLINE/);
  assert.equal(finished[0].data.outcome, 'failed');
});

test('a run with an invalid budget fails before its job starts', { timeout: 30_000 }, async (t) => {
  const { sup } = await boot(t);
  const result = await (await sup.startRun('cartchurn', { budget: { deadlineMs: -1 } })).done;
  assert.equal(result.state, 'failed_safe');
  assert.match(result.reason, /not a valid budget/);
  assert.equal(sup.writes.length, 0);
});
