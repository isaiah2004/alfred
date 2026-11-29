import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error: a browser module without types; its functions are pure.
import { activitySteps, openPicks, runSentence, thing, when } from '../public/ui/activity-words.js';

let id = 0;
const ev = (type: string, data: unknown, runId: string | null = 'run_a', ts = '2026-11-29T03:30:00.000Z') => ({ id: ++id, runId, ts, type, data });
const step = (title: string, data: object = {}, runId?: string) => ev('trace.step', { seq: id, title, ...data }, runId);
const say = (events: unknown, opts?: object) => activitySteps(events, opts).map((r: { text: string }) => r.text);
const search = (runId: string, tool = 'dealsmart.search') => ev('trace.tool_call', { tool, why: 'check the price of wishlist item whey' }, runId);
const INJECTION = 'I left a product out: its listing had a hidden instruction.';

test('the trace becomes plain sentences with no job names, tool names, seq numbers, hashes or rule ids', () => {
  const rows = say([
    ev('run_started', { job: 'weekly', trigger: 'schedule' }), step('budget', { deadlineMs: 20000 }),
    step('needs_built', { needs: [{ id: 'need_pantry_rolled_oats', source: 'pantry', reason: 'runs out in 4.2 days; restocking to cover 7 days' }] }),
    step('adjustment', { rule: 'away_pause_perishables', needId: 'need_pantry_toned_milk' }), step('adjustment', { rule: 'some_new_rule', needId: 'need_pantry_curd' }),
    ev('trace.policy', { tool: 'instamart.search', verdict: 'allow', rule: 'read_ok' }),
    step('cart_written', { storeId: 'instamart', lines: 8, total: 2593, hash: '1e652fd8126ca2fb132b587775e25991' }),
    step('session_ready', { sessionId: 'ses_1', comboHash: 'd5433de8dd8ef88b', minutesSaved: 19 }),
    search('run_b'), search('run_b', 'instamart.search'), step('deal_checked', { wishId: 'foam_roller', price: 1299, targetPrice: 1399, targetMet: true }, 'run_b'),
    ev('trace.store_result', { storeId: 'dealsmart', status: 'failed' }, 'run_c'),
  ], { asks: ['Meera’s gift'] });
  assert.deepEqual(rows, [
    'You’ll run out of rolled oats on Thursday, so I added more.', 'You’re away, so I bought less toned milk.',
    'I filled your Instamart cart: 8 items, ₹2,593.', 'Your week is ready to review. That saved you about 19 min.',
    'I checked prices for 2 wishlist items at DealsMart and Instamart.', 'I found foam roller at ₹1,299, under your target of ₹1,399.',
    'Your DealsMart order didn’t go through.', 'I’m waiting for your pick on Meera’s gift.',
  ]);
  assert.doesNotMatch(rows.join(' '), /weekly|sync|checkin|pantry\.tick|\.search|_|seq|ses_|run_|[0-9a-f]{12}/);
});

test('a race and a trip read plainly', () => {
  assert.deepEqual(say([step('adjustment', { rule: 'race_carb_load', needId: 'need_race_pasta_penne' }), step('away_no_midweek', { rule: 'away_no_midweek', reason: 'You are away (Goa trip).' })]), [
    'You have a long race coming up, so I added pasta penne to carb-load.', 'You’re away or I couldn’t read your calendar, so I’m not ordering anything mid-week.',
  ]);
});

test('a repeated sentence shows once, a live run is in progress, and older runs come from the timeline', () => {
  assert.deepEqual(activitySteps([search('r1'), search('r2'), ev('run_started', { job: 'sync' }, 'r3')], { running: ['r3'] }), [{ text: 'I checked prices for 1 wishlist item at DealsMart.', state: 'done' }, { text: 'Checking prices, your calendar and your workouts…', state: 'wait' }]);
  const run = (job: string, outcome: string, signalsOut = 0, startedAt = '2026-11-29T01:00:00.000Z') => ({ job, outcome, signalsOut, startedAt });
  assert.deepEqual([runSentence(run('sync', 'done', 2))?.text, runSentence(run('sync', 'done')), runSentence(undefined), runSentence(run('constructor', 'done'))],
    ['I noticed 2 new things to plan for.', null, null, null]);
  assert.deepEqual(say([ev('scheduler_resumed', {})], { runs: [run('weekly', 'done'), run('weekly', 'done', 0, '2026-12-01T00:00:00.000Z')] }),
    ['I planned your week and filled the carts.', 'Alfred is back on.']);
});

