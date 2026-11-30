import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Db } from '../src/core/db.ts';
import { activeMandate, assertMandate, latestMandate, linkToken, recordSpend, revokeMandate, signMandate, usedBy } from '../src/core/mandatedb.ts';
import { rememberPick } from '../src/core/tastedb.ts';
import { ToolError } from '../src/core/errors.ts';
import { checkCart, DEFAULT_TERMS, narrow, type MandateCart } from '../src/domain/mandate.ts';
import type { TasteMemory } from '../src/domain/schemas.ts';

const memory: TasteMemory = { rolled_oats: { storeId: 'instamart', productId: 'oats1', packQty: 1000, unitPrice: 0.2, pickedOn: '2026-11-29' } };
const oats = (unitPrice = 200, productId = 'oats1'): MandateCart => ({ storeId: 'instamart', lines: [{ productId, name: 'Rolled oats 1 kg', qty: 1, unitPrice }], total: unitPrice });
const rules = (b: Array<{ rule: string }>) => b.map((x) => x.rule);
const DAY = 86_400_000;
const SUN = Date.parse('2026-11-29T03:30:00.000Z');

test('a mandate only narrows the configured caps, never widens them', () => {
  assert.deepEqual([narrow(DEFAULT_TERMS, { capPerOrder: 5000, capPerWeek: 10000 })].map((r) => [r.perOrder, r.budget]), [[600, 1500]]);
  assert.deepEqual([narrow(DEFAULT_TERMS, { capPerOrder: 400, capPerWeek: 1000 })].map((r) => [r.perOrder, r.budget]), [[400, 1000]]);
});

test('the cart mandate check: the usual oats fit; a new brand, drift, a non-staple or the caps break it', () => {
  const r = DEFAULT_TERMS;
  assert.deepEqual(checkCart(r, oats(), memory, 0), []);
  assert.deepEqual(checkCart(r, oats(219), memory, 0), [], '9.5% over the remembered price is inside 10%');
  assert.deepEqual(rules(checkCart(r, oats(221), memory, 0)), ['price_drift']);
  assert.deepEqual(rules(checkCart(r, oats(200, 'oats2'), memory, 0, () => 'rolled_oats')), ['usuals_only']);
  const whey: MandateCart = { storeId: 'dealsmart', lines: [{ productId: 'D2015', name: 'Whey 1 kg', qty: 1, unitPrice: 2299 }], total: 2299 };
  assert.deepEqual(rules(checkCart(r, whey, memory, 0, () => 'whey protein')), ['categories', 'per_order_cap', 'budget']);
  assert.deepEqual(rules(checkCart(r, oats(), memory, 1400)), ['budget']);
  assert.deepEqual(rules(checkCart({ ...r, categories: ['dairy'] }, oats(), memory, 0)), ['categories']);
});

test('the kill switch revokes the mandate, and switching back on does not restore it', () => {
  const db = new Db(':memory:');
  const m = signMandate(db, DEFAULT_TERMS, 'user', SUN);
  assert.equal(activeMandate(db, SUN + DAY)?.id, m.id);
  assert.equal(activeMandate(db, SUN + 8 * DAY), undefined, 'the window is 7 days');
  db.setControl('kill_all', 'on');
  assert.equal(activeMandate(db, SUN + DAY), undefined, 'nothing is bought under a mandate while Alfred is off');
  assert.equal(revokeMandate(db, 'kill_switch', SUN + DAY)?.revokedBy, 'kill_switch');
  db.setControl('kill_all', 'off');
  assert.equal(activeMandate(db, SUN + DAY), undefined);
  assert.equal(latestMandate(db)?.status, 'revoked');
  assert.equal(signMandate(db, DEFAULT_TERMS, 'user', SUN + DAY).status, 'active', 'signing again works');
  db.close();
});

test('the gateway refuses a mandate token once the mandate is revoked or the cart left it; a user token passes', () => {
  const db = new Db(':memory:');
  rememberPick(db, 'rolled_oats', memory.rolled_oats!);
  // No clock mark: the gateway reads real time, so sign the window around now.
  const m = signMandate(db, DEFAULT_TERMS, 'user', Date.now() - DAY);
  linkToken(db, 'tok_m', m.id);
  assert.doesNotThrow(() => assertMandate(db, 'tok_user', oats(999)));
  assert.doesNotThrow(() => assertMandate(db, 'tok_m', oats()));
  assert.throws(() => assertMandate(db, 'tok_m', oats(300)), (e: unknown) => e instanceof ToolError && e.details?.rule === 'mandate_refused');
  recordSpend(db, m.id, 's1:instamart', 1400, Date.now());
  assert.equal(usedBy(db, m.id), 1400);
  assert.throws(() => assertMandate(db, 'tok_m', oats()), /budget/);
  revokeMandate(db, 'user', Date.now());
  assert.throws(() => assertMandate(db, 'tok_m', oats()), /no longer active/);
  db.close();
});
