import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { ROOT } from '../src/config.ts';
import { Db } from '../src/core/db.ts';
import { ApprovalTokens } from '../src/core/tokens.ts';
import { StoreCart } from '../src/domain/schemas.ts';
import { Gateway } from '../src/proc/gateway.ts';
import { GatewayClient } from '../src/proc/gatewayclient.ts';
import { toOrderStatus } from '../src/proc/storereply.ts';

const signal = new AbortController().signal;
// A real in-stock listing from the shipped Instamart catalog, over its minimum order.
const RICE = { items: [{ spinId: 'S1001A', skuId: 'K1001A', quantity: 2 }] };

/** The gateway over the shipped mock stores and a copy of data/stores.json, edited by `change`. */
async function boot(t: TestContext, change: (json: string) => string = (json) => json) {
  const dir = mkdtempSync(join(tmpdir(), 'alfred-test-'));
  const storesPath = join(dir, 'stores.json');
  writeFileSync(storesPath, change(readFileSync(join(ROOT, 'data', 'stores.json'), 'utf8')));
  const dbPath = join(dir, 'alfred.db');
  const db = new Db(dbPath);
  db.createRun({ id: 'run1', kind: 'test', trigger: 'test' });
  const approvalSecret = randomBytes(32);
  const gw = new Gateway({ storesPath, dbPath, varDir: dir, live: false, approvalSecret });
  t.after(async () => {
    await gw.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await gw.start();
  gw.grant('run1', 'cap1');
  const client = new GatewayClient(`http://127.0.0.1:${gw.port}`, 'run1', 'cap1');
  const tokens = new ApprovalTokens(db, approvalSecret);
  const order = async (args: Record<string, unknown> = {}) => {
    await client.call('instamart.update_cart', RICE, signal);
    const cart = StoreCart.parse(await client.call('instamart.get_cart', {}, signal));
    return client.call('instamart.checkout', args, signal, tokens.mint('run1', cart.hash, cart.total)) as Promise<{ orderId: string; addressId: string }>;
  };
  return { client, order };
}

test('instamart checkout and tracking get the address and location from the store config', async (t) => {
  const { client, order } = await boot(t);
  const placed = await order({ addressId: 'addr_of_the_caller', paymentMethod: 'COD' });
  assert.equal(placed.addressId, 'addr_home_01');
  const tracked = await client.call('instamart.order_status', { orderId: placed.orderId }, signal) as { status: unknown };
  assert.equal(tracked.status, 'packing your order');
});

test('changing the configured address changes where instamart is asked to deliver', async (t) => {
  const { order } = await boot(t, (json) => json.replace('addr_home_01', 'addr_not_saved'));
  await assert.rejects(order(), { code: 'NOT_FOUND', message: /addr_not_saved/ });
});

test('an order status is one lower-case string for either shape and a reply without one is refused', () => {
  assert.equal(toOrderStatus('instamart', { orderId: 'a', status: { statusMessage: 'Delivered' } }).status, 'delivered');
  assert.deepEqual(toOrderStatus('dealsmart', { orderId: 'b', status: 'CONFIRMED' }), { orderId: 'b', status: 'confirmed' });
  for (const reply of [undefined, {}, { status: 7 }, { status: {} }]) {
    assert.throws(() => toOrderStatus('instamart', reply), { code: 'INTERNAL' });
  }
});
