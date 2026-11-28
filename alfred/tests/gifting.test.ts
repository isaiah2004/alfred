import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { arrivesInTime, giftNeeds, giftShortlist } from '../src/domain/gifting.ts';
import { Need, Person, type CalendarEvent } from '../src/domain/schemas.ts';

const people = z.array(Person).parse(
  JSON.parse(readFileSync(new URL('../data/week/people.json', import.meta.url), 'utf8')),
);
const birthday: CalendarEvent = {
  id: 'meera', title: "Meera's birthday", start: '2026-12-09', end: '2026-12-09', kind: 'occasion', personId: 'p_meera',
};
const weekStart = '2026-11-29';
const need = giftNeeds(people, [birthday]).needs[0]!;
const product = (productId: string, extra: Partial<Parameters<typeof giftShortlist>[1][number]> = {}) =>
  ({ productId, price: 1000, deliveryDays: 2, inStock: true, ...extra });

test("Meera's birthday with the sample people produces one gift need with her budget and date.", () => {
  const result = giftNeeds(people, [birthday]);
  assert.deepEqual(result, { adjustments: [], needs: [{
    id: 'need_gift_p_meera_2026-12-09', source: 'gift', item: 'running', qty: 1, unit: 'pc', perishable: false,
    maxPrice: 3000, byDate: '2026-12-09', reason: "Meera's birthday on Wed 9 Dec; budget ₹3,000",
  }] });
  assert.deepEqual(Need.parse(result.needs[0]), result.needs[0]);
});

test('An occasion for an unknown or missing person is skipped with an adjustment.', () => {
  const { personId: _, ...nobody } = birthday;
  const result = giftNeeds(people, [{ ...birthday, personId: 'p_stranger' }, nobody, birthday]);
  assert.equal(result.needs.length, 1);
  assert.deepEqual(result.adjustments.map((a) => a.rule), ['gift_person_unknown', 'gift_person_unknown']);
});

test('A person without interests still gets a general gift search.', () => {
  const quiet = { ...people[0]!, interests: [] };
  assert.equal(giftNeeds([quiet], [birthday]).needs[0]?.item, 'gift');
});

test('No occasions means no gift needs.', () => {
  assert.deepEqual(giftNeeds(people, []), { needs: [], adjustments: [] });
});

test('A delivery one day before the date is in time and one on the day is late.', () => {
  assert.equal(arrivesInTime(9, weekStart, '2026-12-09'), true);
  assert.equal(arrivesInTime(10, weekStart, '2026-12-09'), false);
  assert.equal(arrivesInTime(0, weekStart, weekStart), false);
});

test('Delivery date math crosses a year boundary.', () => {
  assert.equal(arrivesInTime(2, '2026-12-30', '2027-01-02'), true);
  assert.equal(arrivesInTime(3, '2026-12-30', '2027-01-02'), false);
});

test('Negative delivery days and unreadable dates are never in time.', () => {
  assert.equal(arrivesInTime(-1, weekStart, '2026-12-09'), false);
  assert.equal(arrivesInTime(1, weekStart, 'soon'), false);
});

test('The shortlist keeps three options ranked by rating and then price.', () => {
  const result = giftShortlist(need, [
    product('unrated', { price: 100 }),
    product('dear', { rating: 4.5, price: 2000 }),
    product('top', { rating: 4.8, price: 3000 }),
    product('cheap', { rating: 4.5, price: 900 }),
  ], weekStart);
  assert.deepEqual(result.keep, ['top', 'cheap', 'dear']);
  assert.deepEqual(result.dropped.map((a) => [a.rule, a.needId]), [['gift_shortlist_full', need.id]]);
  assert.match(result.dropped[0]!.reason, /^unrated: /);
});

test('Products tied on rating and price keep their input order.', () => {
  assert.deepEqual(giftShortlist(need, ['c', 'a', 'b'].map((id) => product(id)), weekStart).keep, ['c', 'a', 'b']);
});

test('Out of stock, over budget and late products are each dropped with their rule.', () => {
  const result = giftShortlist(need, [
    product('gone', { inStock: false }),
    product('dear', { price: 3001 }),
    product('broken', { price: -499 }),
    product('nan', { price: Number.NaN }),
    product('late', { deliveryDays: 10 }),
    product('edge', { price: 3000, deliveryDays: 9 }),
  ], weekStart);
  assert.deepEqual(result.keep, ['edge']);
  assert.deepEqual(result.dropped.map((a) => [a.reason.split(':')[0], a.rule]), [
    ['gone', 'gift_out_of_stock'], ['dear', 'gift_over_budget'],
    ['broken', 'gift_over_budget'], ['nan', 'gift_over_budget'], ['late', 'gift_arrives_late'],
  ]);
});

test('A need without a budget or a date keeps nothing.', () => {
  const { maxPrice: _price, ...noBudget } = need;
  const { byDate: _date, ...noDate } = need;
  assert.equal(giftShortlist(noBudget, [product('a')], weekStart).dropped[0]?.rule, 'gift_over_budget');
  assert.equal(giftShortlist(noDate, [product('a')], weekStart).dropped[0]?.rule, 'gift_arrives_late');
});

test('An empty product list gives an empty shortlist.', () => {
  assert.deepEqual(giftShortlist(need, [], weekStart), { keep: [], dropped: [] });
});
