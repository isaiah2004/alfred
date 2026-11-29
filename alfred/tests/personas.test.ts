import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WEEK_PARSERS, loadWeekInputs } from '../src/agent/inputs.ts';
import { checkinJob } from '../src/agent/jobs/checkin.ts';
import { dealWatch } from '../src/agent/jobs/dealwatch.ts';
import { weeklyJob, type WeeklyRt } from '../src/agent/jobs/weekly.ts';
import { layerPersona, personaCaps, personaNames, type Persona } from '../src/agent/persona.ts';
import { HARD_CAP_PER_ORDER_INR, HARD_CAP_PER_WEEK_INR, ROOT } from '../src/config.ts';
import type { Session, WishItem } from '../src/domain/schemas.ts';
import { dealHit, type Signal } from '../src/domain/signals.ts';
import { WEEK_STAGES } from '../src/domain/week.ts';
import { loadCatalog as dealsCatalog } from '../src/stores/dealsmart/catalog.ts';
import { DealsMartState } from '../src/stores/dealsmart/state.ts';
import { loadCatalog as instamartCatalog } from '../src/stores/instamart/catalog.ts';
import { InstamartState } from '../src/stores/instamart/state.ts';
import { InstamartStore } from '../src/stores/instamart/store.ts';

const DATA = join(ROOT, 'data');
/** The demo's first Sunday session, Sun 29 Nov 09:00 IST, plans the week from Monday 30 Nov. */
const SUNDAY = '2026-11-29T03:30:00.000Z';
const MONDAY = '2026-11-30T02:30:00.000Z';

/**
 * One persona's first Sunday, offline: its layered seeds, the real week stages and planner, and the mock
 * stores' own search over the real catalogs. No model, no processes; store writes just succeed.
 */
