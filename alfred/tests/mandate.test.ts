import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Db } from '../src/core/db.ts';
import { activeMandate, assertMandate, consumeToken, killLatch, latestMandate, linkToken, recordSpend, revokeMandate, signMandate, untracedRevokes, usedBy } from '../src/core/mandatedb.ts';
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
  // Off and straight back on, with no process watching: the kill's own write revoked it.
  db.setControl('kill_all', 'on');
  db.setControl('kill_all', 'off');
  assert.equal(activeMandate(db, SUN + DAY), undefined);
  assert.deepEqual([latestMandate(db)?.status, latestMandate(db)?.revokedBy], ['revoked', 'kill_switch']);
  assert.equal(revokeMandate(db, 'user', SUN + DAY), undefined, 'nothing left to revoke');
  assert.deepEqual(untracedRevokes(db, SUN + DAY).map((x) => x.id), [m.id], 'the trace still learns of it once');
  assert.deepEqual(untracedRevokes(db, SUN + DAY), []);
  assert.equal(signMandate(db, DEFAULT_TERMS, 'user', SUN + DAY).status, 'active', 'signing again works');
  db.close();
});

test('a mandate signed before the last kill is never active, even if its row says active', () => {
  const db = new Db(':memory:');
  const m = signMandate(db, DEFAULT_TERMS, 'user', SUN);
  db.setControl('kill_all', 'on');
  db.setControl('kill_all', 'off');
  db.run("UPDATE mandates SET status='active' WHERE id=?", m.id); // as if the revoke were lost
  assert.equal(activeMandate(db, SUN + DAY), undefined);
  db.close();
});

test('the kill latch lands even when revoking the mandate throws; the epoch still retires the mandate', () => {
  const db = new Db(':memory:');
  const m = signMandate(db, DEFAULT_TERMS, 'user', SUN);
  const latch = () => void db.run("INSERT INTO control(key,value,updated_at) VALUES('kill_all','on','') ON CONFLICT(key) DO UPDATE SET value='on'");
  killLatch(db, latch, () => { throw new Error('mandate code failed'); });
  assert.equal(db.getControl('kill_all'), 'on');
  // Through setControl too, with the mandates table refusing every write.
  db.setControl('kill_all', 'off');
  db.raw.exec("CREATE TRIGGER boom BEFORE UPDATE ON mandates BEGIN SELECT RAISE(ABORT, 'boom'); END");
  db.setControl('kill_all', 'on');
  assert.equal(db.getControl('kill_all'), 'on');
  db.setControl('kill_all', 'off');
  assert.equal(latestMandate(db)?.status, 'active', 'the revoke failed');
  assert.equal(activeMandate(db, SUN + DAY), undefined, 'but it was signed before the kill');
  db.raw.exec('DROP TRIGGER boom');
  assert.deepEqual(untracedRevokes(db, SUN + DAY).map((x) => [x.id, x.revokedBy]), [[m.id, 'kill_switch']], 'the watcher revokes it for the record');
  db.close();
});

test('each checkout under a mandate is charged with its burn, so a later cart sees the budget used', () => {
  const db = new Db(':memory:');
  rememberPick(db, 'rolled_oats', memory.rolled_oats!);
  const m = signMandate(db, { ...DEFAULT_TERMS, budget: 500 }, 'user', Date.now() - DAY);
  for (const t of ['tok_1', 'tok_2']) linkToken(db, t, m.id);
  const burned = new Set<string>();
  const burn = (t: string) => () => !burned.has(t) && !!burned.add(t);
  assert.equal(consumeToken(db, 'tok_1', oats(210), burn('tok_1')), true);
  assert.equal(usedBy(db, m.id), 210);
  // Together ₹630, over the ₹500 budget: the second cart is refused and its token stays unburned.
  assert.throws(() => consumeToken(db, 'tok_2', { ...oats(210), lines: [{ ...oats(210).lines[0]!, qty: 2 }], total: 420 }, burn('tok_2')), /budget/);
  assert.equal(burned.has('tok_2'), false);
  assert.equal(usedBy(db, m.id), 210);
  assert.equal(consumeToken(db, 'tok_user', oats(999), burn('tok_user')), true, 'a user token is not charged to the mandate');
  assert.equal(usedBy(db, m.id), 210);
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
