// Polling an order is not a loop: the real store tools, runner and policy, over a fake gateway.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { followUp } from '../src/agent/jobs/followup.ts';
import { PriceBook, storeTools } from '../src/agent/storetools.ts';
import { ROOT } from '../src/config.ts';
import { Bus } from '../src/core/bus.ts';
import { Db } from '../src/core/db.ts';
import { IntentJournal } from '../src/core/journal.ts';
import { PolicyEngine, type PolicyContext } from '../src/core/policy.ts';
import { ToolRunner, type ToolOutcome } from '../src/core/runner.ts';
import { ToolRegistry, type ToolSpec } from '../src/core/tools.ts';
import { TraceWriter } from '../src/core/trace.ts';
import { parseStores } from '../src/domain/stores.ts';
import { z } from 'zod';

const signal = AbortSignal.timeout(30_000);
const stores = parseStores(JSON.parse(readFileSync(join(ROOT, 'data', 'stores.json'), 'utf8')));

const policyCtx = (runId: string, polling: boolean, runState: PolicyContext['runState'] = () => 'running'): PolicyContext => ({
  runId, runState, killAll: () => false, leaseValid: () => true, costUsd: () => 0, costBudgetUsd: 1,
  capPerOrder: 4000, capPerWeek: 9000, weekSpend: () => 0, quarantined: () => false, verifyApproval: () => ({ ok: false, reason: 'none' }), live: false, toolBudget: 120, polling,
});

/** One run over the configured store tools, the follow-up's if `polling`; the order is delivered on the `deliveredOn`th status read. */
function run(runId: string, { deliveredOn = Infinity, polling = true } = {}) {
  const db = new Db(':memory:');
  const bus = new Bus(db);
  db.createRun({ id: runId, kind: 'test', trigger: 'test' });
  const tripwires: string[] = [];
  let reads = 0;
  const gateway = {
    async call(name: string): Promise<unknown> {
      if (name.endsWith('.order_status')) return { status: ++reads >= deliveredOn ? 'delivered' : 'packing your order' };
      return { items: [] };
    },
  };
  const registry = new ToolRegistry();
  for (const tool of storeTools(gateway, stores, new PriceBook())) registry.register(tool);
  const runner = new ToolRunner({
    registry, bus, trace: new TraceWriter(mkdtempSync(join(tmpdir(), 'alfred-test-')), runId, bus), journal: new IntentJournal(db), policy: new PolicyEngine(),
    onTripwire: (kind) => tripwires.push(kind),
    policyCtx: policyCtx(runId, polling, () => db.getRun(runId)?.state),
  });
  const outcomes: ToolOutcome[] = [];
  const call = async (name: string, args: unknown) => {
    const r = await runner.call(name, args, { signal, why: 'test' });
    outcomes.push(r);
    return r;
  };
  return { call, outcomes, tripwires };
}

test('a follow-up of 25 polls on one order ends delivered with no denial and no tripwire', async () => {
  const r = run('run_followup', { deliveredOn: 25 });
  const rt = { runId: 'run_followup', signal, call: r.call, step: () => {} };
  const out = await followUp(rt, [{ storeId: 'instamart', status: 'submitted', orderId: 'im_1' }], { maxPolls: 30, intervalMs: 0, sleep: async () => {} });
  assert.deepEqual(out, [{ storeId: 'instamart', orderId: 'im_1', final: 'delivered', polls: 25 }]);
  assert.equal(r.outcomes.length, 25);
  assert.ok(r.outcomes.every((o) => o.ok));
  assert.deepEqual(r.tripwires, []);
});

test('an identical search repeated in one run still trips the loop wire on its tenth call', async () => {
  const r = run('run_loop');
  for (let i = 0; i < 10; i++) await r.call('instamart.search', { query: 'rice' });
  assert.ok(r.outcomes.slice(0, 9).every((o) => o.ok));
  const last = r.outcomes[9]!;
  assert.equal(!last.ok && last.decision?.rule, 'tool_loop');
  assert.deepEqual(r.tripwires, ['tool_loop']);
});

test('an order status polled past its own limit of 60 still trips the loop wire', async () => {
  const r = run('run_poll_loop');
  for (let i = 0; i < 61; i++) await r.call('dealsmart.order_status', { orderId: 'dm_1' });
  assert.ok(r.outcomes.slice(0, 60).every((o) => o.ok));
  const last = r.outcomes[60]!;
  assert.equal(!last.ok && last.decision?.tripwire, 'tool_loop');
});

test('outside the follow-up an order status keeps the plain read limit and trips on its tenth call', async () => {
  const r = run('run_weekly', { polling: false });
  for (let i = 0; i < 10; i++) await r.call('instamart.order_status', { orderId: 'im_1' });
  assert.ok(r.outcomes.slice(0, 9).every((o) => o.ok));
  const last = r.outcomes[9]!;
  assert.equal(!last.ok && last.decision?.tripwire, 'tool_loop');
});

test('a write never gets a polled limit, even with maxRepeats and in the follow-up', async () => {
  const write: ToolSpec = { name: 'test.write', kind: 'write', description: 'a write', args: z.object({ n: z.number() }), maxRepeats: 60, execute: async () => ({}) };
  const policy = new PolicyEngine();
  const ctx = policyCtx('run_followup', true);
  const rules = [];
  for (let i = 0; i < 4; i++) rules.push((await policy.evaluate(write, write.name, { n: 1 }, ctx)).rule);
  assert.notEqual(rules[2], 'tool_loop');
  assert.equal(rules[3], 'tool_loop');
});
