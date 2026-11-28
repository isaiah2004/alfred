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
test('Remembered picks take precedence over cheaper alternatives.', () => {
  const d = decide(need, [a, b], { toned_milk: 'b' });
  assert.equal(d.rule, 'remembered_pick');
  assert.equal(d.chosenId, 'b');
  assert.equal(decide(need, [a, b, candidate('c', 12), candidate('d', 13)], { toned_milk: 'd' }).options[0]?.id, 'd');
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
test('An unavailable remembered pick falls through to the next rule.', () => {
  assert.equal(decide(need, [{ ...a, inStock: false }, b], { toned_milk: 'a' }).rule, 'single_option');
});
test('Malformed candidates and memory are rejected at the shared boundary.', () => {
  assert.equal(Candidate.safeParse({ ...a, packQty: 0 }).success, false);
  assert.equal(TasteMemory.safeParse({ milk: 3 }).success, false);
});
