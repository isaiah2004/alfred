import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Db } from '../src/core/db.ts';
import { ToolError } from '../src/core/errors.ts';
import { storeCart } from '../src/domain/cart.ts';
import { Session } from '../src/domain/schemas.ts';
import type { SessionActions } from '../src/agent/checkout.ts';
import { Bus } from '../src/core/bus.ts';
import { startDashboard } from '../src/server/http.ts';
import { handleSession } from '../src/server/session.ts';
import { pageHeaders } from './helpers/dashboard.ts';

const session = Session.parse({
  id: 'ses_1', runId: 'run_1', weekStart: '2026-11-30', status: 'ready', needs: [], adjustments: [],
  carts: [storeCart('instamart', [{ storeId: 'instamart', productId: 'P1', name: 'Milk', qty: 3, unitPrice: 30 }])],
  decisions: [{ id: 'dec_1', kind: 'taste', topic: 'milk', options: [{ id: 'P1', label: 'Milk' }], reason: 'two brands', status: 'pending' }],
  comboHash: 'combo_1', results: [], minutesSaved: 42,
});
const submitted = Session.parse({
  ...session, status: 'partial',
  results: [
    { storeId: 'instamart', status: 'submitted', orderId: 'ord_1' },
    { storeId: 'dealsmart', status: 'needs_reapproval', detail: 'price changed' },
  ],
});

function fakeActions(calls: string[]): SessionActions {
  return {
    pick: async (...args) => { calls.push(`pick ${args.join(' ')}`); return session; },
    approveAll: (id) => { calls.push(`approveAll ${id}`); return session; },
    submit: async (id) => { calls.push(`submit ${id}`); return submitted; },
  };
}

async function serve(t: TestContext, actions?: SessionActions, saved = true) {
  const db = new Db(':memory:');
  if (saved) db.saveSession(session);
  const server = createServer(async (req, res) => {
    if (!(await handleSession(req, res, new URL(req.url!, 'http://localhost'), { db, actions }))) res.writeHead(418).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); db.close(); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return async (path: string, body?: string, headers?: Record<string, string>) => {
    const res = await fetch(base + path, path.endsWith('session') || path === '/other' ? {} : { method: 'POST', body, headers });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : undefined };
  };
}

const PICK = '/api/session/ses_1/pick';
const APPROVE = '/api/session/ses_1/approve';
const choice = JSON.stringify({ decisionId: 'dec_1', optionId: 'P1' });

test('GET returns the latest session and leaves other routes to the caller', async (t) => {
  const call = await serve(t);
  assert.deepEqual(await call('/api/session'), { status: 200, body: { session, midweek: [], week: session, recentMidweek: [] } });
  assert.equal((await call('/other')).status, 418);
});

test('GET returns a null session before the first run', async (t) => {
  const call = await serve(t, undefined, false);
  assert.deepEqual((await call('/api/session')).body, { session: null, midweek: [], week: null, recentMidweek: [] });
});

test('pick passes a valid choice to checkout', async (t) => {
  const calls: string[] = [];
  const call = await serve(t, fakeActions(calls));
  assert.deepEqual(await call(PICK, choice), { status: 200, body: { session } });
  assert.deepEqual(calls, ['pick ses_1 dec_1 P1']);
});

test('approve runs approveAll before submit and returns a result per store', async (t) => {
  const calls: string[] = [];
  const call = await serve(t, fakeActions(calls));
  const res = await call(APPROVE, JSON.stringify({ comboHash: 'combo_1' }));
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.session.results, submitted.results);
  assert.equal((await call(APPROVE)).status, 400, "approve without the shown combo hash is refused");
  assert.deepEqual(calls.slice(0, 2), ['approveAll ses_1', 'submit ses_1']);
});

test('approving carts that changed since they were shown is refused', async (t) => {
  const calls: string[] = [];
  const call = await serve(t, fakeActions(calls));
  assert.equal((await call(APPROVE, JSON.stringify({ comboHash: 'old' }))).status, 409);
  assert.deepEqual(calls, []);
});

