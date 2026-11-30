import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { doctor } from '../src/commands/doctor.ts';
import { demo, runDemo } from '../src/commands/demo.ts';
import { start } from '../src/commands/start.ts';
import { forwardedHost } from '../src/config.ts';
import { Bus } from '../src/core/bus.ts';
import { Db } from '../src/core/db.ts';
import { startDashboard } from '../src/server/http.ts';
import { pageHeaders } from './helpers/dashboard.ts';

const VARS = ['KEENABLE_API_KEY', 'TREG_TOKEN', 'CODESPACE_NAME', 'GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN', 'ALFRED_VAR_DIR', 'ALFRED_TRACES_DIR'];

/** Runs `fn` with exactly these of VARS set, then restores the environment. */
async function withEnv<T>(env: Record<string, string>, fn: () => Promise<T> | T): Promise<T> {
  const saved = Object.fromEntries(VARS.map((k) => [k, process.env[k]]));
  for (const k of VARS) delete process.env[k];
  Object.assign(process.env, env);
  try { return await fn(); } finally {
    for (const k of VARS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
}

const freePort = () => new Promise<number>((done) => {
  const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address() as { port: number }; s.close(() => done(port)); });
});

test('the demo binds the port given with --port', async (t) => {
  const varDir = mkdtempSync(join(tmpdir(), 'alfred-test-'));
  t.after(() => rmSync(varDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const port = await freePort();
  const ctrl = new AbortController();
  let probe: Promise<number> | undefined;
  // Probe the dashboard as soon as the demo announces it, then end the week.
  const print = (line: string) => {
    if (probe || !line.includes('Dashboard:')) return;
    probe = fetch(`http://127.0.0.1:${port}/api/status`).then((r) => r.status).finally(() => ctrl.abort());
  };
  await runDemo({ port, varDir, print, signal: ctrl.signal });
  assert.equal(await probe, 200);
});

test('demo and start refuse a port that is not a whole number from 0 to 65535', async () => {
  for (const bad of ['65536', '-1', '43a', '1.5', '']) {
    assert.equal(await demo([`--port=${bad}`]), 2, bad);
    assert.equal(await start([`--port=${bad}`]), 2, bad);
  }
});

test('the forwarded host is the codespace name, port and domain, and only inside a codespace', async () => {
  await withEnv({ CODESPACE_NAME: 'judge-box', GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN: 'app.github.dev' }, () => {
    assert.equal(forwardedHost(4317), 'judge-box-4317.app.github.dev');
  });
  await withEnv({ CODESPACE_NAME: 'judge-box' }, () => assert.equal(forwardedHost(4317), undefined));
});

test('the guard accepts the codespace forwarded host and its https origin, and still refuses others', async (t) => {
  const db = new Db(':memory:'), bus = new Bus(db);
  const fwd = (p: number) => `judge-box-${p}.app.github.dev`;
  const server = await startDashboard({ db, bus, port: 0, publicDir: resolve('public'), forwardedHost: fwd });
  t.after(async () => { await server.close(); db.close(); });
  const base = `http://127.0.0.1:${server.port}`;
  const token = (await pageHeaders(base))['x-alfred-token'];
  const send = (method: string, headers: Record<string, string>) => new Promise<number>((done, fail) => {
    request(`${base}${method === 'GET' ? '/api/status' : '/api/kill/clear'}`, { method, headers, agent: false }, (res) => { done(res.statusCode!); res.destroy(); }).on('error', fail).end();
  });
  const host = fwd(server.port), origin = `https://${host}`;
  assert.equal(await send('GET', { host }), 200);
  for (const h of [host, `localhost:${server.port}`]) {
    db.setControl('kill_all', 'on');
    assert.equal(await send('POST', { host: h, origin, 'x-alfred-token': token }), 200, h);
    assert.equal(db.getControl('kill_all'), 'off');
  }
  db.setControl('kill_all', 'on');
  assert.equal(await send('GET', { host: fwd(server.port + 1) }), 421);
  assert.equal(await send('GET', { host: `evil-${server.port}.app.github.dev` }), 421);
  assert.equal(await send('POST', { host, origin: `https://evil-${server.port}.app.github.dev`, 'x-alfred-token': token }), 403);
  assert.equal(await send('POST', { host, origin, 'x-alfred-token': 'stale' }), 403);
  assert.equal(db.getControl('kill_all'), 'on');
});

test('doctor says whether each optional key is set, and never prints its value', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'alfred-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const secret = 'value-that-must-stay-hidden';
  const lines: string[] = [];
  const log = console.log;
  console.log = (...a: unknown[]) => { lines.push(a.join(' ')); };
  try {
    await withEnv({ KEENABLE_API_KEY: secret, ALFRED_VAR_DIR: dir, ALFRED_TRACES_DIR: dir }, () => doctor([]));
  } finally { console.log = log; }
  const out = lines.join('\n');
  assert.ok(!out.includes(secret), 'the value never appears');
  assert.match(out, /KEENABLE_API_KEY\s+set: Keenable: keyed reads.*\(not needed for the demo\)/);
  assert.match(out, /TREG_TOKEN\s+not set: Treg.*\(not needed for the demo\)/);
  assert.doesNotMatch(out, /\[(warn|FAIL)\] (KEENABLE_API_KEY|TREG_TOKEN)/);
});
