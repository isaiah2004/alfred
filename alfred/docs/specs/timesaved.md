# Time saved, counted from the trace

## Goal
Show how much hand work Alfred took off the user each week. The figure is counted only from trace records, so it never claims more than the trace shows, and it is always labelled an estimate.

## Interfaces
- `src/domain/timesaved.ts` (pure):
  - `countSteps(records) → StepCounts`, `countPart(records) → StepPart` and `mergeParts(parts)` (per-file memo), `fromCounts(counts)`, `estimateMinutes(counts)`, `stepsTaken(counts)`, `timeSaved(records) → { counts, steps, minutes }`;
  - `STEP_MINUTES` and `UNIT_PRICE_RULES`.
  - `records` are `TraceRecord`s, or anything with `runId`, `ts`, `type` and `data`.
- `Session.minutesSaved` is `estimateMinutes` over the weekly run's own searches, unit-price comparisons, cart writes and taste decisions. It is the same counting and the same constants, so there is one estimate, at two scopes: one run and the whole week.
- `DemoReport.timeSaved?: TimeSaved` feeds the demo summary line `time saved  ~N min this week (an estimate), from M steps Alfred took`.
- Stacked follow-up: the hero's tile and copy are the session's estimate ("≈", "about"); the line under them is the week's.
- Stacked follow-up: `GET /api/session` carries `timeSaved` for the week, and the phone hero shows `≈ N min saved this week · from M steps Alfred took`.

## Rules
- `count_from_trace_only`: each count maps to one trace record type (table in AGENT.md). A failed call, a failed script or a replayed write counts for nothing.
- `deal_check_is_not_a_search`: in a run that checks deals, each search is that deal check.
- `deal_check_daily_credit`: deal checks earn minutes once per wishlist item per day. A run's day is its simulated `params.now` when it has one, else its record time.
- `taste_not_credited`: a decision left to the user is counted, earns 0 minutes and is not one of Alfred's steps. It earns no unit-price credit either.
- `malformed_counts_nothing`: a record that is not an object, or has no data, is skipped and never throws.
- `estimate_labelled`: every place that shows the minutes says "estimate", "about" or "≈".

## Owned files
`src/domain/timesaved.ts`, `tests/timesaved.test.ts`, `tests/fixtures/timesavedtrace.jsonl`. Small edits:
- `src/agent/jobs/weekly.ts`, `tests/weekly.test.ts`;
- `src/commands/demo.ts` and `src/commands/demoweek.ts`: one summary line;
- `AGENT.md`: the constants table.
- Stacked follow-up: `src/server/timesaved.ts` (new; reads the last 7 days of trace files, keeping each file's counts keyed on its size and modified time, never throwing), plus small edits to `src/server/session.ts`, `src/server/http.ts`, `src/commands/start.ts` and `public/ui/mobile-today.js`.

## Tests
- The counts from a small fixture trace.
- A deal-check search is not also a search.
- The daily deal credit.
- The estimate equals the documented constants, and taste decisions earn 0.
- An empty trace gives 0.
- The summary line.
- Stacked follow-up: the week reader skips files older than 7 days and re-reads a grown file; `GET /api/session` carries `timeSaved` only when the dashboard knows the traces directory.

## Out of scope
Per-user calibration of the minutes, and money saved.
