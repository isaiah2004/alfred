# Chaos fixes

## Goal
Fix the six bugs `tests/chaos.test.ts` found (see `docs/CHAOS.md`), turning each `todo` into a passing test.

## Interfaces
- `core/runner.ts`: `maybeSent(error): boolean`, true for `TIMEOUT`, `ABORTED`, `BUDGET_DEADLINE`,
  `UNAVAILABLE` and `INTERNAL` unless `details.sent === false`. `agent/checkout.ts` uses it for checkout.
- `core/tools.ts`: `hints(args, signal?)` gets the run signal; `PolicyHints.unpricedReason?: string`.
- `core/policy.ts`: `evaluate(…, approvalToken?, signal?)` passes the signal to `hints`.
- `proc/gatewayclient.ts`: a refused connection is `UNAVAILABLE` with `details: { sent: false }`.
- `proc/supervisor.ts`: `chaosHandles(runId?)`, a test-only view of the gateway process, its URL and a worker.

## Rules
- `write_maybe_sent_unknown`: a write whose attempt may have reached the store, or that was acted on, is
  journaled `unknown`, never `failed`. Errors tagged `sent: false` and refusals stay `failed`.
- `hint_honours_run_signal`: the cart read behind a write's hints stops when the run's signal aborts.
- `unpriced_names_cause`: an `unpriced_item` denial caused by a failed cart read names that error.
- `crash_revokes_tokens`: a worker that exits unexpectedly leaves no active approval token of its run.
- `ipc_send_closed_ok`: an IPC send on a closing channel is not an error (gateway and worker).

## Owned files
`core/runner.ts`, `core/tools.ts`, `core/policy.ts` (one line), `agent/storetools.ts`, `agent/checkout.ts`,
`proc/gatewayclient.ts`, `proc/supervisor.ts`, `proc/worker.ts` (one line), `tests/chaos.test.ts`, `docs/CHAOS.md`.

## Tests
The six chaos `todo`s become tests, plus: row 5b's order stays tracked in the journal, DealsMart is never
asked in either kill case, and the hanging-read run ends `failed_safe` within its deadline plus 1 s.

## Out of scope
Restarting or announcing a dead gateway.
