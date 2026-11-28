import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allowedActions, fallbackAction, foldSignals, signalNeed, type SignalStore } from '../src/domain/checkin.ts';
import type { Signal } from '../src/domain/signals.ts';
import { checkinJob, type CheckinDeps } from '../src/agent/jobs/checkin.ts';
import { weeklyJob, type WeeklyRt } from '../src/agent/jobs/weekly.ts';
import { Session, type CalendarEvent, type WeekInputs } from '../src/domain/schemas.ts';
import type { ToolOutcome } from '../src/core/runner.ts';

// Monday 09:00 IST; the next Sunday session is 2026-12-06T03:30Z, six days away.
const NOW = '2026-11-30T03:30:00Z';
const deal = (id: string, endsAt: string): Signal => ({ id, kind: 'deal_hit', at: NOW, source: 'test', key: id, urgent: true,
  data: { productId: 'D1', storeId: 'dealsmart', price: 2999, endsAt, wishId: 'shoes', query: 'running shoes' } });
// The cast lets a test hand the rules data that does not match its kind.
const signal = (id: string, kind: Signal['kind'], data: unknown = {}) =>
  ({ id, kind, at: NOW, source: 'test', key: id, urgent: false, data }) as Signal;

test('wait_loses_value allows mid-week only for a deal ending before Sunday 09:00 IST', () => {
  assert.deepEqual(allowedActions(deal('a', '2026-12-06T03:29:59Z'), NOW), ['midweek', 'queue', 'note']);
  assert.deepEqual(allowedActions(deal('a', '2026-12-06T03:30:00Z'), NOW), ['queue', 'note']);
  assert.deepEqual(allowedActions(deal('a', new Date(Date.parse(NOW) - 1000).toISOString()), NOW), ['queue', 'note']);
  assert.deepEqual(allowedActions(signal('a', 'deal_hit', { productId: 'D1', storeId: 'dealsmart', price: 1 }), NOW), ['queue', 'note']);
  assert.deepEqual(allowedActions(signal('a', 'deal_hit', { productId: 'D1' }), NOW), ['queue', 'note']);
});

test('wait_loses_value allows mid-week only when an item runs out before the days to Sunday', () => {
  assert.deepEqual(allowedActions(signal('a', 'runs_out_before_sunday', { ingredientId: 'milk', daysLeft: 5.9 }), NOW), ['midweek', 'queue', 'note']);
  assert.deepEqual(allowedActions(signal('a', 'runs_out_before_sunday', { ingredientId: 'milk', daysLeft: 6 }), NOW), ['queue', 'note']);
  assert.deepEqual(allowedActions(signal('a', 'workload_spike'), NOW), ['queue', 'note']);
});

test('the keyless fallback buys mid-week if allowed, queues plan changes and notes the rest', () => {
  assert.equal(fallbackAction(deal('a', '2026-12-02T12:00:00Z'), ['midweek', 'queue', 'note']), 'midweek');
  assert.equal(fallbackAction(signal('a', 'calendar_changed'), ['queue', 'note']), 'queue');
  assert.equal(fallbackAction(signal('a', 'workload_spike'), ['queue', 'note']), 'queue');
  assert.equal(fallbackAction(deal('a', '2026-12-09T12:00:00Z'), ['queue', 'note']), 'note');
});

test('signalNeed turns a deal into its wishlist need and a run-out into one pack', () => {
  const d = signalNeed(deal('a', '2026-12-02T12:00:00Z'))!;
  assert.deepEqual([d.storeId, d.need.id, d.need.source, d.need.item, d.need.maxPrice], ['dealsmart', 'need_wish_shoes', 'wishlist', 'running shoes', 2999]);
  const r = signalNeed(signal('b', 'runs_out_before_sunday', { ingredientId: 'milk', daysLeft: 2 }))!;
  assert.deepEqual([r.storeId, r.need.id, r.need.qty], ['instamart', 'need_mid_milk', 1]);
  assert.equal(signalNeed(signal('c', 'calendar_changed', { added: [], removed: [], changed: [] })), undefined);
});

const dealsResult = { products: [{ productId: 'D1', title: 'Shoes', brand: 'Stride', price: 2999, mrp: 3999, stock: 2 }] };

function memoryStore(unhandled: Signal[], queued: Signal[] = []) {
  const marks: Array<[string, string]> = [];
  const store: SignalStore = {
    unhandled: () => unhandled.filter((s) => !marks.some(([id]) => id === s.id)),
    queued: () => queued,
    mark: (id, by) => { marks.push([id, by]); },
  };
  return { store, marks };
}

