import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Db } from '../src/core/db.ts';
import { Bus } from '../src/core/bus.ts';
import { startDashboard } from '../src/server/http.ts';
import { goals } from '../src/server/goals.ts';

test('goals reads the diet goals from the data folder', () => {
  const { diet } = goals(resolve('data'));
  assert.equal(diet?.diet, 'vegetarian');
  assert.deepEqual([diet?.kcalPerDay, diet?.proteinGPerDay, diet?.allergens], [1900, 95, ['peanut']]);
});

test('goals gives null instead of failing on a missing folder or a bad file', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'alfred-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.deepEqual(goals(undefined), { diet: null });
  assert.deepEqual(goals(dir), { diet: null });
  mkdirSync(join(dir, 'week'));
  writeFileSync(join(dir, 'week', 'diet.json'), '{"kcalPerDay": "lots"}');
  assert.deepEqual(goals(dir), { diet: null });
});

test('GET /api/goals is served read-only and a POST to it is refused', async (t) => {
  const db = new Db(':memory:');
  const server = await startDashboard({ db, bus: new Bus(db), port: 0, publicDir: resolve('public'), dataDir: resolve('data') });
  t.after(async () => { await server.close(); db.close(); });
  const base = `http://127.0.0.1:${server.port}`;
  const res = await fetch(`${base}/api/goals`);
  assert.equal(res.status, 200);
  assert.equal((await res.json() as { diet: { householdSize: number } }).diet.householdSize, 2);
  assert.notEqual((await fetch(`${base}/api/goals`, { method: 'POST', headers: { origin: base } })).status, 200);
});
