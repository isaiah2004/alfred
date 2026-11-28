// Failure injection through the real supervisor, gateway, worker and mock stores. See docs/CHAOS.md.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCheckout } from '../src/agent/checkoutrun.ts';
import { cartArgs, toCandidates } from '../src/agent/normalise.ts';
import { PriceBook, storeTools } from '../src/agent/storetools.ts';
import { loadConfig, ROOT } from '../src/config.ts';
import { asToolError, type ToolError } from '../src/core/errors.ts';
import { IntentJournal } from '../src/core/journal.ts';
import { PolicyEngine } from '../src/core/policy.ts';
import { reconcile } from '../src/core/reconcile.ts';
import { withTimeout } from '../src/core/reliability.ts';
import { ToolRunner } from '../src/core/runner.ts';
import { ToolRegistry } from '../src/core/tools.ts';
import { readTrace, TraceWriter, verifyTrace } from '../src/core/trace.ts';
import { comboHash, storeCart } from '../src/domain/cart.ts';
import type { Session } from '../src/domain/schemas.ts';
import { monotonicMs } from '../src/proc/clock.ts';
import { GatewayClient } from '../src/proc/gatewayclient.ts';
import { Supervisor } from '../src/proc/supervisor.ts';
import { start as startInstamart } from '../src/stores/instamart/server.ts';

const TOKEN = 'chaos-upstream-token';
type Fault = 'hang' | 'lost' | 'http500' | 'garbage' | 'bad_cart';
type Rule = (tool: string, nth: number) => Fault | undefined;

