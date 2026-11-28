# Kill write race

## Goal
`npm run killtest -- --trials 500` reported one write accepted after a kill took effect. Make the
gateway's write timestamp honest, so that no accepted write can carry a time after a kill's
`effectiveMs`.

## Cause
The gateway read the run state and `kill_all`, then read the clock for `WriteRecord.acceptedMs`.
A kill committed by another process in that gap was missed by the check, yet the stamp came after
the kill's `effectiveMs`. The write was decided on a state from before the kill, but recorded as if
it was accepted after.

## Interfaces
- `GatewayOptions.clock?: () => number`: the monotonic clock for `WriteRecord` times, default
  `monotonicMs`. Tests inject one to commit a kill at an exact point.

## Rules
- `write_stamped_before_check`: `acceptedMs` is read before the run state and `kill_all` are read,
  with no `await` between the stamp, the check and the send. A kill committed before the stamp is
  visible to the check (SQLite WAL: a read that starts after a commit sees it), so a write accepted
  with `acceptedMs` after a kill's `effectiveMs` is impossible unless the check itself is broken,
  which the kill proof still detects.
- The bytes of a write accepted just before a kill still reach the store after it. That is closed by
  the lease revoke aborting in-flight requests and by the journal marking them `unknown`; the
  reconciliation counts them as "in-flight landed".

## Owned files
`proc/gateway.ts`, `tests/gateway.test.ts`, `scripts/killtest.ts` (report wording),
`docs/specs/processes.md` (one line). The 500-trial `tests/kill-results.*` are
not committed here (over the PR size limit); their summaries are in the PR.

## Tests
`tests/gateway.test.ts`: a kill committed at the instant the write is stamped refuses that write
and nothing reaches the store. It fails with the old order. `npm run killtest -- --trials 500`
passes twice.

## Out of scope
Making the store itself check the kill state.
