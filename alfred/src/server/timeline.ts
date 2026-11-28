// Timeline route: run summaries from the bus, validated at the boundary. Read-only.
import { z } from 'zod';
import type { Bus } from '../core/bus.ts';

const MAX_RUNS = 500;
// How many recent bus events to scan for run summaries; runs older than this window are not shown.
const SCAN_EVENTS = 2000;

const RunSummary = z.object({
  job: z.enum(['sync', 'pantry.tick', 'checkin', 'weekly', 'followup']),
  tier: z.enum(['script', 'agent', 'weekly', 'event']),
  startedAt: z.string().refine((s) => !Number.isNaN(Date.parse(s)), 'startedAt must be a date'),
  ms: z.number().nonnegative(),
  usedModel: z.boolean(),
  outcome: z.enum(['done', 'nothing_new', 'failed', 'killed']),
  signalsIn: z.number().int().nonnegative(),
  signalsOut: z.number().int().nonnegative(),
});

export type TimelineRun = z.infer<typeof RunSummary>;

/**
 * Run summaries from `run_finished` events, oldest first, at most 500 (the most recent).
 * `since` compares the simulated start time; an unparseable `since` filters nothing.
 * Events that fail validation are skipped, never shown.
 * With a simulated clock's `at`, every start is read off that clock, also for a run that was
 * not given a simulated time (a follow-up).
 */
export function timelineRuns(bus: Bus, since: string | null, at?: (wallMs: number) => number): { runs: TimelineRun[] } {
  const from = since ? Date.parse(since) : NaN;
  const runs: TimelineRun[] = [];
  for (const ev of bus.recent(SCAN_EVENTS)) {
    if (ev.type !== 'run_finished') continue;
    const parsed = RunSummary.safeParse(ev.data);
    if (!parsed.success) continue;
    const run = at ? { ...parsed.data, startedAt: new Date(at(Date.parse(ev.ts) - parsed.data.ms)).toISOString() } : parsed.data;
    if (!Number.isNaN(from) && Date.parse(run.startedAt) < from) continue;
    runs.push(run);
  }
  return { runs: runs.slice(-MAX_RUNS) };
}
