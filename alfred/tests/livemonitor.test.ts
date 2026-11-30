import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error: browser modules without types; their functions are pure.
import { activitySteps } from '../public/ui/activity-words.js';
// @ts-expect-error: as above.
import { liveRun } from '../public/ui/liverun.js';
// @ts-expect-error: as above.
import { keepsPaid } from '../public/ui/paidcalls.js';

let id = 0;
const ev = (type: string, data: object, runId = 'run_a') => ({ id: ++id, runId, ts: `2026-11-30T08:00:${String(id % 60).padStart(2, '0')}.000Z`, type, data });
const step = (title: string, data: object = {}, runId?: string) => ev('trace.step', { title, ...data }, runId);
const treg = (result: object | null, error?: string, runId?: string) => [
  ev('trace.tool_call', { tool: 'treg.shopping', args: { query: 'whey protein' }, why: 'check whey protein prices online before a mid-week order' }, runId),
  ev('trace.tool_result', result ? { tool: 'treg.shopping', ok: true, result } : { tool: 'treg.shopping', ok: false, error: { code: error } }, runId),
];
const recipe = (result: object | null, error?: string, runId?: string) => [
  ev('trace.tool_call', { tool: 'recipe.fetch', args: { url: 'https://example.com/paneer', guests: 6 } }, runId),
  ev('trace.tool_result', result ? { tool: 'recipe.fetch', ok: true, result } : { tool: 'recipe.fetch', ok: false, error: { code: error } }, runId),
];
const say = (events: object[], opts?: object) => activitySteps(events, opts).map((r: { text: string; state: string }) => `${r.state}: ${r.text}`);
const market = { offers: 14, medianInr: 2614, lowestInr: 2249 };

test('every Treg call reads as its outcome and its cost, and none reads as a store that did not answer', () => {
  assert.deepEqual(say([
    ...treg({ source: 'live', costUsd: 0.004, market }, undefined, 'r1'),
    ...treg({ source: 'snapshot', costUsd: 0, sample: true, label: 'sample data, not a live check', market }, undefined, 'r2'),
    ...treg({ source: 'snapshot', costUsd: 0.01, label: 'snapshot from 2026-11-28', fallback: 'http_5xx', market }, undefined, 'r3'),
    ...treg({ source: 'none', costUsd: 0, fallback: 'timeout' }, undefined, 'r4'),
    ...treg(null, 'CAP_EXCEEDED', 'r5'),
  ]), [
    'done: I checked online prices for whey protein through Treg: ok, cost $0.0040.',
    'done: I checked online prices for whey protein through Treg: sample data, cost $0.',
    'done: I checked online prices for whey protein through Treg: saved copy, cost $0.01.',
    'bad: I couldn’t check online prices for whey protein through Treg: no market check, cost $0.',
    'bad: I couldn’t check online prices for whey protein through Treg: refused, cost $0.',
  ]);
});

test('every Keenable recipe read reads as its outcome and its cost', () => {
  assert.deepEqual(say([
    ...recipe({ source: 'keenable', tier: 'keyed', costUsd: 0.004 }, undefined, 'k1'),
    ...recipe({ source: 'saved_copy', tier: 'offline', costUsd: 0 }, undefined, 'k2'),
    ...recipe(null, 'POLICY_DENIED', 'k3'),
    ...recipe(null, 'NOT_FOUND', 'k4'),
  ]), [
    'done: I read the recipe linked in your calendar through Keenable: ok, cost $0.0040.',
    'done: I read the recipe linked in your calendar through Keenable: saved copy, cost $0.',
    'bad: I couldn’t read the recipe linked in your calendar through Keenable: refused, cost $0.',
    'bad: I couldn’t read the recipe linked in your calendar through Keenable: not read, cost $0.',
  ]);
  // A source this page does not know is not taken for a saved copy.
  assert.deepEqual(say(recipe({ source: 'something_new', costUsd: 0 }, undefined, 'k5')), ['bad: I couldn’t read the recipe linked in your calendar through Keenable: not read, cost $0.']);
});

