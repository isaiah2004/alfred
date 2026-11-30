# Live monitor

## Goal
One screen shows, live while a run is going, the current step, the tool calls, the decisions and
the cost so far. That includes every Treg market-price call and every Keenable recipe read, each
with its outcome and its cost. The screen is What Alfred did: the right-hand rail on every page of
`/d`, and the Activity tab on `/m`. It redraws on every bus event (SSE), as before.

## Gaps found (before this change)
- A Treg call was told only by its verdict (`deal_vs_market`); its cost never showed, and a refused
  or capped call read as "treg didn't answer", or said nothing.
- A Keenable read (`recipe_read`, `recipe_unread`) had no sentence at all: neither its source (Keenable
  or the saved copy) nor its cost.
- Cost showed only on You, refreshed every 10 s, labelled "on AI" although it includes Treg and Keenable.
- No count of tool calls or decisions in plain words; only raw JSON on `/classic`.
- The page keeps the newest 300 events (about 9 s of a fast demo), so a paid call scrolled out at once.

## Interfaces
- `public/ui/paidcalls.js` (pure): `isPaid(tool)`, `paidOutcome(resultData)` → `ok | sample data |
  saved copy | no market check | refused | stopped | not read`, `callCost(resultData)`,
  `paidSentence(resultData, callData)`, `callName(tool)`, `keepsPaid(event)`.
- `public/ui/liverun.js` (pure): `liveRun(events, statusRuns, pinned)` → `{ runId, job, running, state, tone,
  partial, step, toolCalls, lastCall, rule, forYou, costUsd, paidUsd, totalUsd, paid: { text, state, here, ts } }`,
  or null before any run.
- `activitySteps(events, { pinned })`: paid events kept past the window are told too.
- `app-state.js`: `state.data.runs` (the `/api/status` runs) and `context().pinned`.

## Rules
- `paid_call_told`: every `treg.*` and `recipe.fetch` result becomes one row: what it priced or read,
  the outcome and the cost. It never reads as a store that did not answer.
- `paid_call_kept`: up to 180 paid-call events (a call, its result, its verdict) are kept after they leave the
  window; over the cap the oldest run's go together, so a call never outlives its result.
- `counts_in_view`: tool calls, decisions and the step come from the events in view. When the run's start has
  left the window they are labelled "(in view)", never shown as the whole run.
- `paid_line_scoped`: the paid-call line is labelled "Paid data" only for the watched run; one from an earlier
  run reads "Last paid call, <time>".
- A finished run shows its last step, or "Finished.", and its stored state (finished, stopped, blocked,
  failed safely, waiting for you), never a working label.
- `live_run_cost`: a run's cost so far is its stored `cost_usd`, which the gateway adds to for every
  model, Treg and Keenable charge; while that lags the trace, the paid calls in the trace count.
- The run watched is one still running, else the newest in view.

## Owned files
`public/ui/paidcalls.js`, `public/ui/liverun.js`, `tests/livemonitor.test.ts`, this spec.
Shared, small edits: `public/ui/activity-words.js`, `public/ui/app-state.js`,
`public/ui/mobile-activity.js`, `public/ui/mobile-activity.css`, `public/ui/mobile-you.js`.

## Tests
`tests/livemonitor.test.ts`: Treg and Keenable sentences for each outcome with cost; a pinned call
outlives the window without dropping older run summaries; the live run's step, tool calls,
decisions and cost rollup (lagging and stored).

## Out of scope
Server routes, the trace format and `/classic` are unchanged. The default week's story is unchanged.
