import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { LEASE_MS, ROOT } from '../src/config.ts';
import { Db } from '../src/core/db.ts';
import { Bus } from '../src/core/bus.ts';
import { TraceWriter, verifyTrace } from '../src/core/trace.ts';
import { PolicyEngine } from '../src/core/policy.ts';
import { ToolRegistry } from '../src/core/tools.ts';
import { IntentJournal } from '../src/core/journal.ts';
import { ToolRunner } from '../src/core/runner.ts';
import { ApprovalTokens } from '../src/core/tokens.ts';
import { sleep } from '../src/core/util.ts';
import { parseStores } from '../src/domain/stores.ts';
import { StoreCart } from '../src/domain/schemas.ts';
import { Gateway, type GatewayOptions } from '../src/proc/gateway.ts';
import { GatewayClient } from '../src/proc/gatewayclient.ts';
import { TregPort } from '../src/proc/treg.ts';
import { scrubbedEnv } from '../src/proc/env.ts';
import { PriceBook, storeTools } from '../src/agent/storetools.ts';
import { fake, start, writeStores } from './helpers/fakestore.ts';

const signal = new AbortController().signal;
const items = (productId: string, quantity = 1) => ({ items: [{ productId, quantity }] });
const code = (c: string) => ({ code: c });

async function setup(t: TestContext, over: Partial<GatewayOptions> = {}) {
  Object.assign(fake, { hold: false, dropWrites: false, writes: 0, cancelled: 0 });
  const dir = mkdtempSync(join(tmpdir(), 'alfred-test-'));
  const storesPath = writeStores(dir);
  const db = new Db(join(dir, 'alfred.db'));
  db.createRun({ id: 'run1', kind: 'test', trigger: 'test' });
  const approvalSecret = randomBytes(32);
  const gw = new Gateway({ storesPath, dbPath: join(dir, 'alfred.db'), varDir: dir, live: false, approvalSecret, startMock: start, ...over });
  t.after(async () => {
    await gw.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await gw.start();
  gw.grant('run1', 'cap1');
  const url = `http://127.0.0.1:${gw.port}`;
  const stores = parseStores(JSON.parse(readFileSync(over.storesPath ?? storesPath, 'utf8')));
  return { dir, db, gw, url, stores, client: new GatewayClient(url, 'run1', 'cap1'), tokens: new ApprovalTokens(db, approvalSecret) };
}

function runnerFor(env: Awaited<ReturnType<typeof setup>>, client: Pick<GatewayClient, 'call'> = env.client) {
  const { db, dir } = env;
  const registry = new ToolRegistry();
  const prices = new PriceBook();
  for (const tool of storeTools(client, env.stores, prices)) registry.register(tool);
  const trace = new TraceWriter(dir, 'run1');
  const journal = new IntentJournal(db);
  const runner = new ToolRunner({
    registry, trace, journal, bus: new Bus(db), policy: new PolicyEngine(),
    policyCtx: {
      runId: 'run1', runState: () => db.getRun('run1')?.state, killAll: () => false, leaseValid: () => true,
      costUsd: () => 0, costBudgetUsd: 1, capPerOrder: 4000, capPerWeek: 9000, weekSpend: () => 0, live: false,
      quarantined: () => false, verifyApproval: () => ({ ok: false, reason: 'not approved' }),
    },
  });
  return { prices, trace, journal, call: (name: string, args: unknown) => runner.call(name, args, { signal }) };
}

test('a call with a lease is forwarded to the store and the cart is normalized', async (t) => {
  const { client, gw } = await setup(t);
  await client.call('instamart.update_cart', items('dal', 2), signal);
  const cart = StoreCart.parse(await client.call('instamart.get_cart', {}, signal));
  assert.equal(cart.total, 360);
  assert.equal(cart.storeId, 'instamart');
  assert.deepEqual(gw.writes.map((w) => [w.runId, w.tool, w.ok]), [['run1', 'instamart.update_cart', true]]);
});

test('a call without a lease, with a wrong capability or after expiry is refused', async (t) => {
  let now = Date.now();
  const { client, url, gw } = await setup(t, { now: () => now });
  await assert.rejects(new GatewayClient(url, 'run2', 'cap1').call('instamart.get_cart', {}, signal), code('NO_LEASE'));
  await assert.rejects(new GatewayClient(url, 'run1', 'guess').call('instamart.update_cart', items('dal'), signal), code('NO_LEASE'));
  now += LEASE_MS;
  await assert.rejects(client.call('instamart.update_cart', items('dal'), signal), code('NO_LEASE'));
  assert.equal(fake.writes, 0);
  assert.equal(gw.writes.length, 0);
});

test('revoking a lease aborts the in-flight store call and stays revoked', { timeout: 10_000 }, async (t) => {
  const { client, gw } = await setup(t);
  fake.hold = true;
  const pending = assert.rejects(client.call('instamart.update_cart', items('dal'), signal), code('ABORTED'));
  while (fake.writes === 0) await sleep(10);
  gw.revoke('run1');
  await pending;
  while (fake.cancelled === 0) await sleep(10);
  gw.grant('run1', 'cap1');
  await assert.rejects(client.call('instamart.get_cart', {}, signal), code('NO_LEASE'));
});

test('after a revoke of all, a late grant creates no lease until kill_all is turned off', async (t) => {
  const { client, url, gw, db } = await setup(t);
  const late = new GatewayClient(url, 'run2', 'cap2');
  db.setControl('kill_all', 'on');
  gw.revoke('all');
  gw.grant('run2', 'cap2');
  await assert.rejects(late.call('instamart.get_cart', {}, signal), code('NO_LEASE'));
  db.setControl('kill_all', 'off');
  gw.grant('run1', 'cap1');
  gw.grant('run2', 'cap2');
  await late.call('instamart.get_cart', {}, signal);
  await assert.rejects(client.call('instamart.get_cart', {}, signal), code('NO_LEASE'));
});

test('a write for a killed run or under kill-all is refused while reads still work', async (t) => {
  const { client, db, gw } = await setup(t);
  db.setControl('kill_all', 'on');
  await assert.rejects(client.call('instamart.update_cart', items('dal'), signal), code('POLICY_DENIED'));
  db.setControl('kill_all', 'off');
  db.setRunState('run1', 'killed');
  await assert.rejects(client.call('instamart.update_cart', items('dal'), signal), code('POLICY_DENIED'));
  await client.call('instamart.get_cart', {}, signal);
  assert.equal(gw.writes.length, 0);
});

test('an unknown store, unknown capability or malformed body is rejected', async (t) => {
  const { client, url } = await setup(t);
  for (const tool of ['bigmart.get_cart', 'instamart.drop_tables', 'instamart.__proto__', 'instamart']) {
    await assert.rejects(client.call(tool, {}, signal), code('NOT_FOUND'));
  }
  const res = await fetch(`${url}/call`, { method: 'POST', body: 'not json' });
  assert.match(await res.text(), /INVALID_ARGS/);
});

test('checkout needs a single-use token bound to the cart the store holds now', async (t) => {
  const { client, tokens } = await setup(t);
  const read = async () => StoreCart.parse(await client.call('instamart.get_cart', {}, signal));
  const pay = (token?: string) => client.call('instamart.checkout', {}, signal, token);
  await client.call('instamart.update_cart', items('dal'), signal);
  const approved = await read();
  const stale = tokens.mint('run1', approved.hash, approved.total);
  await client.call('instamart.update_cart', items('dal', 3), signal);
  await assert.rejects(pay(), code('TOKEN_INVALID'));
  await assert.rejects(pay(stale), code('TOKEN_INVALID'));
  const cart = await read();
  const token = tokens.mint('run1', cart.hash, cart.total);
  assert.deepEqual(await pay(token), { orderId: 'order-1' });
  await assert.rejects(pay(token), code('TOKEN_INVALID'));
});

test('a real store is refused without --live and a lowered checkout kind stops startup', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'alfred-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { client } = await setup(t, { storesPath: writeStores(dir, { mock: false }) });
  await assert.rejects(client.call('instamart.get_cart', {}, signal), code('POLICY_DENIED'));
  const bad = writeStores(dir, { capabilities: { checkout: { tool: 'checkout', kind: 'write' } } });
  await assert.rejects(setup(t, { storesPath: bad }), code('INVALID_ARGS'));
});

test('a mock store config cannot make the gateway load any other module', async (t) => {
  // The fake config names this repository's test helper, which only an injected start may run.
  await assert.rejects(setup(t, { startMock: undefined }), code('INVALID_ARGS'));
});

test('the worker environment carries no store token or model key', () => {
  const env = scrubbedEnv({ Path: '/bin', MOCK_INSTAMART_TOKEN: 'a', ANTHROPIC_API_KEY: 'b', SWIGGY_SESSION: 'c', NODE_OPTIONS: 'd' });
  assert.deepEqual(env, { Path: '/bin' });
});

test('a store cart write commits only after a priced, capped, read-back call', async (t) => {
  const env = await setup(t);
  const { call, journal, trace } = runnerFor(env);
  const unpriced = await call('instamart.update_cart', items('dal'));
  assert.equal(!unpriced.ok && unpriced.decision?.rule, 'unpriced_item');
  await call('instamart.search', {});
  const over = await call('instamart.update_cart', items('ghee', 2));
  assert.equal(!over.ok && over.decision?.rule, 'spend_cap_order');
  assert.equal((await call('instamart.update_cart', items('dal', 2))).ok, true);
  fake.dropWrites = true;
  assert.equal((await call('instamart.update_cart', items('rice'))).ok, false);
  assert.deepEqual(journal.forRun('run1').map((i) => i.status), ['committed', 'failed']);
  const pay = await call('instamart.checkout', {});
  assert.equal(!pay.ok && pay.error.code, 'NEEDS_APPROVAL');
  assert.equal(verifyTrace(trace.path).ok, true);
});

test('both shipped mock stores take a priced cart write and confirm it on read-back', async (t) => {
  const env = await setup(t, { storesPath: join(ROOT, 'data', 'stores.json'), startMock: undefined });
  const { call, prices } = runnerFor(env);
  for (const [store, query] of [['instamart', 'milk'], ['dealsmart', 'roller']]) {
    assert.equal((await call(`${store}.search`, { query })).ok, true);
    const [quote] = [...prices.of(store).values()];
    assert.equal((await call(`${store}.update_cart`, { items: [{ ...quote.ref, quantity: 1 }] })).ok, true, store);
    const cart = StoreCart.parse(await env.client.call(`${store}.get_cart`, {}, signal));
    assert.equal(cart.total, quote.price, store);
    assert.equal((await call(`${store}.clear_cart`, {})).ok, true, store);
  }
});

test('a write whose read-back is cut off by a revoked lease is unknown, not failed', async (t) => {
  const env = await setup(t);
  const { call, journal } = runnerFor(env, {
    call: async (tool, args, abort) => {
      const reply = await env.client.call(tool, args, abort);
      if (tool.endsWith('.update_cart')) env.gw.revoke('run1');
      return reply;
    },
  });
  await call('instamart.search', {});
  assert.equal((await call('instamart.update_cart', items('dal'))).ok, false);
  assert.deepEqual(journal.forRun('run1').map((i) => i.status), ['unknown']);
});

test('a kill committed the instant a write is stamped is seen by its check, so nothing lands after it', async (t) => {
  // The clock fires the kill, as if another process committed it right after the stamp.
  let killNow = () => {};
  const { client, db, gw } = await setup(t, { clock: () => { killNow(); return 1; } });
  killNow = () => { db.setRunState('run1', 'killed'); killNow = () => {}; };
  await assert.rejects(client.call('instamart.update_cart', items('dal'), signal), code('POLICY_DENIED'));
  assert.equal(fake.writes, 0);
  assert.equal(gw.writes.length, 0);
});

test('a treg tool goes through the gateway only for a leased, running check-in, and reads the sample with no token', async (t) => {
  const treg = new TregPort({ caps: { tregCapRunUsd: 0.02, tregCapWeekUsd: 0.2 }, snapshotDir: join(ROOT, 'data', 'treg') });
  const { client, url, gw, db } = await setup(t, { treg });
  db.createRun({ id: 'chk', kind: 'checkin', trigger: 'test' });
  gw.grant('chk', 'capc');
  const [tool, args, checkin] = ['treg.serper.google.serp.shopping', { q: 'whey protein', gl: 'in', hl: 'en', num: 40 }, new GatewayClient(url, 'chk', 'capc')] as const;
  const r = await checkin.call(tool, args, signal) as { source: string; sample: boolean };
  assert.deepEqual([r.source, r.sample], ['snapshot', true]);
  await assert.rejects(new GatewayClient(url, 'run2', 'cap1').call(tool, args, signal), code('NO_LEASE'));
  await assert.rejects(client.call(tool, args, signal), code('POLICY_DENIED'));
  db.setControl('kill_all', 'on');
  await assert.rejects(checkin.call(tool, args, signal), code('POLICY_DENIED'));
});
