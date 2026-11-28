# Scheduler: jobs on cadences, signals, check-ins

## Goal
Alfred runs all week as a set of jobs on different cadences. Cheap deterministic scripts run often and
write **signals**. A model-backed **check-in** runs twice a day for at most 2 minutes, and only does real
work when there are unhandled signals. The Sunday session and order follow-up stay as they are. Every
run goes through the same supervisor → worker → policy → trace path, and the kill switch pauses all of it.

## Job tiers
| Job | Tier | Cadence (IST) | Model | Budget (deadline / tool calls / tokens) |
|---|---|---|---|---|
| `sync` (runs `fitness.sync`, `calendar.sync`, `deals.watch` as steps) | script | every 30 min | never | 20 s / 20 / 0 |
| `pantry.tick` | script | daily 06:00 | never | 10 s / 0 / 0 |
| `checkin` | agent | daily 08:00 and 20:00, plus escalations | optional, keyless fallback | 120 s / 30 / 4000 |
| `weekly` | weekly | Sunday 09:00 | optional | 300 s / 120 / 8000 |
| `followup` | event | after a submit with at least one `submitted` store | never | 600 s / 60 / 0 |

`sync` batches three scripts into one run (one worker fork per tick) so a simulated week stays fast. Each
script is its own `rt.step('script', { name, ms, signals })`, so the timeline still shows each one.
Scripts only read: a script-tier run that calls a `write` or `irreversible` tool is refused by policy
rule `script_read_only`.

## Interfaces
- `domain/schedule.ts` (extend, pure): `type Cadence = { every: number } | { daily: Array<[number, number]> } | { weekly: [number, number] }`
  (minutes; `[hour, minute]`; `[weekday, hour]`, all IST); `nextDue(cadence, lastIso | undefined, nowIso): string`;
  `due(cadence, lastIso, nowIso): boolean`. Keep `nextRun`, `isDue` and `weekStartAfter`. The next time is the
  first slot strictly after the last run; `every` slots count from IST midnight, so a late run does not shift
  later ones. With no last run, `every` is due now and a slot cadence waits for the first slot from this minute on.
- `agent/registry.ts`: `export interface JobDef { name: string; tier: 'script' | 'agent' | 'weekly' | 'event'; cadence?: Cadence; budget: { deadlineMs: number; toolCalls: number; tokens: number } }`
  and `export const JOB_DEFS: JobDef[]` (the table above). Job functions stay in `agent/jobs.ts`
  (`jobs: Record<string, Job>`, from the supervisor PR); a test checks every `JobDef` has a job.
- `core/clock.ts`: `interface Clock { now(): number; sleep(ms: number, signal?: AbortSignal): Promise<void> }`,
  `realClock`, and `SimClock(startIso, speed, base = realClock)` where one real ms is `speed` simulated ms and
  `sleep` waits in simulated time (tests pass a fake `base`). Jobs get the time through run `params.now` (ISO), never from `Date.now()`,
  so a simulated week is reproducible.
- `proc/scheduler.ts`: `class Scheduler { constructor({ startRun, db, clock, defs, publish }); start(); stop(); tick(); requestCheckin(reason) }`.
  `startRun(job, params, trigger): Promise<{ runId, done }>` is the shape of `Supervisor.startRun`; `publish` is
  `bus.publish`. Every simulated minute it starts each due job with `startRun(name, { now, budget }, 'schedule')`
  (`now` is that minute), at most one run per job at a time. While `kill_all` is on it starts nothing and publishes
  one `scheduler_paused` event; it resumes when the flag clears, setting the `scheduler` control back to `on` and
  publishing one `scheduler_resumed`. Clearing the kill from the dashboard or `alfred kill --clear` also resets that
  control. Last-run times live in `control` as `last_run:<job>`, written once a scheduled start succeeds; an
  escalated check-in never writes it, so it cannot use up a slot. An `every` of 0 or less, or an empty `daily`,
  makes the constructor throw `INVALID_ARGS`. `alfred start` runs the supervisor, the dashboard and the scheduler
  on `realClock`; Ctrl-C stops all three. A failed start publishes `run_start_failed` and is tried again
  the next minute; a failed tick publishes `scheduler_error`.
