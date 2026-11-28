# Run replay

## Goal
`alfred replay <runId>` lets a judge read one run from its trace: is the chain intact, what happened, and would today's policy decide the same way. It is offline and reads only; no store, model or token is touched.

## Interfaces
- `alfred replay [runId|path] [--json]`. Without a run id it lists the 10 most recent runs from the agent database.
- `commands/replay.ts`: `replay(args, cfg?, out?)`; wiring and printing only.
- `core/recheck.ts`: `recheckPolicy(records, tools)` returns one `same`, `differs` or `not_rechecked` result per `policy` record, keyed by `seq`.
- Today's tool table is `storeTools` over `data/stores.json`, with a gateway that refuses every call.

## Rules
- `chain_first`: `verifyTrace` runs first and its result heads the output. A broken chain is still shown, marked untrusted.
- `rules_from_trace`: `registered_tools_only`, `schema`, `tool_loop` and `tool_budget` depend only on the recorded calls, the `budget` step and today's code. The real `PolicyEngine` replays them in call order; any change of rule or verdict is `differs`.
- `kind_changed`: a recorded rule that today's tool kind can no longer reach (say `read_ok` for what is now a write) is `differs`.
- `no_guessing`: every other decision depends on live facts the trace does not hold (kill switch, run state, cost, quarantine, prices, lease, caps, approval token) and prints "not re-checkable". So does a call whose decision cannot be paired with certainty.
- `no_store_calls`: tool `hints` are removed before evaluation.
- `terminal_safe`: long values are cut, and control and format characters are replaced, so trace text cannot steer the terminal.
- `exit_code`: 1 for a missing trace, a broken chain or any `differs`; 2 for bad usage; otherwise 0.

## Owned files
`src/commands/replay.ts`, `src/core/recheck.ts`, `tests/replay.test.ts`, this spec, and one appended line in `src/commands/index.ts`.

## Tests
A trace from the real runner replays clean; a hand-written trace shows matching and differing decisions; an edited or malformed line fails; the run list is capped at 10.

## Out of scope
Recording more policy inputs in the trace, re-running tools or models, and detecting records cut from the end of a trace.
