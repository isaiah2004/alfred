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
  // A mark ten seconds old is extrapolated one second at most: its owner has stalled.
  assert.equal(followClock(mark({ simMs, wallMs: Date.now() - 10_000, rate: 1000 })).now(), simMs + 1_000_000);
  assert.ok(Math.abs(followClock(() => undefined).now() - Date.now()) < 1000, 'no mark is real time');
  assert.ok(Math.abs(followClock(() => 'not json').now() - Date.now()) < 1000, 'an unreadable mark is real time');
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