- **Escalation:** a new signal with `urgent: true` calls `requestCheckin`, which starts `checkin` with trigger
  `escalation`. Debounce: at most one extra check-in per 2 simulated hours (`control` key `last_escalation`). A
  request during a live check-in or a kill waits for it to clear; further requests meanwhile are debounced. Each
  outcome is an `escalation` event with `rule` `escalate_checkin` or `escalation_debounced`.
- **Budgets:** the worker gets the JobDef budget in `params.budget`; the runtime enforces it (deadline:
  abort with `BUDGET_DEADLINE`, and the run ends `failed_safe`; tool calls: policy rule `tool_budget`) and writes it
  as the first trace step `budget`. An invalid budget fails the run before the job starts.
- **Job dependencies:** the worker builds a `JobEnv { db, dataDir, caps }` for each job; `db` serves local tables only
  (signals, sessions, control). Signal rows are parsed with `Signal.safeParse`; a row that fails is dropped.
- **Run summary:** every run ends with bus event `run_finished { job, tier, startedAt, ms, usedModel, outcome, signalsIn, signalsOut }`
  in simulated time: `startedAt` is `params.now`, `ms` the elapsed time. The supervisor publishes it from the
  worker's last `summary` message; `outcome` is `killed`, `failed` (`failed_safe`, `blocked_by_policy`), `nothing_new`
  (a check-in with no unhandled signal) or `done`. The timeline reads these.

## Signals
Table `signals(id TEXT PRIMARY KEY, at TEXT, kind TEXT, source TEXT, key TEXT UNIQUE, data TEXT, urgent INTEGER, handled_at TEXT, handled_by TEXT)`.
`key` dedupes (for example `deal_hit:<productId>:<endsAt>`). `domain/signals.ts` holds the zod schema with
`kind` one of `deal_hit`, `calendar_changed`, `workload_spike`, `runs_out_before_sunday`.
`Db` gains `addSignal` (ignores a duplicate key, returns whether it was new), `unhandledSignals()`, `markSignal(id, handledBy)`.
- Script jobs take `(rt, { sink, dataDir })`: the runtime exposes no database, so `sink` is the
  `addSignal`, `getControl` and `setControl` slice of `Db`. "Now" and "today" are `params.now` and its IST date.
- `fitness.sync`: reads the mock feed `data/feed/fitness.json` (records with `date` up to today) and stores them
  (`control` key `fitness_days`); `workload_spike { date, exerciseMinutes, meanMinutes }` when a day's `exerciseMinutes`
  is over 1.5 times the mean of the days in the 7 calendar days before it (needs at least 3 of them).
- `calendar.sync`: parses `data/week/calendar.ics` plus overlays `data/feed/calendar-YYYY-MM-DD.ics` dated up to today
  (a later file wins for the same event id), diffs event ids and dates against the last snapshot (`control` key
  `calendar_snapshot`, `{ rev, events }`): `calendar_changed { added, removed, changed }`, key `calendar_changed:<rev>:<hash>`.
  The first snapshot is the baseline and signals nothing. A file that is not a complete calendar fails the script.
- `deals.watch`: wraps the existing `dealWatch` and signals only hits at or under the target:
  `deal_hit { productId, storeId, price, endsAt? }`. `endsAt` is the optional ISO time on the store's search row;
  without one the key ends in the price. `urgent` when `endsAt` is after now and before the next Sunday 09:00.
- `pantry.tick`: `runs_out_before_sunday { ingredientId, daysLeft }` when `daysLeft` is under the days to the next
  Sunday 09:00, `urgent` when it is at least 2 days under; one per ingredient per Sunday.

## Check-in (`agent/jobs/checkin.ts`)
1. Read unhandled signals. None: one step `nothing_new` and finish. **No model call.**
2. For each signal a deterministic rule lists the allowed actions; the model (if any) only chooses among
   them, seeing ids, enums and numbers:
   - `midweek` only if waiting loses something: a `deal_hit` ending before next Sunday, or
     `runs_out_before_sunday` with `daysLeft` under the days to Sunday. Rule `wait_loses_value`.
   - `queue` (add to Sunday: `handled_by = 'queued'`; `weekly` folds queued signals into its needs) is always allowed.
   - `note` (trace only) is always allowed.
