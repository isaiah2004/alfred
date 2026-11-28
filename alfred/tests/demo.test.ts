import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PacedClock, runDemo } from '../src/commands/demo.ts';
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

// The week is ~370 worker forks; its length is the forks, not the speed.
test('a simulated week tells the whole story and every trace verifies', { timeout: 600_000 }, async (t) => {
  const varDir = mkdtempSync(join(tmpdir(), 'alfred-test-'));
  t.after(() => rmSync(varDir, { recursive: true, force: true }));
  const r = await runDemo({ speed: 1e9, varDir });
  assert.deepEqual(r.problems, []);
  assert.ok(r.runs.sync! >= 300, `sync runs: ${r.runs.sync}`);
  assert.ok(r.runs.checkin! >= 14, `check-ins: ${r.runs.checkin}`);
  assert.ok(r.nothingNew > r.runs.checkin! / 2, `nothing_new: ${r.nothingNew}`);
  assert.equal(r.midweek.filter((m) => m.productIds.includes('D2015') && m.ordered).length, 1);
  assert.deepEqual(r.orders.sunday, { instamart: 1, dealsmart: 1 });
  assert.equal(r.queued.calendar_changed, 1);
  assert.ok(r.folded >= 1);
  assert.equal(r.traces.broken, 0);
  assert.ok(r.traces.total > 300);
});
