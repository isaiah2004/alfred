import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error: a browser module without types; its functions are pure.
import { activitySteps, openPicks, runSentence, thing, when } from '../public/ui/activity-words.js';

let id = 0;
const ev = (type: string, data: Record<string, unknown>, runId = 'run_a', ts = '2026-11-29T03:30:00.000Z') => ({ id: ++id, runId, ts, type, data });
const step = (title: string, data: Record<string, unknown> = {}, runId?: string) => ev('trace.step', { seq: id, title, ...data }, runId);
const texts = (rows: { text: string }[]) => rows.map((r) => r.text);

test('the trace becomes plain sentences with no job names, tool names, seq numbers, hashes or rule ids', () => {
  const events = [
    ev('run_started', { job: 'weekly', trigger: 'schedule' }),
    step('budget', { deadlineMs: 20000 }),
    step('needs_built', { needs: [{ id: 'need_pantry_rolled_oats', source: 'pantry', reason: 'runs out in 4.2 days; restocking to cover 7 days' }] }),
    step('adjustment', { rule: 'away_pause_perishables', needId: 'need_pantry_toned_milk', reason: 'Goa trip' }),
    step('adjustment', { rule: 'some_new_rule', needId: 'need_pantry_curd' }),
    ev('trace.policy', { tool: 'instamart.search', verdict: 'allow', rule: 'read_ok' }),
    step('cart_written', { storeId: 'instamart', lines: 8, total: 2593, hash: '1e652fd8126ca2fb132b587775e25991' }),
    step('session_ready', { sessionId: 'ses_1', comboHash: 'd5433de8dd8ef88b', minutesSaved: 19 }),
    ev('trace.tool_call', { tool: 'dealsmart.search', why: 'check the price of wishlist item whey' }, 'run_b'),
    ev('trace.tool_call', { tool: 'instamart.search', why: 'check the price of wishlist item oats' }, 'run_b'),
    step('deal_checked', { wishId: 'foam_roller', price: 1299, targetPrice: 1399, targetMet: true }, 'run_b'),
    ev('trace.store_result', { storeId: 'dealsmart', status: 'failed' }, 'run_c'),
  ];
  const rows = activitySteps(events, { asks: ['Meera’s gift'] });
  assert.deepEqual(texts(rows), [
    'You’ll run out of rolled oats on Thursday, so I added more.',
    'You’re away, so I bought less toned milk.',
    'I filled your Instamart cart: 8 items, ₹2,593.',
    'Your week is ready to review. That saved you about 19 min.',
    'I checked prices for 2 wishlist items at DealsMart and Instamart.',
    'I found foam roller at ₹1,299, under your ₹1,399 target.',
    'Your DealsMart order didn’t go through.',
    'I’m waiting for your pick on Meera’s gift.',
  ]);
  assert.deepEqual(rows.map((r: { state: string }) => r.state).slice(-2), ['bad', 'ask']);
  const all = texts(rows).join(' ');
  assert.doesNotMatch(all, /weekly|sync|checkin|pantry\.tick|\.search|_|seq|ses_|run_|[0-9a-f]{12}/);
});

test('a sentence said again is kept once and a live run shows as the step in progress', () => {
  const check = (runId: string) => [ev('trace.tool_call', { tool: 'dealsmart.search', why: 'check the price of wishlist item whey' }, runId)];
  const events = [...check('r1'), ...check('r2'), ev('run_started', { job: 'sync', trigger: 'schedule' }, 'r3')];
  const rows = activitySteps(events, { running: ['r3'] });
  assert.deepEqual(rows, [
    { text: 'I checked prices for 1 wishlist item at DealsMart.', state: 'done' },
    { text: 'Checking prices, your calendar and your workouts…', state: 'wait' },
  ]);
});

test('runs from before the oldest event are summed up, and quiet ones are left out', () => {
  const run = (job: string, outcome: string, signalsOut = 0, startedAt = '2026-11-29T01:00:00.000Z') => ({ job, outcome, signalsOut, startedAt });
  assert.deepEqual(runSentence(run('sync', 'done', 2)), { text: 'I noticed 2 new things to plan for.', state: 'done' });
  assert.equal(runSentence(run('sync', 'done')), null);
  assert.equal(runSentence(run('checkin', 'killed')).state, 'bad');
  const rows = activitySteps([ev('kill_requested', {})], { runs: [run('weekly', 'done'), run('weekly', 'done', 0, '2026-12-01T00:00:00.000Z')] });
  assert.deepEqual(texts(rows), ['I planned your week and filled the carts.', 'Alfred turned off and stopped right away.']);
});

test('names, days and open picks read like a person wrote them', () => {
  assert.deepEqual([thing('need_gift_p_meera_2026-12-09'), thing('need_wish_foam_roller'), thing('whey')], ['Meera’s gift', 'foam roller', 'whey']);
  assert.deepEqual([when('2026-11-29T03:30:00.000Z', 0.4), when('2026-11-29T03:30:00.000Z', 1.2), when('2026-11-29T03:30:00.000Z', 3)], ['today', 'tomorrow', 'on Wednesday']);
  const week = (status: string) => ({ status, decisions: [
    { kind: 'taste', status: 'pending', needId: 'need_gift_p_meera_2026-12-09' },
    { kind: 'taste', status: 'pending', needId: 'need_pantry_curd', chosenId: 'S1' },
    { kind: 'rule', status: 'auto', needId: 'need_wish_whey' },
  ] });
  assert.deepEqual(openPicks(week('ready')), ['Meera’s gift']);
  assert.deepEqual(openPicks(week('submitted')), []);
});
