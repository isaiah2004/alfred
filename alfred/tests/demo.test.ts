import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PacedClock } from '../src/commands/demo.ts';
import { checkWeek, tallyOrders, type WeekFacts } from '../src/commands/demoweek.ts';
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

const FINAL_SUNDAY = Date.parse('2026-12-06T03:30:00.000Z');
const SUNDAY_APPROVAL = Date.parse('2026-11-29T03:31:00.000Z');
const week = (over: Partial<WeekFacts> = {}): WeekFacts => ({
  sundayStores: ['instamart', 'dealsmart'], deal: { productId: 'D2015', midweek: true, from: Date.parse('2026-11-29T18:30:00.000Z'), to: Date.parse('2026-12-02T18:30:00.000Z') },
  orders: { sunday: { instamart: 1, dealsmart: 1 }, midweek: { dealsmart: 1 } }, midweek: [{ sessionId: 'mid_1', productIds: ['D2015'], ordered: true }],
  queued: { calendar_changed: 1 }, folded: 1, queuedLeft: [], traces: { total: 300, broken: 0 }, failedApprovals: [], kills: [], finalKilled: false, sundayBy: SUNDAY_APPROVAL, ...over,
});

test('a kill during the final Sunday run is explained, not failed, and counts the orders that stand', () => {
  // The killed weekly run saved no session, so nothing was folded and the calendar change is still queued.
  const r = checkWeek(week({ folded: 0, queuedLeft: ['calendar_changed'], kills: [FINAL_SUNDAY], finalKilled: true }));
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.explained, ["Alfred was switched off during Sunday's run. Nothing was saved, as designed. 3 orders from earlier in the week stand."]);
});

test('a kill does not hide a failure it cannot explain', () => {
  const r = checkWeek(week({ queued: {}, folded: 0, traces: { total: 300, broken: 2 }, kills: [FINAL_SUNDAY], finalKilled: true }));
  assert.deepEqual(r.problems, ['the calendar change was never queued', '2 of 300 traces failed to verify']);
  assert.equal(r.explained.length, 1);
});

test('a missed deal top-up fails unless Alfred was switched off while the deal was on', () => {
  const missed = { midweek: [], orders: { sunday: { instamart: 1, dealsmart: 1 }, midweek: {} } };
  assert.deepEqual(checkWeek(week({ ...missed, kills: [FINAL_SUNDAY] })).problems, ['expected one ordered mid-week session for D2015, got 0 staged, 0 ordered']);
  const r = checkWeek(week({ ...missed, kills: [Date.parse('2026-12-01T06:00:00.000Z')] }));
  assert.deepEqual(r, { problems: [], explained: ['Alfred was switched off while the D2015 deal was on. That top-up was stopped, as designed.'] });
});

const noSunday = { orders: { sunday: {}, midweek: { dealsmart: 1 } } };
const refused = (byKill: boolean, error = 'kill_all is on') => ({ failedApprovals: [{ id: 'ses_1', error, at: SUNDAY_APPROVAL, byKill }] });

test('a kill during the first Sunday approval explains the refused approval and the missing orders', () => {
  const r = checkWeek(week({ ...noSunday, ...refused(true), kills: [SUNDAY_APPROVAL] }));
  assert.deepEqual(r, { problems: [], explained: ["Alfred was switched off during the first Sunday's run. No order went to instamart or dealsmart, as designed."] });
});

test('missing first-Sunday orders still fail when the only kill came after the approval', () => {
  const missing = ['expected 1 first-Sunday order at instamart, got 0', 'expected 1 first-Sunday order at dealsmart, got 0'];
  assert.deepEqual(checkWeek(week({ ...noSunday, kills: [FINAL_SUNDAY], finalKilled: true })).problems, missing);
  assert.deepEqual(checkWeek(week({ ...noSunday, kills: [Date.parse('2026-11-29T16:30:00.000Z')] })).problems, missing);
});

test('an approval that failed with kill_all on still fails if no kill was recorded at that moment', () => {
  assert.deepEqual(checkWeek(week(refused(true))).problems, ['approving ses_1 failed: kill_all is on']);
  assert.deepEqual(checkWeek(week({ ...refused(false, 'store down'), kills: [SUNDAY_APPROVAL] })).problems, ['approving ses_1 failed: store down']);
});

test('a kill never excuses a store that got more than one first-Sunday order', () => {
  const r = checkWeek(week({ orders: { sunday: { instamart: 2 }, midweek: {} }, kills: [SUNDAY_APPROVAL] }));
  assert.deepEqual(r.problems, ['expected 1 first-Sunday order at instamart, got 2']);
  assert.deepEqual(r.explained, ["Alfred was switched off during the first Sunday's run. No order went to dealsmart, as designed."]);
});
