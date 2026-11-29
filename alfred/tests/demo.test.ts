import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PacedClock, tallyOrders } from '../src/commands/demo.ts';
import { storeCart } from '../src/domain/cart.ts';
import { Session } from '../src/domain/schemas.ts';
import { sleep } from '../src/core/util.ts';

const START = '2026-11-29T03:30:00.000Z';

test('the paced clock stands still while its gate holds, then moves one step', async () => {
  let hold = true;
  const clock = new PacedClock(START, 1e9, async () => { while (hold) await sleep(5); return true; });
  const step = clock.sleep(60_000);
  await sleep(50);
  assert.equal(clock.now(), Date.parse(START));
  hold = false;
  await step;
  assert.equal(clock.now(), Date.parse(START) + 60_000);
});

test('the paced clock tells what it showed at an earlier wall-clock moment', async () => {
  const before = Date.now();
  const clock = new PacedClock(START, 1e9, async () => false);
  await sleep(20);
  const first = Date.now();
  await sleep(20);
  await clock.sleep(60_000);
  await sleep(20);
  await clock.sleep(60_000);
  assert.equal(clock.at(before - 1000), Date.parse(START));
  assert.equal(clock.at(first), Date.parse(START));
  assert.equal(clock.at(Date.now() + 1000), Date.parse(START) + 120_000);
});

const line = (storeId: string, productId: string) => ({ storeId, productId, name: productId, qty: 1, unitPrice: 100 });
const saved = (id: string, carts: ReturnType<typeof storeCart>[], submittedAt: string[], status = 'submitted') => Session.parse({
  id, runId: 'run_1', weekStart: '2026-11-29', status: submittedAt.length ? 'submitted' : 'ready', needs: [], adjustments: [], carts, decisions: [],
  comboHash: 'combo_1', minutesSaved: 0,
  results: submittedAt.map((storeId) => (status === 'submitted' ? { storeId, status, orderId: `ord_${storeId}` } : { storeId, status, detail: 'declined' })),
});

test('orders approved from the phone count, because the tally reads the saved sessions', () => {
  // As the HTTP approve route leaves them: nothing in the demo script saw these approvals happen.
  const sunday = saved('ses_1', [storeCart('instamart', [line('instamart', 'P1')]), storeCart('dealsmart', [line('dealsmart', 'D1')])], ['instamart', 'dealsmart']);
  const deal = saved('mid_1', [storeCart('dealsmart', [line('dealsmart', 'D2015')])], ['dealsmart']);
  const ignored = saved('mid_2', [storeCart('instamart', [line('instamart', 'P2')])], []);
  assert.deepEqual(tallyOrders(sunday, [deal, ignored]), {
    orders: { sunday: { instamart: 1, dealsmart: 1 }, midweek: { dealsmart: 1 } },
    midweek: [{ sessionId: 'mid_1', productIds: ['D2015'], ordered: true }, { sessionId: 'mid_2', productIds: ['P2'], ordered: false }],
  });
});

test('a failed or handed-off store is not counted as ordered', () => {
  const failed = saved('mid_3', [storeCart('dealsmart', [line('dealsmart', 'D2015')])], ['dealsmart'], 'failed');
  const handed = saved('mid_4', [storeCart('instamart', [line('instamart', 'P3')])], ['instamart'], 'handed_off');
  const tally = tallyOrders(undefined, [failed, handed]);
  assert.deepEqual(tally.orders.midweek, {});
  assert.deepEqual(tally.midweek.map((m) => m.ordered), [false, false]);
});

test('no Sunday session means no Sunday orders', () => {
  assert.deepEqual(tallyOrders(undefined, []), { orders: { sunday: {}, midweek: {} }, midweek: [] });
});
