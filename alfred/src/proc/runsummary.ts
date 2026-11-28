// The `run_finished` bus event the timeline reads: one per run, built from the worker's last summary.
import type { RunState } from '../core/db.ts';
import type { RunSummary } from './worker.ts';

export interface FinishedRun { job: string; startedAt: string; startedMs: number; summary?: RunSummary }

/** A worker that never reported counts as no signals and no model. The run state overrides the outcome. */
export function runFinished(w: FinishedRun, state: RunState, nowMs = Date.now()) {
  const { tier = null, usedModel = false, signalsIn = 0, signalsOut = 0, outcome = 'done' } = w.summary ?? {};
  return {
    job: w.job, tier, startedAt: w.startedAt, ms: nowMs - w.startedMs, usedModel, signalsIn, signalsOut,
    outcome: state === 'killed' ? 'killed' : state === 'failed_safe' || state === 'blocked_by_policy' ? 'failed' : outcome,
  };
}
