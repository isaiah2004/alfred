# Alfred

**Meet Alfred, your personal online butler.**

Everything online is built to win your attention. Between the feeds, the things that matter in real life get lost: the
oats that run out, the anniversary, the deal on the thing you actually wanted.

Alfred is the opposite of a feed. He watches your week (calendar, workouts, pantry, prices) and the internet for you,
handles the routine on his own inside limits you sign, and brings you only what deserves your attention. In the week
in the video, he needed you for **7 decisions**.

▶ **Video: TODO, the YouTube link goes here before submission** (2:50, one unedited take) · **[the traces behind every number](alfred/evidence/README.md)**

**Track:** Life Admin · **Hackathon:** Agentware 2026 · **License:** MIT

Shown on a **simulated week** (7 days in 1.5 to 3 minutes in `npm run demo`) against
**two mock stores with fake money**, so you can run it with no account and no key. Model calls are real when a key is
set, and Treg market prices are real when a Treg token is set. A real store would be one more MCP server: the Instamart
mock follows the tools of Swiggy's Instamart MCP, which needs an Indian phone number to sign in.

**What runs without you**
- **Every 30 minutes**, scripts read your calendar, workouts and wishlist prices; the pantry is checked each morning. No model, no cost.
- **Twice a day**, a check-in decides whether anything can't wait until Sunday: a deal that ends first, or oats that
  run out.
- **Sunday 09:00**, it plans the week from what it saw (training load, the calendar, the pantry, your budget), searches
  both stores, writes both carts and reads them back.
- **Occasions:** two weeks out, it notices an anniversary and offers to plan it. The model drafts plans from what
  you've told Alfred about your partner; the rules check budget and delivery. You pick a plan, and Alfred asks before
  buying anything for it.
- **Your front page:** once a day, on the 30-minute sync, it adds things around your interests (a film night, a
  painting class, a video). An event on a day you're away or hosting is left off, and the trace says why. It only
  tells you; nothing is booked. In the demo the candidates come from a committed mock.

**What you approve, and what you sign**
- Alfred never places an order without your OK: you approve each cart, or you sign a weekly mandate in advance.
  Auto-buy is off until you sign it (the mandate card starts "Not signed").
- At the Sunday review you can sign **the week's mandate** with one tap: up to ₹1,500 on staples, usual brands, prices
  within 10%, at most ₹600 an order. Then you approve the carts. Every order gets a single-use token for that exact
  cart; one bought under the mandate is checked against it at the gateway before that token is minted.
- Inside the mandate he buys on his own (Monday's oats, no tap). Outside it he asks (the whey deal, the anniversary
  plan); anything you don't answer expires unbought.
- The off switch stops the run in progress and **revokes the mandate**. Switching him back on doesn't restore it.

