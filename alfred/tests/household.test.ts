import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Db } from '../src/core/db.ts';
import { Bus } from '../src/core/bus.ts';
import { startDashboard } from '../src/server/http.ts';
import { household } from '../src/server/household.ts';

const SUNDAY = Date.parse('2026-11-29T03:30:00.000Z');
const ics = (...events: string[]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...events, 'END:VCALENDAR', ''].join('\r\n');
const event = (uid: string, start: string, summary: string) =>
  ['BEGIN:VEVENT', `UID:${uid}`, 'DTSTAMP:20261128T090000Z', `DTSTART;VALUE=DATE:${start}`, `SUMMARY:${summary}`, 'END:VEVENT'].join('\r\n');

test('household lists the pantry soonest to run out first, with names and the day each runs out', () => {
  const r = household(resolve('data'), SUNDAY);
  assert.deepEqual(r.pantry[0], { id: 'rolled_oats', name: r.pantry[0]!.name, qty: 80, unit: 'g', daysLeft: 1.3, runsOut: '2026-11-30' });
  assert.match(r.pantry[0]!.name, /oats/i);
  const butter = r.pantry.find((p) => p.id === 'peanut_butter');
  assert.deepEqual([butter?.daysLeft, butter?.runsOut, r.pantry.at(-1)?.id], [null, null, 'peanut_butter']);
  assert.deepEqual(r.fitness.map((d) => d.date), ['2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29']);
});

test('household lets synced fitness days win, keeps only named races and workouts for 30 days, and never shows an id as a name', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'alfred-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'week'));
  writeFileSync(join(dir, 'week', 'fitness.json'), JSON.stringify([{ date: '2026-11-28', steps: 1, sleepMinutes: 400, exerciseMinutes: 10, activeKcal: 100 }]));
  writeFileSync(join(dir, 'week', 'pantry.json'), JSON.stringify([{ ingredientId: 'mystery_item', qty: 0, unit: 'g', dailyUse: 5 }]));
  writeFileSync(join(dir, 'week', 'calendar.ics'), ics(event('a', '20261206', 'City 10K race'), event('b', '20261130', 'Dentist'), event('c', '20261128', 'Morning run'), event('d', '20270301', 'Marathon'),
    ...['Half-term', 'Run errands', 'Airport ride', 'Gym membership'].map((title, i) => event(`n${i}`, '20261201', title)), event('e', '20261202', 'Half marathon')));
  const synced = JSON.stringify([{ date: '2026-11-28', steps: 2, sleepMinutes: 400, exerciseMinutes: 60, activeKcal: 500 }, { date: '2026-12-01', steps: 3, sleepMinutes: 1, exerciseMinutes: 1, activeKcal: 1 }]);
  const r = household(dir, SUNDAY, synced);
  assert.deepEqual(r.fitness.map((d) => [d.date, d.exerciseMinutes]), [['2026-11-28', 60]]);
  assert.deepEqual(r.workouts.map((w) => [w.title, w.daysLeft]), [['Half marathon', 3], ['City 10K race', 7]]);
  assert.deepEqual(r.pantry.map((p) => [p.name, p.runsOut]), [['An item at home', '2026-11-29']]);
  assert.equal(household(dir, SUNDAY, 'not json').fitness[0]?.exerciseMinutes, 10);
  assert.deepEqual(household(undefined, SUNDAY), { pantry: [], fitness: [], workouts: [] });
});

test('GET /api/household is served read-only and a POST to it is refused', async (t) => {
  const db = new Db(':memory:');
  const server = await startDashboard({ db, bus: new Bus(db), port: 0, publicDir: resolve('public'), dataDir: resolve('data') });
  t.after(async () => { await server.close(); db.close(); });
  const base = `http://127.0.0.1:${server.port}`;
  const res = await fetch(`${base}/api/household`);
  assert.equal(res.status, 200);
  const body = await res.json() as { pantry: unknown[]; fitness: unknown[]; workouts: unknown[] };
  assert.ok(body.pantry.length === 16 && Array.isArray(body.fitness) && Array.isArray(body.workouts));
  assert.equal((await fetch(`${base}/api/household`, { method: 'POST', headers: { origin: base } })).status, 403);
});
