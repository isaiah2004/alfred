import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT } from '../src/config.ts';
import { Db } from '../src/core/db.ts';
import { TREG_URL, TregPort, type TregCaps } from '../src/proc/treg.ts';

const SHOP = 'serper.google.serp.shopping';
const ARGS = { q: 'whey protein', gl: 'in', hl: 'en', num: 40 };
const SNAPSHOTS = join(ROOT, 'data', 'treg');
type Reply = (init: RequestInit) => Response | Promise<Response>;

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers });
const hang: Reply = (init) => new Promise((_, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted'))));

function setup(t: TestContext, reply: Reply, caps: TregCaps = { tregCapRunUsd: 0.02, tregCapWeekUsd: 0.2 }) {
  const dir = mkdtempSync(join(tmpdir(), 'alfred-test-'));
  const db = new Db(join(dir, 'alfred.db'));
  for (const id of ['run1', 'run2']) db.createRun({ id, kind: 'test', trigger: 'test' });
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const sent: Array<{ url: string; init: RequestInit }> = [];
  const port = new TregPort({ token: 'test-token', caps, snapshotDir: SNAPSHOTS, now: () => Date.parse('2026-12-01T10:00:00Z'), timeoutMs: 50,
    fetch: async (url, init) => { sent.push({ url: String(url), init: init ?? {} }); return reply(init ?? {}); } });
  const ctx = (runId = 'run1') => ({ db, runId, signal: new AbortController().signal, admit: () => {} });
  return { db, port, sent, ctx };
}

test('a Treg tool off the allowlist is refused before anything is sent', async (t) => {
  const { port, sent, ctx } = setup(t, () => json({}));
  for (const id of ['treg.people.email.find', 'serper.google.serp.organic', 'constructor']) {
    await assert.rejects(port.call(ctx(), id, ARGS), (e: { code: string; details: { rule: string } }) => e.code === 'POLICY_DENIED' && e.details.rule === 'treg_allowlist');
  }
  assert.equal(sent.length, 0);
});

test('a live Treg call caps its price in a header and adds the charged cost to the run', async (t) => {
  const { db, port, sent, ctx } = setup(t, () => json({ shopping: [] }, 200, { 'x-treg-cost-micro': '2000', 'x-treg-call-id': 'call_1' }));
  const r = await port.call(ctx(), SHOP, ARGS);
  assert.deepEqual([r.source, r.costUsd, r.callId, r.body], ['live', 0.002, 'call_1', { shopping: [] }]);
  const headers = sent[0].init.headers as Record<string, string>;
  assert.equal(sent[0].url, `${TREG_URL}${SHOP}`);
  assert.equal(headers['x-treg-route-max-cost'], '0.01');
  assert.ok(headers['idempotency-key']);
  assert.equal(db.getRun('run1')?.cost_usd, 0.002);
});

test('a 402, a 429, a 5xx or a timeout falls back to the snapshot and never throws', async (t) => {
  const cases: Array<[Reply, string, number]> = [
    [() => json({ error: 'insufficient_balance' }, 402), 'http_402', 1],
    [() => json({ error: 'rate_limited' }, 429), 'http_429', 1],
    [() => json({}, 503), 'http_5xx', 2],
    [hang, 'timeout', 2],
  ];
  for (const [reply, fallback, attempts] of cases) {
    const { port, sent, ctx } = setup(t, reply);
    const r = await port.call(ctx(), SHOP, ARGS);
    assert.deepEqual([r.source, r.fallback, r.label, r.recordedAt], ['snapshot', fallback, 'snapshot from 30 Nov', '2026-11-30'], fallback);
    assert.ok(Array.isArray((r.body as { shopping: unknown[] }).shopping));
    assert.equal(sent.length, attempts, fallback);
    // A retry repeats the idempotency key, so Treg never charges it twice.
    assert.equal(new Set(sent.map((s) => (s.init.headers as Record<string, string>)['idempotency-key'])).size, 1);
  }
});

test('the per-run and per-week Treg caps refuse a call that could pass them', async (t) => {
  const charged = () => json({ shopping: [] }, 200, { 'x-treg-cost-micro': '10000' });
  const rule = (name: string) => (e: { code: string; details: { rule: string } }) => e.code === 'CAP_EXCEEDED' && e.details.rule === name;
  const run = setup(t, charged, { tregCapRunUsd: 0.015, tregCapWeekUsd: 1 });
  await run.port.call(run.ctx(), SHOP, ARGS);
  await assert.rejects(run.port.call(run.ctx(), SHOP, ARGS), rule('treg_cap_run'));
  assert.equal(run.sent.length, 1);
  const week = setup(t, charged, { tregCapRunUsd: 1, tregCapWeekUsd: 0.015 });
  await week.port.call(week.ctx('run1'), SHOP, ARGS);
  await assert.rejects(week.port.call(week.ctx('run2'), SHOP, ARGS), rule('treg_cap_week'));
  assert.equal(week.sent.length, 1);
});

test('with no token the snapshot is read, labelled, and nothing is sent', async (t) => {
  const { ctx } = setup(t, () => json({}));
  const port = new TregPort({ caps: { tregCapRunUsd: 0.02, tregCapWeekUsd: 0.2 }, snapshotDir: SNAPSHOTS, fetch: () => { throw new Error('no request expected'); } });
  const r = await port.call(ctx(), SHOP, ARGS);
  assert.deepEqual([r.source, r.fallback, r.costUsd, r.label], ['snapshot', 'no_token', 0, 'snapshot from 30 Nov']);
  const none = await port.call(ctx(), SHOP, { ...ARGS, q: 'unknown thing' });
  assert.deepEqual([none.source, none.body], ['none', undefined]);
  await assert.rejects(port.call(ctx(), SHOP, { ...ARGS, gl: 'us' }), { code: 'INVALID_ARGS' });
});
