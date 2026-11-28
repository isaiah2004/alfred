import { test } from 'node:test';
import assert from 'node:assert/strict';
import { followUp, type CallOutcome, type Rt } from '../src/agent/jobs/followup.ts';
import type { StoreResult } from '../src/domain/schemas.ts';

type Reply = { status: string } | { error: string };
type Step = { title: string; data: Record<string, unknown> };

/** Scripted store replies: the last reply repeats once a store's script runs out. */
function fakeRt(scripts: Record<string, Reply[]>, controller = new AbortController()) {
  const calls: string[] = [];
  const steps: Step[] = [];
  const served: Record<string, number> = {};
  const rt: Rt = {
    runId: 'run_test',
    signal: controller.signal,
    async call(name: string): Promise<CallOutcome> {
      const storeId = name.replace('.order_status', '');
      calls.push(name);
      const script = scripts[storeId] ?? [];
      const i = served[storeId] ?? 0;
      served[storeId] = i + 1;
      const reply = script[Math.min(i, script.length - 1)] ?? { status: 'placed' };
      if ('error' in reply) return { ok: false, error: { code: reply.error, message: 'fake failure' } };
      return { ok: true, result: reply };
    },
    step(title: string, data: Record<string, unknown>) {
      steps.push({ title, data });
    },
  };
  return { rt, calls, steps, controller };
}

const noWait = async () => {};
const submitted = (storeId: string, orderId: string): StoreResult => ({ storeId, status: 'submitted', orderId });
const statusSteps = (steps: Step[]) => steps.filter((s) => s.title === 'order_status').map((s) => s.data.status);

test('two stores that both reach delivered are both reported delivered', async () => {
  const { rt, calls } = fakeRt({
    instamart: [{ status: 'packed' }, { status: 'delivered' }],
    dealsmart: [{ status: 'delivered' }],
  });
  const out = await followUp(rt, [submitted('instamart', 'o1'), submitted('dealsmart', 'o2')], {
    maxPolls: 5,
    intervalMs: 0,
    sleep: noWait,
  });
  assert.deepEqual(out, [
    { storeId: 'instamart', orderId: 'o1', final: 'delivered', polls: 2 },
    { storeId: 'dealsmart', orderId: 'o2', final: 'delivered', polls: 1 },
  ]);
  assert.deepEqual(calls.slice(0, 2).sort(), ['dealsmart.order_status', 'instamart.order_status']);
});

test('only status changes are recorded as order_status steps', async () => {
  const { rt, steps } = fakeRt({
    instamart: [
      { status: 'placed' },
      { status: 'placed' },
      { status: 'packed' },
      { status: 'packed' },
      { status: 'delivered' },
    ],
  });
  await followUp(rt, [submitted('instamart', 'o1')], { maxPolls: 5, intervalMs: 0, sleep: noWait });
  assert.deepEqual(statusSteps(steps), ['placed', 'packed', 'delivered']);
});

test('an order still open after maxPolls is reported still_open', async () => {
  const { rt, steps } = fakeRt({ instamart: [{ status: 'placed' }] });
  const out = await followUp(rt, [submitted('instamart', 'o1')], { maxPolls: 2, intervalMs: 0, sleep: noWait });
  assert.deepEqual(out, [{ storeId: 'instamart', orderId: 'o1', final: 'still_open', polls: 2 }]);
  assert.ok(steps.some((s) => s.title === 'followup_poll_limit' && s.data.orderId === 'o1'));
});

test('a failed poll is recorded with its error code and polling goes on', async () => {
  const { rt, steps } = fakeRt({
    dealsmart: [{ error: 'UNAVAILABLE' }, { status: 'delivered' }],
    instamart: [{ status: 'delivered' }],
  });
  const out = await followUp(rt, [submitted('instamart', 'o1'), submitted('dealsmart', 'o2')], {
    maxPolls: 5,
    intervalMs: 0,
    sleep: noWait,
  });
  assert.deepEqual(out[1], { storeId: 'dealsmart', orderId: 'o2', final: 'delivered', polls: 2 });
  const errorStep = steps.find((s) => s.title === 'followup_tool_error');
  assert.equal(errorStep?.data.code, 'UNAVAILABLE');
  assert.equal(errorStep?.data.storeId, 'dealsmart');
});

test('failed, handed_off and pending results are never followed', async () => {
  const { rt, calls } = fakeRt({ instamart: [{ status: 'delivered' }] });
  const results: StoreResult[] = [
    { storeId: 'alpha', status: 'failed', detail: 'store down' },
    { storeId: 'beta', status: 'handed_off', orderId: 'o9' },
    { storeId: 'gamma', status: 'pending' },
    { storeId: 'delta', status: 'needs_reapproval', orderId: 'o8' },
    submitted('instamart', 'o1'),
  ];
  const out = await followUp(rt, results, { maxPolls: 3, intervalMs: 0, sleep: noWait });
  assert.deepEqual(
    out.map((o) => o.storeId),
    ['instamart'],
  );
  assert.deepEqual(calls, ['instamart.order_status']);
});

test('an abort stops polling and reports each open order as aborted', async () => {
  const controller = new AbortController();
  const { rt, calls } = fakeRt({ instamart: [{ status: 'placed' }], dealsmart: [{ status: 'placed' }] }, controller);
  // The wait between rounds aborts the run, as a user kill would.
  const abortingSleep = async () => controller.abort();
  const out = await followUp(rt, [submitted('instamart', 'o1'), submitted('dealsmart', 'o2')], {
    maxPolls: 5,
    intervalMs: 0,
    sleep: abortingSleep,
  });
  assert.deepEqual(out, [
    { storeId: 'instamart', orderId: 'o1', final: 'aborted', polls: 1 },
    { storeId: 'dealsmart', orderId: 'o2', final: 'aborted', polls: 1 },
  ]);
  assert.equal(calls.length, 2);
});
