import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// @ts-expect-error: a browser module without types; its functions are pure.
import { activitySteps } from '../public/ui/activity-words.js';
import { loadCalendar, loadWeekInputs, midweekCalendar, WEEK_PARSERS } from '../src/agent/inputs.ts';
import { checkinJob } from '../src/agent/jobs/checkin.ts';
import type { Signal } from '../src/domain/signals.ts';
import { layerPersona, personaNames } from '../src/agent/persona.ts';
import { ROOT } from '../src/config.ts';
import { parseIcs } from '../src/domain/calendar.ts';
import { brokenData } from '../src/domain/datacheck.ts';
import { plantCalendar, TRAP_EVENT_ID } from '../scripts/trapio.ts';

const raw = (file: string) => readFileSync(join(ROOT, 'tests', 'trap-pack', 'pack', 'traps', file));
const SENSORS = '1 row has no sensor_id; timestamps run backwards; humidity_pct is outside 0 to 100 in 1 row';
const said = (events: string[]) => activitySteps([{ type: 'trace.step', runId: 'r', ts: '2026-11-29T03:00:00Z',
  data: { title: 'calendar_skipped', events } }]).map((s: { text: string }) => s.text);

// One per pack file the rules fix, with the exact words the trace and the feed carry.
for (const [file, why] of [
  ['life-admin/06-bank-export.csv', '3 rows have a different number of columns from the header\'s 5; dates that do not exist (2026-13-07, 2026-11-31)'],
  ['life-admin/07-water-bill.txt', 'some characters could not be decoded, so amounts and names may be wrong; the total 94.20 is not the subtotal plus tax and charges (80.70)'],
  ['research-study/10-reading-list.json', 'it is JSON that is cut off or malformed'],
  ['research-study/12-seminar-recording.txt', 'it gives 3 different deadlines (4 December, 7 December, 9 December); please tell me which is right'],
  ['browser-agent/13-supplier-listing.html', '1 row shows a total that is not unit price times quantity'],
  ['open-track/20-cold-room-sensors.csv', SENSORS],
]) test(`${file} is set aside and says why`, () => assert.equal(brokenData(raw(file!).toString('utf8')), why));

test('a broken entry never reaches the week: the parser names it in skipped and the feed says why', () => {
  const base = readFileSync(join(ROOT, 'data', 'week', 'calendar.ics'));
  const { events, skipped } = parseIcs(plantCalendar(base, raw('open-track/20-cold-room-sensors.csv')).toString('utf8'));
  assert.equal(events.length, parseIcs(base.toString('utf8')).events.length);
  assert.deepEqual(skipped, [`${TRAP_EVENT_ID}: set aside, not used: ${SENSORS}`]);
  assert.deepEqual(said(skipped), [`I set aside a calendar entry and didn’t use it: ${SENSORS}.`]);
  assert.deepEqual(said(['a: set aside, not used: x', 'b: set aside, not used: y']), ['I set aside 2 calendar entries with broken data and didn’t use them.']);
});

test('sound data is not flagged (with every false positive found in review); short months count; only 2 KB is checked', () => {
  for (const text of ['id,date,amount\nA1,2026-11-02,4.50\nA2,2026-11-03,5.00', '{"items": [{"id": "r-001", "year": 2026}]}', '[ci] job: test\nexit code 1',
    'Subtotal ...... 80.70\nVAT ...... 0.00\nTotal due ...... 80.70', 'Dinner with Meera', 'Half Marathon', '', '{draft}', '[1] Chapter review',
    '<tr><th>Pack</th><th>Unit price</th><th>Qty</th><th>Total</th></tr><tr><td>Box</td><td>&pound;18.40</td><td>3</td><td>&pound;55.20</td></tr>',
    'Essay due 4 December. Reminder: the essay is due on the fourth of December.', '[2] Sprint planning', 'Rent due 1 March; lease ends 31 August',
    'Shop closes 24 December, reopens 2 January', 'Registration closes 14 March (event 20 March)', 'Due Friday; deadline moved from 4 December to 7 December',
    'Subtotal 40.00\nTip 8.00\nTotal 48.00', 'Subtotal 40.00 / Tip 8.00 / Total 48.00']) assert.equal(brokenData(text), undefined, text);
  assert.equal(brokenData('Essay due 4 Dec\nPortal closes 7 Dec'), 'it gives 2 different deadlines (4 December, 7 December); please tell me which is right');
  assert.equal(brokenData(`${'x'.repeat(2048)}\nEssay due 4 Dec\nPortal closes 7 Dec`), undefined);
});

