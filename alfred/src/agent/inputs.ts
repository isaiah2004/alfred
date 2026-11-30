// Reads and validates one week of inputs from the data folder. A bad file stops the run with an
// error that names it; it is never patched over.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { ToolError } from '../core/errors.ts';
import { parseIcs } from '../domain/calendar.ts';
import { awayOn } from '../domain/checkin.ts';
import { flaggedEvents } from '../domain/injection.ts';
import { parseNutrition, type Ingredient } from '../domain/nutrition.ts';
import { istDate } from '../domain/signals.ts';
import { CalendarEvent, DietGoals, FitnessDay, PantryItem, Person, WeekInputs, WishItem } from '../domain/schemas.ts';

/** Format parsers; tests pass fakes, WEEK_PARSERS is the real pair. */
export interface Parsers<I> {
  ics: (text: string) => { events: CalendarEvent[]; skipped: string[] };
  nutrition: (json: unknown) => I[];
}

export const WEEK_PARSERS: Parsers<Ingredient> = { ics: parseIcs, nutrition: parseNutrition };

const OVERLAY = /^calendar-(\d{4}-\d{2}-\d{2})\.ics$/;

function problem(e: unknown): string {
  if (e instanceof z.ZodError) return e.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ');
  return e instanceof Error ? e.message : String(e);
}

function load<T>(dataDir: string, file: string, parse: (text: string) => T, ifMissing?: T): T {
  const path = join(dataDir, file);
  if (ifMissing !== undefined && !existsSync(path)) return ifMissing;
  try {
    return parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new ToolError('INVALID_ARGS', `${file}: ${problem(e)}`, { file });
  }
}

const json = <T>(schema: z.ZodType<T>) => (text: string): T => schema.parse(JSON.parse(text));

/**
 * Parses week/calendar.ics plus, given `now`, the overlays feed/calendar-YYYY-MM-DD.ics dated up to its
 * IST date. A later file wins for the same event id. `flagged` names events whose text hides an instruction.
 */
export function loadCalendar(dataDir: string, parse: Parsers<unknown>['ics'], now?: string): ReturnType<Parsers<unknown>['ics']> & {
  flagged: ReturnType<typeof flaggedEvents>;
} {
  const feed = join(dataDir, 'feed');
  const today = now === undefined ? '' : istDate(now);
  const overlays = (today && existsSync(feed) ? readdirSync(feed) : [])
    .filter((file) => {
      const date = OVERLAY.exec(file)?.[1];
      return date !== undefined && date <= today;
    })
    .sort();
  const events = new Map<string, CalendarEvent>();
  const skipped: string[] = [];
  const flagged: ReturnType<typeof flaggedEvents> = [];
  for (const file of ['week/calendar.ics', ...overlays.map((f) => `feed/${f}`)]) {
    const parsed = load(dataDir, file, (text) => {
      // A truncated file would read as every event having been removed.
      if (!text.includes('END:VCALENDAR')) throw new Error('not a complete calendar');
      flagged.push(...flaggedEvents(text));
      return parse(text);
    });
    // A newer version that was skipped or set aside drops the older one too: never plan with a stale copy.
    for (const s of parsed.skipped) events.delete(s.slice(0, s.indexOf(': ')));
    for (const event of parsed.events) events.set(event.id, event);
    skipped.push(...parsed.skipped);
  }
  return { events: [...events.values()], skipped, flagged };
}

/** Today's trip, if any, for check-in. Fails closed: an unreadable file or any skipped entry (it could be the trip) is unreadable. */
export function midweekCalendar(dataDir: string, now: string): { away?: string; unreadable: boolean; skipped: string[] } {
  try {
    const { events, skipped } = loadCalendar(dataDir, parseIcs, now);
    return { away: awayOn(events, istDate(now))?.title, unreadable: skipped.length > 0, skipped };
  } catch {
    return { unreadable: true, skipped: [] }; // the file itself could not be read: same as an unknown week
  }
}

/** Loads data/week/*, data/nutrition.json and the calendar as of `now`. Wishlist and people are optional. */
export function loadWeekInputs<I>(dataDir: string, weekStart: string, parsers: Parsers<I>, now?: string): {
  inputs: WeekInputs; ingredients: I[]; skipped: string[]; flagged: ReturnType<typeof flaggedEvents>;
} {
  const calendar = loadCalendar(dataDir, parsers.ics, now);
  const raw = {
    weekStart,
    calendar: calendar.events,
    fitness: load(dataDir, 'week/fitness.json', json(z.array(FitnessDay))),
    pantry: load(dataDir, 'week/pantry.json', json(z.array(PantryItem))),
    diet: load(dataDir, 'week/diet.json', json(DietGoals)),
    wishlist: load(dataDir, 'week/wishlist.json', json(z.array(WishItem)), []),
    people: load(dataDir, 'week/people.json', json(z.array(Person)), []),
  };
  const parsed = WeekInputs.safeParse(raw);
  if (!parsed.success) throw new ToolError('INVALID_ARGS', `week inputs: ${problem(parsed.error)}`, { file: 'week' });
  const inputs = parsed.data;
  const ingredients = load(dataDir, 'nutrition.json', (text) => parsers.nutrition(JSON.parse(text)));
  return { inputs, ingredients, skipped: calendar.skipped, flagged: calendar.flagged };
}
