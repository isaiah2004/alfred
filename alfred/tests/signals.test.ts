import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pantryTick } from '../src/agent/jobs/pantrytick.ts';
import { loadWeekInputs, WEEK_PARSERS } from '../src/agent/inputs.ts';
import { sync, type ScriptRt } from '../src/agent/jobs/sync.ts';
import { Db } from '../src/core/db.ts';
import type { FitnessDay, PantryItem } from '../src/domain/schemas.ts';
import { calendarChanges, calendarDiff, dealHit, dealUrgent, runOutBeforeSunday, Signal, workloadSpikes } from '../src/domain/signals.ts';
import { buildNeeds, WEEK_STAGES } from '../src/domain/week.ts';
import { loadCatalog } from '../src/stores/dealsmart/catalog.ts';
import { DealsMartState } from '../src/stores/dealsmart/state.ts';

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
  db.markSignal('sig_1', 'noted');
  db.markSignal('sig_1', 'midweek');
  assert.deepEqual(db.unhandledSignals(), []);
  assert.equal(db.get<{ handled_by: string }>('SELECT handled_by FROM signals')!.handled_by, 'noted');
  assert.equal(db.addSignal({ ...signal, id: 'sig_3' }), false);
  db.close();
});

test('a queued signal is listed until the Sunday run folds it in, and nothing else re-handles', () => {
  const db = new Db(':memory:');
  db.addSignal({ id: 's1', at: MONDAY, kind: 'workload_spike', source: 'fitness.sync', key: 'k1', urgent: false, data: { date: '2026-11-30', exerciseMinutes: 120, meanMinutes: 30 } });
  db.markSignal('s1', 'queued');
  assert.deepEqual(db.queuedSignals().map((s) => s.id), ['s1']);
  db.markSignal('s1', 'weekly');
  db.markSignal('s1', 'noted');
  assert.deepEqual(db.queuedSignals(), []);
  assert.equal(db.get<{ handled_by: string }>('SELECT handled_by FROM signals WHERE id=?', 's1')?.handled_by, 'weekly');
  db.close();
});

test('a stored signal with the wrong data for its kind does not parse', () => {
  const row = { id: 'sig_1', at: '2026-11-30T03:30:00.000Z', source: 'x', key: 'k', urgent: false };
  assert.equal(Signal.safeParse({ ...row, kind: 'workload_spike', data: { ingredientId: 'curd', daysLeft: 1 } }).success, false);
  assert.equal(Signal.safeParse({ ...row, kind: 'unknown', data: {} }).success, false);
});

const DATA = join(import.meta.dirname, '..', 'data');
const ROLLER = { productId: 'D2003', price: 1299, stock: 4, endsAt: '2026-12-02T23:59:00+05:30' };
// Above its wishlist target, so it is watched but not signalled.
const ALMONDS = { productId: 'D2017', price: 999, stock: 4 };

const fakeSearch = (query: unknown): unknown[] => (query === 'foam roller' ? [ROLLER] : query === 'california almonds' ? [ALMONDS] : []);

function fakeRt(now: string, search = fakeSearch) {
  const abort = new AbortController();
  const calls: string[] = [];
  const steps: Array<Record<string, unknown>> = [];
  const rt: ScriptRt = {
    signal: abort.signal,
    params: { now },
    async call(name, args) {
      calls.push(name);
      return { ok: true, result: { products: search(args.query) } };
    },
    step: (title, data) => { if (title === 'script') steps.push(data); },
  };
  return { rt, abort, calls, steps };
}

test('over the demo week sync signals the Monday deal, the Tuesday spike and the Thursday dinner, each once', async (t) => {
  const sink = new Db(':memory:');
  const catalog = loadCatalog(join(DATA, 'catalog', 'deals.json'));
  const store = new DealsMartState(':memory:', catalog);
  t.after(() => { sink.close(); store.close(); });
  assert.deepEqual(catalog.products.filter((p) => p.endsAt).map((p) => p.id), ['D2015']);
  const added: unknown[] = [];
  for (const date of ['2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-03']) {
    if (date === '2026-11-30') store.setPrice('D2015', 2299);
    const { rt, calls, steps } = fakeRt(`${date}T09:00:00+05:30`, (query) => store.search({ query: String(query) }).products);
    assert.equal((await sync(rt, { sink, dataDir: DATA })).state, 'completed');
    assert.deepEqual(calls, ['dealsmart.search', 'dealsmart.search', 'dealsmart.search']);
    added.push(steps.map((s) => s.signals));
  }
  // Per run: fitness.sync, calendar.sync, deals.watch, frontpage.build.
  // Sunday already has two wishlist items at target with no end date; only the Monday deal is urgent.
  assert.deepEqual(added, [[0, 0, 2, 0], [0, 0, 1, 0], [1, 0, 0, 0], [0, 0, 0, 0], [0, 1, 0, 0], [0, 0, 0, 0]]);
  const found = sink.unhandledSignals().map((row) => Signal.parse(row));
  assert.deepEqual(found.filter((s) => s.urgent || s.kind !== 'deal_hit').map((s) => [s.source, s.urgent, s.data]), [
    ['deals.watch', true, { productId: 'D2015', storeId: 'dealsmart', price: 2299, endsAt: '2026-12-02T23:59:00+05:30', wishId: 'whey', query: 'whey protein' }],
    ['fitness.sync', false, { date: '2026-12-01', exerciseMinutes: 120, meanMinutes: 37 }],
    ['calendar.sync', false, { added: ['guests-20261212@calendar.alfred.local'], removed: [], changed: [] }],
  ]);
});

