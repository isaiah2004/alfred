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
