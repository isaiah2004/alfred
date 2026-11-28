# Weekly run

## Goal
One unattended run goes from trigger to a `ready` Sunday session with no human: load the week,
build needs, search stores, plan carts, write carts, save the session. Every step, adjustment and
decision is a trace step with a reason. It never checks out (that waits for Approve all).

## Interfaces
- `domain/week.ts` (pure): `buildNeeds(inputs, ingredients, stages)` returns `{ diet, needs, adjustments }`.
  Order: `fitnessTargets` → `pantryNeeds` → `dietNeeds` → `calendarAdjust` → `stages.extraNeeds`
  (`wishlistNeeds`, and `giftNeeds` over `upcomingOccasions`, each returning needs and adjustments). `Stages<I>` has the exact
  signatures of `fitness.ts`, `pantry.ts`, `nutrition.ts` (`isPerishable`), `diet.ts` and
  `calendar.ts`; `WEEK_STAGES` is the real set.
- `domain/schedule.ts` (pure): `nextRun(nowIso, slot = { weekday: 0, hour: 9 })` is the first slot in
  IST (UTC+05:30, no DST) strictly after `now`; `isDue(lastRunIso, nowIso)` is true when no run has
  happened or the slot after the last run has passed; `weekStartAfter(nowIso)` is the next Monday (IST).
- `agent/inputs.ts`: `loadWeekInputs(dataDir, weekStart, parsers)` reads `week/calendar.ics`,
  `fitness.json`, `pantry.json`, `diet.json`, `wishlist.json`, `people.json` and `nutrition.json`.
  `parsers` = `{ ics, nutrition }`; `WEEK_PARSERS` is `parseIcs` + `parseNutrition`. Missing wishlist or
  people is an empty list. Any other missing or broken file throws `ToolError('INVALID_ARGS')`
  whose message starts with the file name.
- `agent/normalise.ts`: `toCandidates(storeId, result)` maps one store's search result to
  `Candidate[]` (Instamart variations; DealsMart products) and counts dropped malformed listings.
  Instamart product ids are `spinId`, matching the gateway's cart normalisation (so the planned
  cart hash equals the store cart hash); `skus` maps spinId to the skuId its `update_cart` needs.
  `cartArgs(cart, skus)` builds that store's `update_cart` arguments, one entry per product.
- `agent/jobs/weekly.ts`: `weeklyJob(rt, deps)` with `rt = { runId, signal, call, step }` and deps
  `{ weekStart, loadInputs, stages, planner?, sink, caps, memory, recover? }`. `planner` defaults to
  `domain/cartplan.ts`; `recover` takes a `RecoveryView` and defaults to `offlineRecover` from
  `agent/planner.ts` (pass `makeRecover(...)` for the model). Returns `{ state, reason, sessionId? }`.

## Rules
- Grocery needs go to `instamart`, wishlist and gift needs to `dealsmart`, via `rt.call('<store>.search')`.
- A final search or cart-write failure asks `recover(view)`; each answer is a `recovery` step.
  `retry` retries up to 2 more times. `skip_item` and `substitute` (no alternatives at search
  time) skip the need with a `need_skipped` step; `ask_user` also adds a pending taste decision.
  A failed cart write without a stop leaves that store out with a `cart_skipped` step.
- `stop_run` ends the run (`blocked_by_policy`, or `killed` if aborted) without saving a session.
- An aborted `rt.signal` stops before the next step and never saves a session.
- Session: status `ready`, `comboHash` over the written carts, minutes saved = 3 per auto decision
  + 1 per taste decision (a rough, documented estimate). Run state `awaiting_approval`.

## Owned files
This spec, `src/domain/{week,schedule}.ts`, `src/agent/{inputs,normalise}.ts`,
`src/agent/jobs/weekly.ts`, `src/commands/demo.ts`, `tests/weekly.test.ts`; one-line appends to
`agent/jobs.ts` and `commands/index.ts` once they exist.

## Tests
Stage order and adjustments; inputs (happy, optional missing, broken file named); `nextRun`/`isDue`
boundaries; normalise per store; full run with carts, hashes and trace steps; search failure skips
one need; `POLICY_DENIED` stops; abort saves nothing.

## Out of scope
Checkout and tokens (feature 10), the gift delivery-date shortlist inside the job (12),
the supervisor scheduler loop, the dashboard.
