// Time saved, counted from the trace: the steps Alfred took that a person would otherwise do by hand,
// and an estimate of the minutes they would take. Pure: callers pass trace records in, so a figure
// never claims more than the trace shows.

/** The trace fields read here; a `TraceRecord` fits. */
export interface TracedRecord { runId: string; ts: string; type: string; data: Record<string, unknown> }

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

/** Decision rules that rank in-stock listings by price per unit (domain/decide.ts). */
export const UNIT_PRICE_RULES: ReadonlySet<string> = new Set(['clear_unit_price_winner', 'taste_brand_choice']);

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

/**
 * Counts from trace records only. A search counts once it succeeded, except in a run that checks
 * deals, where each search is that deal check. A replayed cart write did no new work and is skipped.
 */
export function countSteps(records: TracedRecord[]): StepCounts {
  const c = emptyCounts();
  const dayOf = new Map<string, string>(); // the run's simulated day when it has one, else its wall-clock day
  const dealRuns = new Set<string>();
  for (const r of records) {
    if (r.type === 'run_start') {
      const now = (r.data.params as { now?: unknown } | undefined)?.now;
      dayOf.set(r.runId, (typeof now === 'string' ? now : r.ts).slice(0, 10));
    }
    if (r.type === 'step' && dealTitles.has(String(r.data.title))) dealRuns.add(r.runId);
  }
  const dealDays = new Set<string>();
  for (const { runId, ts, type, data: d } of records) {
    if (type === 'tool_result' && d.ok === true && d.replayed !== true && typeof d.tool === 'string') {
      if (d.tool.endsWith('.search') && !dealRuns.has(runId)) c.searches++;
      if (d.tool.endsWith('.update_cart')) c.cartWrites++;
    }
    if (type !== 'step') continue;
    if (d.title === 'decision') {
      if (d.kind === 'taste') c.decisionsLeft++;
      if (UNIT_PRICE_RULES.has(String(d.rule))) c.unitPriceComparisons++;
    } else if (d.title === 'deal_checked') {
      c.dealChecks++;
      dealDays.add(`${String(d.wishId)} ${dayOf.get(runId) ?? ts.slice(0, 10)}`);
    } else if (d.title === 'script' && d.name === 'pantry.tick' && d.error === undefined) c.pantryChecks++;
    else if (d.title === 'order_status') c.followupPolls++;
  }
  c.dealCheckDays = dealDays.size;
  return c;
}

/** Counts, steps taken and the estimated minutes, from one run's records or a whole week's. */
export function timeSaved(records: TracedRecord[]): TimeSaved {
  const counts = countSteps(records);
  return { counts, steps: stepsTaken(counts), minutes: estimateMinutes(counts) };
}
