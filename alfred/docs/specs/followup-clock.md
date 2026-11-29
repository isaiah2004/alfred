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
- `FollowUpOpts` gains `stop?: AbortSignal`, `now?: () => number` and `calls?: number` (the run's
  tool-call budget); `sleep` is the job clock's.
- The follow-up's `order_status` and `followup_poll_limit` steps carry `dueAt`, the ISO time the
  store's ETA points to on the job's clock, when the store gave one.
- The gateway's store-call wrapper moves to `proc/storereply.ts` as `callStore`, unchanged, to keep
  `gateway.ts` under 300 lines.

## Rules

- `delivery_on_week_clock`: an order's `createdAt` and every delivery check use the store's `now`.
  Instamart delivers 15 minutes after the order, DealsMart after its delivery days.
- `followup_eta_wait`: the next round comes when the soonest open order is due by its store's
  `etaMinutes`, never sooner than `intervalMs` (30 s); with no ETA, or one that is not finite,
  every `intervalMs`. A DealsMart order with no items has no delivery days, so it is due at once.
- `followup_on_week_clock`: the follow-up waits with `followClock(...).sleep`, so it sleeps
  simulated time in the demo and holds while the week holds.
- `followup_poll_limit` (extended): when `stop` fires (10 s before the run's deadline), open orders
  end `still_open` with this step, not `aborted`, and the run completes. A kill or abort during a
  followed sleep ends them `aborted` at once.
- The follow-up's deadline grows from 10 to 30 minutes, so a real-time Instamart order (delivered
  after 15 minutes) can be followed to the end. **Budget change.**
- `followup_poll_cap`: at most 25 polls per order, and never more than `floor(calls / orders)`, so
  every order's polls fit in the run's 60-call budget (three orders get 20 each).

## Owned files

- `src/stores/instamart/store.ts`, `src/stores/instamart/server.ts`
- `src/stores/dealsmart/state.ts`, `src/stores/dealsmart/server.ts`
- `src/proc/gateway.ts` (one import, one argument, the call wrapper moved out), `src/proc/storereply.ts`
- `src/agent/jobs.ts`, `src/agent/jobs/followup.ts`, `src/agent/registry.ts` (the follow-up deadline)
- `tests/followup.test.ts`, `docs/specs/followup-clock.md`

## Tests

1. Rounds wait for the soonest store ETA, and never less than the interval; an endless ETA is none.
2. A stopped follow-up reports open orders `still_open`, not `aborted`, with the time each is due;
   an order whose store gives no ETA has no due time.
3. Both mock stores deliver on an injected clock set years from `Date.now()`.
4. Three orders under a 60-call budget are polled 20 times each; one order still gets 25.
5. A kill during a real followed sleep, on a held clock, ends the order `aborted` within a second.

## Out of scope

Following an order across runs (a DealsMart order in real time outlives the 30-minute run and ends
`still_open`), and real stores, which report their own status.
