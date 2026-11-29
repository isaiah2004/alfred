# Demo week (`alfred demo`)

## Goal
One command, no key: a simulated week (Sunday 2026-11-29 09:00 IST to the next Sunday session) runs
through the real supervisor, gateway, mock stores, scheduler, check-ins, checkout and trace, in about
90 s, with the dashboard live. It prints a compact timeline and a summary, and exits 0 only if the story
in `scheduler.md` ("Simulated week") happened.

## Interfaces
- `commands/demo.ts`: `alfred demo [--speed N] [--no-auto]` (`npm run demo`). `runDemo({ speed, auto, varDir,
  print })` returns a `DemoReport` (counts below plus `problems: string[]`); the command and the test share it.
- Wiring reuses `startAlfred(cfg, { clock, actions })` (`commands/start.ts`) and
  `createCheckout({ supervisor, db, cfg })` (`agent/checkoutrun.ts`), on a fresh temp `var/` and traces
  dir, dashboard on port 0.
- `PacedClock(startIso, speed, gate)`: a `Clock` whose minute only ends once `gate(nextMs)` resolves and
  `ms / speed` real ms have passed since the last one (time lost to slow runs is made up later). So the
  week is never shorter than its runs, no cadence slot is skipped on a slow machine, and a pause holds
  simulated time still.

## Rules
- `demo_waits_for_runs`: the clock does not advance while a scheduled job (`sync`, `pantry.tick`,
  `checkin`, `weekly`) or a story step is in flight. Follow-ups and checkout runs do not hold it.
- `demo_kill_pauses`: while `kill_all` is on the clock stands still; clearing it resumes the week.
- `demo_price_reset`: before the supervisor starts, `D2015` is set back to ₹2799 in DealsMart's database;
  Monday 00:00 IST sets ₹2299, Thursday 00:00 IST restores ₹2799. Only the demo does this, never a job.
- `demo_escalates_urgent`: after a script run that wrote signals, an unhandled urgent signal calls
  `Scheduler.requestCheckin` (the scheduler keeps its debounce).
- `demo_auto_approve`: with auto on, the first Sunday session and each mid-week session get their pending
  taste decisions answered with the first option, then `approveAll` and `submit` through
  `SessionActions`. The next Sunday session is left ready for the user. With `--no-auto` the clock waits at
  Monday 00:00 IST until the user has approved the first session in the browser.
- `demo_story_checked`: exit 0 only if: an order at each store for the first Sunday, exactly one
  mid-week session for `D2015` with an order, a queued `calendar_changed` folded by the next Sunday,
  and every trace verifies. Otherwise exit 1 with each reason, unless `demo_kill_explained` covers it.
  Ctrl-C during the week stops everything and exits 130; after it, see `demo-hold.md`.
- `demo_orders_from_sessions`: orders are counted at the end from the saved sessions (the first
  `session_ready` and every `midweek_ready`), not from the demo's own approvals, so an approval made in
  the browser with `--no-auto` counts the same as an automatic one.
- `demo_kill_explained`: the demo notes when Alfred was switched off (`kill_requested`, `kill_all` seen
  on, or a run that finished `killed`), at simulated time. A check that kill made impossible is printed
  as a `kill switch` line, not a `PROBLEM`, and alone it still exits 0: the next Sunday's weekly run
  killed ("Alfred was switched off during Sunday's run. Nothing was saved, as designed. N orders from
  earlier in the week stand.", N = submitted orders); a store with no first-Sunday order after a kill at
  or before the Sunday approval (with `--no-auto`, before Monday 00:00 IST); the deal top-up missing
  after a kill during the deal; and an approval that failed with `kill_all` on and a kill stamped at the
  moment it was tried. A store with more than one order is never excused. A killed run's folds do not
  count. Anything else, such as a calendar change never queued or a broken trace, still fails.
  `checkWeek(facts)` in `commands/demoweek.ts` holds these rules, pure, for the tests.
- Output: one line per non-sync run (IST time, job, ms, model yes/no, outcome), syncs as a count per day,
  story events, then the summary: runs per job, `nothing_new` check-ins, model calls, orders per store,
  mid-week top-ups approved of staged, signals queued and folded, trace verify, total time.

## Data and one-line changes
- `data/week/pantry.json`: only rolled oats run out before Sunday (one pack clears Instamart's ₹99 minimum;
  a curd pack does not), so the deal stays the mid-week headline. `tests/pantry.test.ts` and
  `tests/signals.test.ts` assert the shipped sample, so their expected values follow it.
- `agent/jobs.ts`: the weekly job passes `params.now` to `loadWeekInputs`, so dated calendar overlays reach it.
- `commands/index.ts`: registers `demo`.
- `commands/start.ts`: `startAlfred` builds `createCheckout` after `supervisor.start()` (unless `actions` is
  injected), hands it to the dashboard and returns it, so `alfred start` and the demo approve through it.

## Owned files
`commands/demo.ts`, `commands/demoweek.ts`, `tests/demo.test.ts`, `scripts/demo-check.ts`, `data/week/pantry.json`, this spec; the one-line changes above.

## Tests
`tests/demo.test.ts` checks the paced clock, the order tally and `checkWeek` (a killed final Sunday
passes; a kill plus an unrelated failure still fails). `npm run demo:check` (`scripts/demo-check.ts`, kept out of
`npm test` for its length) runs `runDemo` at a very high speed in a temp dir and asserts: at least 300 sync runs,
14 or more check-ins with most `nothing_new`, exactly one mid-week session for `D2015`, one order per store
for the first Sunday, the calendar change queued then folded, every trace verified, no problems. It takes
as long as the week's ~360 worker forks (2–4 minutes).

## Out of scope
A model in the loop (no gateway model port yet), approving the second Sunday, real stores.
