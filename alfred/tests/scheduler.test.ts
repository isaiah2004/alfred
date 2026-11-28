import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as yieldNow } from 'node:timers/promises';
import { JOB_DEFS } from '../src/agent/registry.ts';
import { SimClock, type Clock } from '../src/core/clock.ts';
import { due, nextDue, type Cadence } from '../src/domain/schedule.ts';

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
