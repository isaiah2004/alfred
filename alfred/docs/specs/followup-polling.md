# Spec: follow-up polling is not a loop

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
  the job's 60-call budget and its deadline.

## Rules

- `tool_loop` (changed): a write repeated more than `maxIdenticalCalls` times (3) trips, as before.
  A read trips past its own `maxRepeats`, or past `maxIdenticalCalls * 3` (9) when it has none, as
  before. Total calls still trip past `maxCallsPerRun`.
- `tool_budget` (unchanged) now applies to the follow-up: its 60 calls cap every poll together.
- The follow-up's deadline grows from 10 to 30 minutes, so a real-time Instamart order (delivered
  after 15 minutes) can be followed to the end.

## Owned files

- `src/core/tools.ts`, `src/core/policy.ts` (the rule above)
- `src/agent/storetools.ts`, `src/agent/checkoutrun.ts`, `src/agent/registry.ts`
- `tests/polling.test.ts` (new), `tests/approveall.test.ts` (the follow-up start now has a budget)
- `docs/specs/followup-polling.md`

## Tests

1. A follow-up of 25 polls on one order, through the real store tools, runner and policy, ends
   delivered with no denial and no tripwire.
2. An identical `search` call in another run trips `tool_loop` on its tenth repeat.
3. An `order_status` poll past its own limit of 60 still trips `tool_loop`.
4. Approve all starts the follow-up with the `followup` budget.

## Out of scope

Waiting on the simulated clock and deciding delivery on it: that is the stacked PR
`docs/specs/followup-clock.md`.
