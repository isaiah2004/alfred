# Checkout end to end

## Goal
**Approve all** places and follows real orders at the mock stores: through the supervisor's tokens,
a traced `ToolRunner` and the gateway. Three stacked PRs: store fields, checkout wiring, mid-week
routes.

## Interfaces
- `StoreConfig` capability gains optional `args`: fixed arguments the gateway adds to that call.
- `createCheckout({ supervisor, db, cfg, followUp? }): SessionActions` in `agent/checkoutrun.ts`
  (`proc/` may not import `agent/`). `alfred start` passes the result to the dashboard as `actions`.
  `followUp(sessionId)` defaults to `supervisor.startRun('followup', { sessionId })`; the job is
  registered by the jobs integration.
- `Supervisor.lease(runId)`: a gateway lease for a run the main process executes itself.
- `createSessionActions` gains optional `ordered(orderId, amount)`.
- `Db.addSpend(runId, orderId, amount)`, `Db.spendSince(iso)`, `Db.pendingMidweekSessions()`.
- `GET /api/session` also returns `midweek: Session[]`.

## Rules
- `store_fixed_args`: configured `args` win over the caller's, so no run can choose the delivery
  address or payment method. Address, payment and location live in `data/stores.json`.
- `order_status_string`: an `order_status` reply carries `status` as one lower-case string (a status
  object gives its `statusMessage`). A reply without one is `INTERNAL`.
- Each pick, approval and submit is its own `checkout` run with its own trace; picks and submits
  also get their own lease. Only the main process holds tokens; workers still cannot check out.
- The gateway alone consumes a token, in the tick it sends the order. The main process's policy only
  verifies it: consuming there too would make the gateway refuse every approved order.
- `kill_all`: with it on, nothing is picked, approved or ordered. A kill revokes tokens and leases,
  and the run ends `killed`.
- `spend_cap_week`: each placed order is recorded at its approved total; policy counts the last
  7 days. Picks and submits run one at a time, so two cannot both pass the cap.
- `followup_after_order`: a submit that placed at least one order starts one follow-up. Failing to
  start it is traced (`followup_not_started`) and never undoes an order.
- A pick searches the picked product's store first: policy writes only items priced by a store.
- A pending mid-week session has a `mid_` id and is neither `submitted` nor `killed`.

## Owned files
`domain/stores.ts`, `data/stores.json`, `proc/gateway.ts`, `proc/storereply.ts`,
`proc/supervisor.ts`, `agent/checkoutrun.ts`, `agent/checkout.ts`, `core/db.ts` (appends),
`server/session.ts`, `tests/storefields.test.ts`, `tests/approveall.test.ts`,
`tests/session.test.ts`, `docs/specs/combo-checkout.md` (token consumption), this spec.

## Tests
The real `Supervisor` and mock stores in a temp dir: approve then submit places one order per store;
a replayed token is refused; spend is recorded and capped; follow-up starts; a pick is written;
`kill_all` refuses. Gateway: configured address and location; string status. Routes: mid-week ids.

## Out of scope
Job registration, `alfred start`, listing mid-week sessions on the page, clearing `kill_all`,
spend for an order whose outcome is unknown.