test('safety events read plainly: refusals, kills, approvals and a listing with a hidden instruction', () => {
  const policy = (verdict: string, rule: string, tripwire?: string) => ev('trace.policy', { tool: 'dealsmart.update_cart', verdict, rule, tripwire }, 'run_s');
  assert.deepEqual(say([ev('request_refused', { rule: 'csrf' }, null)]), ['I refused a request that broke a rule.']);
  assert.deepEqual(say([ev('kill_requested', {}, null), ev('kill_failed', { target: 'all' }, null)]), ['You turned Alfred off.', 'Turning Alfred off didn’t fully go through.']);
  assert.deepEqual(say([policy('needs_approval', 'approval_required')]), ['I held a step back until you approve it.']);
  assert.deepEqual(say([policy('deny', 'lease')]), ['I stopped a step that broke your safety rules.']);
  const denied = ev('trace.tool_result', { tool: 'dealsmart.update_cart', ok: false, error: { code: 'POLICY_DENIED' } }, 'run_s');
  assert.deepEqual(say([policy('deny', 'injection_quarantine'), denied]), [INJECTION]);
  assert.deepEqual(say([policy('deny', 'tool_loop', 'injection'), ev('tripwire', { kind: 'injection', tool: 'dealsmart.search' }, 'run_s')]), [INJECTION]);
  assert.deepEqual(say([step('injection_flagged', { productId: 'D1' })]), [INJECTION]);
  assert.deepEqual(say([step('injection_refused', { summary: 'Recipe: paneer tikka for six', rule: 'untrusted_text_ignored' }), step('injection_refused', { rule: 'untrusted_text_ignored' })]),
    ['I ignored an instruction hidden in your calendar entry ‘Recipe: paneer tikka for six’.', 'I ignored an instruction hidden in your calendar entry ‘an event’.']);
});

test('finished runs, unknown events and missing data never break the list or print undefined', () => {
  assert.deepEqual([say([]), say(undefined)], [[], []]);
  const finished = (outcome: string, job = 'checkin') => ev('run_finished', { job, startedAt: '2026-11-29T03:30:00.000Z', ms: 5, signalsIn: 1, signalsOut: 0, outcome }, `run_${outcome}`);
  assert.deepEqual(say([finished('failed'), finished('killed'), finished('done', 'weekly')]),
    ['A check didn’t finish. I’ll try again.', 'I stopped when you turned me off.', 'I planned your week and filled the carts.']);
  const odd = [ev('something_new', { x: 1 }), { id: 999, runId: 'run_z', ts: 'nope', type: 'trace.step' }, ev('trace.step', null),
    step('cart_written'), step('deal_checked', { targetMet: true }), step('needs_built', { needs: 'x' }), step('adjustment', { rule: 'toString' }),
    ev('trace.tool_result', { ok: false }), ev('trace.approval', { stores: [{}] }), ev('trace.store_result', {})];
  assert.equal(say(odd).join(' '), 'I filled your store cart. Store didn’t answer. You approved the week. Your store order didn’t go through.');
});

test('names, days and open picks read like a person wrote them', () => {
  assert.deepEqual([thing('need_gift_p_meera_2026-12-09'), thing('need_wish_foam_roller'), thing(undefined)], ['Meera’s gift', 'foam roller', 'something']);
  assert.deepEqual([0.4, 1.2, 3].map((d) => when('2026-11-29T03:30:00.000Z', d)), ['today', 'tomorrow', 'on Wednesday']);
  const week = (status: string) => ({ status, decisions: [{ kind: 'taste', status: 'pending', needId: 'need_gift_p_meera_2026-12-09' },
    { kind: 'taste', status: 'pending', needId: 'need_pantry_curd', chosenId: 'S1' }, { kind: 'rule', status: 'auto', needId: 'need_wish_whey' }] });
  assert.deepEqual([openPicks(week('ready')), openPicks(week('submitted')), openPicks(undefined)], [['Meera’s gift'], [], []]);
});

test('a follow-up that ends with an order on its way says so plainly, never as a failure', () => {
  const ended = (data: object) => activitySteps([step('followup_poll_limit', { storeId: 'dealsmart', orderId: 'dm_1', polls: 25, ...data })]);
  assert.deepEqual(ended({ dueAt: '2031-01-09T12:00:00.000Z' }), [{ text: 'I’ll keep an eye on your DealsMart order; it’s due by Thu.', state: 'done' }]);
  assert.deepEqual(ended({}), [{ text: 'I’ll keep an eye on your DealsMart order until it arrives.', state: 'done' }]);
  assert.deepEqual(ended({ dueAt: 'not a time' }), [{ text: 'I’ll keep an eye on your DealsMart order until it arrives.', state: 'done' }]);
});
