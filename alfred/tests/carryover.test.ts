import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { WEEK_PARSERS, loadWeekInputs } from '../src/agent/inputs.ts';
import { jobs, recordDelivery } from '../src/agent/jobs.ts';
import { pantryTick } from '../src/agent/jobs/pantrytick.ts';
import type { AgentRuntime } from '../src/agent/runtime.ts';
import { ROOT } from '../src/config.ts';
import { Db } from '../src/core/db.ts';
import { storeCart } from '../src/domain/cart.ts';
import { DELIVERIES_KEY, carryStages, parseDeliveries, restock, type Delivery } from '../src/domain/carryover.ts';
import type { Need, Session } from '../src/domain/schemas.ts';
import type { Signal } from '../src/domain/signals.ts';
import { WEEK_STAGES, buildNeeds } from '../src/domain/week.ts';
// @ts-expect-error: a browser module without types; its functions are pure.
import { activitySteps } from '../public/ui/activity-words.js';

const DATA = join(ROOT, 'data');
const SUNDAY = '2026-12-06T03:30:00.000Z';
const milk: Need = { id: 'need_pantry_toned_milk', source: 'pantry', item: 'toned_milk', qty: 300, unit: 'ml', reason: 'low', perishable: true };
const roller: Need = { id: 'need_wish_roller', source: 'wishlist', item: 'foam roller', qty: 1, unit: 'pc', reason: 'wish', perishable: false };

function sessionWith(id: string): Session {
  const carts = [
    storeCart('instamart', [{ storeId: 'instamart', productId: 'S1', name: 'Milk 500 ml', qty: 1, unitPrice: 30, needId: milk.id }]),
    storeCart('dealsmart', [{ storeId: 'dealsmart', productId: 'D1', name: 'Roller', qty: 1, unitPrice: 900, needId: roller.id }]),
  ];
  return { id, runId: 'run_w', weekStart: '2026-11-30', status: 'submitted', needs: [milk, roller], adjustments: [], carts, decisions: [],
    comboHash: 'c', minutesSaved: 0, results: [{ storeId: 'instamart', status: 'submitted', orderId: 'im_1' }, { storeId: 'dealsmart', status: 'submitted', orderId: 'dm_1' }] };
}

function memDb(t: TestContext): Db {
  const db = new Db(':memory:');
  t.after(() => db.close());
  return db;
}

/** Runs the follow-up job against stores that answer `delivered` on every poll; returns its trace steps. */
async function followUpDelivered(db: Db, sessionId: string) {
  const steps: Array<{ title: string } & Record<string, unknown>> = [];
  const rt = { runId: 'run_f', signal: new AbortController().signal, params: { sessionId },
    call: async () => ({ ok: true, result: { status: 'delivered' } }), step: (title: string, data: object) => { steps.push({ title, ...data }); } };
  const r = await jobs.followup!(rt as unknown as AgentRuntime, { db, dataDir: DATA, caps: { perStore: 4000, combo: 8000, budget: 8000 } });
  assert.equal(r.state, 'completed');
  return steps;
}

test('a delivered order updates the pantry once, across repeated polls and a re-run follow-up', async (t) => {
  const db = memDb(t);
  db.saveSession(sessionWith('ses_1'));
  const first = await followUpDelivered(db, 'ses_1');
  const again = await followUpDelivered(db, 'ses_1');
  const log = parseDeliveries(db.getControl(DELIVERIES_KEY));
  // Only the grocery line counts: the wishlist order is delivered but adds nothing to the pantry.
  assert.deepEqual(log.map((d) => [d.storeId, d.orderId, d.items]), [['instamart', 'im_1', [{ ingredientId: 'toned_milk', qty: 300, unit: 'ml' }]]]);
  assert.equal(recordDelivery(db, log[0]!), false);
  assert.deepEqual(first.filter((s) => s.title === 'pantry_restocked').map((s) => s.reason), ['Your Instamart order arrived, so I updated your pantry.']);
  assert.equal(again.filter((s) => s.title === 'pantry_restocked').length, 0);
  const pantry = restock([{ ingredientId: 'toned_milk', qty: 2600, unit: 'ml', dailyUse: 400, coverDays: 7 }], log);
  assert.equal(pantry[0]!.qty, 2900);
});

test('restock leaves out items the pantry does not track or keeps in another unit', () => {
  const d: Delivery = { storeId: 'instamart', orderId: 'o', sessionId: 's', at: SUNDAY, items: [{ ingredientId: 'rolled_oats', qty: 1, unit: 'pc' }, { ingredientId: 'paneer', qty: 200, unit: 'g' }] };
  const pantry = [{ ingredientId: 'rolled_oats', qty: 80, unit: 'g' as const, dailyUse: 60, coverDays: 7 }];
  assert.deepEqual(restock(pantry, [d]), pantry);
  assert.deepEqual(parseDeliveries('{not json'), []);
});

