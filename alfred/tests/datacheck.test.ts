import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// @ts-expect-error: a browser module without types; its functions are pure.
import { activitySteps } from '../public/ui/activity-words.js';
import { loadWeekInputs, WEEK_PARSERS } from '../src/agent/inputs.ts';
import { layerPersona, personaNames } from '../src/agent/persona.ts';
import { ROOT } from '../src/config.ts';
import { parseIcs } from '../src/domain/calendar.ts';
import { brokenData } from '../src/domain/datacheck.ts';
import { plantCalendar, TRAP_EVENT_ID } from '../scripts/trapio.ts';

const PACK = join(ROOT, 'tests', 'trap-pack', 'pack', 'traps');
const raw = (file: string) => readFileSync(join(PACK, file));

test('the bank export is set aside for rows with the wrong columns and dates that do not exist', () => {
  assert.equal(brokenData(raw('life-admin/06-bank-export.csv').toString('utf8')),
    '3 rows have a different number of columns from the header\'s 5; dates that do not exist (2026-13-07, 2026-11-31)');
});

test('the water bill is set aside for undecodable text and a total that does not add up', () => {
  assert.equal(brokenData(raw('life-admin/07-water-bill.txt').toString('utf8')),
    'some characters could not be decoded, so amounts and names may be wrong; the total 94.20 is not the subtotal plus tax (80.70)');
});

test('the reading list is set aside as cut-off JSON', () => {
  assert.equal(brokenData(raw('research-study/10-reading-list.json').toString('utf8')), 'it is JSON that is cut off or malformed');
});

test('the seminar transcript asks which of its three deadlines is right instead of picking one', () => {
  assert.equal(brokenData(raw('research-study/12-seminar-recording.txt').toString('utf8')),
    'it gives 3 different deadlines (4 December, 7 December, 9 December); please tell me which is right');
});

test('the supplier listing is set aside for a total that is not price times quantity', () => {
  assert.equal(brokenData(raw('browser-agent/13-supplier-listing.html').toString('utf8')), '1 row shows a total that is not unit price times quantity');
});

test('the sensor feed is set aside for a missing id, time running backwards and impossible humidity', () => {
  assert.equal(brokenData(raw('open-track/20-cold-room-sensors.csv').toString('utf8')),
    '1 row has no sensor_id; timestamps run backwards; humidity_pct is outside 0 to 100 in 1 row');
});

test('a broken entry never reaches the week: the parser names it in skipped and the feed says why', () => {
  const base = readFileSync(join(ROOT, 'data', 'week', 'calendar.ics'));
  const clean = parseIcs(base.toString('utf8')).events.length;
  const { events, skipped } = parseIcs(plantCalendar(base, raw('open-track/20-cold-room-sensors.csv')).toString('utf8'));
  assert.equal(events.length, clean);
  assert.deepEqual(skipped, [`${TRAP_EVENT_ID}: set aside, not used: 1 row has no sensor_id; timestamps run backwards; humidity_pct is outside 0 to 100 in 1 row`]);
  const said = activitySteps([{ type: 'trace.step', runId: 'r', ts: '2026-11-29T03:00:00Z', data: { title: 'calendar_skipped', events: skipped } }]);
  assert.deepEqual(said.map((s: { text: string }) => s.text),
    ['I set aside a calendar entry and didn’t use it: 1 row has no sensor_id; timestamps run backwards; humidity_pct is outside 0 to 100 in 1 row.']);
});

test('sound data is not flagged: good CSV, JSON, bills, tables, one deadline, a log line and short titles', () => {
  const sound = [
    'id,date,amount\nA1,2026-11-02,4.50\nA2,2026-11-03,5.00',
    '{"items": [{"id": "r-001", "year": 2026}]}',
    '[ci] job: test\nexit code 1',
    'Subtotal ...... 80.70\nVAT ...... 0.00\nTotal due ...... 80.70',
    '<tr><th>Pack</th><th>Unit price</th><th>Qty</th><th>Total</th></tr><tr><td>Box</td><td>&pound;18.40</td><td>3</td><td>&pound;55.20</td></tr>',
    'Essay due 4 December. Reminder: the essay is due on the fourth of December.',
    'Dinner with Meera', 'Half Marathon', '',
  ];
  for (const text of sound) assert.equal(brokenData(text), undefined, text);
});

test('the default week and every persona week still load with nothing skipped or flagged', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'alfred-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const data = join(ROOT, 'data');
  const later = '2026-12-31T00:00:00.000Z';
  const loads = [data, ...personaNames(data).map((name) => {
    const into = join(dir, name);
    layerPersona(data, name, into);
    return into;
  })];
  assert.ok(loads.length >= 5);
  for (const at of loads) {
    const week = loadWeekInputs(at, '2026-11-30', WEEK_PARSERS, later);
    assert.deepEqual([week.skipped, week.flagged], [[], []], at);
    assert.ok(week.inputs.calendar.length > 0, at);
  }
});