async function sunday(t: TestContext, name: string) {
  const dir = mkdtempSync(join(tmpdir(), 'alfred-test-'));
  const dataDir = join(dir, 'data');
  const persona = layerPersona(DATA, name, dataDir);
  const instamartState = new InstamartState(join(dir, 'instamart.db'));
  const instamart = new InstamartStore(instamartState, instamartCatalog(join(dataDir, 'catalog', 'instamart.json')));
  const deals = new DealsMartState(join(dir, 'dealsmart.db'), dealsCatalog(join(dataDir, 'catalog', 'deals.json')));
  t.after(() => {
    instamartState.close();
    deals.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const steps: Array<{ title: string; data?: Record<string, unknown> }> = [];
  const rt: WeeklyRt = {
    runId: `run_${name}`, signal: new AbortController().signal, step: (title, data) => { steps.push({ title, data }); },
    call: async (tool, args) => {
      const query = (args as { query: string }).query;
      if (tool === 'instamart.search') return { ok: true, result: instamart.searchProducts({ query }) };
      if (tool === 'dealsmart.search') return { ok: true, result: deals.search({ query }) };
      return { ok: true, result: {} };
    },
  };
  const capped = personaCaps(persona, { capPerOrder: HARD_CAP_PER_ORDER_INR, capPerWeek: HARD_CAP_PER_WEEK_INR });
  const caps = { perStore: capped.capPerOrder, combo: capped.capPerWeek, budget: capped.capPerWeek };
  let session: Session | undefined;
  const r = await weeklyJob(rt, { weekStart: '2026-11-30', loadInputs: (ws) => loadWeekInputs(dataDir, ws, WEEK_PARSERS, SUNDAY),
    stages: WEEK_STAGES, sink: { save: (s) => { session = s; } }, caps, memory: {} });
  assert.equal(r.state, 'awaiting_approval', r.reason);
  const total = session!.carts.reduce((sum, c) => sum + c.total, 0);
  const wishlist = JSON.parse(readFileSync(join(dataDir, 'week', 'wishlist.json'), 'utf8')) as WishItem[];
  return { persona, session: session!, total, caps, rt, steps, deals, dataDir, wishlist };
}

const rules = (s: Session, rule: string) => s.adjustments.filter((a) => a.rule === rule);

test('a persona is chosen by name, and an unknown name or a raised cap is refused', () => {
  for (const name of ['default', 'host', 'saver']) assert.ok(personaNames(DATA).includes(name), name);
  assert.throws(() => layerPersona(DATA, '../week', join(tmpdir(), 'alfred-test-never')), /unknown persona/);
  const greedy: Persona = { title: 'x', capPerOrder: 1e9, capPerWeek: 100 };
  assert.deepEqual(personaCaps(greedy, { capPerOrder: 5000, capPerWeek: 12000 }), { capPerOrder: 5000, capPerWeek: 100 });
});

test('default persona is the demo week unchanged: the same seeds and the whey deal on Monday', async (t) => {
  assert.deepEqual(readdirSync(join(DATA, 'personas', 'default')), ['persona.json']);
  const w = await sunday(t, 'default');
  for (const file of readdirSync(join(DATA, 'week'))) {
    assert.equal(readFileSync(join(w.dataDir, 'week', file), 'utf8'), readFileSync(join(DATA, 'week', file), 'utf8'), file);
  }
  assert.deepEqual(w.persona.deal, { productId: 'D2015', price: 2799, dropped: 2299, dropAt: '2026-11-29T18:30:00.000Z', backAt: '2026-12-02T18:30:00.000Z', midweek: true });
  assert.ok(rules(w.session, 'away_pause_perishables').length > 0);
  assert.ok(rules(w.session, 'guests_scale_up').length > 0);
});

test('host persona scales the week for six guests on Saturday and offers birthday gifts within budget', async (t) => {
  const w = await sunday(t, 'host');
  const guests = rules(w.session, 'guests_scale_up');
  assert.ok(guests.length >= 3);
  assert.ok(guests.every((a) => a.reason === '6 guest person-days for a household of 2' && a.after! > a.before!));
  const gift = w.session.decisions.find((d) => d.needId === 'need_gift_p_rohan_2026-12-10')!;
  assert.equal(gift.kind, 'taste');
  assert.ok(gift.options.length > 0);
  assert.ok(gift.options.every((o) => o.price! <= 1500), JSON.stringify(gift.options));
  assert.ok(!gift.options.some((o) => o.productId === 'D2004'), 'the ₹1,899 coffee kit is over the ₹1,500 budget');
});

test('saver persona trims the wishlist under a tight cap, then the Wednesday deal opens a mid-week approval it can afford', async (t) => {
  const w = await sunday(t, 'saver');
  assert.deepEqual(rules(w.session, 'budget_trim').map((a) => a.needId), ['need_wish_gps_watch', 'need_wish_shoes']);
  assert.equal(w.caps.budget, 3800);
  const left = w.caps.budget - w.total;
  const deal = w.persona.deal!;
  assert.ok(left >= deal.dropped, `₹${left} left this week`);

  // Monday: the story drops the whey price; the listing says the deal ends Wednesday night.
  w.deals.setPrice(deal.productId, deal.dropped);
  const { hits } = await dealWatch(w.rt, w.wishlist);
  const hit = hits.find((h) => h.productId === deal.productId && h.targetMet)!;
  const endsAt = w.deals.search({ query: 'whey protein' }).products.find((p) => p.productId === deal.productId)!.endsAt;
  assert.equal(endsAt, '2026-12-02T23:59:00+05:30');
  const finding = dealHit({ productId: hit.productId, storeId: 'dealsmart', price: hit.price, endsAt, wishId: hit.wishId, query: 'whey protein' }, MONDAY);
  assert.equal(finding.urgent, true);
  const signal = { ...finding, id: 'sig_whey', at: MONDAY, source: 'deals.watch' } as Signal;
  const saved: Session[] = [];
  const marks: string[] = [];
  await checkinJob({ now: MONDAY, signals: { unhandled: () => [signal], queued: () => [], mark: (_id, by) => { marks.push(by); } },
    sink: { save: (s) => { saved.push(s); } }, caps: w.caps, memory: {} })(w.rt);
  assert.deepEqual(marks, ['midweek']);
  assert.equal(saved[0]!.carts[0]!.total, deal.dropped);
  assert.ok(w.steps.some((s) => s.title === 'midweek_ready'));
});