3. `midweek` builds a small `Session` (id `mid_<IST date>_<signalId>`, status `ready`, one need) with the existing `searchQuery`,
   `decide` and `planCarts`, writes its store cart with `update_cart`, and stops. Approval and submit use
   the same per-store token flow (`SessionActions`) as the Sunday page. **The check-in never checks out.**
4. Keyless fallback: `midweek` when allowed; else `queue` for `calendar_changed` and `workload_spike`; else `note`.
5. The model sees `{ signalId, kind, urgent, allowed, daysToSunday }` (zod, strict). A timeout (5 s), an invalid
   or disallowed answer, or no model gives the fallback (rule `checkin_fallback`). A `midweek` that stages no cart
   (no candidate, target missed, store error) queues the signal instead (`midweek_failed`).
6. Budget inside the job: 120 s deadline and 30 tool calls (both injectable). Past either: step `budget_exhausted`,
   the rest stay unhandled. An abort (`rt.signal`) stops before the next call. Last step `checkin_done { usedModel, handled }`.

Interfaces owned by (c), in `domain/checkin.ts` (signal types and data shapes come from `domain/signals.ts`):
- `interface SignalStore { unhandled(): Signal[]; queued(): Signal[]; mark(id, handledBy: 'queued' | 'midweek' | 'noted' | 'weekly') }`.
  (b)'s `Db` needs `queuedSignals()` (rows with `handled_by = 'queued'`) behind `queued()`.
- `deal_hit` may also carry `wishId` and `query` (from `dealWatch`): search needs a query, and the wish id keeps a
  folded deal from duplicating its wishlist need. Without `endsAt` a deal never allows `midweek`.
- A mid-week `runs_out_before_sunday` buys one pack (`need_mid_<ingredientId>`) at Instamart.
- `weekly` takes an optional `signals: SignalStore`: queued `calendar_changed` drops its `removed` event ids from the
  calendar input (added and changed events arrive through the calendar loader:
  `loadWeekInputs(dataDir, weekStart, parsers, now?)` merges the same dated overlays as `calendar.sync` when `now` is
  given, so the caller passes the run's `params.now`), queued `deal_hit` adds a wishlist
  need, and each queued signal is marked `weekly` once the session is saved. Step `signals_folded`.

## Simulated week (`alfred demo`)
`SimClock` from Sunday 2026-11-29 09:00 IST, at a speed where 7 days take about 90 s of real time. The demo data guarantees:
a deal ending Wednesday (urgent signal, escalated check-in, mid-week approval, auto-approved in demo mode),
a workload spike on Tuesday (queued), a calendar change on Thursday (queued), most check-ins `nothing_new`,
then the next Sunday session.
- The deal is whey (`D2015`): its catalog row ends it on 2026-12-02 23:59 IST, at ₹2799, above the wishlist target.
  On Monday the runner drops it to ₹2299 with DealsMart's admin `set_price`, and restores ₹2799 once it has ended.
  The store keeps the override in its database, so a rerun restores the price first.
- The Thursday overlay adds guests on Saturday 2026-12-12, in the week the 2026-12-06 session plans.
`npm run demo` prints a compact timeline, and the dashboard shows it live.

## Timeline panel
`GET /api/timeline?since=` returns `run_finished` events. The dashboard draws one row per job: a bar per run
(start and duration), coloured by outcome, with a dot when `usedModel`. Text through `textContent` only.

## Work split (one PR each, at most 300 lines)
- (a) cadences, `registry.ts`, `core/clock.ts`, `proc/scheduler.ts`, escalation (`tests/scheduler.test.ts`).
  Budget enforcement and job registration are wired at integration.
- (b) signals table and schema, `fitness.sync`, `calendar.sync`, `pantry.tick`, the `deals.watch` wrapper, the `sync` job, feed data.
- (c) the `checkin` job, and `weekly` folding in queued signals.
- (d) the timeline route and panel.
- (e) `alfred demo` fast-forward and demo data (after the gateway and supervisor land).

## Out of scope
Real Health Connect or calendar APIs, push notifications, more than one household.
