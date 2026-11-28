# Spec: order follow-up

**Feature 13.** After "Approve all" submits one order per store, Alfred follows each order
unattended until it is delivered or cancelled, and records every status change.

## Goal

Given the store results of a session, poll each submitted order through the gateway until it
reaches a terminal status, and report what happened to each one.

## Inputs

- `rt: Rt`, the job runtime. Defined in `src/agent/jobs/followup.ts` as the slice this job uses:
  `call(name, args, why)` returning `{ ok, result } | { ok: false, error: { code, message } }`,
  `step(title, data)`, `signal`, and `runId`. The real runtime is not merged yet; tests use a fake.
- `results: StoreResult[]` from `domain/schemas.ts`.
- `opts: { maxPolls, intervalMs, sleep? }`. `sleep` defaults to `core/util.ts` `sleep`.

## Outputs

`Promise<Array<{ storeId, orderId, final, polls }>>`, one entry per followed order, in input order.
`final` is `delivered`, `cancelled`, `still_open` or `aborted`. `polls` counts calls made.

## Rules

- Only results with `status === 'submitted'` and an `orderId` are followed. Others are ignored.
- Each round polls every open order concurrently, through `rt.call('<storeId>.order_status', { orderId }, why)`.
- The status is read from a string `status` field of the result. Otherwise it is `unknown`.
- `rt.step('order_status', { storeId, orderId, status })` is recorded only when the status changes.
- `delivered` and `cancelled` are terminal: the order stops being polled.
- Rule `followup_poll_limit`: after `maxPolls` rounds, open orders stop with `final: 'still_open'`
  and a step `followup_poll_limit` is recorded for each.
- Rule `followup_tool_error`: a failed call counts as a poll, is recorded as a step
  `followup_tool_error` with its error code, and never throws.
- Honour `rt.signal`: once aborted, no further calls are made, and each open order reports
  `final: 'aborted'`. Waits between rounds use `sleep(intervalMs, signal)`; an abort during a wait
  is not an error.

## Owned files

- `alfred/src/agent/jobs/followup.ts`
- `alfred/tests/followup.test.ts`
- `alfred/docs/specs/order-followup.md`
- one appended line in `alfred/src/agent/jobs.ts`, only if that file exists on `main` (it does not
  at the time of writing, so this line is not added)

## Tests

Fake `rt` with scripted statuses per store, injected `sleep`:

1. Two stores both reach `delivered`.
2. Only status changes produce `order_status` steps.
3. The poll limit gives `still_open`.
4. A tool error is recorded with its code and polling continues.
5. `failed`, `handed_off` and other non-submitted results are ignored.
6. An abort stops polling and reports `aborted`.

## Out of scope

Registering the job with the runtime, real store calls, retries with backoff, and notifying the
user. Those belong to the supervisor and gateway branches.
