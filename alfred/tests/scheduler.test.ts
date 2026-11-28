import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as yieldNow } from 'node:timers/promises';
import { JOB_DEFS } from '../src/agent/registry.ts';
import { SimClock, type Clock } from '../src/core/clock.ts';
import { Db } from '../src/core/db.ts';
import { ToolError } from '../src/core/errors.ts';
import { due, nextDue, type Cadence } from '../src/domain/schedule.ts';
import { Scheduler, type StartRun } from '../src/proc/scheduler.ts';

/** Monday 30 November 2026, 00:00 IST. */
const MONDAY = '2026-11-29T18:30:00.000Z';
const MINUTE = 60_000;

/** A clock that moves only when a test sets it or something sleeps on it. */
function manualClock(startMs: number): Clock & { t: number } {
  return {
    t: startMs,
    now() { return this.t; },
    async sleep(ms, signal) { signal?.throwIfAborted(); this.t += ms; await yieldNow(); },
  };
}

function deferred() {
  let resolve!: () => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<void>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

function harness(t: TestContext) {
  const db = new Db(':memory:');
  t.after(() => db.close());
  const clock = manualClock(Date.parse(MONDAY));
  const runs: Array<{ job: string; params: Record<string, unknown>; trigger: string }> = [];
  const events: Array<{ type: string; data: Record<string, unknown> }> = [];
  const fake = { done: Promise.resolve() as Promise<unknown>, fail: false };
  const startRun: StartRun = async (job, params, trigger) => {
    if (fake.fail) throw new ToolError('POLICY_DENIED', 'kill_all is on: no run can start');
    runs.push({ job, params, trigger });
    return { runId: `run_${runs.length}`, done: fake.done };
  };
  const scheduler = new Scheduler({ startRun, db, clock, defs: JOB_DEFS, publish: (type, data) => events.push({ type, data }) });
  /** Ticks at `minute` minutes after Monday midnight IST. */
  const at = async (minute: number) => { clock.t = Date.parse(MONDAY) + minute * MINUTE; await scheduler.tick(); };
  const count = (job: string) => runs.filter((r) => r.job === job).length;
  const rules = () => events.filter((e) => e.type === 'escalation').map((e) => e.data.rule);
  return { db, clock, runs, events, fake, scheduler, at, count, rules };
}

test('a 30 minute cadence is due on each half hour, however late the last run started', () => {
  const half = { every: 30 };
  assert.equal(due(half, undefined, MONDAY), true);
  assert.equal(nextDue(half, '2026-11-29T18:47:00Z', MONDAY), '2026-11-29T19:00:00.000Z');
  assert.equal(due(half, MONDAY, '2026-11-29T18:59:00Z'), false);
  assert.equal(due(half, MONDAY, '2026-11-29T19:00:00Z'), true);
});

test('daily slots follow the IST day across the UTC date boundary', () => {
  const twice: Cadence = { daily: [[8, 0], [20, 0]] };
  assert.equal(nextDue(twice, '2026-11-29T14:30:00Z', MONDAY), '2026-11-30T02:30:00.000Z');
  assert.equal(nextDue(twice, '2026-11-30T02:30:00Z', MONDAY), '2026-11-30T14:30:00.000Z');
  // 00:15 IST is still the evening before in UTC.
  assert.equal(nextDue({ daily: [[0, 15]] }, undefined, MONDAY), '2026-11-29T18:45:00.000Z');
  assert.equal(due(twice, undefined, '2026-11-30T02:30:40Z'), true);
  assert.equal(due(twice, undefined, '2026-11-30T02:31:00Z'), false);
});

test('a weekly slot is due once, at Sunday 09:00 IST', () => {
  const sunday: Cadence = { weekly: [0, 9] };
  assert.equal(due(sunday, undefined, MONDAY), false);
  assert.equal(due(sunday, '2026-11-29T03:30:00Z', '2026-12-06T03:29:00Z'), false);
  assert.equal(due(sunday, '2026-11-29T03:30:00Z', '2026-12-06T03:30:00Z'), true);
  assert.equal(due(sunday, '2026-12-06T03:30:00Z', '2026-12-06T03:31:00Z'), false);
});

test('SimClock runs faster than its base clock, sleeps in simulated time and can be aborted', async () => {
  const base = manualClock(1000);
  const clock = new SimClock(MONDAY, 600, base);
  await clock.sleep(10 * MINUTE);
  assert.equal(base.t, 2000);
  assert.equal(clock.now(), Date.parse(MONDAY) + 10 * MINUTE);
  await assert.rejects(new SimClock(MONDAY, 1).sleep(MINUTE, AbortSignal.abort()));
  assert.throws(() => new SimClock(MONDAY, 0), /invalid clock/);
});

test('only the event job has no cadence', () => {
  assert.deepEqual(JOB_DEFS.filter((d) => !d.cadence).map((d) => d.name), ['followup']);
});

test('a simulated weekday starts 48 syncs, 2 check-ins, 1 pantry tick and no weekly or follow-up run', async (t) => {
  const h = harness(t);
  for (let minute = 0; minute < 1440; minute++) await h.at(minute);
  assert.deepEqual(['sync', 'checkin', 'pantry.tick', 'weekly', 'followup'].map(h.count), [48, 2, 1, 0, 0]);
  const budget = { deadlineMs: 120_000, toolCalls: 30, tokens: 4000 };
  assert.deepEqual(h.runs.find((r) => r.job === 'checkin'), { job: 'checkin', trigger: 'schedule', params: { now: '2026-11-30T02:30:00.000Z', budget } });
  assert.equal(h.db.getControl('last_run:checkin'), '2026-11-30T14:30:00.000Z');
});

test('a job with a live run is not started again until that run ends', async (t) => {
  const h = harness(t);
  const run = deferred();
  h.fake.done = run.promise;
  await h.at(0);
  await h.at(60);
  assert.equal(h.count('sync'), 1);
  run.reject(new Error('the worker died'));
  await yieldNow();
  await h.at(61);
  assert.equal(h.count('sync'), 2);
});

test('kill_all pauses the scheduler with one event and it resumes when the flag clears', async (t) => {
  const h = harness(t);
  h.db.setControl('kill_all', 'on');
  await h.at(0);
  await h.at(30);
  await h.scheduler.requestCheckin('deal ending');
  assert.equal(h.runs.length, 0);
  assert.deepEqual(h.events.map((e) => e.type), ['scheduler_paused']);
  h.db.setControl('kill_all', 'off');
  await h.at(31);
  assert.deepEqual(h.runs.map((r) => [r.job, r.trigger]), [['checkin', 'escalation'], ['sync', 'schedule']]);
});

test('a start that throws is recorded and tried again the next minute', async (t) => {
  const h = harness(t);
  h.fake.fail = true;
  await h.at(0);
  assert.deepEqual(h.events.map((e) => [e.type, e.data.job]), [['run_start_failed', 'sync']]);
  assert.equal(h.db.getControl('last_run:sync'), undefined);
  h.fake.fail = false;
  await h.at(1);
  assert.equal(h.count('sync'), 1);
});

test('urgent signals start at most one extra check-in per two hours', async (t) => {
  const h = harness(t);
  await h.scheduler.requestCheckin('first');
  h.clock.t += 119 * MINUTE;
  await h.scheduler.requestCheckin('second');
  assert.equal(h.count('checkin'), 1);
  h.clock.t += MINUTE;
  await h.scheduler.requestCheckin('third');
  assert.equal(h.count('checkin'), 2);
  assert.deepEqual(h.rules(), ['escalate_checkin', 'escalation_debounced', 'escalate_checkin']);
});

test('an escalation during a live check-in waits for it to end and covers later requests', async (t) => {
  const h = harness(t);
  const run = deferred();
  h.fake.done = run.promise;
  await h.at(480);
  await h.scheduler.requestCheckin('first');
  await h.scheduler.requestCheckin('second');
  assert.equal(h.count('checkin'), 1);
  run.resolve();
  await yieldNow();
  await h.at(481);
  assert.equal(h.count('checkin'), 2);
  assert.deepEqual(h.rules(), ['escalation_debounced', 'escalate_checkin']);
});

test('start ticks on each due simulated minute until stop', async (t) => {
  const db = new Db(':memory:');
  t.after(() => db.close());
  const clock = new SimClock(MONDAY, 60_000, manualClock(0));
  const times: unknown[] = [];
  const third = deferred();
  const startRun: StartRun = async (_job, params) => {
    if (times.push(params.now) === 3) third.resolve();
    return { runId: 'run_1', done: Promise.resolve() };
  };
  const scheduler = new Scheduler({ startRun, db, clock, defs: JOB_DEFS.slice(0, 1), publish: () => {} });
  scheduler.start();
  await third.promise;
  await scheduler.stop();
  assert.deepEqual(times.slice(0, 3), [MONDAY, '2026-11-29T19:00:00.000Z', '2026-11-29T19:30:00.000Z']);
});

test('an escalated check-in does not use up a scheduled check-in slot it ran over', async (t) => {
  const h = harness(t);
  const run = deferred();
  h.fake.done = run.promise;
  await h.at(479);
  // The 08:00 slot passes while the kill switch is on, and a request waits for it to clear.
  h.db.setControl('kill_all', 'on');
  await h.at(480);
  await h.scheduler.requestCheckin('deal ending');
  h.db.setControl('kill_all', 'off');
  await h.at(485);
  assert.equal(h.db.getControl('last_run:checkin'), undefined);
  run.resolve();
  await yieldNow();
  await h.at(487);
  assert.deepEqual(h.runs.filter((r) => r.job === 'checkin').map((r) => [r.trigger, r.params.now]),
    [['escalation', '2026-11-30T02:35:00.000Z'], ['schedule', '2026-11-30T02:37:00.000Z']]);
});

test('a cadence of zero minutes or with no daily slot is refused', () => {
  const build = (cadence: Cadence) => new Scheduler({ startRun: async () => ({ runId: 'r', done: Promise.resolve() }), db: new Db(':memory:'), clock: manualClock(0),
    defs: [{ name: 'bad', tier: 'script', cadence, budget: { deadlineMs: 1, toolCalls: 0, tokens: 0 } }], publish: () => {} });
  for (const cadence of [{ every: 0 }, { every: -30 }, { daily: [] }] as Cadence[]) {
    assert.throws(() => build(cadence), (e: unknown) => e instanceof ToolError && e.code === 'INVALID_ARGS');
  }
  assert.doesNotThrow(() => build({ every: 1 }));
});

test('clearing kill_all resets the scheduler control and publishes one resume', async (t) => {
  const h = harness(t);
  h.db.setControl('kill_all', 'on');
  h.db.setControl('scheduler', 'paused');
  await h.at(0);
  h.db.setControl('kill_all', 'off');
  await h.at(1);
  await h.at(2);
  assert.equal(h.db.getControl('scheduler'), 'on');
  assert.deepEqual(h.events.map((e) => e.type), ['scheduler_paused', 'scheduler_resumed']);
  assert.equal(h.count('sync'), 1);
});