test('a paid call kept past the event window is still told, and older run summaries are not lost to it', () => {
  const paid = [...treg({ source: 'snapshot', costUsd: 0, sample: true, market }, undefined, 'old'), step('deal_vs_market', { reason: 'Compared with 14 sample shop prices: 12% under the usual price', stage: true }, 'old')];
  const pinned = [ev('run_started', { job: 'checkin' }, 'old'), ...paid].filter(keepsPaid);
  assert.equal(pinned.length, 3);
  const recent = [ev('scheduler_resumed', {}, 'later')];
  const runs = [{ job: 'weekly', outcome: 'done', signalsOut: 0, startedAt: '2026-11-29T00:00:00.000Z' }];
  assert.deepEqual(say(recent, { runs, pinned }), [
    'done: I planned your week and filled the carts.',
    'done: I checked online prices for whey protein through Treg: sample data, cost $0.',
    'done: Compared with 14 sample shop prices: 12% under the usual price.',
    'done: Alfred is back on.',
  ]);
});

test('the live run shows its current step, tool calls, decisions and a cost that includes Treg and Keenable', () => {
  const events = [
    ev('run_started', { job: 'weekly' }, 'w'),
    ev('trace.tool_call', { tool: 'instamart.search' }, 'w'), ev('trace.tool_result', { tool: 'instamart.search', ok: true }, 'w'),
    ...recipe({ source: 'keenable', costUsd: 0.004 }, undefined, 'w'),
    ...treg({ source: 'live', costUsd: 0.002, market }, undefined, 'w'),
    step('decision', { kind: 'rule', needId: 'need_pantry_oats' }, 'w'), step('decision', { kind: 'taste', needId: 'need_gift_p_meera' }, 'w'),
    step('cart_written', { storeId: 'instamart', lines: 8, total: 2593 }, 'w'),
    ev('run_started', { job: 'sync' }, 's'),
  ];
  // The stored cost lags the trace: the paid calls in the trace count until it catches up.
  const lagging = [{ id: 'w', state: 'running', kind: 'weekly', cost_usd: 0.001 }, { id: 's', state: 'done', kind: 'sync', cost_usd: 0 }, { id: 'p', state: 'done', cost_usd: 0.5 }];
  const run = liveRun(events, lagging);
  assert.deepEqual({ ...run, paid: run.paid.text, here: run.paid.here }, {
    runId: 'w', job: 'weekly', running: true, state: 'live', tone: 'info', partial: false, step: 'I filled your Instamart cart: 8 items, ₹2,593.', toolCalls: 3,
    lastCall: 'Treg price check: ok', rule: 1, forYou: 1, costUsd: 0.006, paidUsd: 0.006, totalUsd: 0.506,
    paid: 'I checked online prices for whey protein through Treg: ok, cost $0.0020.', here: true,
  });
  // Once stored, the run's total (model, Treg and Keenable) is the figure, and a finished run hands over to the newest.
  assert.equal(liveRun(events, [{ ...lagging[0], cost_usd: 0.0091 }]).costUsd, 0.0091);
  // A finished run never reads as in progress; its paid call line belongs to the earlier run, and says so.
  const latest = liveRun(events, [{ id: 'w', state: 'completed', cost_usd: 0.0091 }, { id: 's', state: 'killed', cost_usd: 0 }]);
  assert.deepEqual([latest.runId, latest.running, latest.state, latest.tone, latest.step, latest.toolCalls, latest.totalUsd, latest.paid.here],
    ['s', false, 'stopped', 'bad', 'Finished.', 0, 0.0091, false]);
  assert.equal(liveRun([], []), null);
});

test('a run whose start has left the window says its counts are only what is in view, and a nameless call is not named', () => {
  const run = liveRun([ev('trace.tool_call', {}, 'long'), ev('trace.tool_result', { ok: true }, 'long')], [{ id: 'long', state: 'running', cost_usd: 0 }]);
  assert.deepEqual([run.partial, run.toolCalls, run.lastCall, run.step], [true, 1, null, 'Working on it…']);
  const checkout = liveRun([ev('trace.run_start', { job: 'checkout' }, 'c'), ev('trace.tool_call', { tool: 'instamart.checkout' }, 'c')], [{ id: 'c', state: 'running', kind: 'checkout' }]);
  assert.deepEqual([checkout.partial, checkout.job, checkout.step], [false, 'checkout', 'Placing your order…']);
});
