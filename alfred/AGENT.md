# How Alfred decides

**Rules decide; a model is optional.** With no key every choice below is code. With one provider key, two choices may go to a model, which picks only among what the rules allow.

## Jobs

The scheduler (`src/proc/scheduler.ts`) starts due jobs once a minute: one live run per job, none while the kill switch is on. Each run is a fresh worker.

| Job | Tier | When (IST) | Deadline / tool calls / tokens | Does |
|---|---|---|---|---|
| `sync` | script | every 30 min | 20 s / 20 / 0 | Reads fitness feed, calendar, wishlist deals; writes signals |
| `pantry.tick` | script | daily 06:00 | 10 s / 0 / 0 | Signals items that run out before Sunday |
| `checkin` | agent | 08:00, 20:00, escalations | 120 s / 30 / 4000 | Settles unhandled signals |
| `weekly` | weekly | Sunday 09:00 | 300 s / 120 / 8000 | Builds the Sunday session |
| `followup` | event | after a placed order | not applied | Polls order status; a delivered order restocks the pantry once |

- Budgets apply to scheduled and escalated runs. `alfred run <job>` and `followup` get none, so a run started by hand cannot call the model.
- Every run is also limited to 120 tool calls, 3 identical writes and 9 identical reads.
- `dealwatch` and `cartchurn` (the kill-test job) run only by hand.

## The model

| Where | It picks | It cannot |
|---|---|---|
| Check-in, per signal | One of the allowed actions | Choose a disallowed action |
| Weekly job, after a failed store call | `retry`, `substitute`, `skip_item` or `ask_user` | Stop the run, or take over a safety stop, price approval or perishable diet need |

The call is the read tool `model.choose`, so policy and the trace see it. It sends ids, enums and numbers only. The job waits 5 s; no answer, a refusal or an invalid one means the rules decide (`src/agent/jobs/checkin.ts`, `src/agent/planner.ts`, `src/proc/modelport.ts`).

## Signals

A signal is something a script noticed. Its `key` stores the same finding once (`src/domain/signals.ts`).

| Kind | Raised when | Urgent when |
|---|---|---|
| `deal_hit` | A wishlist price is at or under target | The deal ends before next Sunday 09:00 |
| `calendar_changed` | Events were added, removed or moved since the last snapshot | Never |
| `workload_spike` | A day's exercise is over 1.5 times the mean of the 7 days before (at least 3 days) | Never |
| `runs_out_before_sunday` | An item runs out before next Sunday | It runs out 2 or more days early |

## Escalation

After a script run writes signals, unhandled urgent ones newer than the last escalation ask for an extra check-in (`src/proc/escalate.ts`).

- At most one per 2 hours. A request inside that gap is dropped (`escalation_debounced`); its signal waits for the next check-in.
- A request during a live check-in or a kill waits.
- An escalated run does not use up a scheduled slot.

## Check-in

With no unhandled signal it records `nothing_new` and stops. Otherwise rules list the allowed actions per signal:

| Action | Allowed | Effect |
|---|---|---|
| `midweek` | Only under `wait_loses_value`: an open deal ends before Sunday, or an item runs out before it | Stages a one-need cart and a mid-week request. Inside the signed mandate it checks out with no tap; otherwise it asks (see Mandate) |
| `queue` | Always | Held for the weekly job |
| `note` | Always | Trace only |

- **Keyless choice** (`checkin_fallback`): `midweek` if allowed; else `queue` for `calendar_changed` and `workload_spike`; else `note`.
- With a key, the model picks from the allowed list, seeing `signalId`, `kind`, `urgent`, `allowed`, `daysToSunday`.
- `midweek` never overwrites a store cart that holds items (`store_cart_busy`). If nothing can be staged, the signal is queued.
- It never checks out. Past its budget it records `budget_exhausted` and leaves the rest unhandled.

## Weekly planner

