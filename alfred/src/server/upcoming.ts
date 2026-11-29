// GET /api/upcoming: read-only view of what is coming up, for the customer pages.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { parseIcs } from '../domain/calendar.ts';
import { carbLoadFrom } from '../domain/race.ts';
import { CalendarEvent, Person, WishItem } from '../domain/schemas.ts';
import { istDate } from '../domain/signals.ts';

const DAY_MS = 86_400_000;
const AHEAD_DAYS = 30;
const OVERLAY = /^calendar-(\d{4}-\d{2}-\d{2})\.ics$/;

export interface Upcoming {
  events: Array<CalendarEvent & { daysLeft: number; person?: string; budget?: number; carbLoadFrom?: string }>;
  wishlist: WishItem[];
}

/** Parses a file, or gives `fallback` when it is missing or bad: a page never breaks on a data file. */
function read<T>(path: string, parse: (text: string) => T, fallback: T): T {
  try { return existsSync(path) ? parse(readFileSync(path, 'utf8')) : fallback; } catch { return fallback; }
}

/** Trips, guests, occasions and races from today for 30 days, soonest first, plus the wishlist targets. */
export function upcoming(dataDir: string | undefined, nowMs: number): Upcoming {
  if (!dataDir) return { events: [], wishlist: [] };
  const today = istDate(new Date(nowMs).toISOString());
  const feed = join(dataDir, 'feed');
  const overlays = (existsSync(feed) ? readdirSync(feed) : []).filter((f) => (OVERLAY.exec(f)?.[1] ?? '9999') <= today).sort();
  const byId = new Map<string, CalendarEvent>();
  for (const file of [join(dataDir, 'week', 'calendar.ics'), ...overlays.map((f) => join(feed, f))]) {
    for (const e of read(file, (t) => parseIcs(t).events, [])) byId.set(e.id, e);
  }
  const people = read(join(dataDir, 'week', 'people.json'), (t) => z.array(Person).parse(JSON.parse(t)), []);
  const wishlist = read(join(dataDir, 'week', 'wishlist.json'), (t) => z.array(WishItem).parse(JSON.parse(t)), []);
  const events = [...byId.values()]
    .map((e) => ({ ...e, daysLeft: Math.round((Date.parse(e.start) - Date.parse(today)) / DAY_MS) }))
    .filter((e) => e.kind !== 'other' && e.end >= today && e.daysLeft <= AHEAD_DAYS)
    .sort((a, b) => a.start.localeCompare(b.start))
    .map((e) => {
      // A trip already under way counts as today.
      const p = people.find((x) => x.id === e.personId);
      const load = e.kind === 'race' ? carbLoadFrom(e) : undefined;
      return { ...e, daysLeft: Math.max(0, e.daysLeft), ...(p && { person: p.name, budget: p.giftBudget }), ...(load && { carbLoadFrom: load }) };
    });
  return { events, wishlist };
}
