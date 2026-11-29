// The clock other processes follow: the marks startAlfred publishes, read back in another process.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { followClock, nextMark } from '../src/core/clock.ts';

const MINUTE_MS = 60_000;
const DAY_MS = 1440 * MINUTE_MS;

test('a followed clock holds while its owner holds, and runs at the measured rate up to its reach', () => {
  const simMs = Date.parse('2031-01-05T03:30:00.000Z');
  const mark = (m: object) => () => JSON.stringify(m);
  assert.equal(followClock(mark({ simMs, wallMs: Date.now(), rate: 0 })).now(), simMs);
  // A live owner that holds keeps publishing fresh marks, so its followers hold too.
  assert.equal(followClock(mark({ simMs, wallMs: Date.now() - 200, rate: 0 })).now(), simMs);
  // A mark a second and a half old is extrapolated one second at most: its owner has stalled.
  assert.equal(followClock(mark({ simMs, wallMs: Date.now() - 1500, rate: 1000 })).now(), simMs + 1_000_000);
  // A mark ten seconds old is from an owner that is gone: real time, so no follower freezes.
  assert.ok(Math.abs(followClock(mark({ simMs, wallMs: Date.now() - 10_000, rate: 0 })).now() - Date.now()) < 1000, 'a stale mark is real time');
  assert.ok(Math.abs(followClock(() => undefined).now() - Date.now()) < 1000, 'no mark is real time');
  assert.ok(Math.abs(followClock(() => 'not json').now() - Date.now()) < 1000, 'an unreadable mark is real time');
  for (const bad of [{ simMs: 9e15, wallMs: Date.now(), rate: 0 }, { simMs: -1, wallMs: Date.now(), rate: 0 }, { simMs, wallMs: Date.now(), rate: 1e12 }, { simMs, wallMs: 9e15, rate: 0 }]) {
    const now = followClock(mark(bad)).now();
    assert.ok(Math.abs(now - Date.now()) < 1000, `an out-of-range mark is no mark: ${JSON.stringify(bad)}`);
    assert.doesNotThrow(() => new Date(now).toISOString());
  }
  // The largest mark allowed still gives a time a Date can hold.
  assert.doesNotThrow(() => new Date(followClock(mark({ simMs: 8.64e15, wallMs: Date.now() - 500, rate: 1e9 })).now()).toISOString());
  assert.equal(nextMark({ now: () => simMs, sleep: async () => {} }, { simMs, wallMs: Date.now() - 500, rate: 7 }).rate, 0);
});

test('a followed sleep is short at a fast rate and holds while the owner holds', async () => {
  const simMs = Date.parse('2031-01-05T03:30:00.000Z');
  const started = Date.now();
  const fast = JSON.stringify({ simMs, wallMs: started, rate: 1e6 });
  await followClock(() => fast).sleep(DAY_MS);
  assert.ok(Date.now() - started < 1000);
  const held = new AbortController();
  const sleeping = followClock(() => JSON.stringify({ simMs, wallMs: Date.now(), rate: 0 })).sleep(MINUTE_MS, held.signal);
  setTimeout(() => held.abort(), 100);
  await assert.rejects(sleeping);
});
