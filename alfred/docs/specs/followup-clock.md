# Spec: the follow-up and the mock stores on the week's clock

Stacked on `docs/specs/followup-polling.md`, which publishes the clock (`clock_mark`) and adds
`followClock`.

## Goal

Delivery was decided on wall-clock time: the mock stores compared `Date.now()` with an order's
`createdAt`, which was a wall-clock stamp too, and the follow-up slept in real time (30 s × 20
polls). In the demo nothing was delivered during the simulated week ("Delivered 0 of 4"); in real
time an Instamart order needs 15 minutes, which the 10-minute follow-up never reached. Both must
run on one clock: simulated in the demo, real in `npm start`.

## Interfaces

- Mock store servers take `start({ …, now?: () => number })`; `InstamartStore` and `DealsMartState`
  take `now` as their last constructor argument, default `Date.now`. The gateway passes
  `followClock(() => db.getControl(CLOCK_MARK)).now`.
- DealsMart `order_status` adds `etaMinutes` and turns `DELIVERED` once its slowest item's
  `deliveryDays` have passed. Instamart `track_order` repeats its ETA as a top-level `etaMinutes`,
  which survives the gateway reading `status` as one string.
- `FollowUpOpts` gains `stop?: AbortSignal`; `sleep` is the job clock's.

## Rules

- `delivery_on_week_clock`: an order's `createdAt` and every delivery check use the store's `now`.
  Instamart delivers 15 minutes after the order, DealsMart after its delivery days.
- `followup_eta_wait`: the next round comes when the soonest open order is due by its store's
  `etaMinutes`, never sooner than `intervalMs` (30 s); with no ETA, every `intervalMs`.
- `followup_on_week_clock`: the follow-up waits with `followClock(...).sleep`, so it sleeps
  simulated time in the demo and holds while the week holds.
- `followup_poll_limit` (extended): when `stop` fires (10 s before the run's 30-minute deadline),
  open orders end `still_open` with this step, not `aborted`, and the run completes.
- At most 25 polls per order, so two orders stay inside the 60-call budget.

## Owned files

- `src/stores/instamart/store.ts`, `src/stores/instamart/server.ts`
- `src/stores/dealsmart/state.ts`, `src/stores/dealsmart/server.ts`
- `src/proc/gateway.ts` (one import, one argument), `src/agent/jobs.ts`, `src/agent/jobs/followup.ts`
- `tests/followup.test.ts`, `docs/specs/followup-clock.md`

## Tests

1. Rounds wait for the soonest store ETA, and never less than the interval.
2. A stopped follow-up reports open orders `still_open`, not `aborted`.
3. Both mock stores deliver on an injected clock set years from `Date.now()`.

## Out of scope

Following an order across runs (a DealsMart order in real time outlives the 30-minute run and ends
`still_open`), and real stores, which report their own status.
