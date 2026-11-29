# Demo holds the final state (`alfred demo`)

## Goal
When the simulated week ends, `alfred demo` keeps the dashboard up on the final state instead of
exiting, so a judge watching `/m` or `/d` sees the story end calmly, not on "Can't reach Alfred".
It stops only on Ctrl+C. Tests and scripts that call `runDemo` return exactly as before.

## Interfaces
- `runDemo({ …, hold?: (r: DemoReport) => Promise<void> })`: opt-in, passed only by the `demo` CLI
  command. Without `hold`, nothing changes: `runDemo` stops Alfred, verifies traces, checks the week and
  returns.
- `PacedClock.end()`: time stops for good once the current step's gate lets go; that minute does not
  start. `PacedClock.held` resolves once it has stopped, and `done()` is then true.
- `startDashboard({ clock })` takes `Clock & { done?(): boolean }`: only a simulated clock that has stopped
  at the end of its week has `done`. `/api/status` adds `clock.done: true` then, and leaves it out otherwise.
- In `commands/demoweek.ts`, pure: `stepAllowed({ killed, waitUser, busy, heldOver })` (the gate's
  condition), `summaryLines(r)` (the printed summary) and `exitCode(r)` (0, 1 or 130).
- `simBadge(iso, done)` in `public/ui/format.js`: "Simulated week · done" when `done`.

## Rules
- `demo_hold_opt_in`: only `hold` turns the hold on. `scripts/demo-check.ts`, the kill test and the
  tests pass no `hold`, so their report, `checkWeek` and trace checks are unchanged.
- `demo_hold_freezes_time`: with `hold`, the end of the week calls `clock.end()`. The scheduler's next
  sleep never returns until `stop()` aborts it, so no tick and no scheduled or automatic run starts
  after the end, and the clock in `/api/status` stays still. An approval made on the dashboard during
  the hold still goes through and may start its follow-up run; that is the user's own action. The gate still waits for live runs before time stops, so the report is
  taken once they are done.
- `demo_hold_despite_kill`: a held week that is over lets time stop even while `kill_all` is on (for
  example, Alfred switched off during the final Sunday run), so the hold is still reached. Not held, or
  before the end, the switch pauses the week as before (`demo_kill_pauses`).
- `demo_hold_report_first`: with `hold`, traces are verified and the week is checked while Alfred is
  still up (time is frozen and no scheduled run is live), then `hold(r)` runs. The CLI prints the summary,
  then "The week is done. The dashboard stays open at <url>. Press Ctrl+C to stop.", and waits.
- `demo_hold_exit_code`: Ctrl+C during the hold stops everything cleanly through the same SIGINT handler
  and exits with the week's result, 0 or 1, not 130, because the week had already finished. Ctrl+C
  before the end skips the hold and exits 130 as before. These are the exit codes of
  `node src/cli.ts demo`; on Windows, `npm run demo` adds npm's own "Terminate batch job (Y/N)?" prompt
  on Ctrl+C. A second Ctrl+C while shutdown hangs is a separate follow-up PR.
- `demo_sigint_left_to_command`: with no active run, the supervisor's SIGINT handler raises SIGINT
  again only if no other handler is listening. On Windows a raised SIGINT is `TerminateProcess` (exit 1),
  which would cut off the demo's and `alfred start`'s own clean shutdown, and during the hold there is
  never an active run. On POSIX the change is invisible: the command's handler ran anyway.
- `demo_stop_already_aborted`: a signal that is already aborted when `runDemo` starts stops it at once
  (it used to wait for an `abort` event that never came, so the whole week ran).
- `demo_hold_kill_safe`: the kill switch during the hold has no live run to stop and the scheduler does
  not tick, so it changes nothing but the switch.
- The offline banner after Ctrl+C is unchanged: the server is gone then, so it is correct.

## Owned files
`src/commands/demo.ts`, `src/commands/demoweek.ts`, `src/server/http.ts` (one field),
`src/proc/supervisor.ts` (one condition), `public/ui/format.js`, `public/ui/app-state.js`,
`public/ui/mobile.js`, `public/ui/desktop.js`, `tests/demo.test.ts`, `tests/killswitch.test.ts`,
`docs/specs/demo-week.md` (Ctrl-C line), `README.md` (the Ctrl-C sentence).

## Tests
- An ended paced clock does not advance; its sleep rejects on abort, `held` has resolved, `done()` is true.
- A held week that ends with `kill_all` on still stops time and reaches its hold; otherwise the switch pauses.
- `exitCode` is 130 only with `interrupted`, else 1 with problems, else 0; the summary ends with the verdict.
- `runDemo` without `hold` returns; aborted before the end, it skips `hold` and reports `interrupted`.
- `/api/status` adds `clock.done: true` only once the clock is done; `simBadge` then reads
  "Simulated week · done", and the time otherwise.
- With no active run and another SIGINT handler, the supervisor does not raise SIGINT again; with no
  other handler it does.

## Out of scope
Restarting the week from the dashboard; any change to the offline banner.
