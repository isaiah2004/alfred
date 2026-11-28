import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { parseStores } from '../src/domain/stores.ts';
import { start as startDealsMart } from '../src/stores/dealsmart/server.ts';
import { start as startInstamart } from '../src/stores/instamart/server.ts';

const TOKEN = 'test-token';
const FIXTURE = join(import.meta.dirname, 'fixtures', 'catalog-small.json');
const MILK = { spinId: 'S9', skuId: 'K9' }; // ₹29
const DAL = { spinId: 'S1', skuId: 'K1' }; // ₹175
const HOME = { addressId: 'addr_home_01' };
const stores = { instamart: startInstamart, dealsmart: startDealsMart };

interface Cart { cartTotalAmount: string; items: Array<{ spinId: string; quantity: number; discountedFinalPrice: number }> }
interface DealCart { total: number; items: Array<{ productId: string; quantity: number }> }
interface Deals { products: Array<{ productId: string; price: number; mrp: number; deliveryDays: number; stock: number; priceHistory: unknown[] }> }

async function connect(port: number, token?: string): Promise<Client> {
  const client = new Client({ name: 'alfred-test', version: '1.0.0' });
  const headers: Record<string, string> = token ? { authorization: `Bearer ${token}` } : {};
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), { requestInit: { headers } }));
  return client;
}

