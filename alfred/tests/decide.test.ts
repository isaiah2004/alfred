import test from 'node:test';
import assert from 'node:assert/strict';
import { decide, packsFor, unitPrice } from '../src/domain/decide.ts';
import { Candidate, Decision, TasteMemory, type Need } from '../src/domain/schemas.ts';

const need: Need = { id: 'milk', source: 'pantry', item: 'toned_milk', qty: 3, unit: 'ml', reason: 'Restock.', perishable: true };
const candidate = (productId: string, price = 10) => Candidate.parse({
  storeId: 'store', productId, name: productId, brand: productId,
  packQty: 2, unit: 'ml', price, mrp: price, inStock: true, maxQty: 5,
});
const a = candidate('a');
const b = candidate('b', 11);
const usual = (productId: string, unitPrice: number) => ({ toned_milk: { storeId: 'store', productId, packQty: 2, unitPrice, pickedOn: '2026-11-29' } });

test('No stock produces an automatic unavailable decision.', () => {
  const d = decide(need, [], {});
  assert.equal(d.rule, 'no_candidates');
  assert.equal(d.status, 'auto');
  assert.equal(d.chosenId, undefined);
  assert.equal(d.reason, 'not available at any store this week');
  assert.equal(Decision.parse(d).id, 'dec_milk');
});
test('Gifts always ask the user and cap options by the line budget.', () => {
  const d = decide({ ...need, source: 'gift', maxPrice: 20 }, [a, b], {});
  assert.equal(d.rule, 'gift_needs_you');
  assert.equal(d.kind, 'taste');
  assert.equal(d.status, 'pending');
  assert.equal(d.chosenId, undefined);
  assert.deepEqual(d.options.map((o) => o.price), [20]);
});
test('Wishlist targets automatically choose the cheapest qualifying price.', () => {
  const d = decide({ ...need, source: 'wishlist', maxPrice: 10 }, [b, a], {});
  assert.equal(d.rule, 'wishlist_target');
  assert.equal(d.chosenId, 'a');
  assert.equal(d.status, 'auto');
  assert.equal(decide({ ...need, source: 'wishlist', maxPrice: 9 }, [a], {}).chosenId, undefined);
  assert.equal(decide({ ...need, source: 'wishlist' }, [a], {}).chosenId, undefined);
});
test('A remembered pick within 10% of its unit price settles the need over cheaper alternatives.', () => {
  const d = decide(need, [a, b], usual('b', 5.25));
  assert.equal(d.rule, 'remembered_pick');
  assert.equal(d.kind, 'rule');
  assert.equal(d.status, 'auto');
  assert.equal(d.chosenId, 'b');
  assert.equal(d.reason, 'Your usual · picked 29 Nov');
  assert.equal(decide(need, [a, b, candidate('c', 12), candidate('d', 13)], usual('d', 6.5)).options[0]?.id, 'd');
  assert.equal(decide(need, [a, b], usual('b', 5)).rule, 'remembered_pick', 'exactly 10% up still settles');
});
test('A remembered pick out of stock asks the user and says why.', () => {
  const d = decide(need, [{ ...a, inStock: false }, b, candidate('c', 12)], usual('a', 5));
  assert.equal(d.rule, 'usual_changed');
  assert.equal(d.kind, 'taste');
  assert.equal(d.status, 'pending');
  assert.equal(d.reason, 'Your usual is out of stock.');
  assert.equal(d.chosenId, 'b');
});
test('A remembered pick the store no longer lists is called unavailable there, not out of stock.', () => {
  const d = decide(need, [a], { toned_milk: { ...usual('a', 5).toned_milk, storeId: 'other' } });
  assert.equal(d.rule, 'usual_changed');
  assert.equal(d.reason, 'Your usual isn’t available at that store.');
});
test('A remembered pick more than 10% dearer asks the user, says by how much and keeps it as an option.', () => {
  const d = decide(need, [a, candidate('c', 10.5), candidate('d', 11), candidate('e', 11.8)], usual('e', 5));
  assert.equal(d.rule, 'usual_changed');
  assert.equal(d.kind, 'taste');
  assert.equal(d.reason, 'Your usual is up 18% (₹5/ml to ₹5.90/ml).');
  assert.equal(d.chosenId, 'a');
  assert.deepEqual(d.options.map((o) => o.id), ['e', 'a', 'c']);
  assert.match(decide(need, [candidate('a', 11.01)], usual('a', 5)).reason, /up 10\.1% /, 'a rise just over 10% never reads as 10%');
});
test('A dearer usual is never the default, even when it is the cheapest, unless it is the only option.', () => {
  const d = decide(need, [a, b], usual('a', 4));
  assert.equal(d.rule, 'usual_changed');
  assert.equal(d.chosenId, 'b');
  assert.equal(decide(need, [a], usual('a', 4)).chosenId, 'a');
});
test('A usual in a different pack size asks instead of settling.', () => {
  const d = decide(need, [a, b], { toned_milk: { ...usual('a', 5).toned_milk, packQty: 1 } });
  assert.equal(d.rule, 'usual_changed');
  assert.equal(d.reason, 'Your usual now comes in a different pack size.');
  assert.equal(d.chosenId, 'b');
});
test('A gift is never settled by taste memory.', () => {
  const d = decide({ ...need, source: 'gift', maxPrice: 50 }, [a, b], usual('b', 5.5));
  assert.equal(d.rule, 'gift_needs_you');
  assert.equal(d.chosenId, undefined);
});
test('A single in-stock option is selected automatically.', () => {
  const d = decide(need, [a], {});
  assert.equal(d.rule, 'single_option');
  assert.equal(d.chosenId, 'a');
  assert.equal(d.options[0]?.price, 20);
});
test('A clear unit price winner is selected automatically.', () => {
  const d = decide(need, [a, candidate('expensive', 20)], {});
  assert.equal(d.rule, 'clear_unit_price_winner');
  assert.equal(d.chosenId, 'a');
  assert.equal(unitPrice(a), 5);
});
test('Exactly fifteen percent savings counts as a clear winner.', () => {
  assert.equal(decide(need, [candidate('a', 85), candidate('b', 100)], {}).rule, 'clear_unit_price_winner');
  assert.equal(decide(need, [candidate('a', 85.01), candidate('b', 100)], {}).rule, 'taste_brand_choice');
});
test('Similar brands ask for taste with the cheapest default and three options.', () => {
  const d = decide(need, [candidate('d', 13), b, a, candidate('c', 12)], {});
  assert.equal(d.rule, 'taste_brand_choice');
  assert.equal(d.chosenId, 'a');
  assert.equal(d.status, 'pending');
  assert.deepEqual(d.options.map((o) => o.id), ['a', 'b', 'c']);
});
test('Out-of-stock candidates are removed before applying rules.', () => {
  assert.equal(decide(need, [{ ...a, inStock: false }, b], {}).chosenId, 'b');
});
test('Packs round up and respect the store maximum and minimum.', () => {
  assert.equal(packsFor(need, a), 2);
  assert.equal(packsFor({ ...need, qty: 100 }, a), 5);
  assert.equal(packsFor({ ...need, qty: 0.1 }, a), 1);
});
test('Malformed candidates and memory are rejected at the shared boundary.', () => {
  assert.equal(Candidate.safeParse({ ...a, packQty: 0 }).success, false);
  assert.equal(TasteMemory.safeParse({ milk: 3 }).success, false);
  assert.equal(TasteMemory.safeParse({ milk: { ...usual('a', 5).toned_milk, pickedOn: '29 Nov' } }).success, false);
  assert.equal(TasteMemory.safeParse({ milk: usual('a', 0).toned_milk }).success, false);
});
