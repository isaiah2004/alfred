// GET /api/household: read-only view of the pantry, the synced fitness days and upcoming workouts, for the customer pages.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { parseIcs } from '../domain/calendar.ts';
import { daysLeft } from '../domain/pantry.ts';
import { FitnessDay, PantryItem } from '../domain/schemas.ts';
import { istDate } from '../domain/signals.ts';

const DAY_MS = 86_400_000;
const AHEAD_DAYS = 30;
const RECENT_DAYS = 7;
const OVERLAY = /^calendar-(\d{4}-\d{2}-\d{2})\.ics$/;
/** Specific phrases only: bare words like run, ride, half or gym also name errands and appointments. */
const SPORT = /\b(race|(half[- ])?marathon|\d{1,2} ?k (run|race)|\d{1,2}k|triathlon|duathlon|run club|long run|tempo run|workout|yoga class|spin class|cycling race)\b/i;
const Names = z.object({ ingredients: z.array(z.object({ id: z.string(), name: z.string() })) });

export interface Household {
  /** What is at home, soonest to run out first. `runsOut` is null for an item nothing uses. */
  pantry: Array<{ id: string; name: string; qty: number; unit: string; daysLeft: number | null; runsOut: string | null }>;
  /** The last 7 synced days up to today, oldest first. */
  fitness: FitnessDay[];
  /** Races and workouts on the calendar from today for 30 days. */
  workouts: Array<{ id: string; title: string; start: string; daysLeft: number }>;
}

/** Parses a file, or gives `fallback` when it is missing or bad: a page never breaks on a data file. */
function safe<T>(get: () => T, fallback: T): T {
  try { return get(); } catch { return fallback; }
}
const read = <T>(path: string, parse: (text: string) => T, fallback: T): T => safe(() => (existsSync(path) ? parse(readFileSync(path, 'utf8')) : fallback), fallback);
const rows = <T>(row: z.ZodType<T>) => (text: string): T[] =>
  z.array(z.unknown()).parse(JSON.parse(text)).flatMap((r) => { const p = row.safeParse(r); return p.success ? [p.data] : []; });

/** `synced` is the fitness the sync job stored (a JSON array), which wins over the week file day by day. */
export function household(dataDir: string | undefined, nowMs: number, synced?: string): Household {
  if (!dataDir) return { pantry: [], fitness: [], workouts: [] };
  const today = istDate(new Date(nowMs).toISOString());
  const names = new Map(read(join(dataDir, 'nutrition.json'), (t) => Names.parse(JSON.parse(t)).ingredients, []).map((i) => [i.id, i.name]));
  const pantry = read(join(dataDir, 'week', 'pantry.json'), rows(PantryItem), [])
    .map((item) => {
      const left = daysLeft(item);
      const finite = Number.isFinite(left);
      return { id: item.ingredientId, name: names.get(item.ingredientId) ?? 'An item at home', qty: item.qty, unit: item.unit,
        daysLeft: finite ? Math.round(left * 10) / 10 : null, runsOut: finite ? istDate(new Date(Date.parse(today) + Math.floor(left) * DAY_MS).toISOString()) : null };
    })
    .sort((a, b) => (a.daysLeft ?? Infinity) - (b.daysLeft ?? Infinity));

  const byDate = new Map<string, FitnessDay>();
  for (const d of read(join(dataDir, 'week', 'fitness.json'), rows(FitnessDay), [])) byDate.set(d.date, d);
  for (const d of synced === undefined ? [] : safe(() => rows(FitnessDay)(synced), [])) byDate.set(d.date, d);
  const fitness = [...byDate.values()].filter((d) => d.date <= today).sort((a, b) => a.date.localeCompare(b.date)).slice(-RECENT_DAYS);

  const feed = join(dataDir, 'feed');
  const overlays = safe(() => readdirSync(feed), [] as string[]).filter((f) => (OVERLAY.exec(f)?.[1] ?? '9999') <= today).sort();
  const events = new Map<string, { id: string; title: string; start: string; daysLeft: number }>();
  for (const file of [join(dataDir, 'week', 'calendar.ics'), ...overlays.map((f) => join(feed, f))]) {
    for (const e of read(file, (t) => parseIcs(t).events, [])) {
      const left = Math.round((Date.parse(e.start.slice(0, 10)) - Date.parse(today)) / DAY_MS);
      // A later overlay replaces an event, including moving it out of the window.
      if ((e.kind === 'race' || e.kind === 'other') && SPORT.test(e.title) && left >= 0 && left <= AHEAD_DAYS) events.set(e.id, { id: e.id, title: e.title, start: e.start, daysLeft: left });
      else events.delete(e.id);
    }
  }
  return { pantry, fitness, workouts: [...events.values()].sort((a, b) => a.start.localeCompare(b.start)) };
}
