import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { Db } from '../src/core/db.ts';
import { Bus } from '../src/core/bus.ts';
import { startDashboard } from '../src/server/http.ts';
import { orderUpdates } from '../src/server/orders.ts';

const placed = (bus: Bus, storeId: string, status: string, orderId?: string) =>
  bus.publish('trace.store_result', { seq: 1, sessionId: 'ses_1', storeId, status, ...(orderId && { orderId }) }, 'run_checkout');
const checked = (bus: Bus, orderId: string, status: string) =>
  bus.publish('trace.step', { seq: 2, title: 'order_status', storeId: 'instamart', orderId, status }, 'run_followup');

test('orders list the latest result per store, newest first, with the last status the follow-up read', () => {
  const db = new Db(':memory:');
  const bus = new Bus(db);
  placed(bus, 'instamart', 'submitted', 'im_1');
  placed(bus, 'dealsmart', 'failed');
  placed(bus, 'dealsmart', 'handed_off');
  checked(bus, 'im_1', 'packing your order');
  checked(bus, 'im_1', 'delivered');
  bus.publish('trace.step', { seq: 3, title: 'budget', orderId: 'im_1', status: 'ignored' });
  bus.publish('trace.store_result', { seq: 4, storeId: 'nobody' }); // no session: skipped
  const { orders } = orderUpdates(db, (wall) => `sim ${wall.slice(0, 4)}`);
  assert.deepEqual(orders.map((o) => [o.storeId, o.status, o.tracking]), [['dealsmart', 'handed_off', undefined], ['instamart', 'submitted', 'delivered']]);
  assert.equal(orders[1]!.orderId, 'im_1');
  assert.match(orders[1]!.at, /^sim \d{4}$/);
  assert.match(orders[1]!.trackedAt!, /^sim \d{4}$/);
  assert.deepEqual(orderUpdates(new Db(':memory:')), { orders: [] });
  db.close();
});

test('GET /api/orders is served read-only and a POST to it is refused', async (t) => {
  const db = new Db(':memory:');
  const bus = new Bus(db);
  placed(bus, 'instamart', 'submitted', 'im_1');
  const server = await startDashboard({ db, bus, port: 0, publicDir: resolve('public') });
  t.after(async () => { await server.close(); db.close(); });
  const base = `http://127.0.0.1:${server.port}`;
  const res = await fetch(`${base}/api/orders`);
  assert.equal(res.status, 200);
  const body = await res.json() as { orders: Array<{ orderId: string }> };
  assert.deepEqual(body.orders.map((o) => o.orderId), ['im_1']);
  assert.notEqual((await fetch(`${base}/api/orders`, { method: 'POST', headers: { origin: base } })).status, 200);
});
