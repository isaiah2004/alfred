// When jobs are due. Times are ISO strings; slots are IST wall time (UTC+05:30, no DST).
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

/** How often a job runs: every N minutes, at `[hour, minute]` slots, or at one `[weekday, hour]`. All IST. */
export type Cadence = { every: number } | { daily: Array<[number, number]> } | { weekly: [number, number] };

const MINUTE_MS = 60_000;

/** The first time the job is due after its last run, as a UTC ISO string. */
export function nextDue(cadence: Cadence, lastIso: string | undefined, nowIso: string): string {
  const now = parse(nowIso);
  if ('every' in cadence) {
    if (lastIso === undefined) return new Date(now).toISOString();
    // Slots count from IST midnight, so a late run does not shift the ones after it.
    const step = cadence.every * MINUTE_MS;
    return new Date((Math.floor((parse(lastIso) + IST_OFFSET_MS) / step) + 1) * step - IST_OFFSET_MS).toISOString();
  }
  // A job that never ran still gets a slot that falls in the current minute.
  const after = lastIso === undefined ? Math.floor(now / MINUTE_MS) * MINUTE_MS - 1 : parse(lastIso);
  if ('weekly' in cadence) {
    const [weekday, hour] = cadence.weekly;
    return nextRun(new Date(after).toISOString(), { weekday, hour });
  }
  const midnight = Math.floor((after + IST_OFFSET_MS) / DAY_MS) * DAY_MS - IST_OFFSET_MS;
  const slots = cadence.daily.map(([hour, minute]) => {
    const at = midnight + (hour * 60 + minute) * MINUTE_MS;
    return at > after ? at : at + DAY_MS;
  });
  return new Date(Math.min(...slots)).toISOString();
}

export function due(cadence: Cadence, lastIso: string | undefined, nowIso: string): boolean {
  return parse(nextDue(cadence, lastIso, nowIso)) <= parse(nowIso);
}
