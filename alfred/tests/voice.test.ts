import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { Db } from '../src/core/db.ts';
import { Bus } from '../src/core/bus.ts';
import { ToolError } from '../src/core/errors.ts';
import { storeCart } from '../src/domain/cart.ts';
import { Session } from '../src/domain/schemas.ts';
import type { SessionActions } from '../src/agent/checkout.ts';
import { startDashboard } from '../src/server/http.ts';
import { parse } from '../src/server/voice.ts';
import { pageHeaders } from './helpers/dashboard.ts';

const session = Session.parse({
  id: 'ses_1', runId: 'run_1', weekStart: '2026-11-30', status: 'ready', needs: [], adjustments: [],
  carts: [storeCart('instamart', [{ storeId: 'instamart', productId: 'P1', name: 'Milk', qty: 3, unitPrice: 30 }])],
  decisions: [{ id: 'dec_1', kind: 'taste', topic: 'milk', options: [{ id: 'P1', label: 'Amul' }, { id: 'P2', label: 'Nandini' }], reason: 'two brands', status: 'pending' }],
  comboHash: 'combo_1', results: [], minutesSaved: 42,
});

test('the keyless parser maps fixed phrasings to one action each', () => {
  assert.deepEqual(parse('Review my week'), { kind: 'review' });
  assert.deepEqual(parse('approve all'), { kind: 'approve' });
  assert.deepEqual(parse('Pick option two.'), { kind: 'pick', n: 2 });
  assert.deepEqual(parse('option 3'), { kind: 'pick', n: 3 });
  assert.deepEqual(parse('approve the pending deal'), { kind: 'deal', approve: true });
  assert.deepEqual(parse('skip the deal'), { kind: 'deal', approve: false });
  assert.deepEqual(parse('plan the anniversary'), { kind: 'plan' });
  assert.deepEqual(parse('choose plan 1'), { kind: 'choose', n: 1 });
  assert.deepEqual(parse('remind me about card 2'), { kind: 'card', act: 'remind', ref: '2' });
  assert.deepEqual(parse('not for me, the jazz night'), { kind: 'card', act: 'skip', ref: 'jazz night' });
  assert.deepEqual(parse('switch Alfred off'), { kind: 'power', on: false });
  assert.deepEqual(parse('turn alfred on'), { kind: 'power', on: true });
  assert.deepEqual(parse('What did you do this week?'), { kind: 'summary' });
  assert.deepEqual(parse('Yes'), { kind: 'yes' });
  assert.deepEqual(parse('cancel'), { kind: 'no' });
  assert.deepEqual(parse('order me a pizza'), { kind: 'help' });
});

async function boot(t: TestContext, actions: SessionActions) {
  const db = new Db(':memory:');
  db.saveSession(session);
  const bus = new Bus(db);
  const server = await startDashboard({ db, bus, port: 0, publicDir: resolve('public'), actions });
  t.after(async () => { await server.close(); db.close(); });
  const base = `http://127.0.0.1:${server.port}`;
  const headers = { ...(await pageHeaders(base)), 'content-type': 'application/json' };
  const say = async (text: string) => {
    const res = await fetch(`${base}/api/voice`, { method: 'POST', headers, body: JSON.stringify({ text }) });
    return { status: res.status, ...(await res.json()) };
  };
  return { db, bus, base, say };
}

function fake(calls: string[], refuse?: string): SessionActions {
  return {
    pick: async (...args) => { calls.push(`pick ${args.join(' ')}`); return session; },
    approveAll: (id) => { if (refuse) throw new ToolError('POLICY_DENIED', refuse); calls.push(`approveAll ${id}`); return session; },
    submit: async (id) => { calls.push(`submit ${id}`); return { ...session, status: 'submitted' }; },
  };
}

test('a spend waits for yes, then goes through the same approve route', async (t) => {
  const calls: string[] = [];
  const { say, bus } = await boot(t, fake(calls));
  const asked = await say('approve all');
  assert.equal(asked.needs, 'yes');
  assert.match(asked.said, /Approve your week for ₹90\? Say yes to confirm\./);
  assert.deepEqual(calls, []);
  const done = await say('yes');
  assert.deepEqual(calls, ['approveAll ses_1', 'submit ses_1']);
  assert.match(done.said, /submitted/);
  assert.equal((await say('yes')).said, 'There’s nothing waiting for a yes.');
  assert.deepEqual(calls, ['approveAll ses_1', 'submit ses_1']);
  assert.ok(bus.recent(50).some((e) => e.type === 'voice_command' && e.data.intent === 'yes' && /approved the week/.test(String(e.data.did))));
});

test('a refused approval is still refused through voice', async (t) => {
  const calls: string[] = [];
  const { say } = await boot(t, fake(calls, 'over the mandate budget'));
  await say('approve all');
  const r = await say('yes');
  assert.match(r.said, /couldn’t approve: over the mandate budget/);
  assert.equal(r.did, undefined);
  assert.deepEqual(calls, []);
});

test('any other line cancels an open question, and picking needs no yes', async (t) => {
  const calls: string[] = [];
  const { say } = await boot(t, fake(calls));
  await say('approve all');
  assert.match((await say('pick option 2')).said, /Picked Nandini for milk/);
  assert.equal((await say('yes')).said, 'There’s nothing waiting for a yes.');
  assert.deepEqual(calls, ['pick ses_1 dec_1 P2']);
  assert.match((await say('review my week')).said, /₹90 across 1 store\. One choice is open, milk: option 1, Amul; option 2, Nandini/);
  assert.match((await say('sing me a song')).said, /^You can say: review my week/);
});

test('end to end over HTTP: switching off needs yes, and the page token is required', async (t) => {
  const { say, db, base } = await boot(t, fake([]));
  assert.equal((await say('switch Alfred off')).needs, 'yes');
  assert.notEqual(db.getControl('kill_all'), 'on');
  assert.equal((await say('yes')).did, 'switched Alfred off');
  assert.equal(db.getControl('kill_all'), 'on');
  assert.match((await say('what did you do this week')).said, /switched off right now/);
  assert.equal((await say('switch Alfred on')).did, 'switched Alfred on');
  assert.equal(db.getControl('kill_all'), 'off');
  const bare = await fetch(`${base}/api/voice`, { method: 'POST', headers: { origin: base }, body: JSON.stringify({ text: 'switch Alfred off' }) });
  assert.equal(bare.status, 403);
});
