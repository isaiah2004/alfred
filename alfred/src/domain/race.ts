// Race week: a long race in the planned week adds carbohydrate-rich food for the days before it.
import type { Adjustment, CalendarEvent, Need, WeekInputs } from './schemas.ts';

/** Calendar titles are matched as data only; nothing in them is followed as an instruction. */
const LONG_RACE = /\b(half[ -]?marathon|marathon|ultra)\b/i;
const LOAD_DAYS = 2;
/** Per runner per loading day, on top of the usual list. */
const CARB_LOAD: Array<Pick<Need, 'item' | 'qty' | 'unit' | 'perishable'>> = [
  { item: 'pasta_penne', qty: 250, unit: 'g', perishable: false },
  { item: 'dates', qty: 100, unit: 'g', perishable: false },
];

function addDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

/** The day carb loading starts for a race, by the same rule, or undefined when the race is too short to load for. */
export const carbLoadFrom = (race: CalendarEvent): string | undefined => (LONG_RACE.test(race.title) ? addDays(race.start, -LOAD_DAYS) : undefined);

/** Rule race_carb_load: a half marathon or longer within the week adds two days of carb loading before it. */
export function carbLoadNeeds(w: WeekInputs): { needs: Need[]; adjustments: Adjustment[] } {
  const end = addDays(w.weekStart, 6);
  const race = w.calendar.filter((e) => e.kind === 'race' && LONG_RACE.test(e.title) && e.start >= w.weekStart && e.start <= end)
    .sort((a, b) => a.start.localeCompare(b.start))[0];
  if (!race) return { needs: [], adjustments: [] };
  const needs = CARB_LOAD.map((c): Need => ({
    ...c, id: `need_race_${c.item}`, source: 'calendar', qty: c.qty * LOAD_DAYS,
    reason: `carb loading for ${race.title} on ${race.start}: ${LOAD_DAYS} days before the race`,
  }));
  return { needs, adjustments: needs.map((n) => ({ rule: 'race_carb_load', needId: n.id, before: 0, after: n.qty,
    reason: `${race.title} on ${race.start}: ${n.qty} ${n.unit} of ${n.item.replaceAll('_', ' ')} for ${LOAD_DAYS} days of carb loading` })) };
}
