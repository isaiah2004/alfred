// End-to-end proof of the simulated week: runs it through the real processes and checks the story.
// Slow (about 370 worker forks), so it lives here instead of `npm test`.
//   npm run demo:check
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runDemo } from '../src/commands/demo.ts';
import { Db } from '../src/core/db.ts';
import { activeMandate, latestMandate } from '../src/core/mandatedb.ts';
import { listTraces, readTrace, type TraceRecord } from '../src/core/trace.ts';
import { sleep } from '../src/core/util.ts';
import { DELIVERIES_KEY, parseDeliveries } from '../src/domain/carryover.ts';
import { Session } from '../src/domain/schemas.ts';

const varDir = mkdtempSync(join(tmpdir(), 'alfred-demo-check-'));
try {
  const traces = () => listTraces(join(varDir, 'traces')).flatMap(readTrace);
  // Held at the end with Alfred still up: the kill switch revokes the mandate, and switching back on does not restore it.
  let revoked: TraceRecord | undefined;
  let restored = true;
  const r = await runDemo({ speed: 1e9, varDir, hold: async () => {
    const db = new Db(join(varDir, 'alfred.db'));
    db.setControl('kill_all', 'on');
    for (let i = 0; i < 200 && !revoked; i++) { await sleep(50); revoked = traces().find((t) => t.type === 'mandate_revoked'); }
    db.setControl('kill_all', 'off');
    await sleep(600);
    restored = latestMandate(db)?.status !== 'revoked' || activeMandate(db, Number.MAX_SAFE_INTEGER - 1) !== undefined;
    db.close();
  } });
  assert.deepEqual(r.problems, []);
  assert.ok(r.runs.sync! >= 300, `sync runs: ${r.runs.sync}`);
  assert.ok(r.runs.checkin! >= 14, `check-ins: ${r.runs.checkin}`);
  assert.ok(r.nothingNew > r.runs.checkin! / 2, `nothing_new: ${r.nothingNew}`);
  // The whey deal is outside the mandate: it asks, the stand-in never approves a mid-week request, and it expires unbought.
  const whey = r.midweek.filter((m) => m.productIds.includes('D2015'));
  assert.deepEqual(whey.map((m) => m.ordered), [false]);
  const all = traces();
  const step = (type: string, sessionId?: string) => all.filter((t) => t.type === type && (sessionId === undefined || t.data.sessionId === sessionId));
  const [signed, ...more] = step('mandate_signed');
  assert.ok(signed?.data.signedBy === 'demo_standin' && !more.length, 'the stand-in signed the mandate once');
  assert.deepEqual(Object.keys(signed.data.ceilings as object), ['capPerOrder', 'capPerWeek'], 'the signed mandate traced more than its two caps');
  const mandate = `mandate:${String(signed.data.mandateId)}`;
  assert.ok(step('mandate_refused', whey[0]!.sessionId)[0]?.data.breaks, 'the whey deal was not refused by the mandate');
  assert.equal(step('midweek_expired', whey[0]!.sessionId).length, 1, 'the unanswered whey request did not expire');
  assert.equal(step('approval', whey[0]!.sessionId).length, 0, 'something approved the whey deal');
  assert.deepEqual(r.orders.sunday, { instamart: 1, dealsmart: 1 });
  assert.equal(r.queued.calendar_changed, 1);
  assert.ok(r.folded >= 1);
  // Taste memory: the second Sunday asks far fewer choices than the first.
  assert.ok(r.choices?.lastWeek !== undefined && r.choices.lastWeek - r.choices.yours >= 10, `choices: ${JSON.stringify(r.choices)}`);
  // Occasions: the anniversary nudge, then (keyless) the gift-shortlist plan.
  assert.equal(r.occasion?.nudge, 'Your anniversary is Sat 12 Dec. Want me to plan something?');
  assert.deepEqual([r.occasion?.source, r.occasion?.plans], ['keyless', 1]);
  // The front page: built by rules on the first Sunday, before the Monday approval gate, with a calendar clash dropped.
  const front = (title: string) => all.filter((t) => t.type === 'step' && t.data.title === title);
  const [built] = front('front_page_built'); // Monday 00:00 IST is 18:30 UTC on Sunday
  assert.ok(Number(built?.data.shown) >= 1 && String(built?.data.at) < '2026-11-29T18:30:00.000Z', 'no front page card was shown on the first Sunday');
  assert.ok(front('card_dropped').some((t) => t.data.reason === 'clash'), 'no front page card was dropped for a calendar clash');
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
  // The oats top-up checked out under the mandate, with no tap: its approval and its authority name the mandate.
  const oats = r.midweek.find((m) => m.ordered && m.productIds.length === 1)!;
  assert.deepEqual([step('approval', oats?.sessionId)[0]?.data.authority, step('checkout_authority', oats?.sessionId)[0]?.data.authority], [mandate, mandate]);
  assert.equal(revoked?.data.by, 'kill_switch', 'the kill switch did not revoke the mandate');
  assert.equal(restored, false, 'switching back on restored the mandate');
  console.log('demo:check: the simulated week told the whole story');
} finally {
  rmSync(varDir, { recursive: true, force: true });
}
