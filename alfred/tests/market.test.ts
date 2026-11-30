import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT } from '../src/config.ts';
import { ToolError } from '../src/core/errors.ts';
import { Bus } from '../src/core/bus.ts';
import { Db } from '../src/core/db.ts';
import { IntentJournal } from '../src/core/journal.ts';
import { PolicyEngine } from '../src/core/policy.ts';
import { ToolRunner, type ToolOutcome } from '../src/core/runner.ts';
import { ToolRegistry } from '../src/core/tools.ts';
import { readTrace, TraceWriter, verifyTrace } from '../src/core/trace.ts';
import { dealVsMarket, marketPrices, parseInr } from '../src/domain/market.ts';
import type { Signal } from '../src/domain/signals.ts';
import { checkinJob } from '../src/agent/jobs/checkin.ts';
import { marketCheck, tregTools } from '../src/agent/tregtools.ts';

const fixture = JSON.parse(readFileSync(join(ROOT, 'tests', 'fixtures', 'tregshopping.json'), 'utf8'));
const NOW = '2026-11-30T03:30:00Z';
const deal: Signal = { id: 'sig1', kind: 'deal_hit', at: NOW, source: 'test', key: 'sig1', urgent: true,
  data: { productId: 'D2015', storeId: 'dealsmart', price: 2299, endsAt: '2026-12-02T18:30:00Z', wishId: 'whey', query: 'whey protein' } };

test('the market median and lowest come only from matching offers priced in rupees', () => {
  assert.deepEqual(marketPrices(fixture, 'whey protein'), { offers: 4, medianInr: 2250.25, lowestInr: 1999 });
  assert.deepEqual([marketPrices(fixture, 'running shoes'), marketPrices({ shopping: [] }, 'whey protein'), marketPrices('junk', 'whey protein')], [undefined, undefined, undefined]);
  assert.deepEqual(['₹2,29,999', 'Rs 499', '$32.99', '₹2,000 - ₹3,000', '₹0', '2299', '₹1,,2', '₹1,2'].map(parseInr), [229999, 499, ...Array(6).fill(undefined)]);
  assert.equal(marketPrices({ shopping: [{ title: 'Wheyprotein bar', price: '₹99' }] }, 'whey protein'), undefined); // whole words only
});

test('deal_vs_market stages a deal at or under the median and queues one over it, with the reason', () => {
  const market = { offers: 14, medianInr: 2614, lowestInr: 2249 };
  assert.deepEqual(dealVsMarket(2299, market), { stage: true, pctUnder: 12, reason: 'Checked 14 shops online: 12% under the usual price' });
  assert.equal(dealVsMarket(2614, { ...market, offers: 1 }).reason, 'Checked 1 shop online: at the usual price');
  assert.deepEqual([dealVsMarket(2299, market, 'sample').reason, dealVsMarket(2299, market, 'snapshot').reason, dealVsMarket(2299, { ...market, medianInr: 2150 }, 'snapshot').reason],
    ['Compared with 14 sample shop prices: 12% under the usual price', 'Compared with 14 shop prices: 12% under the usual price', '₹2,299 vs ₹2,150 usual in recorded prices']);
  assert.deepEqual(dealVsMarket(2299, { ...market, medianInr: 2150 }), { stage: false, pctUnder: -7, reason: '₹2,299 vs ₹2,150 usual online' });
});

test('the committed snapshot keeps the default week: the whey deal is under the usual price', () => {
  const snap = JSON.parse(readFileSync(join(ROOT, 'data', 'treg', 'shopping.json'), 'utf8'));
  const market = marketPrices(snap.replies['whey protein'], 'whey protein')!;
  assert.deepEqual([market.offers, market.medianInr, market.lowestInr, snap.label, snap.handWritten], [14, 2614, 2249, 'sample data, not a live check', true]);
  assert.equal(dealVsMarket(2299, market).stage, true);
});

async function checkin(verdict: { stage: boolean; reason: string } | ToolError | undefined) {
  const calls: string[] = [];
  const steps: Array<{ title: string; data: Record<string, unknown> }> = [];
  const marks: Array<[string, string]> = [];
  const saved: unknown[] = [];
  const result = { products: [{ productId: 'D2015', title: 'Whey', brand: 'MuscleVeda', price: 2299, mrp: 2799, stock: 3 }] };
  await checkinJob({ now: NOW, caps: { perStore: 5000, combo: 9000, budget: 9000 }, memory: {}, sink: { save: (s) => { saved.push(s); } },
    signals: { unhandled: () => (marks.length ? [] : [deal]), queued: () => [], mark: (id, by) => { marks.push([id, by]); } },
    market: async () => { if (verdict instanceof ToolError) throw verdict; return verdict && { ...verdict, pctUnder: 0, offers: 14, medianInr: 2614, lowestInr: 2249, label: 'sample data, not a live check', sample: true as const }; },
  })({ runId: 'run1', signal: new AbortController().signal, step: (title, data = {}) => { steps.push({ title, data }); },
    call: async (name): Promise<ToolOutcome> => { calls.push(name); return { ok: true, result: name.endsWith('.get_cart') ? { lines: [] } : result }; } });
  return { calls, steps, marks, saved: saved as Array<{ adjustments: Array<{ rule: string; reason: string }> }> };
}

