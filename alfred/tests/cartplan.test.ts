import test from 'node:test';
import assert from 'node:assert/strict';
import { planCarts, searchQuery, summary } from '../src/domain/cartplan.ts';
import { comboHash, storeCart } from '../src/domain/cart.ts';
import type { Candidate, Need } from '../src/domain/schemas.ts';

const need = (id: string, source: Need['source'] = 'pantry', perishable = false): Need =>
  ({ id, item: id, source, perishable, qty: 1, unit: 'pc', reason: 'Needed.', maxPrice: 100 });
const c = (productId: string, price = 10, storeId = 'a'): Candidate => ({
  productId, storeId, name: productId, brand: productId, price, mrp: price,
  packQty: 1, unit: 'pc', inStock: true, maxQty: 5,
});
const plan = (needs: Need[], candidates: Record<string, Candidate[]>, budget = 1000, perStore = 1000, combo = 1000) =>
  planCarts({ needs, candidates, memory: {}, caps: { budget, perStore, combo } });

test('Lines are grouped per store with canonical cart and combo hashes.', () => {
  const { carts } = plan([need('x'), need('y'), need('z')], { x: [c('x')], y: [c('y')], z: [c('z', 20, 'b')] });
  assert.deepEqual(carts.map((cart) => cart.lines.length), [2, 1]);
  const rebuilt = carts.map((cart) => storeCart(cart.storeId, cart.lines));
  assert.deepEqual(carts, rebuilt);
  assert.equal(comboHash(carts), comboHash(rebuilt.reverse()));
});
test('A pending brand decision includes its suggested default in the cart.', () => {
  const result = plan([need('x')], { x: [c('cheap'), c('other', 11)] });
  assert.equal(result.decisions[0]?.status, 'pending');
  assert.equal(result.carts[0]?.lines[0]?.productId, 'cheap');
});
test('An unavailable need adds no cart line.', () => {
  assert.deepEqual(plan([need('x')], {}).carts, []);
});
test('Budget trimming removes wishlist before pantry and protects perishable diet.', () => {
  const result = plan([need('diet', 'diet', true), need('pantry'), need('wish', 'wishlist')],
    { diet: [c('diet', 30)], pantry: [c('pantry', 20)], wish: [c('wish', 10)] }, 30);
  assert.deepEqual(result.adjustments.map((a) => a.needId), ['wish', 'pantry']);
  assert.equal(result.carts[0]?.total, 30);
  assert.equal(plan([need('diet', 'diet', true)], { diet: [c('diet', 30)] }, 0).carts.length, 0);
});
test('Store and combo caps hold while trimming follows the global priority.', () => {
  const needs = [need('x'), need('y', 'wishlist')];
  const candidates = { x: [c('x', 30)], y: [c('y', 10, 'b')] };
  const result = plan(needs, candidates, 100, 20);
  assert.deepEqual(result.adjustments.map((a) => a.needId), ['y', 'x']);
  assert.deepEqual(result.carts, []);
  assert.equal(plan(needs, candidates, 100, 100, 30).adjustments[0]?.needId, 'y');
});
test('The summary counts only rule decisions that chose something as automatic.', () => {
  assert.deepEqual(summary(plan([need('x'), need('y')], { x: [c('x'), c('other', 11)] }).decisions),
    { auto: 0, taste: 1, total: 2 });
});
test('Empty needs produce empty outputs.', () => {
  assert.deepEqual(plan([], {}), { carts: [], decisions: [], adjustments: [] });
});
test('Grocery search replaces ingredient separators while gift queries stay intact.', () => {
  assert.equal(searchQuery(need('toned_milk')), 'toned milk');
  assert.equal(searchQuery(need('board_game', 'gift')), 'board_game');
  assert.equal(searchQuery(need('board_game', 'wishlist')), 'board_game');
});
