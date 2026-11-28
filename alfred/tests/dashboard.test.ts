import { test, type TestContext } from 'node:test';
import { request } from 'node:http';
import { pageHeaders } from './helpers/dashboard.ts';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { Db } from '../src/core/db.ts';
import { Bus } from '../src/core/bus.ts';
import { startDashboard } from '../src/server/http.ts';

test('dashboard serves routes and streams events', async (t) => {
 const db=new Db(':memory:'),bus=new Bus(db),server=await startDashboard({db,bus,port:0,publicDir:resolve('public')});
 t.after(async()=>{await server.close();db.close()});
 const base=`http://127.0.0.1:${server.port}`;
 const status=await(await fetch(`${base}/api/status`)).json() as {runs: unknown[];killAll:boolean};assert.deepEqual(status.runs,[]);assert.equal(status.killAll,false);
 assert.equal((await fetch(base)).status,200);assert.equal((await fetch(`${base}/../package.json`)).status,404);assert.equal((await fetch(`${base}/bad`)).status,404);
 const response=await fetch(`${base}/api/kill`,{method:'POST',headers:{origin:base}});assert.equal(response.status,202);assert.equal(db.getControl('kill_all'),'on');assert.equal(bus.recent().at(-1)?.type,'kill_requested');
 const abort=new AbortController();t.after(()=>abort.abort());
 const reader=(await fetch(`${base}/api/stream`,{signal:abort.signal})).body!.getReader();
 bus.publish('example',{message:'live'});
 let text='';while(!/example/.test(text)){const {value,done}=await reader.read();if(done)break;text+=new TextDecoder().decode(value);}
 assert.match(text,/example/);
 assert.equal((await fetch(`${base}/api/kill`,{method:'POST',headers:{origin:base},body:'x'.repeat(65537)})).status,413);
});

async function guarded(t: TestContext) {
  const db = new Db(':memory:'), bus = new Bus(db);
  const server = await startDashboard({ db, bus, port: 0, publicDir: resolve('public') });
  t.after(async () => { await server.close(); db.close(); });
  db.setControl('kill_all', 'on');
  const base = `http://127.0.0.1:${server.port}`;
  // node:http, because fetch does not let a caller choose the Host header.
  const send = (method: string, path: string, headers: Record<string, string> = {}) => new Promise<number>((done, fail) => {
    request(base + path, { method, headers, agent: false }, (res) => { done(res.statusCode!); res.destroy(); }).on('error', fail).end();
  });
  const refusals = () => bus.recent().filter((e) => e.type === 'request_refused').map((e) => e.data);
  return { db, base, port: server.port, send, refusals };
}

