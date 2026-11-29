# Processes

## Goal
Keep credentials away from the agent, and make every store effect stoppable from outside it.

## Gateway (`proc/gateway.ts`)
- Reads `data/stores.json`. Starts each mock store in-process on a free port; connects to a real
  store's URL only under `--live`. A `mockModule` must name one of the two built-in mock stores,
  imported statically; tests inject a start function instead.
- Credentials come from `process.env[tokenEnv]` (mock stores have a development default).
- Serves `POST /call { tool: "<store>.<capability>", args }` on loopback. The caller sends its run
  id and a per-run capability secret, never a store token.
- A call is forwarded only under a lease granted to that run, valid for `LEASE_MS`. Revoking is
  sticky and aborts the run's in-flight upstream requests.
- A write also needs the run to be `running` and `kill_all` off, checked in the database in the
  same tick the write is accepted, after the write is stamped (`write_stamped_before_check`). Accepted writes are logged as `WriteRecord`s,
  timed on a monotonic clock all processes share, so they can be ordered against a kill.
- Checkout also needs a single-use approval token matching the cart read from the store just then.
- A config that marks `checkout` below `irreversible`, or a cart write as `read`, is refused.

## Store tools (`agent/storetools.ts`)
- One `ToolSpec` per configured capability, named `<store>.<capability>`, kind from the config.
- Cart contract: `update_cart` replaces the cart with `items`, each carrying `spinId` or
  `productId` and a `quantity`. `get_cart` is normalized by the gateway into a `StoreCart`.
- `update_cart` and `clear_cart` commit only if the cart read back is exactly what was asked.
- Prices for cap checks come only from store responses. An item without one is denied
  (`unpriced_item`). Checkout's amount and cart hash come from the cart read from the store.

## Supervisor and worker (`proc/supervisor.ts`, `proc/worker.ts`)
- The supervisor alone forks: one gateway, and one worker per run with an allowlisted environment.
- `worker_prebooted` (`proc/spares.ts`): two spare workers are kept booted (node plus modules, ~400 ms
  each), so a run starts in a ready process. A spare is forked like any worker (allowlisted environment)
  and has no run id, capability, config, caps or lease until its start message; it serves one run only.
  `kill('all')` kills every spare in its first, synchronous step, and none is forked while `kill_all` is
  on: the pool refills on the first run after the flag clears. `stop()` first closes the pool, so a run
  started while stopping is refused and no spare outlives it. A spare that lost its channel is killed
  and replaced by a fresh fork. The database-only kill steps live in `proc/killrequest.ts`.
- A worker heartbeats; each heartbeat renews its lease while the run is `running`. Silence lets
  the lease lapse, so writes stop on their own.
- A worker runs one job from `agent/jobs.ts`. Jobs act only through `rt.call(name, args, why)`,
  record `rt.step()`, and honour `rt.signal`. A worker cannot authorise a checkout.

## Kill switch
`kill(runId | 'all', trigger)`, in this order:
1. set `killed` in SQLite (sticky); `all` also latches `kill_all`;
2. revoke approval tokens;
3. revoke gateway leases, aborting in-flight store requests;
4. set the `scheduler` control to `paused`;
5. ask the worker to stop, allowing `COOPERATIVE_STOP_MS`;
6. kill its process tree if it is still alive;
7. mark in-flight intents `unknown`;
8. append a `kill` record to the run's trace and publish `run_killed`.

After a revoke of `all` the gateway grants no lease until `kill_all` is `off` again. `alfred kill`
marks the runs `killed` itself, so it works with no supervisor up. A triggered kill that fails is
published as `kill_failed`.

Triggers: `kill_all` set to `on` (the dashboard button) and runs marked `killed` in the database
(`alfred kill`), both polled every 250 ms; and SIGINT, which kills the supervisor's active runs.

## Reconciliation and kill proof (`core/reconcile.ts`, `scripts/killtest.ts`)
- A stopped run's cart in a store must equal what its last committed write asked for (the starting
  cart if none), or what a later write of unknown effect asked for. Anything else is an untracked
  effect.
- A write whose read-back is cut off is `unknown`, never `failed`.
- `Supervisor.readCart`, which the reconciliation uses, is a proof-only read on the kill report
  path: it bypasses `ToolRunner` (no policy, trace or journal) and no job may call it. It reads only
  once `kill_all` is off.
- `npm run killtest -- --trials N --seed S` (default 500) starts N `cartchurn` runs on the mock
  Instamart and kills each at a random moment by `alfred kill`, the `kill_all` control or SIGINT;
  some workers ignore the stop request. It records stop time, writes accepted after the kill took
  effect, the reconcile result and the trace check, writes `tests/kill-results.md` and
  `tests/kill-results.json`, and exits non-zero on any violation.

## Tests
`tests/gateway.test.ts`, `tests/supervisor.test.ts` and `tests/killswitch.test.ts`, against the fake
MCP store in `tests/helpers/fakestore.ts` for the gateway and the shipped mock stores for the rest.

## Out of scope
Minting approvals, the spend ledger, clearing `kill_all`, store-specific logic, the dashboard.