`src/agent/jobs/weekly.ts`: load inputs and queued signals, build needs, search the stores, decide, trim to the caps, write carts, save the session, end `awaiting_approval`. A queued calendar change drops removed events; a queued deal adds its need. Delivered orders restock the pantry (`delivery_restocks`). A queued training spike adds a fresh protein food (`workload_spike_protein`), and an item a mid-week order delivered is skipped (`bought_midweek`).

| Stage | Adjustment rules |
|---|---|
| Fitness | `training_load_protein` (240+ exercise minutes: protein × 1.2), `active_kcal_topup`, `short_sleep_less_caffeine`, `fitness_data_insufficient` |
| Pantry | Restock what would not last its cover days |
| Diet | `diet_filter` (diet, allergens, avoid list), `protein_gap_fill`, `kcal_check` (note only) |
| Calendar | `away_pause_perishables`, `guests_scale_up`; occasions in the next 14 days become gift needs |
| Caps | `budget_trim`: wishlist first, then gifts, non-perishable pantry, other, perishable diet last |

## Rule or taste

Each searched need gets one decision (`src/domain/decide.ts`), with its rule and reason.

| Rule | Kind | When, and the result |
|---|---|---|
| `no_candidates` | rule | Nothing in stock |
| `wishlist_target` | rule | Cheapest meets the target: buy it. Otherwise buy nothing |
| `remembered_pick` | rule | Your usual (the product you picked, or approved when it changed; table `taste_memory`) is in stock, same pack size, at most 10% dearer per unit than when first picked: buy it. Reason "Your usual · picked 29 Nov" |
| `usual_changed` | **taste** | Your usual is unlisted, out of stock, in a new pack size or more than 10% dearer: ask, saying why ("Your usual is up 18%"). Suggests the cheapest other option |
| `single_option` | rule | Only one option in stock |
| `clear_unit_price_winner` | rule | Cheapest per unit is 15% or more below the next |
| `taste_brand_choice` | **taste** | Otherwise. Suggests the cheapest per unit; **Approve all accepts the suggestion** |
| `gift_needs_you` | **taste** | Up to 3 gifts within budget, none preselected: you must pick. Gifts and wishlist items never use memory |
| `no_option_found` | rule | At approval, an open question with no options is closed |

On the sample data, a run on 28 November 2026 produced 16 needs: 13 for the user, 3 settled by rule. In the demo week, the next Sunday remembers the first Sunday's picks and leaves 1 of 16 to the user; each session carries the count as `choices` ("you decide 1 of 16, last week 13").

## Time saved (an estimate)

`src/domain/timesaved.ts` counts Alfred's steps from trace records only, then multiplies each count by the minutes a person would spend doing that step by hand. The result is always labelled an estimate. A session's `minutesSaved` is this estimate for its weekly run. The week figure is the same estimate over every trace of the week.

| Step | Counted from the trace | Minutes | Rationale |
|---|---|---|---|
| Search | a successful `<store>.search` result, outside deal-check runs | 1 | Open the store app, type the item, scan the results |
| Unit-price comparison | a rule `decision` step with `clear_unit_price_winner` | 2 | Work out the price per kg or litre across 2 or 3 pack sizes. A `taste_brand_choice` is left to you, so it earns only the 0 below |
| Deal check | a `deal_checked` step | 2, once per item per day | Look up the price against your target, MRP and recent prices. By hand you would check at most daily, so a check every 30 minutes earns no extra minutes |
| Pantry check | a `script` step for `pantry.tick` without an error | 2 | Look through the cupboard and fridge for what runs out before Sunday |
| Cart write | a successful `<store>.update_cart` result that was not replayed | 2 | Add a store's lines to its cart one by one, with quantities |
| Follow-up poll | an `order_status` step | 1 | Open the store's orders page and check where the order is |
| Decision left to you | a `decision` step of kind `taste` | 0 | You still make this choice, so it is counted but earns no minutes |

On the default demo week (30 November 2026): 32 searches, no rule-settled unit-price comparisons, 1011 deal checks (24 item-days), 7 pantry checks, 5 cart writes and 7 polls. That is about 111 minutes from 1062 steps, with 15 taste decisions left to the user across the week's two Sunday runs. The poll count can vary by one between runs. A record that is not an object, or has no data, counts for nothing.