/** A supervisor whose Instamart is a real mock store behind a proxy that breaks the calls `rule` picks. */
async function boot(t: TestContext, rule: Rule = () => undefined) {
  const dir = mkdtempSync(join(tmpdir(), 'alfred-test-'));
  const store = await startInstamart({ port: 0, token: TOKEN, dbPath: join(dir, 'upstream.db') });
  const calls: Record<string, number> = {};
  const waiters = new Set<{ tool: string; nth: number; done: () => void }>();
  /** Resolves once the proxy has seen the `nth` call of `tool`. */
  const reached = (tool: string, nth: number) => new Promise<void>((done) => {
    if ((calls[tool] ?? 0) >= nth) done(); else waiters.add({ tool, nth, done });
  });
  let injected: (tool: string) => void;
  const faulted = new Promise<string>((resolve) => { injected = resolve; });
  const proxy = createServer(async (req, res) => {
    const body = Buffer.concat(await req.toArray()).toString('utf8');
    const rpc = body ? JSON.parse(body) : {};
    const tool: string | undefined = rpc.method === 'tools/call' ? rpc.params.name : undefined;
    const fault = tool ? rule(tool, (calls[tool] = (calls[tool] ?? 0) + 1)) : undefined;
    for (const x of waiters) if (x.tool === tool && calls[tool] >= x.nth) { waiters.delete(x); x.done(); }
    const answer = (status: number, text: string) => res.writeHead(status, { 'content-type': 'application/json' }).end(text);
    const forward = () => fetch(`http://127.0.0.1:${store.port}/mcp`, {
      method: req.method, body: body || undefined,
      headers: { ...(req.headers as Record<string, string>), authorization: `Bearer ${TOKEN}` },
    });
    if (fault === 'lost') await (await forward()).text();
    if (fault) injected(tool!);
    if (fault === 'hang' || fault === 'lost') return;
    if (fault === 'http500') return answer(500, 'store exploded');
    if (fault === 'garbage') return answer(200, '<html>not json');
    if (fault === 'bad_cart') return answer(200, JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { content: [], structuredContent: { success: true, data: { items: [{ junk: 1 }] } } } }));
    const upstream = await forward();
    answer(upstream.status, await upstream.text());
  });
  await new Promise<void>((done) => proxy.listen(0, '127.0.0.1', done));
  const { stores } = JSON.parse(readFileSync(join(ROOT, 'data', 'stores.json'), 'utf8'));
  stores[0].url = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}/mcp`;
  writeFileSync(join(dir, 'stores.json'), JSON.stringify({ stores }));
  const cfg = loadConfig({ dataDir: dir, varDir: dir, tracesDir: dir, dbPath: join(dir, 'alfred.db'), live: false, approvalMode: 'token', capPerOrder: 4000, capPerWeek: 9000 });
  const sup = new Supervisor(cfg);
  let stopped: Promise<void> | undefined;
  const stop = () => (stopped ??= sup.stop());
  t.after(async () => {
    await stop();
    proxy.closeAllConnections();
    proxy.close();
    await store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  await sup.start();
  const journal = new IntentJournal(sup.db);
  const records = (runId: string) => readTrace(join(dir, `${runId}.jsonl`));
  const errors = (runId: string) => records(runId).filter((r) => r.type === 'tool_result' && r.data.ok === false)
    .map((r) => r.data.error as { code: string; message: string });
  /** What Instamart really holds, read straight from the store, compared with the run's journal. */
  const reconciled = async (runId: string) => reconcile(journal.forRun(runId), 'instamart', (await sup.readCart('instamart')).lines, []);
  const verified = (runId: string) => assert.equal(verifyTrace(join(dir, `${runId}.jsonl`)).ok, true);
  return { sup, stop, cfg, dir, calls, reached, faulted, journal, records, errors, reconciled, verified };
}

const churn = (sup: Supervisor, params: Record<string, unknown> = {}) => sup.startRun('cartchurn', { writes: 3, pauseMs: 10, ...params });
const statuses = (j: IntentJournal, runId: string) => j.forRun(runId).map((i) => i.status);
const budget = (deadlineMs: number) => ({ deadlineMs, toolCalls: 20, tokens: 0 });
const runMs = (records: Array<{ ts: string }>) => Date.parse(records.at(-1)!.ts) - Date.parse(records[0].ts);

test('a write the store never answers ends the run failed_safe at its deadline with nothing committed', { timeout: 30_000 }, async (t) => {
  const w = await boot(t, (tool) => (tool === 'update_cart' ? 'lost' : undefined));
  const { runId, done } = await churn(w.sup, { budget: budget(2000) });
  const result = await done;
  assert.equal(result.state, 'failed_safe');
  assert.match(result.reason, /BUDGET_DEADLINE/);
  assert.ok(runMs(w.records(runId)) < 5000);
  assert.equal(w.calls.update_cart, 1);
  assert.equal(statuses(w.journal, runId).includes('committed'), false);
  w.verified(runId);
  await t.test('a write cut off by the deadline is journaled unknown', async () => {
    assert.deepEqual(statuses(w.journal, runId), ['unknown']);
    assert.equal((await w.reconciled(runId)).consistent, true);
  });
});

test('a cart read that hangs before a write does not outlast the run deadline', { timeout: 30_000 }, async (t) => {
  const w = await boot(t, (tool) => (tool === 'get_cart' ? 'hang' : undefined));
  const { runId, done } = await churn(w.sup, { budget: budget(1500) });
  const result = await withTimeout(4000, undefined, () => done);
  assert.equal(result.state, 'failed_safe');
  assert.match(result.reason, /BUDGET_DEADLINE/);
  assert.ok(runMs(w.records(runId)) < 1500 + 1000);
  assert.equal(w.calls.update_cart, undefined);
  w.verified(runId);
});

for (const [fault, named] of [['http500', /store exploded/], ['garbage', /not valid JSON/]] as const) {
  test(`a store answering ${fault} fails the run safe and the trace names the error`, { timeout: 30_000 }, async (t) => {
    const w = await boot(t, (tool) => (tool === 'update_cart' ? fault : undefined));
    const { runId, done } = await churn(w.sup);
    assert.equal((await done).state, 'failed_safe');
    const error = w.errors(runId).at(-1)!;
    assert.equal(error.code, 'UNAVAILABLE');
    assert.match(error.message, named);
    assert.equal(w.calls.update_cart, 3);
    // The request reached the store, which may have applied it: reconcile decides.
    assert.deepEqual(statuses(w.journal, runId), ['unknown']);
    assert.equal((await w.reconciled(runId)).consistent, true);
    w.verified(runId);
  });
}

test('an unreadable cart reply stops the write before it is sent', { timeout: 30_000 }, async (t) => {
  const w = await boot(t, (tool) => (tool === 'get_cart' ? 'bad_cart' : undefined));
  const { runId, done } = await churn(w.sup);
  assert.equal((await done).state, 'failed_safe');
  assert.equal(w.calls.update_cart, undefined);
  await t.test('the trace names the unreadable cart', () => assert.match(JSON.stringify(w.records(runId)), /malformed cart/));
});

test('a gateway that dies mid-run gets no further write through and the run ends failed_safe', { timeout: 30_000 }, async (t) => {
  const w = await boot(t, (tool, nth) => (tool === 'update_cart' && nth === 2 ? 'lost' : undefined));
  const { runId, done } = await churn(w.sup);
  await w.faulted;
  w.sup.chaosHandles().gateway!.kill('SIGKILL');
  assert.ok(['failed_safe', 'killed'].includes((await done).state));
  assert.equal(w.calls.update_cart, 2);
  assert.match(w.errors(runId).at(-1)!.message, /gateway unreachable/);
  assert.equal(statuses(w.journal, runId).filter((s) => s === 'committed').length, 1);
  w.verified(runId);
  await t.test('the write in flight when the gateway died is journaled unknown', () => assert.equal(statuses(w.journal, runId)[1], 'unknown'));
});

test('a worker that crashes mid-write leaves the intent unknown and its lease revoked', { timeout: 30_000 }, async (t) => {
  const w = await boot(t, (tool) => (tool === 'update_cart' ? 'lost' : undefined));
  const { runId, done } = await churn(w.sup);
  await w.faulted;
  const token = w.sup.tokens.mint(runId, 'cart', 100);
  const { child, capability } = w.sup.chaosHandles(runId).worker!;
  child.kill('SIGKILL');
  assert.deepEqual(await done, { runId, state: 'failed_safe', reason: 'the worker exited unexpectedly' });
  assert.deepEqual(statuses(w.journal, runId), ['unknown']);
  const dead = new GatewayClient(w.sup.chaosHandles().gatewayUrl, runId, capability);
  await assert.rejects(dead.call('instamart.clear_cart', {}, AbortSignal.timeout(5000)), { code: 'NO_LEASE' });
  assert.equal((await w.reconciled(runId)).matches, 'unknown_landed');
  w.verified(runId);
  await t.test('no approval token of the crashed run stays active', () => assert.match(w.sup.tokens.verify(token, { cartHash: 'cart', total: 100 }).reason, /revoked/));
});

/** A ready, approved two-store session whose carts really are in the stores. */
async function approved(w: Awaited<ReturnType<typeof boot>>) {
  w.sup.db.createRun({ id: 'run_staging', kind: 'test', trigger: 'test' });
  const { client } = await w.sup.lease('run_staging');
  const signal = AbortSignal.timeout(20_000);
  const skus: Record<string, string> = {};
  const carts = [];
  for (const [storeId, query] of [['instamart', 'rice'], ['dealsmart', 'roller']] as const) {
    const found = toCandidates(storeId, await client.call(`${storeId}.search`, { query }, signal));
    Object.assign(skus, found.skus);
    const item = found.candidates.find((c) => c.inStock && c.price >= 100)!;
    const cart = storeCart(storeId, [{ storeId, productId: item.productId, name: item.name, qty: 1, unitPrice: item.price }]);
    await client.call(`${storeId}.update_cart`, cartArgs(cart, skus) as Record<string, unknown>, signal);
    carts.push(cart);
  }
  const session: Session = { id: 'mid_chaos', runId: 'run_staging', weekStart: '2026-11-28', status: 'ready', adjustments: [], carts, skus, needs: [], decisions: [], comboHash: comboHash(carts), results: [], minutesSaved: 0 };
  w.sup.db.saveSession(session);
  const actions = createCheckout({ supervisor: w.sup, db: w.sup.db, cfg: w.cfg, followUp: async () => ({ runId: 'none' }) });
  actions.approveAll(session.id);
  return () => actions.submit(session.id);
}

// Submit reads Instamart's cart three times before ordering: the session check, the policy hints and the gateway.
for (const [when, rule, orders] of [
  ['before the order is sent', (tool: string, nth: number) => (tool === 'get_cart' && nth === 3 ? 'hang' as const : undefined), 0],
  ['while the store holds the order', (tool: string) => (tool === 'checkout' ? 'lost' as const : undefined), 1],
] as const) {
  test(`a kill ${when} lets no order through after it takes effect`, { timeout: 30_000 }, async (t) => {
    const w = await boot(t, rule);
    const submit = await approved(w);
    const submitting = submit();
    await w.faulted;
    const killing = w.sup.kill('all', 'chaos');
    const killedMs = monotonicMs();
    await killing;
    const session = await submitting;
    assert.equal(w.calls.checkout ?? 0, orders);
    const sent = w.sup.writes.filter((x) => x.tool.endsWith('.checkout'));
    assert.equal(sent.length, orders);
    assert.ok(sent.every((x) => x.acceptedMs < killedMs));
    assert.equal(sent.filter((x) => x.tool === 'dealsmart.checkout').length, 0);
    assert.equal(session.status, 'failed');
    assert.match(session.results.find((r) => r.storeId === 'instamart')!.detail!, /unknown_outcome/);
    assert.match(session.results.find((r) => r.storeId === 'dealsmart')!.detail!, /kill-all/);
    // An order of unknown effect still counts toward the weekly cap.
    assert.equal(w.sup.db.spendSince('2000-01-01'), session.carts[0].total);
    assert.equal(w.sup.db.all("SELECT 1 FROM tokens WHERE status='active'").length, 0);
    const run = w.sup.db.listRuns(10).find((r) => r.kind === 'checkout' && r.state === 'killed')!;
    // The Instamart order stays tracked: never committed (no reply came), never dropped, so reconcile can check it.
    assert.deepEqual(w.journal.forRun(run.id).map((i) => [i.tool, i.status]), [['instamart.checkout', 'unknown']]);
    w.verified(run.id);
  });
}

test('a store slower than the tool timeout gives TIMEOUT after a bounded number of retries', { timeout: 30_000 }, async (t) => {
  const w = await boot(t, (tool) => (tool === 'update_cart' ? 'hang' : undefined));
  const runId = 'run_slow';
  w.sup.db.createRun({ id: runId, kind: 'test', trigger: 'test' });
  const lease = await w.sup.lease(runId);
  const registry = new ToolRegistry();
  for (const tool of storeTools(lease.client, w.sup.stores, new PriceBook())) {
    registry.register(tool.name === 'instamart.update_cart' ? { ...tool, timeoutMs: 400 } : tool);
  }
  const runner = new ToolRunner({
    registry, bus: w.sup.bus, trace: new TraceWriter(w.dir, runId), journal: w.journal, policy: new PolicyEngine(),
    policyCtx: {
      runId, runState: () => 'running', killAll: () => false, leaseValid: () => lease.valid(), costUsd: () => 0, costBudgetUsd: 1,
      capPerOrder: 4000, capPerWeek: 9000, weekSpend: () => 0, quarantined: () => false, verifyApproval: () => ({ ok: false, reason: 'no' }), live: false,
    },
  });
  const write = () => runner.call('instamart.update_cart', { items: [] }, { signal: AbortSignal.timeout(20_000) });
  const first = await write();
  assert.equal(!first.ok && first.error.code, 'TIMEOUT');
  assert.equal(w.calls.update_cart, 3);
  assert.equal(w.records(runId).filter((r) => r.type === 'retry').length, 2);
  assert.deepEqual(statuses(w.journal, runId), ['unknown']);
  // The fourth failure in a row opens the breaker, which ends the retries.
  const second = await write();
  assert.equal(!second.ok && second.error.code, 'CIRCUIT_OPEN');
  assert.equal(w.calls.update_cart, 4);
  w.verified(runId);
  await t.test('the gateway exits cleanly when stopped with writes in flight', async () => {
    // Straight to the gateway, past the open breaker: the stop below always finds this write in flight.
    const inFlight = lease.client.call('instamart.update_cart', { items: [] }, AbortSignal.timeout(20_000)).catch(asToolError);
    await w.reached('update_cart', 5);
    const gateway = w.sup.chaosHandles().gateway!;
    await w.stop();
    assert.equal(gateway.exitCode, 0);
    assert.equal(gateway.signalCode, null);
    assert.equal(((await inFlight) as ToolError).code, 'ABORTED');
  });
});
