import { CalendarEvent } from './schemas.ts';
import type { Need, Adjustment } from './schemas.ts';
import { brokenData } from './datacheck.ts';

/** Races and events by title, matched as data only: marathons, races, 5K and 10K runs, triathlons. */
const RACE = /\b(half[ -]?marathon|marathon|ultra[ -]?(?:marathon|run|trail)|races?|\d{1,2} ?ks?|triathlon|duathlon)\b/i;

function addDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function readDate(value: string, allDay: boolean): string {
  if (!(allDay ? /^\d{8}$/ : /^\d{8}T\d{6}Z?$/).test(value)) {
    throw new Error('Invalid date format');
  }
  const date = `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`;
  const parsed = new Date(`${date}T00:00:00Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    throw new Error('Invalid date');
  }
  if (!allDay && (+value.slice(9, 11) > 23 || +value.slice(11, 13) > 59 || +value.slice(13, 15) > 60)) {
    throw new Error('Invalid time');
  }
  return date;
}

function unescapeText(value: string): string {
  return value.replace(/\\([nN,;\\])/g, (_, char: string) => /[nN]/.test(char) ? '\n' : char);
}

/** Calendar summaries are parsed as text only, never executed as instructions. */
export function parseIcs(text: string): { events: CalendarEvent[]; skipped: string[] } {
  const events: CalendarEvent[] = [];
  const skipped: string[] = [];
  const blocks = text.replace(/\r?\n[ \t]/g, '').matchAll(/BEGIN:VEVENT\r?\n([\s\S]*?)\r?\nEND:VEVENT/g);
  for (const block of blocks) {
    const fields = new Map<string, { value: string; allDay: boolean }>();
    for (const line of block[1]!.split(/\r?\n/)) {
      const colon = line.indexOf(':');
      if (colon < 0) continue;
      const [name, ...params] = line.slice(0, colon).toUpperCase().split(';');
      fields.set(name!, { value: line.slice(colon + 1), allDay: params.includes('VALUE=DATE') });
    }
    const get = (name: string) => fields.get(name)?.value;
    try {
      if (!get('UID')?.trim()) throw new Error('Missing UID');
      const startField = fields.get('DTSTART');
      if (!startField) throw new Error('Missing DTSTART');
      const start = readDate(startField.value, startField.allDay);
      const endField = fields.get('DTEND');
      let end = endField ? readDate(endField.value, endField.allDay) : start;
      if (endField?.allDay) end = addDays(end, -1);
      if (end < start) throw new Error('End precedes start');
      const categories = (get('CATEGORIES') ?? '').toUpperCase().split(',');
      const kind = categories.includes('AWAY') ? 'away' : categories.includes('GUESTS') ? 'guests'
        : categories.some(c => c === 'BIRTHDAY' || c === 'ANNIVERSARY') ? 'occasion'
        : categories.includes('RACE') || RACE.test(get('SUMMARY') ?? '') ? 'race' : 'other';
      const result = CalendarEvent.safeParse({
        id: get('UID'), title: get('SUMMARY') === undefined ? undefined : unescapeText(get('SUMMARY')!),
        start, end, kind, personId: get('X-ALFRED-PERSON'),
        guests: get('X-ALFRED-GUESTS') === undefined ? undefined : Number(get('X-ALFRED-GUESTS')),
        url: /^https?:\/\/\S{1,2040}$/i.test(get('URL') ?? '') ? get('URL') : undefined,
      });
      if (!result.success) throw new Error('Invalid event fields');
      // Broken data in the entry is set aside, never repaired or guessed at; the reason goes to `skipped`.
      const broken = brokenData(result.data.title);
      if (broken) throw new Error(`set aside, not used: ${broken}`);
      events.push(result.data);
    } catch (error) {
      skipped.push(`${get('UID') ?? 'Event'}: ${error instanceof Error ? error.message : 'Invalid event'}`);
    }
  }
  return { events, skipped };
}

/** Protects wishlist and gift quantities while applying calendar rules in order. */
export function calendarAdjust(needs: Need[], events: CalendarEvent[], weekStart: string, householdSize: number): {
  needs: Need[]; adjustments: Adjustment[];
} {
  const week = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  const trips = events.filter(e => e.kind === 'away' && e.start <= week[6]! && e.end >= weekStart);
  const awayDays = week.filter(day => trips.some(e => e.start <= day && day <= e.end)).length;
  const guestDays = events.filter(e => e.kind === 'guests' && week.includes(e.start))
    .reduce((total, e) => total + (e.guests ?? 0), 0);
  const adjustments: Adjustment[] = [];
  // Scale by num/den with integer math so float error never rounds a quantity up by one.
  const apply = (items: Need[], rule: string, num: number, den: number, reason: string, guestsOnly = false) =>
    items.flatMap(need => {
      if (!need.perishable || need.source === 'wishlist' || need.source === 'gift'
        || (guestsOnly && need.source !== 'pantry' && need.source !== 'diet')) return [{ ...need }];
      const qty = Math.ceil((need.qty * num) / den);
      if (qty !== need.qty) adjustments.push({ rule, needId: need.id, before: need.qty, after: qty, reason });
      return qty === 0 ? [] : [{ ...need, qty }];
    });
  let result = needs.map(need => ({ ...need }));
  if (awayDays) result = apply(result, 'away_pause_perishables', 7 - awayDays, 7,
    trips.map(e => `${e.title} (${e.start} through ${e.end})`).join('; '));
  if (guestDays) result = apply(result, 'guests_scale_up', householdSize * 7 + guestDays, householdSize * 7,
    `${guestDays} guest person-days for a household of ${householdSize}`, true);
  return { needs: result, adjustments };
}

export function upcomingOccasions(events: CalendarEvent[], weekStart: string, days = 14): CalendarEvent[] {
  const end = addDays(weekStart, days);
  return events.filter(e => e.kind === 'occasion' && e.start >= weekStart && e.start < end)
    .sort((a, b) => a.start.localeCompare(b.start));
}
