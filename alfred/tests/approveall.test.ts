// Approve all end to end: the real supervisor, gateway and mock stores in a temp directory.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCheckout, type CheckoutDeps } from '../src/agent/checkoutrun.ts';
import { cartArgs, toCandidates } from '../src/agent/normalise.ts';
import { JOB_DEFS } from '../src/agent/registry.ts';
import { loadConfig, ROOT, type Config } from '../src/config.ts';
import { CLOCK_MARK } from '../src/core/clock.ts';
import { readTrace, verifyTrace } from '../src/core/trace.ts';
import { comboHash, storeCart } from '../src/domain/cart.ts';
import { StoreCart, type Session } from '../src/domain/schemas.ts';
import { Supervisor } from '../src/proc/supervisor.ts';

const signal = AbortSignal.timeout(60_000);
const WEEK_NOW = '2031-01-05T03:30:00.000Z';

/** Stages a real cart in both mock stores and saves it as a ready session with one taste decision. */
async function boot(t: TestContext, over: Partial<Config> = {}, followUp?: CheckoutDeps['followUp']) {
  const dir = mkdtempSync(join(tmpdir(), 'alfred-test-'));
  const cfg = loadConfig({ varDir: dir, tracesDir: dir, dbPath: join(dir, 'alfred.db'), live: false, approvalMode: 'token', capPerOrder: 4000, capPerWeek: 9000, ...over });
  const sup = new Supervisor(cfg);
  t.after(async () => {
    await sup.stop();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const minted: string[] = [];
  const mint = sup.tokens.mint.bind(sup.tokens);
  sup.tokens.mint = (...args) => { minted.push(mint(...args)); return minted.at(-1)!; };
  await sup.start();
  sup.db.createRun({ id: 'run_staging', kind: 'test', trigger: 'test' });
  const { client } = await sup.lease('run_staging');
  const skus: Record<string, string> = {};
  const options = [];
  const carts = [];
  for (const [storeId, query] of [['instamart', 'rice'], ['dealsmart', 'roller']] as const) {
    const found = toCandidates(storeId, await client.call(`${storeId}.search`, { query }, signal));
    Object.assign(skus, found.skus);
    const [first, second] = found.candidates.filter((c) => c.inStock && c.price >= 100);
    const cart = storeCart(storeId, [{ storeId, productId: first!.productId, name: first!.name, qty: 1, unitPrice: first!.price, needId: storeId }]);
    await client.call(`${storeId}.update_cart`, cartArgs(cart, skus) as Record<string, unknown>, signal);
    carts.push(cart);
    if (storeId === 'instamart') options.push(...[first!, second!].map((c) => ({ id: c.productId, label: c.name, productId: c.productId, storeId, price: c.price, qty: 1 })));
  }
  const session: Session = {
    id: 'mid_2026-11-28_sig_1', runId: 'run_staging', weekStart: '2026-11-28', status: 'ready', adjustments: [], carts, skus,
    needs: [{ id: 'instamart', source: 'pantry', item: 'rice', qty: 1000, unit: 'g', reason: 'running low', perishable: false }],
    decisions: [{ id: 'dec_1', kind: 'taste', topic: 'rice', needId: 'instamart', options, chosenId: options[0]!.id, reason: 'two packs', status: 'pending' }],
    comboHash: comboHash(carts), results: [], minutesSaved: 0,
  };
  sup.db.saveSession(session);
  const actions = createCheckout({ supervisor: sup, db: sup.db, cfg, followUp });
  const approve = () => { actions.approveAll(session.id); return actions.submit(session.id); };
  const traces = () => sup.db.listRuns(50).filter((r) => r.kind === 'checkout').map((r) => ({ run: r, path: join(dir, `${r.id}.jsonl`) }));
  const placed = () => sup.writes.filter((w) => w.tool.endsWith('.checkout') && w.ok).map((w) => w.tool).sort();
  return { sup, client, session, actions, approve, traces, placed, minted };
}

test('approve all then submit places one order per store, records the spend and starts follow-up', { timeout: 30_000 }, async (t) => {
  const w = await boot(t);
  const started: unknown[] = [];
  const startRun = w.sup.startRun.bind(w.sup);
  w.sup.startRun = (...args) => { started.push(args); return startRun(...args); };
  // A held simulated clock, published as startAlfred does: the follow-up starts at its time.
  w.sup.db.setControl(CLOCK_MARK, JSON.stringify({ simMs: Date.parse(WEEK_NOW), wallMs: Date.now(), rate: 0 }));
  const done = await w.approve();
  assert.equal(done.status, 'submitted');
  await w.actions.submit(w.session.id);
  assert.deepEqual(w.placed(), ['dealsmart.checkout', 'instamart.checkout']);
  assert.deepEqual(w.sup.db.all('SELECT order_id, amount FROM spend ORDER BY id').map((r) => ({ ...r })),
    w.session.carts.map((c) => ({ order_id: done.results.find((r) => r.storeId === c.storeId)!.orderId, amount: c.total })));
  assert.deepEqual(started, [['followup', { sessionId: w.session.id, budget: JOB_DEFS.find((d) => d.name === 'followup')!.budget, now: WEEK_NOW }, 'checkout']]);
  assert.equal(w.sup.db.listRuns(50).filter((r) => r.kind === 'followup').length, 1);
  assert.ok(w.traces().every((x) => verifyTrace(x.path).ok && x.run.state === 'completed'));
  // The agent sends no address: the gateway adds the configured one.
  const records = w.traces().flatMap((x) => readTrace(x.path));
  const sent = records.find((r) => r.type === 'tool_call' && r.data.tool === 'instamart.checkout')!;
  const reply = records.find((r) => r.type === 'tool_result' && r.data.tool === 'instamart.checkout')!;
  const stores = JSON.parse(readFileSync(join(ROOT, 'data', 'stores.json'), 'utf8'));
  assert.deepEqual(sent.data.args, {});
  assert.equal((reply.data.result as { addressId: string }).addressId, stores.stores[0].capabilities.checkout.args.addressId);
  assert.ok(!JSON.stringify(records).includes(w.minted[0]!), 'a token never reaches a trace');
});

test('the gateway consumes each token, so a replayed one is refused for the very same cart', { timeout: 30_000 }, async (t) => {
  const w = await boot(t, {}, async () => ({ runId: 'run_followup' }));
  await w.approve();
  assert.equal(w.minted.length, 2);
  assert.deepEqual(w.sup.db.all<{ status: string }>('SELECT status FROM tokens').map((r) => r.status), ['used', 'used']);
  w.sup.db.createRun({ id: 'run_replay', kind: 'test', trigger: 'test' });
  const { client } = await w.sup.lease('run_replay');
  const cart = w.session.carts[1]!;
  await client.call('dealsmart.update_cart', cartArgs(cart, {}) as Record<string, unknown>, signal);
  assert.equal(StoreCart.parse(await client.call('dealsmart.get_cart', {}, signal)).hash, cart.hash);
  await assert.rejects(client.call('dealsmart.checkout', {}, signal, w.minted[1]), { code: 'TOKEN_INVALID', message: /used/ });
  assert.equal(w.placed().length, 2);
});

test('a pick is priced and written to the store before the new cart is approved and ordered', { timeout: 30_000 }, async (t) => {
  const w = await boot(t, {}, async () => { throw new Error('no follow-up job'); });
  const other = w.session.decisions[0]!.options[1]!;
  const picked = await w.actions.pick(w.session.id, 'dec_1', other.id);
  const live = StoreCart.parse(await w.client.call('instamart.get_cart', {}, signal));
  assert.equal(live.hash, picked.carts[0]!.hash);
  assert.deepEqual(live.lines.map((l) => l.productId), [other.productId]);
  assert.equal((await w.approve()).status, 'submitted', 'a follow-up that cannot start undoes no order');
  assert.ok(w.traces().some((x) => readTrace(x.path).some((r) => r.type === 'followup_not_started')));
});

test('an order past the weekly cap is refused by policy and starts no follow-up', { timeout: 30_000 }, async (t) => {
  const followed: string[] = [];
  const w = await boot(t, {}, async (id) => { followed.push(id); return { runId: 'x' }; });
  w.sup.db.addSpend('run_earlier', 'order_earlier', 9000 - 1);
  const done = await w.approve();
  assert.equal(done.status, 'failed');
  assert.ok(done.results.every((r) => /POLICY_DENIED: week spend/.test(r.detail!)));
  assert.deepEqual([w.placed(), followed], [[], []]);
});

test('with kill_all on, nothing is approved, picked or ordered', { timeout: 30_000 }, async (t) => {
  const w = await boot(t);
  w.actions.approveAll(w.session.id);
  w.sup.db.setControl('kill_all', 'on');
  assert.throws(() => w.actions.approveAll(w.session.id), { code: 'POLICY_DENIED' });
  await assert.rejects(w.actions.submit(w.session.id), { code: 'POLICY_DENIED' });
  await assert.rejects(w.actions.pick(w.session.id, 'dec_1', w.session.decisions[0]!.options[1]!.id), { code: 'POLICY_DENIED' });
  assert.deepEqual(w.placed(), []);
});