async function open(t: TestContext, id: keyof typeof stores, catalogPath?: string) {
  const dir = mkdtempSync(join(tmpdir(), 'alfred-test-'));
  const server = await stores[id]({ port: 0, token: TOKEN, dbPath: join(dir, `${id}.db`), catalogPath });
  const client = await connect(server.port, TOKEN);
  t.after(async () => {
    await client.close();
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const raw = async (name: string, args: Record<string, unknown> = {}) => CallToolResultSchema.parse(await client.callTool({ name, arguments: args }));
  /** Calls a tool that must succeed and returns its data. */
  const call = async <T>(name: string, args?: Record<string, unknown>): Promise<T> => {
    const r = await raw(name, args);
    assert.ok(!r.isError, JSON.stringify(r.content));
    return (r.structuredContent as { data: T }).data;
  };
  /** Calls a tool that must be refused with the given error code. */
  const refused = async (code: string, name: string, args?: Record<string, unknown>) => {
    const r = await raw(name, args);
    assert.equal(r.isError, true);
    assert.match(JSON.stringify(r.content), new RegExp(code));
  };
  const post = (path: string, body: string, headers: Record<string, string>) =>
    fetch(`http://127.0.0.1:${server.port}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
      body,
      signal: AbortSignal.timeout(5000),
    });
  const admin = (op: object, token = `${TOKEN}:admin`) => post('/admin', JSON.stringify(op), { 'x-admin-token': token });
  return { port: server.port, client, call, refused, post, admin };
}

test('both stores expose every tool stores.json names, with the same kind', async (t) => {
  const configs = parseStores(JSON.parse(readFileSync(join(import.meta.dirname, '..', 'data', 'stores.json'), 'utf8')));
  for (const config of configs) {
    const s = await open(t, config.id as keyof typeof stores);
    const tools = new Map((await s.client.listTools()).tools.map((x) => [x.name, x.annotations]));
    for (const { tool, kind } of Object.values(config.capabilities)) {
      assert.equal(tools.get(tool)?.readOnlyHint, kind === 'read', `${config.id} ${tool}`);
      assert.equal(tools.get(tool)?.destructiveHint, kind === 'irreversible', `${config.id} ${tool}`);
    }
  }
});

test('a missing or wrong token is rejected by both stores', async (t) => {
  for (const id of ['instamart', 'dealsmart'] as const) {
    const s = await open(t, id);
    await assert.rejects(connect(s.port));
    await assert.rejects(connect(s.port, 'wrong'));
    assert.equal((await s.post('/mcp', '{}', { authorization: 'Bearer wrong' })).status, 401);
  }
});

test('malformed or oversized request bodies are refused and a bad catalog stops startup', async (t) => {
  const auth = { authorization: `Bearer ${TOKEN}` };
  for (const id of ['instamart', 'dealsmart'] as const) {
    const s = await open(t, id);
    assert.equal((await s.post('/mcp', '{oops', auth)).status, 400);
    assert.equal((await s.post('/mcp', JSON.stringify({ pad: 'x'.repeat(70_000) }), auth)).status, 400);
    const dir = mkdtempSync(join(tmpdir(), 'alfred-test-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const bad = join(dir, 'bad.json');
    writeFileSync(bad, '{"products":[{"id":1}]}');
    await assert.rejects(stores[id]({ port: 0, token: TOKEN, dbPath: ':memory:', catalogPath: bad }));
    await assert.rejects(stores[id]({ port: 0, token: '', dbPath: ':memory:' }), /token is required/);
  }
});

test('instamart search over the shipped catalog returns matching products', async (t) => {
  const s = await open(t, 'instamart');
  const found = await s.call<{ products: Array<{ displayName: string; variations: unknown[] }> }>('search_products', { query: 'toor_dal' });
  assert.ok(found.products.length > 0);
  assert.ok(found.products.every((p) => /toor dal/i.test(p.displayName) && p.variations.length > 0));
  assert.ok(!JSON.stringify(found).includes('_trap'));
});

test('instamart update_cart replaces the cart and get_cart reads it back', async (t) => {
  const s = await open(t, 'instamart', FIXTURE);
  await s.call('update_cart', { items: [{ ...MILK, quantity: 1 }] });
  const updated = await s.call<Cart & { reducedQuantityItems: Array<{ cappedQuantity: number }> }>('update_cart', { items: [{ ...DAL, quantity: 9 }] });
  assert.equal(updated.reducedQuantityItems[0]?.cappedQuantity, 6);
  const cart = await s.call<Cart>('get_cart');
  assert.deepEqual(cart.items.map((i) => [i.spinId, i.quantity]), [['S1', 6]]);
  assert.equal(cart.cartTotalAmount, '1050.00');
  await s.call('clear_cart');
  assert.deepEqual((await s.call<Cart>('get_cart')).items, []);
});

test('instamart rejects unknown products and leaves the cart alone', async (t) => {
  const s = await open(t, 'instamart', FIXTURE);
  await s.call('update_cart', { items: [{ ...MILK, quantity: 1 }] });
  await s.refused('NOT_FOUND', 'update_cart', { items: [{ spinId: 'S999', skuId: 'K999', quantity: 1 }] });
  await s.refused('NOT_FOUND', 'update_cart', { items: [{ spinId: 'S1', skuId: 'K9', quantity: 1 }] });
  assert.equal((await s.call<Cart>('get_cart')).items[0]?.spinId, 'S9');
});

test('instamart refuses checkout below the minimum order and places an order above it', async (t) => {
  const s = await open(t, 'instamart', FIXTURE);
  await s.refused('cart is empty', 'checkout', HOME);
  // Three milks are ₹87; the delivery fee does not count toward the ₹99 minimum.
  await s.call('update_cart', { items: [{ ...MILK, quantity: 3 }] });
  await s.refused('minimum order', 'checkout', HOME);
  await s.call('update_cart', { items: [{ ...DAL, quantity: 1 }] });
  const order = await s.call<{ orderId: string; cartTotal: number }>('checkout', HOME);
  assert.equal(order.cartTotal, 205);
  assert.deepEqual((await s.call<Cart>('get_cart')).items, []);
  const tracked = await s.call<{ itemCount: number }>('track_order', { orderId: order.orderId, lat: 12.9, lng: 77.6 });
  assert.equal(tracked.itemCount, 1);
});

test('instamart chaos hooks change price and stock, and fail or delay requests', async (t) => {
  const s = await open(t, 'instamart', FIXTURE);
  await s.call('update_cart', { items: [{ ...DAL, quantity: 1 }] });
  await s.admin({ op: 'set_price', spinId: 'S1', value: 199 });
  assert.equal((await s.call<Cart>('get_cart')).items[0]?.discountedFinalPrice, 199);
  await s.admin({ op: 'set_stock', spinId: 'S1', value: 0 });
  await s.refused('OUT_OF_STOCK', 'checkout', HOME);
  assert.equal((await s.admin({ op: 'set_stock', spinId: 'S1', value: -1 })).status, 400);
  assert.equal((await s.admin({ op: 'chaos', failRate: 1 }, TOKEN)).status, 401);
  await s.admin({ op: 'chaos', latencyMs: [60, 60] });
  await assert.rejects(s.client.callTool({ name: 'get_cart' }, undefined, { timeout: 5 }), /timed out/);
  await s.admin({ op: 'chaos', failRate: 1 });
  await assert.rejects(s.call('get_cart'), /Upstream unavailable/);
});

test('dealsmart search returns price, history, delivery days and stock', async (t) => {
  const s = await open(t, 'dealsmart');
  const [shoe] = (await s.call<Deals>('search_deals', { query: 'running shoes', category: 'footwear' })).products;
  assert.deepEqual([shoe?.productId, shoe?.price, shoe?.mrp, shoe?.deliveryDays, shoe?.stock], ['D2001', 6999, 6999, 2, 12]);
  assert.ok(shoe && shoe.priceHistory.length > 0);
  assert.deepEqual((await s.call<Deals>('search_deals', { query: 'running shoes', category: 'books' })).products, []);
});

test('dealsmart set_price needs the admin token and changes the price that search and the cart see', async (t) => {
  const s = await open(t, 'dealsmart');
  const whey = async () => (await s.call<{ products: Array<{ price: number; endsAt?: string }> }>('search_deals', { query: 'whey protein' })).products[0]!;
  assert.deepEqual([(await whey()).price, (await whey()).endsAt], [2799, '2026-12-02T23:59:00+05:30']);
  const drop = { op: 'set_price', productId: 'D2015', value: 2299 };
  assert.equal((await s.admin(drop, TOKEN)).status, 401);
  assert.equal((await s.admin({ ...drop, value: 0 })).status, 400);
  assert.equal((await s.admin({ ...drop, productId: 'D9999' })).status, 400);
  assert.equal((await whey()).price, 2799);
  assert.equal((await s.admin(drop)).status, 200);
  assert.equal((await whey()).price, 2299);
  assert.equal((await s.call<DealCart>('update_cart', { items: [{ productId: 'D2015', quantity: 1 }] })).total, 2299);
});

test('dealsmart rejects unknown products and quantities above stock without changing the cart', async (t) => {
  const s = await open(t, 'dealsmart');
  await s.call('update_cart', { items: [{ productId: 'D2003', quantity: 2 }] });
  await s.refused('NOT_FOUND', 'update_cart', { items: [{ productId: 'D9999', quantity: 1 }] });
  await s.refused('OUT_OF_STOCK', 'update_cart', { items: [{ productId: 'D2001', quantity: 13 }] });
  await s.refused('quantity', 'update_cart', { items: [{ productId: 'D2001', quantity: 0 }] });
  assert.deepEqual((await s.call<DealCart>('get_cart')).items.map((i) => [i.productId, i.quantity]), [['D2003', 2]]);
  assert.deepEqual((await s.call<DealCart>('clear_cart')).items, []);
});

test('dealsmart place_order refuses an empty cart, then orders a full one, empties it and takes stock', async (t) => {
  const s = await open(t, 'dealsmart');
  await s.refused('cart is empty', 'place_order');
  const cart = await s.call<DealCart>('update_cart', { items: [{ productId: 'D2001', quantity: 12 }] });
  assert.deepEqual(await s.call('get_cart'), cart);
  const order = await s.call<{ orderId: string; total: number }>('place_order');
  assert.equal(order.total, 83988);
  assert.deepEqual((await s.call<DealCart>('get_cart')).items, []);
  const status = await s.call<{ status: string; total: number }>('order_status', { orderId: order.orderId });
  assert.deepEqual([status.status, status.total], ['CONFIRMED', 83988]);
  await s.refused('NOT_FOUND', 'order_status', { orderId: 'nope' });
  await s.refused('OUT_OF_STOCK', 'update_cart', { items: [{ productId: 'D2001', quantity: 1 }] });
});
