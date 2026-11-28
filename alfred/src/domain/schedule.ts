// When the weekly run is due. Times are ISO strings; the slot is IST wall time (UTC+05:30, no DST).
const IST_OFFSET_MS = 330 * 60_000;
const DAY_MS = 86_400_000;

export interface Slot { weekday: number; hour: number }

/** Sunday 09:00 IST. */
export const WEEKLY_SLOT: Slot = { weekday: 0, hour: 9 };

function parse(iso: string): number {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) throw new Error(`invalid time ${iso}`);
  return t;
}

/** The first slot strictly after `nowIso`, as a UTC ISO string. */
export function nextRun(nowIso: string, slot: Slot = WEEKLY_SLOT): string {
  const now = parse(nowIso);
  // Shifting by the offset makes the getUTC* fields read IST wall time.
  const ist = new Date(now + IST_OFFSET_MS);
  const days = (slot.weekday - ist.getUTCDay() + 7) % 7;
  let at = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() + days, slot.hour) - IST_OFFSET_MS;
  if (at <= now) at += 7 * DAY_MS;
  return new Date(at).toISOString();
}

/** True if there has never been a run, or the slot after the last run has arrived. */
export function isDue(lastRunIso: string | undefined, nowIso: string, slot: Slot = WEEKLY_SLOT): boolean {
  return lastRunIso === undefined || parse(nextRun(lastRunIso, slot)) <= parse(nowIso);
}

/** The IST date (YYYY-MM-DD) of the next Monday after `nowIso`: the week a Sunday run plans. */
export function weekStartAfter(nowIso: string): string {
  const monday = parse(nextRun(nowIso, { weekday: 1, hour: 0 }));
  return new Date(monday + IST_OFFSET_MS).toISOString().slice(0, 10);
}