test('the pantry tick counts delivered stock, so a restocked item no longer runs out', async (t) => {
  const db = memDb(t);
  const rt = { runId: 'run_p', signal: new AbortController().signal, params: { now: '2026-11-30T00:30:00.000Z' }, call: async () => ({ ok: true as const, result: {} }), step: () => {} };
  const tick = () => pantryTick(rt, { sink: db, dataDir: DATA });
  const oats = () => db.unhandledSignals().filter((s) => s.key.startsWith('runs_out_before_sunday:rolled_oats'));
  recordDelivery(db, { storeId: 'instamart', orderId: 'o', sessionId: 'ses_1', at: SUNDAY, items: [{ ingredientId: 'rolled_oats', qty: 500, unit: 'g' }] });
  await tick();
  assert.equal(oats().length, 0);
  db.setControl(DELIVERIES_KEY, '[]');
  await tick();
  assert.equal(oats().length, 1);
});

const week = () => loadWeekInputs(DATA, '2026-12-07', WEEK_PARSERS);
const spike: Signal = { id: 'sig_s', at: '2026-12-01T03:00:00.000Z', source: 'fitness.sync', key: 'k', urgent: false, kind: 'workload_spike',
  data: { date: '2026-12-01', exerciseMinutes: 120, meanMinutes: 37 } };

test('a queued workload spike adds a fresh protein food to the plan, with its reason', () => {
  const { inputs, ingredients } = week();
  const base = buildNeeds(inputs, ingredients, WEEK_STAGES);
  const out = buildNeeds(inputs, ingredients, carryStages(WEEK_STAGES, { signals: [spike], deliveries: [], now: SUNDAY }));
  const added = out.needs.find((n) => n.id === 'need_fitness_greek_yogurt');
  // 50 g of protein at 9 g per 100 g, in 50 g steps.
  assert.deepEqual(added && [added.qty, added.unit, added.perishable], [600, 'g', true]);
  assert.equal(base.needs.some((n) => n.item === 'greek_yogurt'), false);
  const why = out.adjustments.find((a) => a.rule === 'workload_spike_protein');
  assert.equal(why?.reason, 'Added greek yogurt because your week looks heavy: 120 exercise minutes on Tue against a usual 37.');
  // Without a queued spike the stages plan exactly as before.
  assert.deepEqual(buildNeeds(inputs, ingredients, carryStages(WEEK_STAGES, { signals: [], deliveries: [], now: SUNDAY })), base);
});

test('an item a mid-week order delivered is skipped next Sunday, with its reason; an older one is not', () => {
  const { inputs, ingredients } = week();
  const midweek = (at: string): Delivery => ({ storeId: 'instamart', orderId: 'o', sessionId: 'mid_2026-11-30_sig_1', at, items: [{ ingredientId: 'rolled_oats', qty: 1, unit: 'pc' }] });
  const plan = (d: Delivery) => buildNeeds(inputs, ingredients, carryStages(WEEK_STAGES, { signals: [], deliveries: [d], now: SUNDAY }));
  assert.ok(buildNeeds(inputs, ingredients, WEEK_STAGES).needs.some((n) => n.id === 'need_pantry_rolled_oats'));
  const out = plan(midweek('2026-11-30T01:00:00.000Z'));
  assert.equal(out.needs.some((n) => n.item === 'rolled_oats'), false);
  assert.deepEqual(out.adjustments.filter((a) => a.rule === 'bought_midweek').map((a) => a.reason), ['Skipped rolled oats, bought on Mon.']);
  const old = plan(midweek('2026-11-28T01:00:00.000Z'));
  assert.ok(old.needs.some((n) => n.id === 'need_pantry_rolled_oats'));
  assert.equal(old.adjustments.some((a) => a.rule === 'bought_midweek'), false);
});

test('the dashboard tells each carry-over in plain words', () => {
  const step = (title: string, data: object) => ({ id: 1, runId: 'run_a', ts: SUNDAY, type: 'trace.step', data: { seq: 1, title, ...data } });
  const said = activitySteps([
    step('pantry_restocked', { storeId: 'instamart' }),
    step('adjustment', { rule: 'workload_spike_protein', needId: 'need_fitness_greek_yogurt' }),
    step('adjustment', { rule: 'bought_midweek', needId: 'need_pantry_rolled_oats' }),
  ]).map((r: { text: string }) => r.text);
  assert.deepEqual(said, ['Your Instamart order arrived, so I updated your pantry.',
    'Your week looks heavy, so I added greek yogurt for the extra protein.', 'I skipped rolled oats: you bought it mid-week.']);
});
