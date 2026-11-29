# Spec: follow-up polling is not a loop, on one published clock

## Goal

The order follow-up polls `<store>.order_status` with the same arguments until an order arrives.
Policy counted those polls as a tool loop: after nine identical reads it denied the call with
tripwire `tool_loop`, so every default week ended with "I stopped a check that kept repeating
itself". Polling a status must be allowed; a real loop must still trip.

## Interfaces

- `ToolSpec.maxRepeats?: number` (`core/tools.ts`): identical calls one run may make before
  `tool_loop` trips. Only a `read` honours it, and only in a run whose `PolicyContext.polling` is
  set. The runtime sets `polling` for the `followup` job alone; writes keep the policy's own limit.
- Store tools (`agent/storetools.ts`) set `maxRepeats: 60` on every `order_status`.
- The checkout starts `followup` with `params.budget` from its `JobDef`, so the runtime enforces
  the job's 60-call budget and its deadline, and with `params.now` on the week's clock, which the
  supervisor's run summary reads as `startedAt`.
- One clock for every process (`core/clock.ts`): `startAlfred` publishes its clock every 250 ms
  as a `ClockMark { simMs, wallMs, rate }` under the control key `clock_mark`. `nextMark(clock,
  prev)` measures `rate` between marks, so a held clock publishes 0. `followClock(read)` turns the
  latest raw mark back into a `Clock` in another process: `now()` extrapolates at most 1 s past the
  mark, and `sleep` re-reads the marks at least every second, so it holds while the owner holds.
  A mark is checked with zod (times in `[0, 8.64e15]`, rate in `[0, 1e9]`) and is used only while
  it is at most 2 s old. With no readable, fresh mark it is the real clock, so a dead owner freezes
  no follower. A followed time is clamped to `[0, 8.64e15]`. The publisher starts before the
  supervisor, swallows a failed write, and is the first thing `stop()` clears. The stacked PR makes the stores and the follow-up's
  waits use it.

## Rules

- `tool_loop` (changed): a write repeated more than `maxIdenticalCalls` times (3) trips, as before,
  whatever its `maxRepeats`. In the follow-up a read trips past its own `maxRepeats`; anywhere else,
  or with none, past `maxIdenticalCalls * 3` (9), as before. A prompt-injected run cannot poll. Total calls still trip past `maxCallsPerRun`.
- `tool_budget` (unchanged) now applies to the follow-up: its 60 calls cap every poll together.
- `clock_follows_owner`: a follower never runs ahead of a stalled owner by more than 1 s of its rate,
  and a missing, unreadable, out-of-range or stale (over 2 s) mark means real time.

## Owned files

- `src/core/tools.ts`, `src/core/policy.ts` (the rule above), `src/core/clock.ts`
- `src/agent/storetools.ts`, `src/agent/checkoutrun.ts`, `src/agent/runtime.ts` (`polling` only), `src/commands/start.ts`
- `tests/polling.test.ts`, `tests/clock.test.ts` (new); `tests/approveall.test.ts` (the follow-up
  start now has a budget and the week's time)
- `docs/specs/followup-polling.md`

## Tests

1. A follow-up of 25 polls on one order, through the real store tools, runner and policy, ends
   delivered with no denial and no tripwire.
2. An identical `search` call in one run trips `tool_loop` on its tenth repeat.
3. An `order_status` poll past its own limit of 60 still trips `tool_loop`.
4. Outside the follow-up, an `order_status` poll trips on its tenth repeat.
5. A write with `maxRepeats: 60`, in the follow-up, still trips on its fourth identical call.
6. Approve all starts the follow-up with the `followup` budget, at the published clock's time.
7. A followed clock holds with a live held owner, extrapolates at the measured rate up to 1 s, is
   real time without a mark or with a stale or out-of-range one, never gives a time `Date` cannot
   hold, and its sleep is short at a fast rate and holds while the owner holds.

## Out of scope

The mock stores deciding delivery on that clock, the follow-up waiting on it, and its longer
deadline: the stacked PR `docs/specs/followup-clock.md`. Until that lands, a follow-up started with
its budget stops at the 10-minute deadline, about when its 20 real-time polls would have ended.
