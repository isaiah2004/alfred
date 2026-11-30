import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { readTrace } from '../src/core/trace.ts';
import { summaryLines, type DemoReport } from '../src/commands/demoweek.ts';
import { countSteps, emptyCounts, estimateMinutes, STEP_MINUTES, timeSaved } from '../src/domain/timesaved.ts';

// Seven runs: a weekly run, three deal-check syncs over two days, two pantry ticks (one failed) and a follow-up.
const fixture = () => readTrace(resolve('tests/fixtures/timesavedtrace.jsonl'));

test('each kind of step is counted from the fixture trace, and only what succeeded', () => {
  assert.deepEqual(countSteps(fixture()), {
    searches: 3, unitPriceComparisons: 2, dealChecks: 5, dealCheckDays: 3, pantryChecks: 1,
    cartWrites: 1, followupPolls: 2, decisionsLeft: 2,
  });
});

test('a search in a deal-check run counts as that deal check, not as a search too', () => {
  const sync = fixture().filter((r) => r.runId === 'run_sync_1');
  assert.deepEqual([countSteps(sync).searches, countSteps(sync).dealChecks], [0, 2]);
});

test('deal checks earn minutes once per wishlist item per simulated day, however often they ran', () => {
  const c = countSteps(fixture().filter((r) => r.runId.startsWith('run_sync')));
  assert.deepEqual([c.dealChecks, c.dealCheckDays], [5, 3]);
});

test('the estimate is each count times its documented minutes, and decisions left to the user earn none', () => {
  const t = timeSaved(fixture());
  const m = STEP_MINUTES;
  assert.equal(t.minutes, 3 * m.search + 2 * m.unitPriceComparison + 3 * m.dealCheckDay + 1 * m.pantryCheck + 1 * m.cartWrite + 2 * m.followupPoll);
  assert.deepEqual([t.minutes, t.steps], [19, 14]);
  assert.deepEqual(m, { search: 1, unitPriceComparison: 2, dealCheckDay: 2, pantryCheck: 2, cartWrite: 2, followupPoll: 1, decisionLeft: 0 });
  assert.equal(estimateMinutes({ ...emptyCounts(), decisionsLeft: 40 }), 0);
});

test('an empty trace saves nothing', () => {
  assert.deepEqual(timeSaved([]), { counts: emptyCounts(), steps: 0, minutes: 0 });
});

test('the demo summary labels the week figure an estimate and names the steps it came from', () => {
  const report: DemoReport = { url: '', runs: {}, nothingNew: 0, modelCalls: 0, orders: { sunday: {}, midweek: {} }, midweek: [], queued: {},
    folded: 0, traces: { total: 7, broken: 0 }, ms: 0, problems: [], explained: [], timeSaved: timeSaved(fixture()) };
  assert.ok(summaryLines(report).includes('  time saved  ~19 min this week (an estimate), from 14 steps Alfred took'));
  assert.ok(!summaryLines({ ...report, timeSaved: undefined }).some((l) => l.includes('time saved')));
});