## Failures

The runner gives each call 8 s, retries reads and idempotent writes twice with backoff, and opens a circuit breaker after 4 failures. Then the weekly job applies `offlineRecover`:

| Failure | Action |
|---|---|
| Policy denial, abort, bad token, cap | Stop the run |
| Timeout, unavailable, open circuit | Retry; then skip a non-perishable, ask about a perishable diet need |
| Out of stock | Skip the item |
| Anything else | Ask the user |

A failed search that asks becomes a question in the session; a failed cart write leaves that store out. A broken input file fails the run and names the file.

## Money

| Limit | Value | Applies to |
|---|---|---|
| Per store cart | `ALFRED_CAP_PER_ORDER`, at most ₹5000 | Planning, cart writes, approval, checkout |
| All carts | `ALFRED_CAP_PER_WEEK`, at most ₹12000 | Planning and approval |
| Rolling 7 days | the same weekly cap | Checkout |
| Mandate | ₹1500 budget, ₹600 an order, never above the caps above | Mid-week checkouts with no tap |

## Mandate

A mandate is what lets Alfred buy without a tap (AP2's *intent mandate*, standing-rule kind). `src/domain/mandate.ts` holds the rules, `src/core/mandatedb.ts` the rows and the gateway check, `src/agent/mandaterun.ts` the main-process side.

- **Signing.** One tap, **Sign mandate for 7 days**, on the mandate card at the Sunday review or on Home (`POST /api/mandate/sign`). The default terms: staples only (dairy, eggs, bread, oats, fruit), a ₹1500 budget for 7 days, ₹600 an order, at most 10% over the price taste memory remembers (`remembered_pick`), and only your usual product for each item (no new brands). The terms are typed, not words. A mandate only narrows: its budget and per-order cap are cut to the configured caps, which stay absolute ceilings and are still checked by policy on every order. Trace: `mandate_signed` with the rules, the window and who signed.
- **The cart mandate check.** When a check-in stages a ready mid-week cart, the main process checks every line against the active mandate, in the checkout queue, right before approval. If it fits, it mints the usual cart-bound single-use token with authority `mandate:<id>` (the `approval` step says so), links the token to the mandate and checks out through policy. The gateway, in the tick it checks out, checks again: the token's mandate must still be active and the store's cart must still fit it, with the budget used so far. It charges the cart to the mandate in the same transaction as the token burn, so the next cart sees the budget used. Trace: `mandate_check`, then `checkout_authority` with the budget used and left.
- **Approve all** (a Sunday session, or a mid-week request you approve yourself) records authority `user_click`: the click, by whoever made it. In the auto demo the stand-in makes it (see below).
- **Outside the mandate it asks.** A cart that breaks a rule gets no token. Trace: `mandate_refused`, listing each line and the rule it broke (`categories`, `usuals_only`, `price_drift`, `per_order_cap`, `budget`). The request waits on the phone for 48 hours of the week's clock, then expires unbought (`midweek_expired`).
- **Revoking.** The **Revoke** button (`POST /api/mandate/revoke`) or the kill switch revokes it (`mandate_revoked`, `by` is `user` or `kill_switch`). Turning the kill switch on revokes every mandate in the same database transaction, from the dashboard, `alfred kill` or the supervisor, and a mandate signed before the last kill is never active. Switching Alfred back on does not restore it: the card says to sign again.
- **The demo stand-in.** In `npm run demo` without `--no-auto`, a stand-in signs the mandate (`signedBy: demo_standin` in the trace and on the card) and clicks Approve all on Sunday's session (that `approval` step says `user_click`, as the click does). It never approves a mid-week request: a top-up that fits the signed mandate is bought under the mandate, with no tap, and one outside it waits for you and expires.

`ALFRED_COST_BUDGET_USD` (default $0.50) caps a run's estimated model spend: once reached, policy denies the run's further tool calls. See [SAFETY.md](SAFETY.md).
