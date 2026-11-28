# Escalate urgent signals

## Goal
An urgent signal (a deal ending before Sunday, a staple running out soon) must not wait up to 12 hours for
the next check-in slot. `Scheduler.requestCheckin` exists with its debounce; nothing called it yet.

## Interfaces
- `proc/escalate.ts`: `escalateUrgent({ bus, db, requestCheckin }): Escalator`, with
  `Escalator { readonly pending: number; stop(): void }`. `db` is the `unhandledSignals` and `getControl`
  slice of `Db`; `requestCheckin` is `Scheduler.requestCheckin`.
- `commands/start.ts`: `startAlfred` builds it next to the scheduler, returns it as `escalations`, and stops it
  first in `stop()`. So it works in `alfred start` and in `alfred demo`.

## Rules
- `escalate_urgent`: on bus event `run_finished` with `tier: 'script'` and `signalsOut > 0`, if any unhandled
  signal has `urgent: true` and `at` after the `last_escalation` control (or there is none), call
  `requestCheckin('<n> urgent signal(s): <kinds>')`. The scheduler still applies `escalation_debounced`.
- A request that fails is published as `scheduler_error`; it never throws into the bus.
- `pending` counts requests still starting, so a paced clock can wait for the extra check-in to begin.

## Owned files
`proc/escalate.ts`, `tests/escalate.test.ts`, this spec. Shared: three lines in `commands/start.ts`.

## Tests
Urgent signal after a script run asks once and `pending` returns to 0; a non-urgent signal, a run with no new
signals, or an agent-tier run asks nothing; a signal older than the last escalation asks nothing, a newer one
asks; a failed request becomes `scheduler_error`.

## Out of scope
Changing the debounce, escalating from non-script runs, the check-in itself.
