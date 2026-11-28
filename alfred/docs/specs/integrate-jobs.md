# Integrate the scheduled jobs (I1)

## Goal
The scheduled jobs run through the real path: scheduler → supervisor → worker → policy → trace,
inside their budgets, each ending in one `run_finished` summary. `alfred start` runs it all.

## Interfaces
- `agent/runtime.ts`: `interface JobEnv { db: Db; dataDir: string; caps: Caps }`, built by the worker.
  `db` is opened on `cfg.dbPath` for local tables only (signals, sessions, control); stores stay behind
  `rt.call`. `type Job = (rt: AgentRuntime, env: JobEnv) => Promise<JobResult>`. `JobResult` gains
  optional `usedModel`, `signalsIn`, `signalsOut` and `outcome: 'nothing_new'`. `rt.budget` is the parsed
  `params.budget`. `WorkerStart.cfg` gains `dataDir`.
- `agent/jobs.ts`: `sync`, `pantry.tick`, `checkin`, `weekly`, `followup` (`params.sessionId`), `dealwatch`
  and `cartchurn`. `signalStore(db)` maps rows with `Signal.safeParse` and drops rows that fail.
- `proc/worker.ts`: `WorkerEvent` gains `{ kind: 'summary'; summary: RunSummary }`, sent at start (with the
  job's tier from `JOB_DEFS`) and again with the job's final counts.
- `proc/supervisor.ts`: when a run ends, publishes `run_finished { job, tier, startedAt, ms, usedModel, outcome,
  signalsIn, signalsOut }`. `startedAt` is `params.now` (simulated) or the real start; `ms` is the elapsed time.
  `outcome`: `killed`; `failed` for `failed_safe` and `blocked_by_policy`; else the job's `nothing_new` or `done`.
- `commands/start.ts`: `alfred start` runs the supervisor, the dashboard (`actions` injectable, left to I2) and
  a `Scheduler` on `realClock`. Ctrl-C stops all three. `alfred kill --clear` clears `kill_all`.

## Rules
- `budget_first_step`: with `params.budget`, the first trace step is `budget`. An invalid budget fails the run.
- `budget_deadline`: past `deadlineMs` the runtime aborts the job; the run ends `failed_safe` with code `BUDGET_DEADLINE`.
- `tool_budget`: a policy rule; the call after `toolCalls` calls is denied.
- `nothing_new`: a check-in that found no unhandled signal reports outcome `nothing_new`.
- `kill_clear_resumes`: clearing `kill_all` (dashboard or CLI) sets `scheduler` back to `on`; the scheduler
  publishes `scheduler_resumed` and starts due jobs again.
- `escalation_keeps_slot`: an escalated check-in does not write `last_run:checkin`.
- `cadence_valid`: an `every` of 0 or less, or an empty `daily`, throws `INVALID_ARGS` when the scheduler is built.
- `model_env_in_config`: provider keys are read in `config.ts`, not in `proc/model.ts`.
- `secrets_all`: `npm run secrets` scans every tracked file.

## Owned files
`agent/jobs.ts`, `agent/runtime.ts`, `proc/worker.ts`, `proc/supervisor.ts`, `proc/scheduler.ts`, `proc/model.ts`,
`commands/start.ts`, `commands/kill.ts`, `commands/run.ts`, `tests/jobs.test.ts`, `tests/integration.test.ts`.
One-line appends: `core/errors.ts` (`BUDGET_DEADLINE`), `core/policy.ts` (`tool_budget`), `commands/index.ts`,
`server/http.ts` (clear resets `scheduler`), `config.ts` (`apiKeyFor`), `package.json` (`secrets --all`).

## Tests
Every `JOB_DEFS` entry has a job; `tool_budget` denies and the call before is allowed; a run past its deadline
ends `BUDGET_DEADLINE` with `budget` as its first step; an escalated check-in keeps the next slot; bad cadences
throw. End to end with the real `Supervisor`, mock stores and a manual clock: scheduled `sync` and `checkin` run,
`checkin` reports `nothing_new`, `run_finished` arrives, a kill pauses the scheduler and clearing it resumes.

## Out of scope
A gateway model port (none exists yet, so every job uses its keyless fallback), checkout approval actions
(I2), escalation from new urgent signals, taste memory from `taste_rules`, `alfred demo`.
