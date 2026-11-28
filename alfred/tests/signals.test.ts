import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Db } from '../src/core/db.ts';
import type { FitnessDay, PantryItem } from '../src/domain/schemas.ts';
import { calendarChanges, calendarDiff, dealHit, dealUrgent, runOutBeforeSunday, Signal, workloadSpikes } from '../src/domain/signals.ts';

const MONDAY = '2026-11-30T09:00:00+05:30';
const NEXT_SUNDAY = '2026-12-06T09:00:00+05:30';

/** Consecutive days from 2026-12-01 with the given exercise minutes. */
const days = (...minutes: number[]): FitnessDay[] => minutes.map((exerciseMinutes, i) => ({
  date: `2026-12-${String(i + 1).padStart(2, '0')}`, steps: 5000, sleepMinutes: 420, exerciseMinutes, activeKcal: 300,
}));
const spikeDates = (list: FitnessDay[]) => workloadSpikes(list).map((s) => s.key);

test('a workload spike is a day over 1.5 times the mean of the days before it', () => {
  assert.deepEqual(workloadSpikes(days(40, 40, 40, 61)), [{
    kind: 'workload_spike', key: 'workload_spike:2026-12-04', urgent: false,
    data: { date: '2026-12-04', exerciseMinutes: 61, meanMinutes: 40 },
  }]);
  assert.deepEqual(spikeDates(days(40, 40, 40, 60)), []);
});

test('a workload spike needs three earlier days inside the week before it', () => {
  assert.deepEqual(spikeDates(days(40, 40, 120)), []);
  assert.deepEqual(spikeDates([]), []);
  const [a, b, c, d] = days(40, 40, 40, 120);
  // Eight days after the first record only two of the three are still in the window.
  assert.deepEqual(spikeDates([a!, b!, c!, { ...d!, date: '2026-12-09' }]), []);
  assert.deepEqual(spikeDates([a!, b!, c!, { ...d!, date: '2026-12-08' }]), ['workload_spike:2026-12-08']);
});

test('the calendar diff reports added, removed and re-dated events by id', () => {
  const event = (id: string, start: string, end = start) => ({ id, start, end });
  const prev = [event('same', '2026-12-01'), event('moved', '2026-12-02'), event('longer', '2026-12-03'), event('gone', '2026-12-04')];
  const next = [event('same', '2026-12-01'), event('moved', '2026-12-05'), event('longer', '2026-12-03', '2026-12-04'), event('new', '2026-12-05')];
  assert.deepEqual(calendarDiff(prev, next), { added: ['new'], removed: ['gone'], changed: ['moved', 'longer'] });
  assert.deepEqual(calendarChanges(0, prev, prev), []);
  assert.notEqual(calendarChanges(0, prev, next)[0]!.key, calendarChanges(2, prev, next)[0]!.key);
});

test('a pantry item is signalled only if it runs out before Sunday, urgently from two days before', () => {
  // Monday 09:00 IST is exactly six days before the next Sunday 09:00.
  const item = (ingredientId: string, qty: number, dailyUse = 10): PantryItem => ({ ingredientId, qty, unit: 'g', dailyUse, coverDays: 7 });
  const found = runOutBeforeSunday(
    [item('on_sunday', 60), item('just_before', 59), item('almost_urgent', 41), item('urgent', 40), item('unused', 5, 0)], MONDAY);
  assert.deepEqual(found.map((s) => [s.key, s.urgent]), [
    ['runs_out_before_sunday:just_before:2026-12-06', false],
    ['runs_out_before_sunday:almost_urgent:2026-12-06', false],
    ['runs_out_before_sunday:urgent:2026-12-06', true],
  ]);
  assert.deepEqual(found[2]!.data, { ingredientId: 'urgent', daysLeft: 4 });
});

test('a deal is urgent only while open and ending before the next Sunday 09:00', () => {
  assert.equal(dealUrgent('2026-12-06T08:59:59+05:30', MONDAY), true);
  assert.equal(dealUrgent(NEXT_SUNDAY, MONDAY), false);
  assert.equal(dealUrgent(MONDAY, MONDAY), false);
  const data = { productId: 'D1', storeId: 'dealsmart', price: 999 };
  assert.deepEqual(dealHit(data, MONDAY), { kind: 'deal_hit', key: 'deal_hit:D1:999', urgent: false, data });
  const ending = dealHit({ ...data, endsAt: '2026-12-02T23:59:00+05:30' }, MONDAY);
  assert.deepEqual([ending.key, ending.urgent], ['deal_hit:D1:2026-12-02T23:59:00+05:30', true]);
});

test('a duplicate key is ignored and a handled signal leaves the queue', () => {
  const db = new Db(':memory:');
  const signal = { ...dealHit({ productId: 'D1', storeId: 'dealsmart', price: 999 }, MONDAY),
    id: 'sig_1', at: '2026-11-30T03:30:00.000Z', source: 'deals.watch' };
  assert.equal(db.addSignal(signal), true);
  assert.equal(db.addSignal({ ...signal, id: 'sig_2' }), false);
  assert.deepEqual(db.unhandledSignals().map((row) => Signal.parse(row)), [signal]);
  db.markSignal('sig_1', 'queued');
  db.markSignal('sig_1', 'midweek');
  assert.deepEqual(db.unhandledSignals(), []);
  assert.equal(db.get<{ handled_by: string }>('SELECT handled_by FROM signals')!.handled_by, 'queued');
  assert.equal(db.addSignal({ ...signal, id: 'sig_3' }), false);
  db.close();
});

test('a stored signal with the wrong data for its kind does not parse', () => {
  const row = { id: 'sig_1', at: '2026-11-30T03:30:00.000Z', source: 'x', key: 'k', urgent: false };
  assert.equal(Signal.safeParse({ ...row, kind: 'workload_spike', data: { ingredientId: 'curd', daysLeft: 1 } }).success, false);
  assert.equal(Signal.safeParse({ ...row, kind: 'unknown', data: {} }).success, false);
});
