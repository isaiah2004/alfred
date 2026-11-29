import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { Db } from '../src/core/db.ts';
import { Bus } from '../src/core/bus.ts';
import { startDashboard } from '../src/server/http.ts';
// @ts-expect-error: a browser module without types; its functions are pure.
import { money, perUnit, usd } from '../public/ui/format.js';
// @ts-expect-error: a browser module without types; its functions are pure.
import { orderStanding, promise, reviewNote, standing } from '../public/ui/mobile-model.js';

test('the redesigned pages carry the guard token and their assets are served, nothing else', async (t) => {
  const db = new Db(':memory:');
  const server = await startDashboard({ db, bus: new Bus(db), port: 0, publicDir: resolve('public') });
  t.after(async () => { await server.close(); db.close(); });
  const base = `http://127.0.0.1:${server.port}`;
  for (const path of ['/', '/classic', '/portal', '/m', '/d']) {
    const res = await fetch(base + path);
    const html = await res.text();
    assert.equal(res.status, 200, path);
    assert.equal(res.headers.get('cache-control'), 'no-store', path);
    assert.ok(!html.includes('__ALFRED_TOKEN__') && /name="alfred-token" content="[0-9a-f]{64}"/.test(html), path);
  }
  // `/` is the judge portal: it links the phone view and the desktop view.
  const portal = await (await fetch(base + '/')).text();
  assert.ok(portal.includes('href="/m"') && portal.includes('href="/d"'));
  const css = await fetch(`${base}/ui/tokens.css`);
  assert.deepEqual([css.status, css.headers.get('content-type')], [200, 'text/css; charset=utf-8']);
  assert.equal((await fetch(`${base}/ui/api.js`)).headers.get('content-type'), 'text/javascript; charset=utf-8');
  for (const path of ['/ui/missing.js', '/ui/mobile.html', '/ui/x.txt', '/ui/%2e%2e%2fapp.js', '/ui/sub/a.js']) {
    assert.equal((await fetch(base + path)).status, 404, path);
  }
});

test('the pages format money as grouped rupees and model spend in dollars', () => {
  assert.deepEqual([money(3000), money(207), money(1164.5)], ['₹3,000', '₹207', '₹1,164.50']);
  assert.deepEqual([perUnit(7.583333, 'pc'), perUnit(99.996, 'pc'), perUnit(245, 'kg')], ['₹7.58/pc', '₹100/pc', '₹245/kg']);
  assert.deepEqual([usd(0), usd(0.000082), usd(0.000846), usd(1e-7), usd(1.2)], ['$0', '$0.000082', '$0.00085', '<$0.000001', '$1.20']);
});

test('the headline counts only picks with nothing chosen, and suggested picks are told apart', () => {
  const taste = (chosenId?: string) => ({ kind: 'taste', status: 'pending', chosenId, options: [{ id: 'P1' }] });
  const s = { status: 'ready', results: [], carts: [{ storeId: 'instamart', lines: [{}] }], decisions: [taste(), taste('P1'), taste('P1'), { kind: 'rule' }] };
  assert.equal(standing(s).title, '1 pick needs you');
  assert.match(reviewNote(s, standing(s)), /^I settled 1 by rule and suggested 2 picks for you to check\./);
});

const THU = '2031-01-09T12:00:00.000Z';

test('a placed order with a due time is on its way, and arrives by that weekday', () => {
  const placed = { status: 'submitted', orderId: 'dm_1' };
  assert.deepEqual(orderStanding(placed, 'DealsMart', { tracking: 'confirmed', dueAt: THU }), ['info', 'On its way', 'Latest from DealsMart: confirmed. It arrives by Thu.']);
  assert.deepEqual(orderStanding(placed, 'DealsMart', { dueAt: THU }), ['info', 'On its way', 'It arrives by Thu.']);
  assert.deepEqual(orderStanding(placed, 'DealsMart', { tracking: 'confirmed' }), ['info', 'Placed', 'Latest from DealsMart: confirmed.']);
  assert.deepEqual(orderStanding(placed, 'DealsMart'), ['info', 'Placed', 'I’m following it until it’s delivered.']);
  assert.deepEqual(orderStanding(placed, 'DealsMart', { tracking: 'delivered', dueAt: THU }).slice(0, 2), ['ok', 'Delivered']);
});

test('the Orders promise stays true once the follow-up has stopped checking', () => {
  const row = (label: string, more: object = {}) => ({ label, ...more });
  assert.equal(promise([row('Delivered'), row('Delivered')]), 'Everything I ordered has arrived.');
  assert.equal(promise([row('Delivered'), row('On its way', { dueAt: THU })]), 'I keep checking each store until your order arrives.');
  assert.equal(promise([row('Delivered'), row('On its way', { dueAt: THU, stillOpen: true })]), 'I’ll keep an eye on it; it’s due by Thu.');
  assert.equal(promise([row('Placed', { stillOpen: true })]), 'I’ll keep an eye on it until it arrives.');
  assert.equal(promise([row('On its way', { dueAt: '2031-01-07T12:00:00.000Z', stillOpen: true }), row('On its way', { dueAt: THU, stillOpen: true })]), 'I’ll keep an eye on them; the last is due by Thu.');
  assert.equal(promise([row('Placed', { stillOpen: true }), row('Placed', { stillOpen: true })]), 'I’ll keep an eye on them until they arrive.');
});
