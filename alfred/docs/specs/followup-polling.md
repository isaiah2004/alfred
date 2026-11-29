# Spec: follow-up polling is not a loop, on one published clock

## Goal

The order follow-up polls `<store>.order_status` with the same arguments until an order arrives.
Policy counted those polls as a tool loop: after nine identical reads it denied the call with
tripwire `tool_loop`, so every default week ended with "I stopped a check that kept repeating
itself". Polling a status must be allowed; a real loop must still trip.

## Interfaces

- `ToolSpec.maxRepeats?: number` (`core/tools.ts`): identical calls one run may make before
  `tool_loop` trips. Only a `read` honours it; writes keep the policy's own limit.
- Store tools (`agent/storetools.ts`) set `maxRepeats: 60` on every `order_status`.
- The checkout starts `followup` with `params.budget` from its `JobDef`, so the runtime enforces
  the job's 60-call budget and its deadline, and with `params.now` on the week's clock.
- One clock for every process (`core/clock.ts`): `startAlfred` publishes its clock every 250 ms
  as a `ClockMark { simMs, wallMs, rate }` under the control key `clock_mark`. `nextMark(clock,
  prev)` measures `rate` between marks, so a held clock publishes 0. `followClock(read)` turns the
  latest raw mark back into a `Clock` in another process: `now()` extrapolates at most 1 s past the
  mark, and `sleep` re-reads the marks at least every second, so it holds while the owner holds.
  With no readable mark it is the real clock. The stacked PR makes the stores and the follow-up's
  waits use it.

## Rules

- `tool_loop` (changed): a write repeated more than `maxIdenticalCalls` times (3) trips, as before.
  A read trips past its own `maxRepeats`, or past `maxIdenticalCalls * 3` (9) when it has none, as
  before. Total calls still trip past `maxCallsPerRun`.
- `tool_budget` (unchanged) now applies to the follow-up: its 60 calls cap every poll together.
- The follow-up's deadline grows from 10 to 30 minutes, so a real-time Instamart order (delivered
  after 15 minutes) can be followed to the end.
- `clock_follows_owner`: a follower never runs ahead of a stalled owner by more than 1 s of its rate,
  and a missing or unreadable mark means real time.

## Owned files

- `src/core/tools.ts`, `src/core/policy.ts` (the rule above), `src/core/clock.ts`
- `src/agent/storetools.ts`, `src/agent/checkoutrun.ts`, `src/agent/registry.ts`, `src/commands/start.ts`
- `tests/polling.test.ts`, `tests/clock.test.ts` (new); `tests/approveall.test.ts` (the follow-up
  start now has a budget and the week's time)
- `docs/specs/followup-polling.md`

## Tests

1. A follow-up of 25 polls on one order, through the real store tools, runner and policy, ends
   delivered with no denial and no tripwire.
2. An identical `search` call in another run trips `tool_loop` on its tenth repeat.
3. An `order_status` poll past its own limit of 60 still trips `tool_loop`.
4. Approve all starts the follow-up with the `followup` budget, at the published clock's time.
5. A followed clock holds with its owner, extrapolates at the measured rate up to 1 s, is real time
   without a mark, and its sleep is short at a fast rate and holds while the owner holds.

## Out of scope

The mock stores deciding delivery on that clock, and the follow-up waiting on it: the stacked PR
`docs/specs/followup-clock.md`.