test('the next Sunday session scales up for the dinner added on Thursday, which clashes with no trip', () => {
  const { inputs, ingredients } = loadWeekInputs(DATA, '2026-12-07', WEEK_PARSERS, NEXT_SUNDAY);
  const dinner = inputs.calendar.find((e) => e.id === 'guests-20261212@calendar.alfred.local')!;
  assert.ok(inputs.calendar.filter((e) => e.kind === 'away').every((trip) => dinner.start < trip.start || dinner.start > trip.end));
  assert.ok(buildNeeds(inputs, ingredients, WEEK_STAGES).adjustments.some((a) => a.rule === 'guests_scale_up'));
});

test('a failing script is recorded on its step and the others still run', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'alfred-test-'));
  const sink = new Db(':memory:');
  t.after(() => { sink.close(); rmSync(dataDir, { recursive: true, force: true }); });
  mkdirSync(join(dataDir, 'week'));
  writeFileSync(join(dataDir, 'week', 'calendar.ics'), 'BEGIN:VCALENDAR');
  writeFileSync(join(dataDir, 'week', 'wishlist.json'), JSON.stringify([{ id: 'roller', query: 'foam roller', targetPrice: 1399 }]));
  const { rt, steps } = fakeRt(MONDAY);
  assert.deepEqual(await sync(rt, { sink, dataDir }), { state: 'failed_safe', reason: '1 new signals; failed: fitness.sync, calendar.sync' });
  assert.deepEqual(steps.map((s) => [s.name, s.signals, (s.error as { code: string } | undefined)?.code]), [
    ['fitness.sync', 0, 'INVALID_ARGS'], ['calendar.sync', 0, 'INVALID_ARGS'], ['deals.watch', 1, undefined], ['frontpage.build', 0, undefined],
  ]);
  assert.equal(sink.getControl('calendar_snapshot'), undefined);
});

test('a malformed feed row is dropped and a corrupt calendar snapshot re-baselines', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'alfred-test-'));
  const sink = new Db(':memory:');
  t.after(() => { sink.close(); rmSync(dataDir, { recursive: true, force: true }); });
  mkdirSync(join(dataDir, 'week'));
  mkdirSync(join(dataDir, 'feed'));
  const day = (date: string, exerciseMinutes: number) => ({ date, steps: 5000, sleepMinutes: 420, exerciseMinutes, activeKcal: 300 });
  writeFileSync(join(dataDir, 'feed', 'fitness.json'), JSON.stringify([day('2026-11-27', 30), { date: 'junk' }, day('2026-11-28', 30), day('2026-11-29', 30), day('2026-11-30', 120)]));
  writeFileSync(join(dataDir, 'week', 'calendar.ics'), 'BEGIN:VCALENDAR\nEND:VCALENDAR\n');
  writeFileSync(join(dataDir, 'week', 'pantry.json'), JSON.stringify([{ ingredientId: 'milk', qty: -1, unit: 'ml', dailyUse: 1 }]));
  sink.setControl('calendar_snapshot', '{not json');
  const { rt, steps } = fakeRt(MONDAY);
  await sync(rt, { sink, dataDir });
  assert.deepEqual(steps.slice(0, 2).map((s) => [s.name, s.signals, s.error]), [['fitness.sync', 1, undefined], ['calendar.sync', 0, undefined]]);
  assert.equal(JSON.parse(sink.getControl('calendar_snapshot') ?? '{}').rev, 0);
  const tick = fakeRt(MONDAY);
  await pantryTick(tick.rt, { sink, dataDir });
  assert.deepEqual(tick.steps.map((s) => [s.signals, s.error]), [[0, undefined]]);
});

test('pantry tick signals what runs out before Sunday without calling a tool', async (t) => {
  const sink = new Db(':memory:');
  t.after(() => sink.close());
  const { rt, calls, steps } = fakeRt('2026-11-30T06:00:00+05:30');
  await pantryTick(rt, { sink, dataDir: DATA });
  await pantryTick(rt, { sink, dataDir: DATA });
  assert.deepEqual(steps.map((s) => s.signals), [1, 0]);
  assert.equal(sink.unhandledSignals().filter((s) => s.urgent).length, 1);
  assert.deepEqual(calls, []);
});

test('a script job refuses a missing time and does nothing once aborted', async (t) => {
  const sink = new Db(':memory:');
  t.after(() => sink.close());
  await assert.rejects(sync(fakeRt('today').rt, { sink, dataDir: DATA }), { code: 'INVALID_ARGS' });
  const { rt, abort, calls, steps } = fakeRt(MONDAY);
  abort.abort();
  await assert.rejects(sync(rt, { sink, dataDir: DATA }), { name: 'AbortError' });
  assert.deepEqual([calls, steps, sink.unhandledSignals()], [[], [], []]);
});

test('calendar.sync names an event the parser refused in the trace instead of dropping it silently', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'alfred-test-'));
  const sink = new Db(':memory:');
  t.after(() => { sink.close(); rmSync(dataDir, { recursive: true, force: true }); });
  mkdirSync(join(dataDir, 'week'));
  writeFileSync(join(dataDir, 'week', 'calendar.ics'), [
    'BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:offsite', 'SUMMARY:Offsite', 'DTSTART:20260230T100000Z', 'DTEND:20260230T110000Z', 'END:VEVENT', 'END:VCALENDAR',
  ].join('\r\n'));
  const { rt } = fakeRt(MONDAY);
  const titles: Array<[string, unknown]> = [];
  const step = rt.step;
  rt.step = (title, data) => { titles.push([title, data?.events]); step(title, data); };
  await sync(rt, { sink, dataDir });
  const skipped = titles.find(([title]) => title === 'calendar_skipped');
  assert.ok(skipped, 'a calendar_skipped step is written');
  assert.match(String((skipped[1] as string[])[0]), /^offsite: /);
});