test('a deal under the market median is staged mid-week and the session says why', async () => {
  const r = await checkin({ stage: true, reason: 'Compared with 14 sample shop prices: 12% under the usual price' });
  assert.deepEqual(r.marks, [['sig1', 'midweek']]);
  assert.ok(r.saved[0].adjustments.some((a) => a.rule === 'deal_vs_market' && a.reason === 'Compared with 14 sample shop prices: 12% under the usual price (sample data, not a live check)'));
});

test('a deal over the market median is queued for Sunday with the reason, and no store is touched', async () => {
  const r = await checkin({ stage: false, reason: '₹2,299 vs ₹2,150 usual online' });
  assert.deepEqual([r.marks, r.calls, r.saved.length], [[['sig1', 'queued']], [], 0]);
  const handled = r.steps.find((s) => s.title === 'signal_handled')!.data;
  assert.deepEqual([handled.rule, handled.reason], ['deal_vs_market', '₹2,299 vs ₹2,150 usual online']);
  assert.ok(!r.steps.some((s) => s.title === 'midweek_failed'));
  // No market data: handled as before.
  assert.deepEqual((await checkin(undefined)).marks, [['sig1', 'midweek']]);
});

test('the market check costs land in the trace, and a refused check is "no market check"', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'alfred-test-'));
  const db = new Db(join(dir, 'alfred.db'));
  db.createRun({ id: 'run1', kind: 'test', trigger: 'test' });
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const registry = new ToolRegistry();
  for (const tool of tregTools({ call: async () => ({ source: 'live', costUsd: 0.002, body: fixture }) })) registry.register(tool);
  const trace = new TraceWriter(dir, 'run1');
  const runner = new ToolRunner({ registry, trace, journal: new IntentJournal(db), bus: new Bus(db), policy: new PolicyEngine(), policyCtx: {
    runId: 'run1', runState: () => 'running', killAll: () => false, leaseValid: () => true, costUsd: () => 0, costBudgetUsd: 1, capPerOrder: 4000, capPerWeek: 9000,
    weekSpend: () => 0, live: false, quarantined: () => false, verifyApproval: () => ({ ok: false, reason: 'no' }) } });
  const steps: string[] = [];
  const rt = { step: (title: string) => { steps.push(title); } };
  const v = await marketCheck(rt, (name, args, why) => runner.call(name, args, { signal: new AbortController().signal, why }), { ...deal, data: { ...deal.data, price: 2400 } });
  assert.deepEqual([v?.stage, v?.medianInr], [false, 2250.25]);
  const result = readTrace(trace.path).find((r) => r.type === 'tool_result')!.data.result as { costUsd: number; market: unknown; body?: unknown };
  assert.deepEqual([result.costUsd, result.market, result.body], [0.002, { offers: 4, medianInr: 2250.25, lowestInr: 1999 }, undefined]);
  assert.equal(verifyTrace(trace.path).ok, true);
  const refused = await marketCheck(rt, async () => ({ ok: false, error: { code: 'CAP_EXCEEDED' as const, message: 'treg_cap_run', retryable: false, details: {} } }), deal);
  const noQuery = await marketCheck(rt, async () => assert.fail('no call expected'), { ...deal, data: { ...deal.data, query: undefined } });
  assert.deepEqual([refused, noQuery, steps], [undefined, undefined, ['deal_vs_market', 'market_unchecked', 'market_unchecked']]);
  // An abort, a lost lease or a kill stops the run: it is never "no market check", so no order follows.
  for (const [code, details] of [['ABORTED', {}], ['NO_LEASE', {}], ['POLICY_DENIED', { rule: 'kill_switch' }], ['POLICY_DENIED', {}]] as const) await assert.rejects(marketCheck(rt, async () => ({ ok: false, error: { code, message: 'stopped', retryable: false, details } }), deal), { code });
  assert.equal(steps.length, 3);
  // In the check-in, that ends the run before the deal is staged or queued.
  await assert.rejects(checkin(new ToolError('POLICY_DENIED', 'kill_all is on', { rule: 'kill_switch' })), { code: 'POLICY_DENIED' });
});
