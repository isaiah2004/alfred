import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT } from '../src/config.ts';
import { Db } from '../src/core/db.ts';
import { ToolError } from '../src/core/errors.ts';
import { SAMPLE_LABEL, TREG_URL, TregPort, type TregCaps } from '../src/proc/treg.ts';

const SHOP = 'serper.google.serp.shopping';
const ARGS = { q: 'whey protein', gl: 'in', hl: 'en', num: 40 };
const SAMPLES = join(ROOT, 'data', 'treg');
type Reply = (init: RequestInit) => Response | Promise<Response>;
type Rejection = { code: string; details: { rule: string } };

const json = (body: unknown, status = 200, cost: string | null = '2000') => new Response(JSON.stringify(body), { status, headers: cost === null ? {} : { 'x-treg-cost-micro': cost } });
const hang: Reply = (init) => new Promise((_, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
const rule = (code: string, name: string) => (e: Rejection) => e.code === code && e.details.rule === name;

function setup(t: TestContext, reply: Reply, caps: TregCaps = { tregCapRunUsd: 0.02, tregCapWeekUsd: 0.2 }, snapshotDir = SAMPLES) {
  const dir = mkdtempSync(join(tmpdir(), 'alfred-test-'));
  const db = new Db(join(dir, 'alfred.db'));
  for (const [id, kind] of [['run1', 'checkin'], ['run2', 'checkin'], ['weekly1', 'weekly']]) db.createRun({ id, kind, trigger: 'test' });
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const sent: Array<{ url: string; init: RequestInit }> = [];
  const port = () => new TregPort({ token: 'test-token', caps, snapshotDir, now: () => Date.parse('2026-12-01T10:00:00Z'), timeoutMs: 50,
    fetch: async (url, init) => { sent.push({ url: String(url), init: init ?? {} }); return reply(init ?? {}); } });
  const ctx = (runId = 'run1', signal = new AbortController().signal) => ({ db, runId, signal, admit: () => {} });
  return { dir, db, port: port(), freshPort: port, sent, ctx, week: () => JSON.parse(db.getControl('treg_week_spend') ?? 'null')?.usd };
}

test('a Treg tool off the allowlist, or outside its jobs, is refused before anything is sent', async (t) => {
  const { port, sent, ctx } = setup(t, () => json({}));
  for (const id of ['treg.people.email.find', 'serper.google.serp.organic', 'constructor']) await assert.rejects(port.call(ctx(), id, ARGS), rule('POLICY_DENIED', 'treg_allowlist'));
  await assert.rejects(port.call(ctx('weekly1'), SHOP, ARGS), rule('POLICY_DENIED', 'treg_job_scope'));
  assert.equal(sent.length, 0);
});

test('a live Treg call caps its price in a header, refuses redirects and adds the charged cost to the run', async (t) => {
  const { db, port, sent, ctx } = setup(t, () => json({ shopping: [] }));
  const r = await port.call(ctx(), SHOP, ARGS);
  assert.deepEqual([r.source, r.costUsd, r.body, r.costClamped, db.getRun('run1')?.cost_usd], ['live', 0.002, { shopping: [] }, undefined, 0.002]);
  const headers = sent[0].init.headers as Record<string, string>;
  assert.deepEqual([sent[0].url, headers['x-treg-route-max-cost'], sent[0].init.redirect, headers['idempotency-key'].length], [`${TREG_URL}${SHOP}`, '0.01', 'error', 32]);
});

test('a missing cost header counts at the price cap, and a cost over the cap is clamped and flagged', async (t) => {
  for (const [cost, clamped] of [[null, undefined], ['junk', undefined], ['50000', true]] as const) {
    const { db, port, ctx, week } = setup(t, () => json({ shopping: [] }, 200, cost));
    const r = await port.call(ctx(), SHOP, ARGS);
    assert.deepEqual([r.costUsd, r.costClamped, db.getRun('run1')?.cost_usd, week()], [0.01, clamped, 0.01, 0.01], String(cost));
  }
});

test('with a token, a 402, 429, 5xx or timeout falls back to a recorded snapshot, never to sample prices', async (t) => {
  const cases: Array<[Reply, string, number]> = [[() => json({}, 402, '0'), 'http_402', 1], [() => json({}, 429, '0'), 'http_429', 1], [() => json({}, 503, '0'), 'http_5xx', 2], [hang, 'timeout', 2]];
  const { dir: recordedDir } = setup(t, hang);
  writeFileSync(join(recordedDir, 'shopping.json'), JSON.stringify({ label: 'snapshot from 1 Dec', recordedAt: '2026-12-01', handWritten: false, replies: { 'whey protein': { shopping: [] } } }));
  for (const [reply, fallback, attempts] of cases) {
    const [sample, live] = [setup(t, reply), setup(t, reply, undefined, recordedDir)];
    const [r, recorded] = [await sample.port.call(sample.ctx(), SHOP, ARGS), await live.port.call(live.ctx(), SHOP, ARGS)];
    assert.deepEqual([r.source, r.body], ['none', undefined], `${fallback} with only sample prices`);
    // A retry repeats the idempotency key, so Treg never charges it twice.
    const keys = new Set(live.sent.map((s) => (s.init.headers as Record<string, string>)['idempotency-key']));
    assert.deepEqual([recorded.source, recorded.fallback, recorded.label, recorded.sample, live.sent.length, keys.size], ['snapshot', fallback, 'snapshot from 1 Dec', undefined, attempts, 1], fallback);
  }
});

test('the per-run and per-week Treg caps refuse a call, and the week cap holds across gateway restarts', async (t) => {
  const charged = () => json({ shopping: [] }, 200, '10000');
  const run = setup(t, charged, { tregCapRunUsd: 0.015, tregCapWeekUsd: 1 });
  await run.port.call(run.ctx(), SHOP, ARGS);
  await assert.rejects(run.port.call(run.ctx(), SHOP, ARGS), rule('CAP_EXCEEDED', 'treg_cap_run'));
  const week = setup(t, charged, { tregCapRunUsd: 1, tregCapWeekUsd: 0.015 });
  await week.port.call(week.ctx('run1'), SHOP, ARGS);
  await assert.rejects(week.freshPort().call(week.ctx('run2'), SHOP, ARGS), rule('CAP_EXCEEDED', 'treg_cap_week'));
  run.db.setControl('treg_week_spend', '{not json');
  await assert.rejects(run.port.call(run.ctx('run2'), SHOP, ARGS), rule('CAP_EXCEEDED', 'treg_cap_week'));
  assert.deepEqual([run.sent.length, week.sent.length], [1, 1]);
});

test('a killed run makes no request and no write, and a kill mid-call leaves nothing reserved', async (t) => {
  const { db, port, sent, ctx, week } = setup(t, hang);
  const refused = { ...ctx(), admit: () => { throw new ToolError('POLICY_DENIED', 'refused: run is killed'); } };
  await assert.rejects(port.call(refused, SHOP, ARGS), { code: 'POLICY_DENIED' });
  assert.deepEqual([sent.length, db.getControl('treg_week_spend')], [0, undefined]);
  const kill = new AbortController();
  setTimeout(() => kill.abort(new ToolError('ABORTED', 'killed')), 20);
  await assert.rejects(port.call(ctx('run1', kill.signal), SHOP, ARGS), { code: 'ABORTED' });
  assert.deepEqual([week(), db.getRun('run1')?.cost_usd], [0.01, 0.01]);
  // kill_all turned on while attempt 1 was in flight: the retry is never sent.
  let killed = false; const flip = setup(t, () => { killed = true; return json({}, 503, '0'); });
  await assert.rejects(flip.port.call({ ...flip.ctx(), admit: () => { if (killed) throw new ToolError('POLICY_DENIED', 'kill_all is on'); } }, SHOP, ARGS), { code: 'POLICY_DENIED' });
  assert.deepEqual([flip.sent.length, flip.week()], [1, 0]);
});

test('with no token the sample snapshot is read, labelled as sample data, and nothing is sent', async (t) => {
  const { ctx } = setup(t, () => json({}));
  const port = new TregPort({ caps: { tregCapRunUsd: 0.02, tregCapWeekUsd: 0.2 }, snapshotDir: SAMPLES, fetch: () => { throw new Error('no request expected'); } });
  const r = await port.call(ctx(), SHOP, ARGS);
  assert.deepEqual([r.source, r.fallback, r.costUsd, r.label, r.sample], ['snapshot', 'no_token', 0, SAMPLE_LABEL, true]);
  assert.deepEqual(await port.call(ctx(), SHOP, { ...ARGS, q: 'unknown thing' }), { source: 'none', toolId: SHOP, costUsd: 0, fallback: 'no_token' });
  await assert.rejects(port.call(ctx(), SHOP, { ...ARGS, gl: 'us' }), { code: 'INVALID_ARGS' });
});
