// What runs, how often, and how much each run may use. Job functions are registered under the same names.
import type { Cadence } from '../domain/schedule.ts';

/** A scheduled job. An `event` job has no cadence: only the thing it follows starts it. */
export interface JobDef {
  name: string;
  tier: 'script' | 'agent' | 'weekly' | 'event';
  cadence?: Cadence;
  budget: { deadlineMs: number; toolCalls: number; tokens: number };
}

export const JOB_DEFS: JobDef[] = [
  { name: 'sync', tier: 'script', cadence: { every: 30 }, budget: { deadlineMs: 20_000, toolCalls: 20, tokens: 0 } },
  { name: 'pantry.tick', tier: 'script', cadence: { daily: [[6, 0]] }, budget: { deadlineMs: 10_000, toolCalls: 0, tokens: 0 } },
  { name: 'checkin', tier: 'agent', cadence: { daily: [[8, 0], [20, 0]] }, budget: { deadlineMs: 120_000, toolCalls: 30, tokens: 4000 } },
  { name: 'weekly', tier: 'weekly', cadence: { weekly: [0, 9] }, budget: { deadlineMs: 300_000, toolCalls: 120, tokens: 8000 } },
  // Notices a partner's occasion within 14 days once a day; the dashboard starts its `plan` and `cart` runs.
  { name: 'occasion', tier: 'agent', cadence: { daily: [[10, 0]] }, budget: { deadlineMs: 60_000, toolCalls: 30, tokens: 4000 } },
  // Long enough to follow a real-time Instamart order, delivered after 15 minutes.
  { name: 'followup', tier: 'event', budget: { deadlineMs: 1_800_000, toolCalls: 60, tokens: 0 } },
];
