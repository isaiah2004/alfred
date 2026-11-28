import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cartHash, comboHash, storeCart } from '../src/domain/cart.ts';
import { parseStores } from '../src/domain/stores.ts';
import { Session } from '../src/domain/schemas.ts';
import { Db } from '../src/core/db.ts';

const line = (productId: string, qty: number, unitPrice: number) => ({ storeId: 'instamart', productId, name: productId, qty, unitPrice });

test('cart hash ignores line order but changes with price, quantity or store', () => {
  const a = storeCart('instamart', [line('P1', 2, 50), line('P2', 1, 30)]);
  const b = storeCart('instamart', [line('P2', 1, 30), line('P1', 2, 50)]);
  assert.equal(a.total, 130);
  assert.equal(a.hash, b.hash);
  assert.notEqual(a.hash, storeCart('instamart', [line('P1', 2, 51), line('P2', 1, 30)]).hash);
  assert.notEqual(a.hash, storeCart('instamart', [line('P1', 3, 50), line('P2', 1, 30)]).hash);
  assert.notEqual(a.hash, cartHash('dealsmart', a.lines, a.total));
});

test('an empty cart has a stable hash and zero total', () => {
  const c = storeCart('instamart', []);
  assert.equal(c.total, 0);
  assert.equal(c.hash, storeCart('instamart', []).hash);
});

test('combo hash ignores store order and changes when any one store cart changes', () => {
  const im = storeCart('instamart', [line('P1', 1, 10)]);
  const dm = storeCart('dealsmart', [{ ...line('D1', 1, 999), storeId: 'dealsmart' }]);
  assert.equal(comboHash([im, dm]), comboHash([dm, im]));
  const im2 = storeCart('instamart', [line('P1', 2, 10)]);
  assert.notEqual(comboHash([im, dm]), comboHash([im2, dm]));
});

test('the shipped stores.json parses and every store maps checkout as irreversible', () => {
  const stores = parseStores(JSON.parse(readFileSync(join(import.meta.dirname, '..', 'data', 'stores.json'), 'utf8')));
  assert.deepEqual(stores.map((s) => s.id), ['instamart', 'dealsmart']);
  for (const s of stores) assert.equal(s.capabilities.checkout?.kind, 'irreversible');
});

test('malformed or duplicate store configs are rejected', () => {
  assert.throws(() => parseStores({ stores: [] }));
  assert.throws(() => parseStores({ stores: [{ id: 'Bad Id', name: 'x', url: 'u', tokenEnv: 'T', mock: true, capabilities: {} }] }));
  const ok = { id: 'a', name: 'x', url: 'u', tokenEnv: 'T', mock: true, capabilities: {} };
  assert.throws(() => parseStores({ stores: [ok, ok] }), /duplicate store id/);
});

test('a session round-trips through the database and still matches the schema', () => {
  const db = new Db(':memory:');
  const session = Session.parse({
    id: 'ses_1', runId: 'run_1', weekStart: '2026-11-30', status: 'ready',
    needs: [], adjustments: [], carts: [storeCart('instamart', [line('P1', 1, 10)])],
    decisions: [], comboHash: 'x', results: [], minutesSaved: 42,
  });
  db.saveSession(session);
  assert.deepEqual(Session.parse(db.getSession('ses_1')), session);
  db.saveSession({ ...session, status: 'approved' });
  assert.equal(Session.parse(db.latestSession()).status, 'approved');
  assert.equal(db.getSession('nope'), undefined);
  db.close();
});