test('a request from another site cannot approve', async (t) => {
  const calls: string[] = [];
  const call = await serve(t, fakeActions(calls));
  assert.equal((await call(APPROVE, undefined, { 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.deepEqual(calls, []);
});

test('changes answer 503 until checkout is wired', async (t) => {
  const call = await serve(t);
  for (const path of [PICK, APPROVE]) {
    assert.deepEqual(await call(path, choice), { status: 503, body: { error: 'checkout not wired yet' } });
  }
});

test('oversized and malformed bodies are rejected before checkout is called', async (t) => {
  const calls: string[] = [];
  const call = await serve(t, fakeActions(calls));
  assert.equal((await call(PICK, 'x'.repeat(16 * 1024 + 1))).status, 413);
  for (const body of ['not json', '{}', JSON.stringify({ decisionId: 'dec_1', optionId: 7 })]) {
    assert.equal((await call(PICK, body)).status, 400);
  }
  assert.equal((await call(APPROVE, '[]')).status, 400);
  assert.deepEqual(calls, []);
});

test('unknown sessions, decisions and options are not found', async (t) => {
  const calls: string[] = [];
  const call = await serve(t, fakeActions(calls));
  assert.equal((await call('/api/session/nope/pick', choice)).status, 404);
  assert.equal((await call('/api/session/nope/approve', JSON.stringify({ comboHash: 'combo_1' }))).status, 404);
  assert.equal((await call(PICK, JSON.stringify({ decisionId: 'nope', optionId: 'P1' }))).status, 404);
  assert.equal((await call(PICK, JSON.stringify({ decisionId: 'dec_1', optionId: 'nope' }))).status, 404);
  assert.deepEqual(calls, []);
});

test('checkout errors keep their message but unexpected errors reveal nothing', async (t) => {
  const call = await serve(t, {
    ...fakeActions([]),
    approveAll: () => { throw new ToolError('POLICY_DENIED', 'over the weekly cap'); },
    pick: () => { throw new Error('secret path /home/x'); },
  });
  assert.equal((await call(APPROVE)).status, 400);
  assert.deepEqual(await call(APPROVE, JSON.stringify({ comboHash: 'combo_1' })), { status: 409, body: { error: 'over the weekly cap' } });
  assert.deepEqual(await call(PICK, choice), { status: 500, body: { error: 'internal error' } });
});

test('GET lists pending mid-week sessions and leaves out finished and weekly ones', async (t) => {
  const db = new Db(':memory:');
  const mid = (id: string, status: Session['status']): Session => ({ ...session, id, status });
  for (const s of [session, mid('mid_2026-12-01_a', 'ready'), mid('mid_2026-12-02_b', 'partial'),
    mid('mid_2026-12-02_c', 'submitted'), mid('mid_2026-12-02_d', 'killed'), mid('midterm', 'ready')]) db.saveSession(s);
  const server = await startDashboard({ db, bus: new Bus(db), port: 0, publicDir: 'public' });
  t.after(async () => { await server.close(); db.close(); });
  const body = await (await fetch(`http://127.0.0.1:${server.port}/api/session`)).json() as Record<'midweek' | 'recentMidweek', Session[]> & { week: Session };
  assert.deepEqual(body.midweek.map((s) => s.id).sort(), ['mid_2026-12-01_a', 'mid_2026-12-02_b']);
  // The redesigned pages keep the Sunday session in view and list recent top-ups in any state.
  assert.equal(body.week.id, 'midterm');
  assert.deepEqual(body.recentMidweek.map((s) => s.id).sort(), ['mid_2026-12-01_a', 'mid_2026-12-02_b', 'mid_2026-12-02_c', 'mid_2026-12-02_d']);
});

test('pick and approve work on an older mid-week session with an encoded id', async (t) => {
  const calls: string[] = [];
  const db = new Db(':memory:');
  const id = 'mid_2026-12-01_deal:7';
  db.saveSession({ ...session, id });
  db.saveSession(session);
  const server = await startDashboard({ db, bus: new Bus(db), port: 0, publicDir: 'public', actions: fakeActions(calls) });
  t.after(async () => { await server.close(); db.close(); });
  const headers = await pageHeaders(`http://127.0.0.1:${server.port}`);
  const post = async (path: string, body: string) => (await fetch(`http://127.0.0.1:${server.port}/api/session/${path}`, { method: 'POST', headers, body })).status;
  assert.equal(await post(`${encodeURIComponent(id)}/pick`, choice), 200);
  assert.equal(await post(`${encodeURIComponent(id)}/approve`, JSON.stringify({ comboHash: 'combo_1' })), 200);
  assert.deepEqual(calls, [`pick ${id} dec_1 P1`, `approveAll ${id}`, `submit ${id}`]);
  assert.equal(await post('%E0%A4%A/approve', JSON.stringify({ comboHash: 'combo_1' })), 404);
});

test('the dashboard serves the session routes and passes its checkout actions through', async (t) => {
  const db = new Db(':memory:');
  db.saveSession(session);
  const calls: string[] = [];
  const server = await startDashboard({ db, bus: new Bus(db), port: 0, publicDir: 'public', actions: fakeActions(calls) });
  t.after(async () => { await server.close(); db.close(); });
  const base = `http://127.0.0.1:${server.port}/api/session`;
  assert.deepEqual(await (await fetch(base)).json(), { session, midweek: [], week: session, recentMidweek: [] });
  const headers = await pageHeaders(`http://127.0.0.1:${server.port}`);
  assert.equal((await fetch(`${base}/ses_1/approve`, { method: 'POST', headers, body: JSON.stringify({ comboHash: 'combo_1' }) })).status, 200);
  assert.deepEqual(calls, ['approveAll ses_1', 'submit ses_1']);
});

test('the dashboard serves the session page assets and links them from the shell', async (t) => {
  const db = new Db(':memory:');
  const server = await startDashboard({ db, bus: new Bus(db), port: 0, publicDir: 'public' });
  t.after(async () => { await server.close(); db.close(); });
  const get = (path: string) => fetch(`http://127.0.0.1:${server.port}${path}`);
  const page = await (await get('/classic')).text();
  for (const [path, type] of [['/session.js', /javascript/], ['/session.css', /css/]] as const) {
    assert.ok(page.includes(`"${path}"`));
    assert.match((await get(path)).headers.get('content-type')!, type);
  }
});
