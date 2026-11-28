import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { dealWatch, type CallOutcome } from '../src/agent/jobs/dealwatch.ts';
import { dealNote, dealSignal, fakeDiscountGuard, wishlistNeeds } from '../src/domain/deals.ts';
import { Need, WishItem } from '../src/domain/schemas.ts';

const wish = (id: string, targetPrice: number, storeId?: string): WishItem => ({ id, query: id, targetPrice, ...(storeId ? { storeId } : {}) });
const history = [
  { date: '2026-10-01', price: 5000 },
  { date: '2026-10-30', price: 7000 },
  { date: '2026-10-31', price: 8000 },
  { date: '2026-11-29', price: 6000 },
];
const listing = (productId: string, price: number, extra: object = {}) => ({ productId, title: 'store text', price, mrp: price, stock: 3, priceHistory: [], ...extra });
const found = (...products: unknown[]): CallOutcome => ({ ok: true, result: { asOf: '2026-11-29', products } });

function fakeRt(replies: Record<string, CallOutcome>, onCall: () => void = () => {}) {
  const abort = new AbortController();
  const calls: string[] = [];
  const steps: Array<{ title: string; data: Record<string, unknown> }> = [];
  return {
    abort, calls, steps,
    rt: {
      signal: abort.signal,
      async call(name: string, args: Record<string, unknown>) {
        calls.push(`${name} ${args.query}`);
        onCall();
        return replies[String(args.query)] ?? found();
      },
      step(title: string, data: Record<string, unknown>) { steps.push({ title, data }); },
    },
  };
}

test('a wishlist item becomes a one-piece need capped at its target price', () => {
  const [need] = wishlistNeeds([{ id: 'shoes', query: 'running shoes', targetPrice: 5999 }]);
  assert.deepEqual(Need.parse(need), {
    id: 'need_wish_shoes', source: 'wishlist', item: 'running shoes', qty: 1, unit: 'pc',
    perishable: false, maxPrice: 5999, reason: 'on your wishlist; target ₹5,999',
  });
  assert.deepEqual(wishlistNeeds([]), []);
});

test('the signal finds the low over the whole history and averages only the last 30 days', () => {
  // The 30-day window ending 11-29 starts at 10-31, so the average is 7000.
  assert.deepEqual(dealSignal(history, 5000, 10000), { lowest60: 5000, isLowest60: true, dropPctFrom30dAvg: 28.57, dropPctFromMrp: 50 });
  assert.deepEqual(dealSignal([...history].reverse(), 6000), { lowest60: 5000, isLowest60: false, dropPctFrom30dAvg: 14.29 });
});

test('the note says how the price compares with the low and the average', () => {
  assert.equal(dealNote(dealSignal(history, 5000)), 'lowest price in 60 days (₹5,000, 29% below the 30-day average)');
  assert.equal(dealNote(dealSignal(history, 7700)), '10% above the 30-day average; the 60-day low is ₹5,000');
  assert.equal(dealNote(dealSignal(history, 7000)), 'at the 30-day average; the 60-day low is ₹5,000');
});

test('an empty history claims no low and no drop', () => {
  const signal = dealSignal([], 499);
  assert.deepEqual(signal, { lowest60: 499, isLowest60: false, dropPctFrom30dAvg: 0, noHistory: true });
  assert.equal(dealNote(signal), 'no price history yet');
});

test('the fake discount guard flags a big MRP discount only when the price is above average', () => {
  const flag = fakeDiscountGuard(dealSignal(history, 7001, 10002), 'need_wish_x');
  assert.equal(flag?.rule, 'fake_discount_guard');
  assert.equal(flag?.needId, 'need_wish_x');
  assert.equal(fakeDiscountGuard(dealSignal(history, 7000, 10000), 'n'), undefined, 'at the average');
  assert.equal(fakeDiscountGuard(dealSignal(history, 7100, 10000), 'n'), undefined, '29% off MRP');
  assert.ok(fakeDiscountGuard(dealSignal(history, 7700, 11000), 'n'), '30% off MRP');
  assert.equal(fakeDiscountGuard(dealSignal(history, 7700), 'n'), undefined, 'no MRP');
});

test('the job returns the cheapest usable listing per item and records ids and numbers', async () => {
  const f = fakeRt({
    mat: found(
      listing('BROKEN', -499), listing('SOLDOUT', 100, { stock: 0 }), listing('DEAR', 900),
      listing('BEST', 700, { mrp: 1200, priceHistory: [{ date: '2026-11-29', price: 600 }] }),
    ),
    pot: found(listing('P1', 300)),
  });
  const { hits } = await dealWatch(f.rt, [wish('mat', 700), wish('pot', 299, 'instamart')]);
  assert.deepEqual(hits.map(({ note, ...h }) => h), [
    { wishId: 'mat', productId: 'BEST', price: 700, targetMet: true },
    { wishId: 'pot', productId: 'P1', price: 300, targetMet: false },
  ]);
  assert.match(hits[0]!.note, /above the 30-day average.*42% off MRP/);
  assert.deepEqual(f.calls, ['dealsmart.search mat', 'instamart.search pot']);
  assert.deepEqual(f.steps.map((s) => s.title), ['deal_checked', 'fake_discount_guard', 'deal_checked']);
  assert.ok(!JSON.stringify(f.steps).includes('store text'));
});

test('one failed, unreadable or empty search is recorded and does not stop the others', async () => {
  const f = fakeRt({
    down: { ok: false, error: { code: 'UNAVAILABLE', message: 'store down' } },
    odd: { ok: true, result: 'not a product list' },
    ok: found(listing('P1', 10)),
  });
  const { hits } = await dealWatch(f.rt, [wish('down', 1), wish('odd', 1), wish('none', 1), wish('ok', 10)]);
  assert.deepEqual(hits.map((h) => h.wishId), ['ok']);
  assert.deepEqual(f.steps.slice(0, 3).map((s) => [s.title, s.data.code]), [
    ['deal_check_failed', 'UNAVAILABLE'], ['deal_check_failed', 'INTERNAL'], ['deal_check_failed', 'NOT_FOUND'],
  ]);
});

test('an abort during a search stops the job without recording or calling anything more', async () => {
  const f = fakeRt({}, () => f.abort.abort());
  await assert.rejects(dealWatch(f.rt, [wish('a', 1), wish('b', 1)]), { name: 'AbortError' });
  assert.deepEqual(f.calls, ['dealsmart.search a']);
  assert.deepEqual(f.steps, []);
  await assert.rejects(dealWatch(f.rt, [wish('c', 1)]), { name: 'AbortError' });
  assert.equal(f.calls.length, 1);
});

test('the shipped wishlist holds three valid DealsMart items', () => {
  const raw: unknown = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'data', 'week', 'wishlist.json'), 'utf8'));
  const items = z.array(WishItem).parse(raw);
  assert.equal(new Set(items.map((i) => i.id)).size, 3);
  assert.ok(items.every((i) => i.storeId === 'dealsmart'));
});
