import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, copyFileSync, mkdtempSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Bus } from '../src/core/bus.ts';
import { Db } from '../src/core/db.ts';
import { readTrace } from '../src/core/trace.ts';
import { summaryLines, type DemoReport } from '../src/commands/demoweek.ts';
import { countPart, countSteps, emptyCounts, estimateMinutes, mergeParts, STEP_MINUTES, timeSaved, type TimeSaved } from '../src/domain/timesaved.ts';
import { startDashboard } from '../src/server/http.ts';
import { weekTimeSaved } from '../src/server/timesaved.ts';

// Seven runs: a weekly run, three deal-check syncs over two days, two pantry ticks (one failed) and a follow-up.
const fixture = () => readTrace(resolve('tests/fixtures/timesavedtrace.jsonl'));

test('each kind of step is counted from the fixture trace, and only what succeeded', () => {
  assert.deepEqual(countSteps(fixture()), {
    searches: 3, unitPriceComparisons: 1, dealChecks: 5, dealCheckDays: 3, pantryChecks: 1,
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
  assert.equal(t.minutes, 3 * m.search + 1 * m.unitPriceComparison + 3 * m.dealCheckDay + 1 * m.pantryCheck + 1 * m.cartWrite + 2 * m.followupPoll);
  assert.deepEqual([t.minutes, t.steps], [17, 13]);
  assert.deepEqual(m, { search: 1, unitPriceComparison: 2, dealCheckDay: 2, pantryCheck: 2, cartWrite: 2, followupPoll: 1, decisionLeft: 0 });
  assert.equal(estimateMinutes({ ...emptyCounts(), decisionsLeft: 40 }), 0);
});

test('an empty trace saves nothing', () => {
  assert.deepEqual(timeSaved([]), { counts: emptyCounts(), steps: 0, minutes: 0 });
});

test('the demo summary labels the week figure an estimate and names the steps it came from', () => {
  const report: DemoReport = { url: '', runs: {}, nothingNew: 0, modelCalls: 0, orders: { sunday: {}, midweek: {} }, midweek: [], queued: {},
    folded: 0, traces: { total: 7, broken: 0 }, ms: 0, problems: [], explained: [], timeSaved: timeSaved(fixture()) };
  assert.ok(summaryLines(report).includes('  time saved  ~17 min this week (an estimate), from 13 steps Alfred took'));
  assert.ok(!summaryLines({ ...report, timeSaved: undefined }).some((l) => l.includes('time saved')));
});

test('a taste decision is left to the user: it earns 0 minutes, not a unit-price credit', () => {
  const taste = fixture().filter((r) => r.runId === 'run_weekly' && (r.type === 'run_start' || r.data.kind === 'taste'));
  assert.equal(taste.length, 3);
  const t = timeSaved(taste);
  assert.deepEqual([t.minutes, t.steps, t.counts.decisionsLeft, t.counts.unitPriceComparisons], [0, 0, 2, 0]);
});

test('records that are not objects, or have no data, count for nothing and never throw', () => {
  const odd = [null, 42, 'x', {}, { type: 'step' }, { type: 'step', data: null }, { type: 'tool_result', data: { ok: true } },
    { type: 'run_start', runId: 'r', data: { params: null } }, { type: 'step', runId: 'r', data: { title: 'deal_checked', wishId: 'w1' } },
    { type: 'step', data: { title: 'order_status' } }];
  assert.deepEqual(countSteps(odd), { ...emptyCounts(), dealChecks: 1, dealCheckDays: 1, followupPolls: 1 });
});

test('counting run by run and merging gives the same counts as counting the whole week at once', () => {
  const records = fixture();
  const parts = [...new Set(records.map((r) => r.runId))].map((id) => countPart(records.filter((r) => r.runId === id)));
  assert.deepEqual(mergeParts(parts), countSteps(records));
  assert.deepEqual(mergeParts([]), emptyCounts());
});

function tracesDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'alfred-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  copyFileSync(resolve('tests/fixtures/timesavedtrace.jsonl'), join(dir, 'run_week.jsonl'));
  return dir;
}

test('the week reader counts the last 7 days of trace files and re-reads a file once it grows', (t) => {
  const dir = tracesDir(t);
  const read = weekTimeSaved(dir);
  assert.deepEqual([read().minutes, read().steps], [17, 13]);
  appendFileSync(join(dir, 'run_week.jsonl'), `${JSON.stringify({ seq: 99, ts: '2026-12-01T00:00:00.000Z', runId: 'run_followup', type: 'step', data: { title: 'order_status' } })}\n`);
  assert.deepEqual([read().counts.followupPolls, read().minutes], [3, 18]);
  const old = (Date.now() - 8 * 24 * 3_600_000) / 1000;
  utimesSync(join(dir, 'run_week.jsonl'), old, old);
  assert.deepEqual(read(), timeSaved([]));
});

test('GET /api/session carries the week figure read-only when the dashboard knows the traces', async (t) => {
  const db = new Db(':memory:');
  const bus = new Bus(db);
  const withTraces = await startDashboard({ db, bus, port: 0, publicDir: resolve('public'), tracesDir: tracesDir(t) });
  const without = await startDashboard({ db, bus, port: 0, publicDir: resolve('public') });
  t.after(async () => { await withTraces.close(); await without.close(); db.close(); });
  const body = async (port: number) => (await fetch(`http://127.0.0.1:${port}/api/session`)).json() as Promise<{ timeSaved?: TimeSaved }>;
  assert.deepEqual((await body(withTraces.port)).timeSaved, timeSaved(fixture()));
  assert.equal('timeSaved' in await body(without.port), false);
});

test('a trace line with no data, a torn line or a missing folder never breaks the week reader', (t) => {
  const dir = tracesDir(t);
  appendFileSync(join(dir, 'run_week.jsonl'), '{"type":"step","runId":"run_followup","data":null}\nnull\n{"type":"step","da');
  assert.deepEqual([weekTimeSaved(dir)().minutes, weekTimeSaved(join(dir, 'missing'))().steps], [17, 0]);
});
