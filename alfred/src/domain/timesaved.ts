// Time saved, counted from the trace: the steps Alfred took that a person would otherwise do by hand,
// and an estimate of the minutes they would take. Pure: callers pass trace records in, so a figure
// never claims more than the trace shows.

export interface StepCounts {
  searches: number;
  unitPriceComparisons: number;
  dealChecks: number;
  /** Distinct wishlist item and day pairs among the deal checks: only these earn minutes. */
  dealCheckDays: number;
  pantryChecks: number;
  cartWrites: number;
  followupPolls: number;
  /** Taste decisions left to the user: counted, never credited, and not a step Alfred took. */
  decisionsLeft: number;
}

export interface TimeSaved { counts: StepCounts; steps: number; minutes: number }

/** Minutes a person would spend on one step by hand. AGENT.md has the table and the reason for each. */
export const STEP_MINUTES = {
  search: 1, unitPriceComparison: 2, dealCheckDay: 2, pantryCheck: 2, cartWrite: 2, followupPoll: 1, decisionLeft: 0,
} as const;

/** Rule decisions settled by ranking in-stock listings by price per unit (domain/decide.ts). Taste decisions never earn this credit. */
export const UNIT_PRICE_RULES: ReadonlySet<string> = new Set(['clear_unit_price_winner']);

export const emptyCounts = (): StepCounts => ({
  searches: 0, unitPriceComparisons: 0, dealChecks: 0, dealCheckDays: 0, pantryChecks: 0, cartWrites: 0, followupPolls: 0, decisionsLeft: 0,
});

/** The estimate: each count times its documented minutes. Deal checks earn minutes once per item per day. */
export function estimateMinutes(c: StepCounts): number {
  const m = STEP_MINUTES;
  return c.searches * m.search + c.unitPriceComparisons * m.unitPriceComparison + c.dealCheckDays * m.dealCheckDay
    + c.pantryChecks * m.pantryCheck + c.cartWrites * m.cartWrite + c.followupPolls * m.followupPoll + c.decisionsLeft * m.decisionLeft;
}

/** Every step Alfred took, deal checks in full; a decision left to the user is not one of his. */
export const stepsTaken = (c: StepCounts): number =>
  c.searches + c.unitPriceComparisons + c.dealChecks + c.pantryChecks + c.cartWrites + c.followupPolls;

const dealTitles = new Set(['deal_checked', 'deal_check_failed']);
const obj = (v: unknown): Record<string, unknown> => (v !== null && typeof v === 'object' ? v as Record<string, unknown> : {});
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** One trace file's counts and the deal-check item-days in it, so several parts merge without double credit. */
export interface StepPart { counts: StepCounts; dealDays: string[] }

/**
 * Counts from trace records only. A record that is not an object, or has no data, counts for nothing.
 * A search counts once it succeeded, except in a run that checks deals, where each search is that deal
 * check. A replayed cart write did no new work. A taste decision is left to the user, so it earns no
 * unit-price credit even though its options are ranked by unit price.
 */
export function countPart(records: readonly unknown[]): StepPart {
  const c = emptyCounts();
  const rows = records.flatMap((r) => (r !== null && typeof r === 'object' ? [obj(r)] : []))
    .map((r) => ({ runId: str(r.runId), ts: str(r.ts), type: str(r.type), d: obj(r.data) }));
  const dayOf = new Map<string, string>(); // the run's simulated day when it has one, else its wall-clock day
  const dealRuns = new Set<string>();
  for (const { runId, ts, type, d } of rows) {
    if (type === 'run_start') dayOf.set(runId, (str(obj(d.params).now) || ts).slice(0, 10));
    if (type === 'step' && dealTitles.has(str(d.title))) dealRuns.add(runId);
  }
  const dealDays = new Set<string>();
  for (const { runId, ts, type, d } of rows) {
    if (type === 'tool_result' && d.ok === true && d.replayed !== true) {
      if (str(d.tool).endsWith('.search') && !dealRuns.has(runId)) c.searches++;
      if (str(d.tool).endsWith('.update_cart')) c.cartWrites++;
    }
    if (type !== 'step') continue;
    if (d.title === 'decision') {
      if (d.kind === 'taste') c.decisionsLeft++;
      else if (UNIT_PRICE_RULES.has(str(d.rule))) c.unitPriceComparisons++;
    } else if (d.title === 'deal_checked') {
      c.dealChecks++;
      dealDays.add(`${String(d.wishId)} ${dayOf.get(runId) ?? ts.slice(0, 10)}`);
    } else if (d.title === 'script' && d.name === 'pantry.tick' && d.error === undefined) c.pantryChecks++;
    else if (d.title === 'order_status') c.followupPolls++;
  }
  c.dealCheckDays = dealDays.size;
  return { counts: c, dealDays: [...dealDays] };
}

/** Sums parts; an item-day of deal checks earns credit once, whichever part saw it. */
export function mergeParts(parts: readonly StepPart[]): StepCounts {
  const c = emptyCounts();
  for (const { counts } of parts) for (const k of Object.keys(c) as Array<keyof StepCounts>) c[k] += counts[k];
  c.dealCheckDays = new Set(parts.flatMap((p) => p.dealDays)).size;
  return c;
}

export const countSteps = (records: readonly unknown[]): StepCounts => countPart(records).counts;

/** Counts, steps taken and the estimated minutes. */
export function fromCounts(counts: StepCounts): TimeSaved {
  return { counts, steps: stepsTaken(counts), minutes: estimateMinutes(counts) };
}

/** The estimate from one run's records or a whole week's. */
export const timeSaved = (records: readonly unknown[]): TimeSaved => fromCounts(countSteps(records));
