import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Db } from '../src/core/db.ts';
import { Bus } from '../src/core/bus.ts';
import { startDashboard } from '../src/server/http.ts';
import { upcoming } from '../src/server/upcoming.ts';
import { JOB_DEFS } from '../src/agent/registry.ts';
import { priceCheckEvery } from '../src/commands/start.ts';

const SUNDAY = Date.parse('2026-11-29T03:30:00.000Z');
const ics = (...events: string[]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...events, 'END:VCALENDAR', ''].join('\r\n');
const event = (uid: string, start: string, category: string, summary: string, extra = '') =>
  ['BEGIN:VEVENT', `UID:${uid}`, 'DTSTAMP:20261128T090000Z', `DTSTART;VALUE=DATE:${start}`, `CATEGORIES:${category}`, ...(extra ? [extra] : []), `SUMMARY:${summary}`, 'END:VEVENT'].join('\r\n');

test('upcoming lists trips, guests and occasions from today for 30 days, with the person and budget', () => {
  const r = upcoming(resolve('data'), SUNDAY);
  assert.deepEqual(r.events.map((e) => [e.title, e.daysLeft]), [['Dinner with friends', 2], ['Goa trip', 4], ["Meera's birthday", 10], ['Our anniversary', 13]]);
  assert.deepEqual([r.events[2]!.person, r.events[2]!.budget], ['Meera', 3000]);
  assert.ok(r.wishlist.some((w) => w.id === 'foam_roller' && w.targetPrice === 1399));
});

test('upcoming reads overlays dated up to today only and skips a bad file instead of failing', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'alfred-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'week')); mkdirSync(join(dir, 'feed'));
  writeFileSync(join(dir, 'week', 'calendar.ics'), ics(event('a', '20261205', 'BIRTHDAY', 'Party', 'X-ALFRED-PERSON:p_x')));
  writeFileSync(join(dir, 'feed', 'calendar-2026-11-28.ics'), ics(event('b', '20261202', 'GUESTS', 'Lunch', 'X-ALFRED-GUESTS:2')));
  writeFileSync(join(dir, 'feed', 'calendar-2026-12-01.ics'), ics(event('c', '20261203', 'GUESTS', 'Not yet')));
  writeFileSync(join(dir, 'week', 'people.json'), 'not json');
  const r = upcoming(dir, SUNDAY);
  assert.deepEqual(r.events.map((e) => [e.title, e.person]), [['Lunch', undefined], ['Party', undefined]]);
  assert.deepEqual(r.wishlist, []);
  assert.deepEqual(upcoming(undefined, SUNDAY), { events: [], wishlist: [] });
});

test('races are their own kind, by category or title, and show in upcoming with the day carb loading starts', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'alfred-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'week'));
  writeFileSync(join(dir, 'week', 'calendar.ics'), ics(event('h', '20261206', '', 'City half marathon'), event('k', '20261202', '', 'Parkrun 5K'),
    event('t', '20261210', 'RACE', 'Sprint tri'), event('w', '20261201', '', 'Weekly work planning'), event('n', '20261203', '', 'Track intervals'),
    // Words that only contain a race word are not races.
    event('b', '20261204', '', 'Bracelet pickup'), event('g', '20261205', '', "Grace's party"), event('u', '20261208', '', 'Ultra-processed food talk')));
  const r = upcoming(dir, SUNDAY);
  assert.deepEqual(r.events.map((e) => [e.title, e.kind, e.daysLeft, e.carbLoadFrom]), [
    ['Parkrun 5K', 'race', 3, undefined], ['City half marathon', 'race', 7, '2026-12-04'], ['Sprint tri', 'race', 11, undefined]]);
  // The runner persona's race now reaches Coming up.
  assert.deepEqual(upcoming(resolve('data/personas/runner'), SUNDAY).events.map((e) => [e.title, e.kind, e.carbLoadFrom]), [['City half marathon', 'race', '2026-12-04']]);
});

test('GET /api/upcoming is served read-only and a POST to it is refused', async (t) => {
  const db = new Db(':memory:');
  const server = await startDashboard({ db, bus: new Bus(db), port: 0, publicDir: resolve('public'), dataDir: resolve('data') });
  t.after(async () => { await server.close(); db.close(); });
  const base = `http://127.0.0.1:${server.port}`;
  const res = await fetch(`${base}/api/upcoming`);
  assert.equal(res.status, 200);
  const body = await res.json() as { events: unknown[]; wishlist: unknown[] };
  assert.ok(Array.isArray(body.events) && body.wishlist.length === 3);
  assert.notEqual((await fetch(`${base}/api/upcoming`, { method: 'POST', headers: { origin: base } })).status, 200);
});

test('GET /api/upcoming says how often prices are checked, from the scheduler config, or null without one', async (t) => {
  assert.equal(priceCheckEvery(), (JOB_DEFS.find((d) => d.name === 'sync')!.cadence as { every: number }).every);
  const db = new Db(':memory:');
  const servers = [await startDashboard({ db, bus: new Bus(db), port: 0, publicDir: resolve('public'), checkEveryMinutes: 30 }),
    await startDashboard({ db, bus: new Bus(db), port: 0, publicDir: resolve('public') })];
  t.after(async () => { for (const s of servers) await s.close(); db.close(); });
  const read = async (s: { port: number }) => (await (await fetch(`http://127.0.0.1:${s.port}/api/upcoming`)).json() as { checkEveryMinutes: unknown }).checkEveryMinutes;
  assert.deepEqual([await read(servers[0]!), await read(servers[1]!)], [30, null]);
});
