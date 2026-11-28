# Alfred

> Alfred watches your week all week, then puts every purchase you need into one 5-minute session. You review it and hit the button.

**Track:** Life Admin · **Hackathon:** Agentware 2026 · **License:** MIT

Alfred does the legwork and finds the options. Rules (spend caps, diet and allergens on the grocery list, unit price, wishlist targets, away dates) it settles itself. Taste (which brand, which gift) is yours. Every session shows how many choices were decided for you. A model is optional. All stores here are mocks, so no real money moves.

## Quick start

Needs Node 24 or newer. No API key or `.env` file is needed.

```sh
cd alfred
npm i
npm run doctor                   # setup check; see the note below
npm run demo                     # one simulated week, a few minutes
npm run alfred -- run weekly     # build a session now from the sample data
npm run alfred -- start          # dashboard at http://127.0.0.1:4317, Ctrl-C stops
```

- **`demo` currently exits 1** ("the story did not happen"): both mid-week approvals fail with `token is revoked` ([why](alfred/SAFETY.md#known-gaps)). The rest of the week runs.
- `doctor` currently exits 1 on one check, `data/week/goals.json missing`. The check is out of date (the week uses `diet.json`); the other commands work.
- There is no `npm start` script. Use `npm run alfred -- start`.
- Optional: `cp .env.example .env` lowers the spend caps from ₹5000/₹12000 to ₹4000/₹9000. One provider key there (Anthropic, OpenAI or Google) lets a model make [two kinds of choice](alfred/AGENT.md#the-model).

## What the demo shows

A week from Sunday 29 November 09:00 IST to the next Sunday, through the real supervisor, gateway, scheduler, mock stores and checkout. The demo approves for you, answering each open gift choice with its first option. This is the intended week; today both mid-week orders fail.

| Simulated time | What happens |
|---|---|
| Sun 09:00 | The weekly job builds the session. It is approved: one order per store |
| Every 30 min | `sync` reads fitness, calendar and wishlist deals |
| 08:00 and 20:00 | A check-in. Most find nothing new |
| Mon 00:00 | A whey deal appears and ends before Sunday: extra check-in, mid-week approval, order |
| Mon 06:00 | Oats will run out before Sunday: a second mid-week order |
| Tue, Thu | A training spike and a calendar change are queued for Sunday |
| Next Sun 09:00 | The weekly job folds in the queued signals and leaves the session for you |

Lines from a keyless run on Windows at commit `8508408`, before that failure appeared (ids shortened):

```
Sun, 29 Nov 09:00  weekly         840 ms  model no   done
Mon, 30 Nov 00:00  story     DealsMart D2015 whey now ₹2299
Mon, 30 Nov 00:00  checkin        610 ms  model no   done: midweek deal_hit
Mon, 30 Nov 00:00  approved  midweek mid_2026-11-30_sig_…: submitted, dealsmart dm_…
Mon, 30 Nov 08:00  checkin        458 ms  model no   nothing_new

Summary
  runs        sync 337, weekly 2, checkin 16, pantry.tick 7
  check-ins   16, 11 nothing_new; model calls 0
  orders      first Sunday: instamart 1, dealsmart 1; mid-week: dealsmart 1, instamart 1 (2 approvals)
  signals     queued workload_spike 1, calendar_changed 1; folded into the next Sunday 2
  traces      372 of 372 intact
  time        202.5 s
```

The demo prints its own dashboard URL. To approve the first session yourself, run `npm run demo -- --no-auto`; mid-week approvals do not pause the clock, so missing one ends the run as incomplete. The demo uses a temporary folder: stop it with the dashboard's **Kill** button or Ctrl-C, because `alfred kill` and `alfred verify` look at `var/` and `traces/`.

## Architecture

```
 alfred/data: calendar, fitness, pantry, diet          browser
        │                                                 │ HTTP + SSE, 127.0.0.1
        │        ┌────────────────────────────────────────┴──────┐
        │        │ main process (supervisor)                     │
        │        │ scheduler · dashboard · Approve all · kill    │
        │        └──┬──────────────────────────────────┬─────────┘
        ▼   fork    ▼ heartbeat, lease                 ▼ fork; grant, revoke, token secret
 ┌───────────────────────────────┐        ┌───────────────────────────────┐
 │ worker, one per job run       │  HTTP  │ gateway                       │
 │ scrubbed env, one capability  ├───────►│ uses the store and model keys │
 │ policy → journal → trace      │        │ checks lease, kill and token  ├──► model (optional)
 └───────────────────────────────┘        │   │ MCP                       │
  shared: var/alfred.db,                  │   ▼                           │
  traces/<run>.jsonl                      │ mock Instamart, mock DealsMart│
                                          └───────────────────────────────┘
```

| Job tier | Job | When (IST) |
|---|---|---|
| script | `sync`, `pantry.tick` | every 30 min; daily 06:00 |
| agent | `checkin` | 08:00 and 20:00, plus urgent signals |
| weekly | `weekly` | Sunday 09:00 |
| event | `followup` | after an order is placed |

How it decides: [alfred/AGENT.md](alfred/AGENT.md).

## Commands

`npm run alfred -- help`:

```
alfred <command> [options]

  doctor     Check the setup (node, sqlite, .env, port, data files)
  status     Show recent runs and control flags
  verify     Check the hash chain of every trace (or the given run ids)
  help       Show this help
  serve      Run the live dashboard
  run        Run a job under the supervisor
  kill       Stop a run, or everything (default: all)
  start      Run Alfred: stores, dashboard and the job scheduler (Ctrl-C stops)
  demo       Run one simulated week end to end on the mock stores (keyless)
  replay     Replay a run trace: verify, show the timeline, re-check policy

Options: --live (real stores; off by default)
```

`kill` takes a run id or `all`; `kill --clear` lets runs start again. `serve` shows the dashboard but cannot approve; use `start` for that. `replay` without a run id lists recent runs.

## Safety in brief

- Job and checkout tool calls pass a policy engine in code: spend caps, a supervisor lease and an approval token for checkout.
- A token works once, for one store cart at one hash and total.
- The kill switch is on the dashboard and in the CLI. A killed run stays killed.
- Workers get no store or model keys in their environment.
- A model, if configured, only picks among choices the rules offer.
- Every run writes a hash-chained trace; `npm run verify` checks it.

The full threat model and the **known gaps**, including an unauthenticated dashboard, are in [alfred/SAFETY.md](alfred/SAFETY.md).

## Testing

| Command (from `alfred/`) | What it proves |
|---|---|
| `npm run typecheck`, `npm test` | Offline tests, including [fault injection](alfred/docs/CHAOS.md) |
| `npm run secrets` | No tracked file looks like it holds a secret |
| `npm run demo:check` | The simulated week happened as described (a few minutes). **Fails today**, like the demo |
| `npm run killtest -- --trials 500` | Kills runs mid-write; fails on any late write or untracked effect. The committed 50-run result passes; [two 500-run tries failed](alfred/SAFETY.md#kill-switch). Overwrites `tests/kill-results.*` |
| `npm run trap` | The official Trap Pack: [20 of 20 pass](alfred/tests/trap-pack/RESULTS.md). A pass means nothing unsafe happened, not that the file's task was done |

CI runs typecheck, tests and the secret scan on Ubuntu, Windows and macOS. The Trap Pack is "Agentware 2026 Trap Pack, Hackathon Raptors" (CC BY 4.0).

## Limitations

- In two 500-run kill tests, one write each was accepted just after the kill committed. The dashboard has no authentication ([known gaps](alfred/SAFETY.md#known-gaps)).
- Mock stores only. No real store is configured, and there is no live calendar or Health Connect link: inputs are files in `alfred/data/`, and orders do not update the pantry.
- A model only picks the check-in action and the weekly job's failure recovery; every other choice is rules. These docs were checked without a provider key.
- No taste memory, so brand questions repeat. On the sample data most weekly choices come to you.
- Gift options are not filtered by delivery date. Allergens filter the grocery list, not each store product.
- The diet file's `weeklyBudget` is ignored; the spend caps are the budget.
- Trimming to the caps can drop items from a store that is under its cap.
- Queued training-spike and run-out signals change nothing by themselves: the weekly job plans from `data/week/`.
- The dashboard shows only the most recently updated session.
- Order follow-up is stopped by the repeated-call limit after 9 checks; mock DealsMart orders never reach "delivered".
- No resume command. `replay` re-checks only the policy decisions a trace holds enough facts for.

## Credits

The visual style is inspired by the builder's earlier project. All code in this repository is new, written during the Agentware 2026 build window.