test('a cross-site POST cannot clear the kill switch, even with the token', async (t) => {
  const { db, base, send, refusals } = await guarded(t);
  const token = (await pageHeaders(base))['x-alfred-token'];
  const foreign: Record<string, string>[] = [
    { origin: 'http://evil.example' }, { origin: 'null' }, { origin: 'http://127.0.0.1:1' },
    { 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' }, {},
    { origin: 'http://evil.example', 'sec-fetch-site': 'same-origin' },
  ];
  for (const headers of foreign) {
    assert.equal(await send('POST', '/api/kill/clear', { ...headers, 'x-alfred-token': token }), 403, JSON.stringify(headers));
  }
  assert.equal(db.getControl('kill_all'), 'on');
  assert.deepEqual(refusals()[0], { rule: 'cross_origin', method: 'POST', path: '/api/kill/clear' });
  assert.equal(refusals().length, foreign.length);
});

test('a request naming another host is refused, reads and the page included', async (t) => {
  const { db, base, port, send, refusals } = await guarded(t);
  const headers = await pageHeaders(base);
  for (const host of [`evil.example:${port}`, 'evil.example', '127.0.0.1', `localhost:${port + 1}`]) {
    for (const path of ['/', '/api/status', '/api/session', '/api/stream']) assert.equal(await send('GET', path, { host }), 421, host + path);
    assert.equal(await send('POST', '/api/kill/clear', { ...headers, host, origin: `http://${host}` }), 421);
  }
  assert.equal(db.getControl('kill_all'), 'on');
  assert.equal(refusals()[0]?.rule, 'wrong_host');
});

test('changes other than kill need the token of this dashboard start', async (t) => {
  const { db, base, send, refusals } = await guarded(t);
  const stale = (await pageHeaders((await guarded(t)).base))['x-alfred-token'];
  for (const path of ['/api/kill/clear', '/api/session/ses_1/pick', '/api/session/ses_1/approve', '/api/session/ses_1/submit']) {
    assert.equal(await send('POST', path, { origin: base }), 403, path);
    assert.equal(await send('POST', path, { origin: base, 'x-alfred-token': stale }), 403, path);
  }
  assert.equal(db.getControl('kill_all'), 'on');
  assert.ok(refusals().every((r) => r.rule === 'bad_token'));
});

test('a same-origin POST with the token works from either dashboard address', async (t) => {
  const { db, base, port, send } = await guarded(t);
  const token = (await pageHeaders(base))['x-alfred-token'];
  const local = `localhost:${port}`;
  assert.equal(await send('POST', '/api/kill/clear', { host: local, origin: `http://${local}`, 'x-alfred-token': token }), 200);
  assert.equal(db.getControl('kill_all'), 'off');
  db.setControl('kill_all', 'on');
  assert.equal(await send('POST', '/api/kill/clear', { 'sec-fetch-site': 'same-origin', 'x-alfred-token': token }), 200);
  assert.equal(db.getControl('kill_all'), 'off');
});

test('kill needs the same origin but no token', async (t) => {
  const { db, base, send } = await guarded(t);
  db.setControl('kill_all', 'off');
  assert.equal(await send('POST', '/api/kill', { origin: 'http://evil.example' }), 403);
  assert.equal(db.getControl('kill_all'), 'off');
  assert.equal(await send('POST', '/api/kill', { origin: base }), 202);
  assert.equal(db.getControl('kill_all'), 'on');
});

test('the page cannot be cached with its token or framed by another page', async (t) => {
  const { base } = await guarded(t);
  const page = await fetch(base);
  assert.equal(page.headers.get('cache-control'), 'no-store');
  assert.equal(page.headers.get('content-security-policy'), "frame-ancestors 'none'");
});

test('the status API reports the per-run cost budget, or null when none is given', async (t) => {
  const db = new Db(':memory:'), bus = new Bus(db);
  const withBudget = await startDashboard({ db, bus, port: 0, publicDir: resolve('public'), costBudgetUsd: 0.5 });
  const without = await startDashboard({ db, bus, port: 0, publicDir: resolve('public') });
  t.after(async () => { await withBudget.close(); await without.close(); db.close(); });
  const budget = async (port: number) => ((await (await fetch(`http://127.0.0.1:${port}/api/status`)).json()) as { costBudgetUsd: number | null }).costBudgetUsd;
  assert.equal(await budget(withBudget.port), 0.5);
  assert.equal(await budget(without.port), null);
});

test('status reports the spending caps and the last seven days of spend, read-only', async (t) => {
  const db = new Db(':memory:'), bus = new Bus(db);
  const capped = await startDashboard({ db, bus, port: 0, publicDir: resolve('public'), caps: { capPerOrder: 4000, capPerWeek: 9000 } });
  const bare = await startDashboard({ db, bus, port: 0, publicDir: resolve('public') });
  t.after(async () => { await capped.close(); await bare.close(); db.close(); });
  db.addSpend('run_1', 'ord_1', 2593);
  db.run('INSERT INTO spend(run_id,order_id,amount,ts) VALUES(?,?,?,?)', 'run_0', 'ord_0', 500, new Date(Date.now() - 8 * 86_400_000).toISOString());
  const status = async (port: number) => (await (await fetch(`http://127.0.0.1:${port}/api/status`)).json()) as Record<string, unknown> & { clock: { simulated: boolean; now: string } };
  const s = await status(capped.port);
  assert.deepEqual([s.capPerOrder, s.capPerWeek, s.weekSpend, s.clock.simulated], [4000, 9000, 2593, false]);
  assert.ok(Math.abs(Date.parse(s.clock.now) - Date.now()) < 5000);
  const none = await status(bare.port);
  assert.deepEqual([none.capPerOrder, none.capPerWeek], [null, null]);
  const base = `http://127.0.0.1:${capped.port}`;
  const write = await fetch(`${base}/api/status`, { method: 'POST', headers: { ...await pageHeaders(base), origin: base }, body: JSON.stringify({ capPerWeek: 99999 }) });
  assert.equal(write.status, 404);
  assert.equal((await status(capped.port)).capPerWeek, 9000);
});

test('under a simulated clock every time the dashboard sends is simulated, and stored stamps stay', async (t) => {
  const db = new Db(':memory:'), bus = new Bus(db), shown = '2026-12-01T02:30:00.000Z';
  const clock = { now: () => Date.parse(shown), sleep: async () => {}, at: () => Date.parse(shown) };
  const server = await startDashboard({ db, bus, port: 0, publicDir: resolve('public'), clock });
  const abort = new AbortController();
  t.after(async () => { abort.abort(); await server.close(); db.close(); });
  const base = `http://127.0.0.1:${server.port}`;
  const get = async <T>(path: string) => (await (await fetch(base + path)).json()) as T;
  db.createRun({ id: 'run_1', kind: 'followup', trigger: 'checkout' });
  db.setRunState('run_1', 'completed');
  const wall = new Date().toISOString();
  // A follow-up gets no simulated start from the scheduler, so it reports a wall-clock one.
  bus.publish('run_finished', { job: 'followup', tier: 'event', startedAt: wall, ms: 5, usedModel: false, outcome: 'done', signalsIn: 0, signalsOut: 0 }, 'run_1');
  const status = await get<{ clock: unknown; runs: { started_at: string; ended_at: string }[] }>('/api/status');
  assert.deepEqual(status.clock, { simulated: true, now: shown });
  assert.deepEqual([status.runs[0]!.started_at, status.runs[0]!.ended_at], [shown, shown]);
  assert.equal((await get<{ ts: string }[]>('/api/events'))[0]!.ts, shown);
  assert.equal((await get<{ runs: { startedAt: string }[] }>('/api/timeline')).runs[0]!.startedAt, shown);
  const reader = (await fetch(`${base}/api/stream`, { signal: abort.signal })).body!.getReader();
  bus.publish('example');
  let text = '';
  while (!/example/.test(text)) { const { value, done } = await reader.read(); if (done) break; text += new TextDecoder().decode(value); }
  assert.ok(text.includes(`"ts":"${shown}"`));
  assert.ok(bus.recent().every((e) => e.ts >= wall) && db.getRun('run_1')!.started_at !== shown);
});
