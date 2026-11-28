import { test } from 'node:test';
import assert from 'node:assert/strict';
import { comboHash, storeCart } from '../src/domain/cart.ts';
import { applyPick, checkCaps, staleStores } from '../src/domain/combo.ts';
import type { CartLine, Session } from '../src/domain/schemas.ts';

const line = (storeId: string, productId: string, unitPrice: number, needId: string, qty = 1): CartLine =>
  ({ storeId, productId, name: productId, qty, unitPrice, needId });
const IM = [line('instamart', 'milk', 60, 'n_milk', 2), line('instamart', 'paneer', 90, 'n_protein')];
const DM = [line('dealsmart', 'oats', 199, 'n_oats'), line('dealsmart', 'rice', 350, 'n_rice')];

function session(): Session {
  const carts = [storeCart('instamart', IM), storeCart('dealsmart', DM)];
  return {
    id: 'ses1', runId: 'run1', weekStart: '2026-11-30', status: 'ready', needs: [], adjustments: [], carts,
    decisions: [{
      id: 'd1', kind: 'taste', topic: 'protein', needId: 'n_protein', status: 'pending', chosenId: 'o1', reason: 'paneer or tofu',
      options: [
        { id: 'o1', label: 'paneer', productId: 'paneer', storeId: 'instamart', price: 90 },
        { id: 'o2', label: 'tofu', productId: 'tofu', storeId: 'instamart', price: 120 },
        { id: 'o3', label: 'soy chunks', productId: 'soy', storeId: 'dealsmart', price: 70 },
      ],
    }],
    comboHash: comboHash(carts), results: [], minutesSaved: 0,
  };
}
const result = (s: Session, id: string) => s.results.find((r) => r.storeId === id);

test('checkCaps denies one store over the per-store cap and the sum over the combo cap', () => {
  const carts = session().carts;
  assert.equal(checkCaps(carts, { perStore: 500, combo: 6000 }).rule, 'spend_cap_store');
  assert.equal(checkCaps(carts, { perStore: 4000, combo: 700 }).rule, 'spend_cap_combo');
  assert.equal(checkCaps(carts, { perStore: 549, combo: 759 }).ok, true);
  assert.equal(checkCaps([], { perStore: 0, combo: 0 }).ok, true);
});

test('a pick that moves a need to another store rebuilds both carts and keeps others intact', () => {
  const s = session();
  const next = applyPick(s, 'd1', 'o3');
  assert.deepEqual(next.carts.map((c) => c.total), [120, 619]);
  assert.equal(next.decisions[0].status, 'answered');
  assert.equal(next.comboHash, comboHash(next.carts));
  assert.deepEqual(staleStores(next), []);
});

test('after approval a pick marks only the store whose cart changed for reapproval', () => {
  const s = session();
  s.results = s.carts.map((c) => ({ storeId: c.storeId, status: 'pending', approvedHash: c.hash }));
  const next = applyPick(s, 'd1', 'o2');
  assert.deepEqual(staleStores(next), ['instamart']);
  assert.equal(result(next, 'instamart')?.status, 'needs_reapproval');
  assert.equal(result(next, 'dealsmart')?.status, 'pending');
  assert.equal(next.carts[1].hash, s.carts[1].hash);
});
