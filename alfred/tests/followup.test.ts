import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { followUp, type CallOutcome, type Rt } from '../src/agent/jobs/followup.ts';
import { ROOT } from '../src/config.ts';
import { followClock } from '../src/core/clock.ts';
import type { StoreResult } from '../src/domain/schemas.ts';
import { loadCatalog as dealsCatalog } from '../src/stores/dealsmart/catalog.ts';
import { DealsMartState } from '../src/stores/dealsmart/state.ts';
import { loadCatalog as instamartCatalog } from '../src/stores/instamart/catalog.ts';
import { InstamartState } from '../src/stores/instamart/state.ts';
import { InstamartStore } from '../src/stores/instamart/store.ts';

type Reply = { status: string; etaMinutes?: number } | { error: string };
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

const MINUTE_MS = 60_000;
const DAY_MS = 1440 * MINUTE_MS;

test('the next round comes when the store says the soonest open order is due, never sooner than the interval', async () => {
  const { rt } = fakeRt({
    instamart: [{ status: 'packing your order', etaMinutes: 15 }, { status: 'delivered' }],
    dealsmart: [{ status: 'confirmed', etaMinutes: 3 * 1440 }, { status: 'confirmed', etaMinutes: 0 }, { status: 'delivered' }],
  });
  const waits: number[] = [];
  const out = await followUp(rt, [submitted('instamart', 'o1'), submitted('dealsmart', 'o2')], {
    maxPolls: 5, intervalMs: 30_000, sleep: async (ms) => { waits.push(ms); },
  });
  assert.deepEqual(out.map((o) => [o.final, o.polls]), [['delivered', 2], ['delivered', 3]]);
  assert.deepEqual(waits, [15 * MINUTE_MS, 30_000]);
});

test('a stopped follow-up reports its open orders still_open with the time each is due', async () => {
  const { rt, steps } = fakeRt({ dealsmart: [{ status: 'confirmed', etaMinutes: 4 * 1440 }] });
  const stop = new AbortController();
  const now = () => Date.parse('2031-01-05T03:30:00.000Z');
  const out = await followUp(rt, [submitted('dealsmart', 'o2')], { maxPolls: 5, intervalMs: 0, sleep: async () => stop.abort(), now, stop: stop.signal });
  assert.deepEqual(out, [{ storeId: 'dealsmart', orderId: 'o2', final: 'still_open', polls: 1 }]);
  const dueAt = '2031-01-09T03:30:00.000Z';
  assert.deepEqual(steps.map((s) => [s.title, s.data.dueAt]), [['order_status', dueAt], ['followup_poll_limit', dueAt]]);
});

test('an order whose store gives no ETA ends still_open with no due time', async () => {
  const { rt, steps } = fakeRt({ instamart: [{ status: 'placed' }] });
  await followUp(rt, [submitted('instamart', 'o1')], { maxPolls: 1, intervalMs: 0, sleep: noWait });
  const limit = steps.find((s) => s.title === 'followup_poll_limit');
  assert.ok(limit && !('dueAt' in limit.data));
});

test('both mock stores deliver on the injected clock, whatever Date.now says', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'alfred-test-'));
  let now = Date.parse('2031-01-05T03:30:00.000Z');
  const state = new InstamartState(join(dir, 'instamart.db'));
  const catalog = instamartCatalog(join(ROOT, 'data', 'catalog', 'instamart.json'));
  const instamart = new InstamartStore(state, catalog, () => now);
  const deals = new DealsMartState(join(dir, 'dealsmart.db'), dealsCatalog(join(ROOT, 'data', 'catalog', 'deals.json')), () => now);
  t.after(() => { state.close(); deals.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  const v = catalog.products.flatMap((p) => p.variations).find((x) => x.stock > 5 && x.price.offerPrice >= 200)!;
  instamart.updateCart({ items: [{ spinId: v.spinId, skuId: v.skuId, quantity: 1 }] });
  const im = instamart.checkout({ addressId: instamart.getAddresses().resolution.defaultAddressId! }).orderId;
  deals.updateCart({ items: [{ productId: 'D2001', quantity: 1 }] });
  const dm = deals.placeOrder().orderId;
  assert.deepEqual([instamart.trackOrder({ orderId: im }).etaMinutes, deals.orderStatus({ orderId: dm }).etaMinutes], [15, 2 * 1440]);
  now += 15 * MINUTE_MS;
  assert.equal(instamart.trackOrder({ orderId: im }).status.statusMessage, 'Delivered');
  assert.equal(deals.orderStatus({ orderId: dm }).status, 'CONFIRMED');
  now += 2 * DAY_MS;
  assert.equal(deals.orderStatus({ orderId: dm }).status, 'DELIVERED');
});

test('three orders share the 60-call budget: each is polled at most 20 times', async () => {
  const { rt, calls } = fakeRt({ instamart: [{ status: 'placed' }], dealsmart: [{ status: 'placed' }], other: [{ status: 'placed' }] });
  const out = await followUp(rt, [submitted('instamart', 'o1'), submitted('dealsmart', 'o2'), submitted('other', 'o3')], { maxPolls: 25, calls: 60, intervalMs: 0, sleep: noWait });
  assert.deepEqual(out.map((o) => o.polls), [20, 20, 20]);
  assert.equal(calls.length, 60);
  const one = fakeRt({ instamart: [{ status: 'placed' }] });
  assert.deepEqual((await followUp(one.rt, [submitted('instamart', 'o1')], { maxPolls: 25, calls: 60, intervalMs: 0, sleep: noWait })).map((o) => o.polls), [25]);
});

test('a kill during a followed sleep ends the follow-up aborted at once', async () => {
  const { rt, steps, controller } = fakeRt({ dealsmart: [{ status: 'confirmed', etaMinutes: 4 * 1440 }] });
  // A live owner holding the week: the sleep would never end on its own.
  const held = followClock(() => JSON.stringify({ simMs: Date.parse('2031-01-05T03:30:00.000Z'), wallMs: Date.now(), rate: 0 }));
  const started = Date.now();
  setTimeout(() => controller.abort(), 100);
  const out = await followUp(rt, [submitted('dealsmart', 'o2')], { maxPolls: 25, intervalMs: 30_000, sleep: held.sleep, now: held.now });
  assert.deepEqual(out, [{ storeId: 'dealsmart', orderId: 'o2', final: 'aborted', polls: 1 }]);
  assert.ok(Date.now() - started < 1000, `took ${Date.now() - started} ms`);
  assert.ok(!steps.some((s) => s.title === 'followup_poll_limit'));
});

test('an endless ETA is no ETA', async () => {
  const { rt, steps } = fakeRt({ dealsmart: [{ status: 'confirmed', etaMinutes: Infinity }] });
  const waits: number[] = [];
  await followUp(rt, [submitted('dealsmart', 'o2')], { maxPolls: 2, intervalMs: 30_000, sleep: async (ms) => { waits.push(ms); } });
  assert.deepEqual(waits, [30_000]);
  assert.ok(steps.every((s) => !('dueAt' in s.data)));
});