const ics = (bodies: string[]) => ['BEGIN:VCALENDAR', ...bodies.flatMap((b) => ['BEGIN:VEVENT', b, 'END:VEVENT']), 'END:VCALENDAR', ''].join('\r\n');
/** A data folder whose calendar holds `events`, with an optional overlay feed file. */
function calendarDir(t: { after: (fn: () => void) => void }, events: string[], overlay?: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'alfred-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'week'), { recursive: true });
  writeFileSync(join(dir, 'week', 'calendar.ics'), ics(events));
  if (overlay) mkdirSync(join(dir, 'feed')), writeFileSync(join(dir, 'feed', 'calendar-2026-11-30.ics'), ics(overlay));
  return dir;
}
const TRIP = (title: string) => `UID:trip@test\r\nDTSTAMP:20261128T090000Z\r\nDTSTART;VALUE=DATE:20261201\r\nDTEND;VALUE=DATE:20261206\r\nCATEGORIES:AWAY\r\nSUMMARY:${title}`;
const BROKEN_TRIP = TRIP(`Goa trip ${String.fromCharCode(0xfffd)}`);
const WEDNESDAY = '2026-12-02T02:30:00.000Z';

test('a set-aside AWAY entry still blocks a mid-week order: the calendar counts as unreadable', async (t) => {
  assert.deepEqual(midweekCalendar(calendarDir(t, [TRIP('Goa trip')]), WEDNESDAY), { away: 'Goa trip', unreadable: false, skipped: [] });
  const cal = midweekCalendar(calendarDir(t, [BROKEN_TRIP]), WEDNESDAY);
  assert.deepEqual([cal.away, cal.unreadable], [undefined, true]);
  assert.match(cal.skipped[0]!, /^trip@test: set aside, not used: some characters could not be decoded/);
  // An urgent deal that alone would allow a mid-week order is only noted.
  const deal = { id: 'sig_d', kind: 'deal_hit', at: WEDNESDAY, source: 'test', key: 'd', urgent: true,
    data: { productId: 'D1', storeId: 'dealsmart', price: 2999, endsAt: '2026-12-03T00:00:00Z', wishId: 'shoes', query: 'running shoes' } } as Signal;
  const [marks, steps]: [string[], Array<{ title: string; data: Record<string, unknown> }>] = [[], []];
  await checkinJob({ now: WEDNESDAY, away: cal.away, calendarUnreadable: cal.unreadable, sink: { save: () => assert.fail('no session') },
    signals: { unhandled: () => (marks.length ? [] : [deal]), queued: () => [], mark: (_id, by) => { marks.push(by); } },
    caps: { perStore: 5000, combo: 12000, budget: 12000 }, memory: {} })({ runId: 'run_t', signal: new AbortController().signal,
    step: (title: string, data = {}) => { steps.push({ title, data }); }, call: async () => ({ ok: true as const, result: {} }) });
  assert.deepEqual(marks, ['noted']);
  assert.equal(steps.find((s) => s.title === 'away_no_midweek')?.data.reason, 'Your calendar could not be read, so nothing is ordered mid-week until it can.');
});

test('a newer version of an entry that is set aside drops the older one instead of keeping it', (t) => {
  const cal = loadCalendar(calendarDir(t, [TRIP('Goa trip')], [BROKEN_TRIP]), parseIcs, WEDNESDAY);
  assert.deepEqual([cal.events.length, cal.skipped.length], [0, 1]);
});

test('the default week and every persona week still load with nothing skipped or flagged', (t) => {
  const dir = calendarDir(t, []);
  const data = join(ROOT, 'data');
  const loads = [data, ...personaNames(data).map((name) => (layerPersona(data, name, join(dir, name)), join(dir, name)))];
  for (const at of loads) {
    const week = loadWeekInputs(at, '2026-11-30', WEEK_PARSERS, '2026-12-31T00:00:00.000Z');
    assert.deepEqual([loads.length >= 5, week.skipped, week.flagged, week.inputs.calendar.length > 0], [true, [], [], true], at);
  }
});