let busyCart: unknown[] = [];
function fakeRt(abortOn?: string) {
  const ctrl = new AbortController();
  const steps: Array<{ title: string; data: Record<string, unknown> }> = [];
  const calls: Array<{ name: string; args: unknown }> = [];
  const rt: WeeklyRt = {
    runId: 'run_test', signal: ctrl.signal,
    step: (title, data = {}) => { steps.push({ title, data }); },
    call: async (name, args): Promise<ToolOutcome> => {
      calls.push({ name, args });
      if (name === abortOn) ctrl.abort();
      return { ok: true, result: name.endsWith('.search') ? dealsResult : name.endsWith('.get_cart') ? { lines: busyCart } : {} };
    },
  };
  return { rt, steps, calls, titles: () => steps.map((s) => s.title) };
}

async function runCheckin(signals: Signal[], overrides: Partial<CheckinDeps> = {}, abortOn?: string) {
  const f = fakeRt(abortOn);
  const m = memoryStore(signals);
  const saved: Session[] = [];
  const result = await checkinJob({ now: NOW, signals: m.store, sink: { save: (s) => { saved.push(s); } },
    caps: { perStore: 5000, combo: 12000, budget: 4500 }, memory: {}, ...overrides })(f.rt);
  return { ...f, ...m, saved, result };
}

test('a check-in with no signals writes one step and makes no call', async () => {
  let asked = 0;
  const r = await runCheckin([], { choose: async () => { asked++; return 'note'; } });
  assert.deepEqual(r.titles(), ['nothing_new']);
  assert.deepEqual([r.calls.length, asked, r.result.state], [0, 0, 'completed']);
});

test('a model answering a disallowed or malformed action falls back to the rules', async () => {
  const views: unknown[] = [];
  const r = await runCheckin([signal('cal', 'calendar_changed'), signal('spike', 'workload_spike'), deal('far', '2026-12-09T00:00:00Z')],
    { choose: async (v) => {
      views.push(v);
      if (views.length === 3) throw new Error('provider down');
      return views.length === 1 ? 'midweek' : { action: 'note' };
    } });
  assert.deepEqual(r.marks, [['cal', 'queued'], ['spike', 'queued'], ['far', 'noted']]);
  assert.deepEqual(views[0], { signalId: 'cal', kind: 'calendar_changed', urgent: false, allowed: ['queue', 'note'], daysToSunday: 6 });
  assert.equal(r.calls.length, 0);
  assert.deepEqual(r.steps.at(-1), { title: 'checkin_done', data: { usedModel: true, handled: { midweek: 0, queue: 2, note: 1 } } });
});

test('a model choice inside the allowed set is used', async () => {
  const r = await runCheckin([signal('cal', 'calendar_changed')], { choose: async () => 'note' });
  assert.deepEqual(r.marks, [['cal', 'noted']]);
  assert.equal(r.steps.find((s) => s.title === 'signal_noted')!.data.by, 'model');
});

test('a deal ending Wednesday stages a ready mid-week session with update_cart and no checkout', async () => {
  const r = await runCheckin([deal('sig1', '2026-12-02T12:00:00Z')]);
  assert.deepEqual(r.calls.map((c) => c.name), ['dealsmart.search', 'dealsmart.get_cart', 'dealsmart.update_cart']);
  assert.deepEqual(r.calls[2]!.args, { items: [{ productId: 'D1', quantity: 1 }] });
  const s = Session.parse(r.saved[0]);
  assert.deepEqual([s.id, s.status, s.carts[0]!.total, s.needs[0]!.id], ['mid_2026-11-30_sig1', 'ready', 2999, 'need_wish_shoes']);
  assert.deepEqual(r.marks, [['sig1', 'midweek']]);
  assert.equal(r.steps.find((s) => s.title === 'signal_handled')!.data.rule, 'wait_loses_value');
  assert.deepEqual(r.steps.at(-1)!.data, { usedModel: false, handled: { midweek: 1, queue: 0, note: 0 } });
});

test('a mid-week deal never overwrites a store cart that is already staged; it is queued instead', async () => {
  busyCart = [{ productId: 'X1', quantity: 2 }];
  try {
    const r = await runCheckin([deal('sig1', '2026-12-02T12:00:00Z')]);
    assert.deepEqual(r.calls.map((c) => c.name), ['dealsmart.search', 'dealsmart.get_cart']);
    assert.deepEqual(r.saved, []);
    assert.ok(r.steps.some((s) => s.title === 'store_cart_busy'));
    assert.deepEqual(r.marks, [['sig1', 'queued']]);
  } finally { busyCart = []; }
});

