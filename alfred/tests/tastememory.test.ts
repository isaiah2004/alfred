import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createSessionActions } from '../src/agent/checkout.ts';
import { tasteMemory } from '../src/agent/jobs.ts';
import { summaryLines } from '../src/commands/demoweek.ts';
import { Db } from '../src/core/db.ts';
import { ApprovalTokens } from '../src/core/tokens.ts';
import { comboHash, storeCart } from '../src/domain/cart.ts';
import { decide } from '../src/domain/decide.ts';
import { picksToRemember } from '../src/domain/memory.ts';
import { Candidate, type Need, type Session } from '../src/domain/schemas.ts';

const milkNeed: Need = { id: 'n_milk', source: 'pantry', item: 'toned_milk', qty: 2, unit: 'pc', reason: 'Restock.', perishable: true };
const giftNeed: Need = { id: 'n_gift', source: 'gift', item: 'books', qty: 1, unit: 'pc', reason: "Meera's birthday on Wed 9 Dec", perishable: false, maxPrice: 900 };

function session(): Session {
  const carts = [storeCart('instamart', [{ storeId: 'instamart', productId: 'milk', name: 'milk', qty: 2, unitPrice: 60, needId: 'n_milk' }]),
    storeCart('dealsmart', [{ storeId: 'dealsmart', productId: 'novel', name: 'novel', qty: 1, unitPrice: 499, needId: 'n_gift' }])];
  return {
    id: 'ses1', runId: 'run1', weekStart: '2026-11-30', status: 'ready', needs: [milkNeed, giftNeed], adjustments: [], carts,
    decisions: [
      { id: 'd_milk', kind: 'taste', topic: 'toned_milk', needId: 'n_milk', status: 'pending', chosenId: 'milk', reason: 'which milk', options: [
        { id: 'milk', label: 'milk', productId: 'milk', storeId: 'instamart', price: 120, qty: 2 },
        { id: 'oatmilk', label: 'oat milk', productId: 'oatmilk', storeId: 'instamart', price: 150, qty: 2 }] },
      { id: 'd_gift', kind: 'taste', topic: 'books', needId: 'n_gift', status: 'answered', chosenId: 'novel', reason: 'a gift', options: [
        { id: 'novel', label: 'novel', productId: 'novel', storeId: 'dealsmart', price: 499, qty: 1 }] },
    ],
    comboHash: comboHash(carts), results: [], minutesSaved: 0, skus: { milk: 'K1', oatmilk: 'K2', novel: 'K3' },
  };
}

function world(today = '2026-11-29') {
  const db = new Db(':memory:');
  const actions = createSessionActions({
    db, tokens: new ApprovalTokens(db, randomBytes(32)), approvalMode: 'handoff', caps: { perStore: 4000, combo: 6000 },
    call: async () => ({ ok: true, result: {} }), step: () => {}, today: () => today,
  });
  db.saveSession(session());
  return { db, actions };
}

test('Approve all remembers each grocery pick with its pack price and the week date, never a gift.', () => {
  const w = world();
  w.actions.approveAll('ses1');
  assert.deepEqual(tasteMemory(w.db), { toned_milk: { storeId: 'instamart', productId: 'milk', unitPrice: 60, pickedOn: '2026-11-29' } });
  assert.deepEqual(picksToRemember(session(), '2026-11-29').map((p) => p.item), ['toned_milk']);
});

test('Changing a pick updates the memory, and next week that pick settles the need.', async () => {
  const w = world();
  w.actions.approveAll('ses1');
  const later = world('2026-12-01');
  later.db.rememberPick('toned_milk', tasteMemory(w.db).toned_milk!);
  await later.actions.pick('ses1', 'd_milk', 'oatmilk');
  const memory = tasteMemory(later.db);
  assert.deepEqual(memory.toned_milk, { storeId: 'instamart', productId: 'oatmilk', unitPrice: 75, pickedOn: '2026-12-01' });
  const offer = (productId: string, price: number) => Candidate.parse({ storeId: 'instamart', productId, name: productId, brand: productId,
    packQty: 1, unit: 'pc', price, mrp: price, inStock: true, maxQty: 5 });
  const d = decide(milkNeed, [offer('milk', 60), offer('oatmilk', 80)], memory);
  assert.equal(d.rule, 'remembered_pick');
  assert.equal(d.chosenId, 'oatmilk');
  assert.equal(d.reason, 'Your usual · picked 1 Dec');
});

test('A remembered row that no longer parses is left out, so that need is asked again.', () => {
  const db = new Db(':memory:');
  db.rememberPick('toned_milk', { storeId: 'instamart', productId: 'milk', unitPrice: 60, pickedOn: 'yesterday' });
  db.rememberPick('rice', { storeId: 'instamart', productId: 'rice', unitPrice: 90, pickedOn: '2026-11-29' });
  assert.deepEqual(Object.keys(tasteMemory(db)), ['rice']);
});

test('The demo summary says how many choices were left to the user, against last week.', () => {
  const report = { url: '', runs: {}, nothingNew: 0, modelCalls: 0, orders: { sunday: {}, midweek: {} }, midweek: [], queued: {}, folded: 0,
    traces: { total: 1, broken: 0 }, ms: 0, problems: [], explained: [] };
  assert.ok(summaryLines({ ...report, choices: { yours: 1, total: 16, lastWeek: 13 } }).includes('  choices     you decide 1 of 16, last week 13'));
  assert.ok(summaryLines({ ...report, choices: { yours: 13, total: 16 } }).includes('  choices     you decide 13 of 16'));
  assert.ok(!summaryLines(report).some((l) => l.includes('you decide')));
});
