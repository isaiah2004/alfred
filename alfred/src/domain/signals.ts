// What a script noticed between Sundays: the signal shapes and the pure rules that raise them.
// Every signal carries a `key`, so noticing the same thing twice stores it once.
import { z } from 'zod';
import { canonicalJson, round2, sha256 } from '../core/util.ts';
import { daysLeft } from './pantry.ts';
import { nextRun } from './schedule.ts';
import type { CalendarEvent, FitnessDay, PantryItem } from './schemas.ts';

const DAY_MS = 86_400_000;
const IST_OFFSET_MS = 330 * 60_000;
const SPIKE_FACTOR = 1.5;
const SPIKE_WINDOW_DAYS = 7;
const SPIKE_MIN_DAYS = 3;
const URGENT_LEAD_DAYS = 2;

const common = { id: z.string(), at: z.iso.datetime(), source: z.string(), key: z.string(), urgent: z.boolean() };
const ids = z.array(z.string());
const signal = <K extends SignalKind, D extends z.ZodType>(kind: K, data: D) =>
  z.object({ ...common, kind: z.literal(kind), data });

export const SignalKind = z.enum(['deal_hit', 'calendar_changed', 'workload_spike', 'runs_out_before_sunday']);
export type SignalKind = z.infer<typeof SignalKind>;
export const DealHit = z.object({ productId: z.string(), storeId: z.string(), price: z.number().positive(),
  endsAt: z.iso.datetime({ offset: true }).optional(), wishId: z.string().optional(), query: z.string().optional() });
export const CalendarChanged = z.object({ added: ids, removed: ids, changed: ids });
export const RunsOut = z.object({ ingredientId: z.string(), daysLeft: z.number().nonnegative() });

export const Signal = z.discriminatedUnion('kind', [
  signal('deal_hit', DealHit),
  signal('calendar_changed', CalendarChanged),
  signal('workload_spike', z.object({ date: z.iso.date(), exerciseMinutes: z.number().nonnegative(), meanMinutes: z.number().nonnegative() })),
  signal('runs_out_before_sunday', RunsOut),
]);
export type Signal = z.infer<typeof Signal>;

type Unstamped<S> = S extends unknown ? Omit<S, 'id' | 'at' | 'source'> : never;
/** A signal before a job stamps it with an id, a time and a source. */
export type Finding = Unstamped<Signal>;

/** The IST calendar date (YYYY-MM-DD) of an instant. */
export function istDate(iso: string): string {
  return new Date(Date.parse(iso) + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** Days whose exercise is over 1.5 times the mean of the (at least 3) days in the week before. */
export function workloadSpikes(days: FitnessDay[]): Finding[] {
  return days.flatMap((day): Finding[] => {
    const end = Date.parse(day.date);
    const before = days.filter((d) => Date.parse(d.date) < end && Date.parse(d.date) >= end - SPIKE_WINDOW_DAYS * DAY_MS);
    if (before.length < SPIKE_MIN_DAYS) return [];
    const mean = before.reduce((sum, d) => sum + d.exerciseMinutes, 0) / before.length;
    if (day.exerciseMinutes <= SPIKE_FACTOR * mean) return [];
    return [{ kind: 'workload_spike', key: `workload_spike:${day.date}`, urgent: false,
      data: { date: day.date, exerciseMinutes: day.exerciseMinutes, meanMinutes: round2(mean) } }];
  });
}

export type EventDates = Pick<CalendarEvent, 'id' | 'start' | 'end'>;

export function calendarDiff(prevEvents: EventDates[], nextEvents: EventDates[]): { added: string[]; removed: string[]; changed: string[] } {
  const prev = new Map(prevEvents.map((e) => [e.id, e]));
  const next = new Set(nextEvents.map((e) => e.id));
  return {
    added: nextEvents.filter((e) => !prev.has(e.id)).map((e) => e.id),
    removed: prevEvents.filter((e) => !next.has(e.id)).map((e) => e.id),
    changed: nextEvents.filter((e) => {
      const old = prev.get(e.id);
      return old !== undefined && (old.start !== e.start || old.end !== e.end);
    }).map((e) => e.id),
  };
}

/** `rev` counts stored snapshots, so a change that is undone and then redone signals again. */
export function calendarChanges(rev: number, prevEvents: EventDates[], nextEvents: EventDates[]): Finding[] {
  const data = calendarDiff(prevEvents, nextEvents);
  if (data.added.length + data.removed.length + data.changed.length === 0) return [];
  return [{ kind: 'calendar_changed', key: `calendar_changed:${rev}:${sha256(canonicalJson(nextEvents))}`, urgent: false, data }];
}

/** Items that run out before the next Sunday 09:00 IST; urgent when at least 2 days before it. */
export function runOutBeforeSunday(pantry: PantryItem[], nowIso: string): Finding[] {
  const sunday = nextRun(nowIso);
  const toSunday = (Date.parse(sunday) - Date.parse(nowIso)) / DAY_MS;
  return pantry.flatMap((item): Finding[] => {
    const left = daysLeft(item);
    if (left >= toSunday) return [];
    return [{ kind: 'runs_out_before_sunday', key: `runs_out_before_sunday:${item.ingredientId}:${istDate(sunday)}`,
      urgent: toSunday - left >= URGENT_LEAD_DAYS, data: { ingredientId: item.ingredientId, daysLeft: round2(left) } }];
  });
}

/** True when a deal is still open and closes before the next Sunday session could buy it. */
export function dealUrgent(endsAt: string, nowIso: string): boolean {
  const end = Date.parse(endsAt);
  return end > Date.parse(nowIso) && end < Date.parse(nextRun(nowIso));
}

export function dealHit(data: Extract<Signal, { kind: 'deal_hit' }>['data'], nowIso: string): Finding {
  const { productId, price, endsAt } = data;
  return { kind: 'deal_hit', key: `deal_hit:${productId}:${endsAt ?? price}`,
    urgent: endsAt !== undefined && dealUrgent(endsAt, nowIso), data };
}