test('a calendar change is queued for Sunday without any call', async () => {
  const r = await runCheckin([signal('cal', 'calendar_changed', { added: ['ev1'], removed: [], changed: [] })]);
  assert.deepEqual([r.marks, r.calls.length, r.saved.length], [[['cal', 'queued']], 0, 0]);
});

test('the tool-call budget stops the run and leaves the rest unhandled', async () => {
  const wed = '2026-12-02T12:00:00Z';
  const r = await runCheckin([deal('a', wed), deal('b', wed), deal('c', wed)], { maxToolCalls: 3 });
  assert.equal(r.calls.length, 3);
  assert.deepEqual(r.marks, [['a', 'midweek']]);
  assert.deepEqual(r.steps.find((s) => s.title === 'budget_exhausted')!.data.left, 2);
  assert.equal(r.titles().at(-1), 'checkin_done');
});

test('the deadline stops the run before the next signal', async () => {
  let t = 0;
  const r = await runCheckin([signal('a', 'workload_spike'), signal('b', 'workload_spike')], { deadlineMs: 1000, clock: () => (t += 600) });
  assert.deepEqual(r.marks, [['a', 'queued']]);
  assert.ok(r.titles().includes('budget_exhausted'));
});

test('an abort through rt.signal makes no further calls and marks nothing', async () => {
  const r = await runCheckin([deal('a', '2026-12-02T12:00:00Z'), signal('cal', 'calendar_changed')], {}, 'dealsmart.search');
  assert.deepEqual([r.calls.length, r.marks.length, r.result.state, r.titles().at(-1)], [1, 0, 'killed', 'run_stopped']);
});

const event = (id: string): CalendarEvent => ({ id, title: 'Guests', start: '2026-12-03', end: '2026-12-03', kind: 'guests', guests: 2 });
const calendarChange = (id: string, removed: string[]) => signal(id, 'calendar_changed', { added: [], removed, changed: [] });

test('foldSignals drops removed events and turns deals into wishlist needs, ignoring bad data', () => {
  const inputs = { calendar: [event('old'), event('ev1')] } as WeekInputs;
  const out = foldSignals(inputs, [calendarChange('c', ['old']), deal('d', '2026-12-09T00:00:00Z'), signal('x', 'calendar_changed', 'junk')]);
  assert.deepEqual(out.inputs.calendar, [event('ev1')]);
  assert.deepEqual(out.needs.map((n) => [n.id, n.source, n.maxPrice]), [['need_wish_shoes', 'wishlist', 2999]]);
});

async function runWeekly(abortOn?: string) {
  const f = fakeRt(abortOn);
  const m = memoryStore([], [calendarChange('c', ['old']), deal('d', '2026-12-09T00:00:00Z')]);
  const seen: string[][] = [];
  const diet = { kcalPerDay: 1900, proteinGPerDay: 95, diet: 'vegetarian' as const, allergens: [], avoid: [], householdSize: 2, weeklyBudget: 4500 };
  const week: WeekInputs = { weekStart: '2026-11-30', calendar: [event('old'), event('ev1')], fitness: [], pantry: [], diet, wishlist: [], people: [] };
  const saved: Session[] = [];
  await weeklyJob(f.rt, { weekStart: '2026-11-30', loadInputs: () => ({ inputs: week, ingredients: [] }), signals: m.store,
    stages: { fitnessTargets: (d) => ({ diet: d, adjustments: [] }), isPerishable: () => () => false, pantryNeeds: () => [],
      dietNeeds: (_d, _i, needs) => ({ needs, adjustments: [] }),
      calendarAdjust: (needs, events) => { seen.push(events.map((e) => e.id)); return { needs, adjustments: [] }; } },
    sink: { save: (s) => { saved.push(s); } }, caps: { perStore: 5000, combo: 12000, budget: 4500 }, memory: {} });
  return { ...f, ...m, seen, saved };
}

test('the weekly job folds queued signals into its inputs and marks them once the session is saved', async () => {
  const r = await runWeekly();
  assert.deepEqual(r.seen, [['ev1']]);
  assert.deepEqual(r.saved[0]!.needs.map((n) => n.id), ['need_wish_shoes']);
  assert.deepEqual(r.marks, [['c', 'weekly'], ['d', 'weekly']]);
  assert.ok(r.titles().includes('signals_folded'));
});

test('a weekly run that saves no session leaves its queued signals for the next run', async () => {
  const r = await runWeekly('dealsmart.search');
  assert.deepEqual([r.saved.length, r.marks.length], [0, 0]);
});
