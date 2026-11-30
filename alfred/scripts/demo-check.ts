// End-to-end proof of the simulated week: runs it through the real processes and checks the story.
// Slow (about 370 worker forks), so it lives here instead of `npm test`.
//   npm run demo:check
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runDemo } from '../src/commands/demo.ts';
import { Db } from '../src/core/db.ts';
import { DELIVERIES_KEY, parseDeliveries } from '../src/domain/carryover.ts';
import { Session } from '../src/domain/schemas.ts';

const varDir = mkdtempSync(join(tmpdir(), 'alfred-demo-check-'));
try {
  const r = await runDemo({ speed: 1e9, varDir });
  assert.deepEqual(r.problems, []);
  assert.ok(r.runs.sync! >= 300, `sync runs: ${r.runs.sync}`);
  assert.ok(r.runs.checkin! >= 14, `check-ins: ${r.runs.checkin}`);
  assert.ok(r.nothingNew > r.runs.checkin! / 2, `nothing_new: ${r.nothingNew}`);
  assert.equal(r.midweek.filter((m) => m.productIds.includes('D2015') && m.ordered).length, 1);
  assert.deepEqual(r.orders.sunday, { instamart: 1, dealsmart: 1 });
  assert.equal(r.queued.calendar_changed, 1);
  assert.ok(r.folded >= 1);
  // Taste memory: the second Sunday asks far fewer choices than the first.
  assert.ok(r.choices?.lastWeek !== undefined && r.choices.lastWeek - r.choices.yours >= 10, `choices: ${JSON.stringify(r.choices)}`);
  // Occasions: the anniversary nudge, then (keyless) the gift-shortlist plan.
  assert.equal(r.occasion?.nudge, 'Your anniversary is Sat 12 Dec. Want me to plan something?');
  assert.deepEqual([r.occasion?.source, r.occasion?.plans], ['keyless', 1]);
  assert.equal(r.traces.broken, 0);
  assert.ok(r.traces.total > 300);
  // The loop closes: both grocery orders restocked the pantry once, and the next Sunday shows the queued spike and the mid-week oats.
  const db = new Db(join(varDir, 'alfred.db'));
  const deliveries = parseDeliveries(db.getControl(DELIVERIES_KEY));
  const next = Session.parse(db.latestWeekSession());
  db.close();
  assert.deepEqual(deliveries?.map((d) => d.storeId), ['instamart', 'instamart']);
  assert.ok(next.needs.some((n) => n.id === 'need_fitness_greek_yogurt'), 'the queued spike added no protein');
  assert.match(next.adjustments.find((a) => a.rule === 'workload_spike_protein')?.reason ?? '', /^Added greek yogurt because your week looks heavy/);
  assert.deepEqual(next.adjustments.filter((a) => a.rule === 'bought_midweek').map((a) => a.reason), ['Skipped rolled oats, bought on Mon.']);
  console.log('demo:check: the simulated week told the whole story');
} finally {
  rmSync(varDir, { recursive: true, force: true });
}