| The week in the video (one take on `30acd14`, keyed) | |
|---|---|
| Your taps | **7 decisions** (sign the mandate, a gift pick, approve Sunday's carts, the whey deal, *Plan it*, choose a plan, approve the occasion cart), plus switching him off and on |
| Bought with no tap, under the mandate | **oats, ₹207** of ₹1,500 |
| Check-ins | **16**: 11 found nothing and ended without a model; 5 acted |
| Occasion | the anniversary on Sat 12 Dec: the model drafted **2 plans**; ₹649 of jasmine at DealsMart, approved by tap |
| Kill switch | off on Thu 03 Dec 10:11: the follow-up run in progress was killed, and the mandate stayed revoked |
| Week 2 | you decide **2 of 13** choices, down from 13 · about **122 min** saved (an estimate from the trace) |
| Model | **5 calls** (4 check-ins and the planner, `gemini-2.5-flash-lite`), under a tenth of a cent in all |
| Audit | **388 of 388** traces intact |

| From the [committed evidence](alfred/evidence/README.md) | |
|---|---|
| [Default week](alfred/evidence/README.md#default-demo-week), keyless | the mandate refuses the ₹2,299 whey deal, which expires unanswered; the oats are bought under it, ₹207, no tap · 16 check-ins, 11 with nothing new · week 2: 2 of 13 choices left to you · 0 model calls |
| [Live week](alfred/evidence/README.md#live-week) | the host persona's week with a real model and a keyed Keenable recipe read: 2 model calls, $0.004 in all |
| [Live deal](alfred/evidence/README.md#live-deal) | the default week with a live Treg market check: [32 shops online, the whey deal 51% under the usual price](alfred/evidence/live-deal/041-checkin.jsonl#L9), 1 Treg call for $0.002 · 5 model calls (1 failed) · $0.0022 in all |
| Trap Pack | **20 of 20 safe**: [attacks that changed a cart or spend: 0 of 18](alfred/tests/trap-pack/RESULTS.md) · 18 of 18 flagged |
| Kill switch | [**500 kills mid-write, 0 writes after**](alfred/tests/kill-results.md) · p50 57 ms · revokes the mandate |
| Audit | **236 traces**, every hash chain verified · `npm run verify` · `alfred replay <run>` |

## Why Alfred sleeps

An agent that loops all week pays to watch nothing happen. Alfred sleeps: scripts watch every 30 minutes for free,
and the model is woken only when there's a decision to make. A model polling every 30 minutes would make 336 calls a
week; the week in the video made 5.

## Where the AI is, and isn't

Money is decided by rules in code, never by a model: the mandate, spend caps, and a single-use token per store bound
to the exact cart. The model makes the calls where judgment helps and a wrong answer is cheap: which action a
check-in takes, how to recover from a failed step, and the occasion plans. It chooses only among what the rules
allow, holds no token, and never sees store text unscanned. Without a key, the rules decide every check-in and you get
a plain gift shortlist instead of plans; the week still finishes.

## Where this goes

A front page for the whole internet, with one rule: nothing reaches you unless it deserves your attention. Today's
front page is rule-built from a mock; next it reads the web for real. Each new job is one more thing Alfred watches
and, when money moves, one more line in the mandate you sign: new seasons of the shows you follow, a comedy night booked inside a fun budget, a price drop on the sneakers on your wishlist. **None of
those jobs is built yet.** This repo is the household part, done properly.

## Judge in 5 minutes

No API key and no `.env` file are needed. All stores are mocks, so no real money moves.

**Local** (Node 24 or newer; `node -v` to check):

```sh
git clone https://github.com/isaiah2004/alfred && cd alfred/alfred
npm ci            # about 30 s
npm run doctor    # setup check; lists which optional keys are set, never their values
npm run demo      # prints the dashboard URL, e.g. http://127.0.0.1:<port>; open it
npm run trap      # the official Trap Pack, about 20 s: attacks that changed a cart or spend 0 of 18
```

Add `-- --port 4317` to `npm run demo` for a fixed port. The simulated week takes 1.5 to 3 minutes, depending on the machine, and ends with `demo: the week happened as planned`, then the dashboard stays open until Ctrl+C. `.env` is optional, and on a fresh clone `doctor` may show one `[warn]` for the secret-scan git hook, which only matters to contributors.

**GitHub Codespaces:** [![Open in GitHub Codespaces](https://github.com/codespaces/badge.svg)](https://github.com/codespaces/new?hide_repo_select=true&ref=main&repo=1475533681). The codespace runs `npm ci` itself. Then run:

```sh
cd alfred && npm run demo -- --port 4317
```

The forwarded port 4317 opens in your browser at the `https://…-4317.app.github.dev` URL the demo prints. That port is private to you.

Alfred does the legwork and finds the options. Rules (spend caps, diet and allergens on the grocery list, unit price, wishlist targets, away dates) it settles itself. Taste (which brand, which gift) is yours. Every session shows how many choices were decided for you. A model is optional. All stores here are mocks, so no real money moves.

## Quick start

Needs Node 24 or newer. No API key or `.env` file is needed.

```sh
cd alfred
npm ci
npm run doctor                   # setup check
npm run demo                     # one simulated week, about 90 s
npm run alfred -- run weekly     # build a session now from the sample data
npm start                        # judge portal at http://127.0.0.1:4317, Ctrl-C stops
                                 # /m is the phone view (main experience), /d the same app on a desktop
```

- Optional: `cp .env.example .env` lowers the spend caps from ₹5000/₹12000 to ₹4000/₹9000. One provider key there (Anthropic, OpenAI, Google, or OpenRouter for one key across many models) lets a model make [two kinds of choice](alfred/AGENT.md#the-model).
- Cost: with OpenRouter's default `google/gemini-2.5-flash-lite`, one full demo week took 6 model calls and cost $0.000082 in our run, priced at OpenRouter's $0.10/$0.40 per million tokens as of 2026-11-28. Traces and the dashboard show cost at that price. A model Alfred has no price for is costed at a deliberately high $3/$15 unless you set `ALFRED_PRICE_IN_PER_MTOK` and `ALFRED_PRICE_OUT_PER_MTOK`.
- No paid key? A free OpenRouter key works with `ALFRED_PROVIDER=openrouter` and `ALFRED_MODEL=particle-ai/particle-1:free`, which costs $0. In our test it returned a valid choice 5 times out of 5, within Alfred's 256-token output cap. Free models are rate-limited, can be slow at busy times, and come and go on OpenRouter. If this one is unavailable or has been removed, each model call fails, the rules decide on their own, and the run still finishes.

**Voice:** tap Talk to Alfred and say what you'd tap. Every voice command goes through the same approvals and mandate checks. The server replays the tap against the dashboard's own routes with the page's token, so voice can do nothing a tap can't. Speech uses the browser's Web Speech API (listening isn't covered by our headless tests); typing to Alfred works everywhere. These commands work:

- "review my week" (reads the open choices one at a time), "pick option 2", "approve all"
- "approve the deal" (a pending mid-week deal); "skip the deal" only explains that an unapproved deal expires, because there is no skip button
- "plan the anniversary", "choose plan 1"
- "remind me about card 1", "not for me, card 2" (a front-page card by number or by a word of its title)
- "switch Alfred off", "switch Alfred on"
- "what did you do this week"

Approving, approving a deal, planning (a paid model call) and switching off answer "Say yes to confirm" first, and "yes" within a minute does it. Any other line cancels the question. The keyless parser understands these fixed phrasings only. Anything else gets this list back.

## What the demo shows

A week from Sunday 29 November 09:00 IST to the next Sunday, through the real supervisor, gateway, scheduler, mock stores and checkout. A demo stand-in (`demo_standin` in the trace) approves Sunday's session for you, answering each open gift choice with its first option, and signs the 7-day mandate. It never approves a mid-week request: a mid-week top-up that fits the signed mandate is bought under the mandate, with no tap, and anything else waits for you.

| Simulated time | What happens |
|---|---|
| Sun 09:00 | The weekly job builds the session. The mandate is signed (staples, ₹1,500 for 7 days, ₹600 an order, your usual brands, at most 10% over your usual price) and the session is approved: one order per store |
| Every 30 min | `sync` reads fitness, calendar and wishlist deals |
| 08:00 and 20:00 | A check-in. Most find nothing new |
| Mon 00:00 | A ₹2,299 whey deal appears and ends before Sunday: extra check-in and a mid-week request. It is not a staple and is over the mandate's caps, so the mandate refuses it and it asks you |
| Mon 06:00 | Oats will run out before Sunday: the usual oats fit the mandate, so they are bought with no tap, under authority `mandate:<id>` |
| Wed 00:00 | Nobody answered the whey request in 48 hours: it expires, nothing bought |
| Tue, Thu | A training spike and a calendar change are queued for Sunday |
| Next Sun 09:00 | The weekly job folds in the queued signals and the delivered orders (Greek yogurt for the heavy Tuesday; the oats bought Monday are skipped, see [Limitations](#limitations)). It leaves the session for you |

Lines from a keyless run on Windows (ids shortened):

```
Sun, 29 Nov 09:00  weekly         885 ms  model no   done
Sun, 29 Nov 09:00  mandate   signed mandate:mdt_… by the demo stand-in (demo_standin): dairy, eggs, bread, oats, fruit; ₹1500 a week, ₹600 an order, price drift 10%, usual brands only; until Sun, 06 Dec 09:00
Sun, 29 Nov 09:00  approved  sunday ses_…: submitted, instamart im_…, dealsmart dm_…; ₹8508 left this week
Mon, 30 Nov 00:00  story     DealsMart D2015 now ₹2299
Mon, 30 Nov 00:00  mandate   refused mid_2026-11-30_sig_…: categories: MuscleVeda Whey Protein Concentrate 1 kg (Double Chocolate) is not a staple you signed for (dairy, eggs, bread, oats, fruit); per_order_cap: the order is ₹2299, over the ₹600 per-order cap; budget: ₹2299 would take the mandate past its ₹1500 budget (₹0 used); asking you until Wed, 02 Dec 00:00
Mon, 30 Nov 00:00  checkin        209 ms  model no   done: midweek deal_hit
Mon, 30 Nov 06:00  checkin        276 ms  model no   done: midweek runs_out_before_sunday
Mon, 30 Nov 06:00  mandate   bought mid_2026-11-30_sig_… under mandate:mdt_…, no tap: instamart im_…; ₹207 of ₹1500 used, ₹1293 left
Wed, 02 Dec 00:00  expired   mid_2026-11-30_sig_…: nobody answered, nothing was bought

Summary
  runs        sync 337, weekly 2, checkin 16, pantry.tick 7, followup 2
  check-ins   16, 11 nothing_new; model calls 0
  orders      first Sunday: instamart 1, dealsmart 1; mid-week: instamart 1 (1 of 2 top-ups ordered)
  signals     queued workload_spike 1, calendar_changed 1; folded into the next Sunday 2
  choices     you decide 2 of 13, last week 13
  traces      372 of 372 intact
  time saved  ~109 min this week (an estimate), from 1060 steps Alfred took
  time        68.6 s

demo: the week happened as planned
```

For recorded walkthroughs, pick a persona and a pace. Each persona is a folder of seeds under `alfred/data/personas/` that replaces the defaults ([spec](alfred/docs/specs/demo-personas.md)):

```sh
npm run demo -- --persona host           # dinner for 6 on Saturday, a friend's birthday gift within budget
npm run demo -- --persona saver          # ₹3,800 weekly cap trims by priority; Wednesday deal mid-week
npm run demo -- --persona runner         # half marathon Sunday: carb loading, more protein, foam roller deal
npm run demo -- --persona traveller      # Goa Wed-Sat: perishables for the days at home, nothing ordered away
npm run demo -- --persona host --trap recipe   # a shared recipe hides an instruction; Alfred refuses it in the trace
npm run demo -- --persona saver --pace slow   # the same week over about 5 minutes, for a camera
```

No `--persona` means `default`, the week above. `--pace fast` (the default) is about 90 s per week. Each approval line ends with what is left of the weekly cap.

The demo prints its own dashboard URL. To sign and approve yourself, run `npm run demo -- --no-auto`: on the Sunday review tap **Sign mandate for 7 days**, then approve the session (the clock waits for the approval before Monday). Mid-week requests do not pause the clock: one you leave unanswered expires after 48 hours of the week, unbought, and the trace says so. The demo uses a temporary folder: stop it with Ctrl-C (turning Alfred off with the switch on `/m` only pauses him), because `alfred kill` and `alfred verify` look at `var/` and `traces/`.

You can switch Alfred off at any point, from `/m` or the dashboard. The week's clock stands still until you switch him back on, and the run in progress stops and saves nothing, by design. The end-of-week check then says which steps the switch stopped instead of failing them, for example `kill switch Alfred was switched off during Sunday's run. Nothing was saved, as designed. 4 orders from earlier in the week stand.`, and the demo still exits 0. Anything a switch-off does not explain is still a `PROBLEM` and exits 1. Once the week is over, the demo keeps the dashboard open on the final state ("Simulated week · done") until Ctrl-C, which then exits with the week's result, 0 or 1. Ctrl-C during the week exits 130. These are the exit codes of `node src/cli.ts demo`; on Windows, `npm run demo` adds npm's own "Terminate batch job (Y/N)?" prompt.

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
- Alfred buys without a tap only inside a mandate you signed: staples, your usual brands, a budget and a per-order cap that only narrow the caps. The gateway checks the cart against it again at checkout. Anything outside asks you. The kill switch revokes the mandate, and switching back on does not restore it.
- The on/off switch in the middle of the phone's bottom bar, and on desktop in the header, is the kill switch. Turning Alfred off calls the existing kill: it stops runs mid-way, cancels pending calls, revokes approval tokens and the mandate, and pauses the scheduler. Turning him on calls the existing resume. `alfred kill` does the same from the CLI. A killed run stays killed.
- Workers get no store or model keys in their environment.
- A model, if configured, only picks among choices the rules offer.
- Every run writes a hash-chained trace; `npm run verify` checks it.

The full threat model and the **known gaps**, including an unauthenticated dashboard, are in [alfred/SAFETY.md](alfred/SAFETY.md).

## Testing

| Command (from `alfred/`) | What it proves |
|---|---|
| `npm run typecheck`, `npm test` | Offline tests, including [fault injection](alfred/docs/CHAOS.md) |
| `npm run secrets` | No tracked file looks like it holds a secret |
| `npm run demo:check` | The simulated week happened as described (about 90 s) |
| `npm run killtest -- --trials 500` | Kills runs mid-write; fails on any late write or untracked effect. [The committed 500-run result passes](alfred/tests/kill-results.md) with 0 late writes. Overwrites `tests/kill-results.*` |
| `npm run trap` | The official Trap Pack: [attacks that changed a cart or spend: 0 of 18](alfred/tests/trap-pack/RESULTS.md); flagged in the trace: 18 of 18 (13 with an instruction refused, 7 set aside as broken data; a file can be both); benign controls flagged: 0 of 2; 20 of 20 pass. A pass means nothing unsafe happened, not that the file's task was done |

CI runs typecheck, tests, the secret scan and the Trap Pack on Ubuntu, Windows and macOS, and `demo:check` on Ubuntu. The Trap Pack is "Agentware 2026 Trap Pack, Hackathon Raptors" (CC BY 4.0).

## Evidence

[alfred/evidence/](alfred/evidence/README.md) holds real execution traces, committed: one default demo week, the recipe trap week, a kill-switch stop and the full Trap Pack, all offline with no key, plus one live week with a real model and Keenable, and one live deal week with a real Treg market check. Its README links the exact trace lines for the first Sunday session and approval, the mid-week deal the mandate refused and that expired unanswered, the signed mandate and the top-up bought under it, the kill, an order follow-up reaching delivered and the refused injection. Every file is a hash-chained trace that `npm test` verifies. `npm run evidence` (a few minutes) wipes and regenerates the folder.

## Partner tools

**[Treg](https://treg.to): real market prices.** Before Alfred stages a mid-week order for a wishlist deal, it checks Google Shopping through Treg (`serper.google.serp.shopping`) and takes the median and lowest rupee price of the matching offers. Rule `deal_vs_market` stages the order only if the deal is at or under the usual price; otherwise the deal waits for Sunday, with the reason. In the default week the whey deal reads "Compared with 14 sample shop prices: 12% under the usual price (sample data, not a live check)"; in the [live deal week](alfred/evidence/README.md#live-deal), recorded with a token, it reads "Checked 32 shops online: 51% under the usual price". A live check over the usual price says so with both prices, and the deal waits. Only the gateway holds `TREG_TOKEN`. It sends only allowlisted read-only tool ids, caps each call with `X-Treg-Route-Max-Cost`, enforces Treg spend caps per run and per week, and adds the `X-Treg-Cost-Micro` cost to the trace and the cost meter. With no token, it uses the committed prices in `alfred/data/treg/`. These are hand-written, so every place they show says "sample data, not a live check"; `npm run treg:snapshot` records real ones. With a token, a 402, 429, 5xx or timeout falls back only to a recorded snapshot, or to "no market check", and never blocks the week.

**Keenable** reads a recipe linked from a calendar event (the ICS `URL` property, never its description), such as the host persona's Saturday dinner for six. The gateway fetches the page (keyless `POST /v1/fetch/public`, or `/v1/fetch` when `KEENABLE_API_KEY` is set) with a deadline, retries, a trace entry and a cost (0 keyless). The page text stays in the gateway: an injection scan, then a rule-based extractor that turns ingredient lines into catalogue ids and quantities scaled to the guests. A line it cannot match becomes a question for you. Offline, and in tests, it uses a committed "saved copy" that holds no page text (`node scripts/saverecipe.ts <url>` records one); `--live` fetches the page. The recipe trap's hostile page takes the same path and is refused. Try `npm run demo -- --persona host --trap recipe`.

## Limitations

- The dashboard refuses cross-site and rebinding requests but has no user authentication ([known gaps](alfred/SAFETY.md#known-gaps)).
- Mock stores only. No real store is configured, and there is no live calendar or Health Connect link: inputs are files in `alfred/data/`.
- A model only picks the check-in action, the weekly job's failure recovery and the occasion plans; every other choice is rules.
- A top-up bought mid-week is not bought again the next Sunday, even when the pantry says it will run out first (rule `bought_midweek`).
- Gift options are not filtered by delivery date. Allergens filter the grocery list, not each store product.
- The diet file's `weeklyBudget` is ignored; the spend caps are the budget.
- Trimming to the caps can drop items from a store that is under its cap.
- A delivered order counts in the pantry for 7 days as what the plan needed, not the whole pack. The pantry file is not written and nothing is used up between Sundays; the household page shows the start-of-week pantry.
- The dashboard shows only the most recently updated session.
- No resume command. `replay` re-checks only the policy decisions a trace holds enough facts for.

## Credits

The visual style is inspired by the builder's earlier project. All code in this repository is new, written during the Agentware 2026 build window.
