import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PacedClock } from '../src/commands/demo.ts';
import { sleep } from '../src/core/util.ts';

const START = '2026-11-29T03:30:00.000Z';

test('the paced clock stands still while its gate holds, then moves one step', async () => {
  let hold = true;
  const clock = new PacedClock(START, 1e9, async () => { while (hold) await sleep(5); return true; });
  const step = clock.sleep(60_000);
  await sleep(50);
  assert.equal(clock.now(), Date.parse(START));
  hold = false;
  await step;
  assert.equal(clock.now(), Date.parse(START) + 60_000);
});

test('the paced clock tells what it showed at an earlier wall-clock moment', async () => {
  const before = Date.now();
  const clock = new PacedClock(START, 1e9, async () => false);
  await sleep(20);
  const first = Date.now();
  await sleep(20);
  await clock.sleep(60_000);
  await sleep(20);
  await clock.sleep(60_000);
  assert.equal(clock.at(before - 1000), Date.parse(START));
  assert.equal(clock.at(first), Date.parse(START));
  assert.equal(clock.at(Date.now() + 1000), Date.parse(START) + 120_000);
});
