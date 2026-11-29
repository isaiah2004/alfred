# Customer UI

Goal: `/m` and `/d` read like a friendly assistant, in the visual language of the user's earlier app: a lavender-white page, white hairline cards, a navy hero with grain, raised green buttons. This replaces the gradient look in `ui-redesign.md`; its data rules (one clock, caps, headline counts) still hold. `/classic` stays as it is.

## Screens (`/m`)

Bottom bar, a floating white pill: **Home · This week · [on/off] · Activity · You**.

Why this bar: the bar holds the places you come back to on every visit, and the home grid holds the topics you browse. **This week** is the one job Alfred asks of you (the Sunday session), so it gets a tab even though the hero also links there. **Activity** is what Alfred did, the trust and audit trail, so it is one tap away rather than inside You. Radar and Week leave the bar for the grid (Deals, Calendar), where they sit beside Pantry, Fitness, Diet, Gifts and Orders. The switch in the centre is unchanged. Grid screens light Home; the rules and the Budget tile light You.

- **Home** (`#today`), in the style of a food-delivery home, at 390×844 the hero and the whole grid show without scrolling and Coming up peeks under them:
  1. date and greeting; the navy hero (what Alfred needs, a ring, three stat chips, one "Review your week" button; it celebrates when the week is ordered). The hero's unlabelled sparkle button is gone: it only repeated the Activity tab;
  2. **the feature grid**: 8 icon tiles, 4 to a row, each a kit tile with a short label and an optional tiny badge on the tile. Badges come only from `/api/session` and `/api/upcoming`; no data, no badge.

     | Tile | Route | Badge |
     |---|---|---|
     | Budget (green) | `#you` | "₹X left" this week (`capPerWeek − weekSpend`), "Used up" (peach) at zero |
     | Deals | `#radar` | "2 deals": wishlist items at or under target this week |
     | Calendar | `#week` | soonest event: "today", "tomorrow", "in 2 days" |
     | Pantry | `#pantry` | "9 low": pantry needs this week |
     | Fitness | `#fitness` | "+2 items" from fitness needs |
     | Meals & diet | `#diet` | "+3 items" from diet needs |
     | Gifts | `#gifts` | "Pick one" (peach) while a gift pick waits, else the next occasion |
     | Orders | `#orders` | "2 placed" or "1 ready to pay": Sunday and recent mid-week orders |

     A tile whose screen is not built yet shows dimmed and grey, with no badge and no link. In dark mode the navy tiles are lifted a step (a lighter navy and a hairline) so they stand off the page.

     **Budget replaces This week** (`budget_tile`): the hero's button and the bar's This week tab already open the session, while the budget had no way in from Home. It opens You, whose first card is the budget. Labels are short enough to sit on one line, so the grid keeps an even rhythm.

     **One header for the grid screens** (`grid_screen_header`): a "‹ Home" pill, then a small kicker, a big title and one plain line (`page()` in `mobile-tabs.js`). Radar, Week, Pantry, Fitness, Diet, Gifts and Orders all use it.
  3. mid-week approvals, when there are any; then **Coming up** as date-tile cards (the tile on the left; the countdown pill, title and subtitle stacked beside it). Races show too (`races_coming_up`), with a medal icon in the pill and the subtitle "Carb loading from Fri" (the day the race rule starts loading, sent as `carbLoadFrom` by `/api/upcoming`) or "Race day" for a race too short to load for. The title is in the body face at 14.5 px and wraps to at most two balanced lines.

  **Fresh finds is dropped from Home**: the Deals tile counts the same finds and Radar lists them, so Home stays one screen of entry points plus one row of what is next.
- **Desktop Home** (`/d`, `desktop_home`): no feature grid, because the sidebar lists the same screens. In its place, one compact glance card (budget left, deals found, pantry running low; each opens its screen), then Coming up as a grid of three cards a row with full titles. The "‹ Home" pill is hidden on `/d`. The finished session says "2 orders for ₹X. That’s about N min of shopping you didn’t have to do.", like the hero.
- **Medium widths** (`desk_medium`, 900–1440 px on `/d`): the header stays on one line. The simulated-week badge never wraps, the status line drops its first sentence below 1240 px and hides below 1000 px. The glance card stays three across; when the column is narrow (under 560 px) each tile sits above its words. Coming up subtitles wrap instead of being cut off.
- **One budget** (`one_budget`): the phone's Budget tile, the You budget card and the desktop glance read the same `state.budget` (`cap`, `spent`, `perOrder`, `left`) and `state.waiting` from `app-state.js`, set from one `/api/status` and `/api/sessions` read. `waiting` is what the open Sunday session and mid-week top-ups would order. The glance shows "₹12,000 left · ₹2,593 to approve"; You adds a "Waiting for your approval" line.
- **Texture** (`light_wash`): in light mode a faint lavender radial wash sits at the top of the page, so the white cards lift off it. Dark mode is unchanged.
- **Radar**: what Alfred watches (wishlist items with target pills, "looked 2 min ago"), deals found, and "I check prices every 30 min · last check 2 min ago".
- **Week**: trips, guests, birthdays, workouts, and how each changed the cart. A navy summary (plans, gift budget, items changed and kept), a month grid with plan days marked (a second month when plans run into it), then one card per plan with its effect in plain sentences, taken from the Sunday session's needs, adjustments and decisions (`week_effects`). Workouts come from the session's fitness adjustments. Races are their own calendar kind (`race_kind`): `CATEGORIES:RACE`, or a title naming a marathon, half marathon, ultra, race, 5K or 10K, triathlon or duathlon. A race card reads "Sun 6 Dec · Race day · carb loading from Fri" and says what the carb loading added, from the `race_carb_load` adjustments.
- **You**: "₹X left this week" (`capPerWeek − weekSpend`) with a bar, the per-order cap, "Spent on AI so far" (the runs' `cost_usd` against the per-run `costBudgetUsd`; with no model set up it says "$0" and that the run used Alfred's built-in planner, and under a cent it shows "< $0.01"), taste rules in plain words (from the diet goals and how Alfred chooses), and "Details for nerds".
- **Diet** (`#diet`, the home tile "Meals & diet"): daily calories and protein, household, grocery budget, what Alfred leaves out, and how workouts and sleep change the week. The data has no meal plan yet.
- **Session review** and **mid-week approvals**, ending in the raised green "Approve all · ₹X". **What Alfred did**: the checklist, under the kicker "Your week so far" ("Just you" belongs to You only). A rule decision with nothing bought says why (`no_bare_skipped`): "Foam roller: not bought, waiting for the price to drop to ₹1,399.", the decision's reason in plain words, or "not bought this week" when there is none. Never a bare "skipped". **Details for nerds**: a small link to the full trace.

## Motion (`motion_changed_only`)

The pages redraw on every poll, so motion is keyed to what changed, never to a redraw. `settle(node, key, value)` in `kit.js` adds `.swap` only when `value` differs from the last draw of `key`: the hero (off, none, open, done), the session's first bubble, the on/off switch on both pages and the `/d` header line. A swapped hero fades and rises in, its ring fills from empty, and a swapped switch settles in from a slight fade. In What Alfred did, rows are keyed by their text and place. A new row, or a sentence said again (it moved past rows that were after it), slides in, and its tick pops and draws. A row that turns done ticks. A burst of rows comes in one after another. The first draw never animates, and the working box turns slowly (1.8 s). Everything is CSS keyframes inside `@media (prefers-reduced-motion: no-preference)`, so nothing moves under `reduce`.

## Wording (`plain_words`)

First person, short, no internal words: no job names (sync, pantry.tick, checkin, weekly), hashes, seq numbers, tool names or rule ids.

| Not this | This |
|---|---|
| `dealwatch` ran, `dealsmart.search` ×2 | I checked prices at 2 stores |
| `pantry_restock` rolled_oats, runs out in 1.33 days | Your oats run out Monday, so I added a pack |
| decision `running` pending | I'm waiting for your pick on Meera's gift |
| `kill_all` on | Alfred is off. He won't order anything until you turn him back on |
| `away_pause_perishables` | You're in Goa Thu to Sun, so I skipped fresh milk |

## Tokens (`public/ui/tokens.css`, light → dark)

| Token | Light | Dark |
|---|---|---|
| `--paper` page | `#FDF9FF` | `#0B101B` |
| `--card` | `#FFFFFF` | `#141B2A` |
| `--ink` / `--ink2` / `--muted` / `--faint` | `#101828` / `#344054` / `#667085` / `#98A2B3` | `#F2F0F7` / `#C9CFDA` / `#8E97A8` / `#5F6979` |
| `--line` / `--track` / `--chip` | `#ECE8F2` / `#F1EEF5` / `#F3F0F7` | `#232C3D` / `#1F2838` / `#1F2838` |
| `--ok` on `--ok-soft` | `#0B7A57` on `#E3F5EE` | `#3CCB98` on `#12352B` |
| `--warn` on `--warn-soft` (peach pill) | `#B5652F` on `#FCEFE5` | `#F0A672` on `#3A2718` |
| `--info` on `--info-soft` (blue-grey pill) | `#3A5FAE` on `#EDF2FD` | `#A9C2F6` on `#1B2742` |
| `--bad` on `--bad-soft` (failures only) | `#A63C3C` on `#F9E7E7` | `#F08A8A` on `#3A1C1F` |
| `--g-green`, ledge | 135° `#1FB886 → #119C70 → #0C8360`, `#08684B` | same |
| `--g-navy` (hero), ledge | 135° `#2A3754 → #101828 → #0A101C`, `#03070F` | same |
| `--g-off` (Alfred off), ledge | `#EEF0F4 → #D5D9E1`, `#B9BFCB` | `#3A4356 → #262D3B`, `#161B25` |
| radii | 10 / 14 / 18 (buttons) / 22 (cards) / 28 (hero) | |
| shadows | card `0 8 18` navy 6%; float `0 14 28` navy 14% | black 30% / 50% |

Type: Inter Tight 700 for headings (28/31 −0.6, 24/28, 18/22 −0.2, 16/20), 800 for big numbers (36/40 −1.1); Inter for body (14.5/21 `--ink2`), sub 13/18 `--muted`, caption 500 12.5, eyebrow 600 11 +0.9 caps; tabular figures for money. Page gutter 18 px. Old names (`--hero`, `--violet`, `--teal`, `--kill`) are kept as aliases so `/d` and the portal still read.

## Components (`public/ui/kit.css|js`)

Raised button (green, white, ghost, glass; 52 px, a 4 px ledge it presses onto); navy hero with a green corner glow, sheen and grain (an inline SVG `feTurbulence`, no image files); stat chips (three cells, white 6% on 10% hairlines); progress ring (64 px, 6 px stroke, green on white 12%); pills; icon tiles (52 px, navy, green or blue); date tiles (a 62×70 calendar page: the month on a navy band, a 27 px day, the weekday; orange band and peach page within 7 days); section header with a green link; the floating bar (68 px, radius 24); the checklist ("WHAT I DID · 11 STEPS", 18 px green boxes, a turning dashed box while working, "+6 earlier"). Icons are Lucide outline paths inlined as SVG, stroke 2 (licence in `public/ui/ICONS-LICENSE.txt`).

## On/off switch (`switch_not_kill`)

The centre button. On: raised green with the power icon and "Alfred is on". Off: calm grey with "Alfred is off". Turning off asks once, in an in-app confirm sheet (`off_sheet`, `confirmSheet` in `kit.js`, never the browser's `confirm()`): "Turn Alfred off?", then "He’ll stop right away and won’t order anything until you turn him back on.", a raised red "Turn off" and a plain "Keep him on". It is a modal `<dialog>` (`aria-modal`, labelled by its title): focus starts on "Keep him on", stays inside, and goes back to the switch afterwards; Esc or a tap on the backdrop cancels. It rises from the bottom on a phone and sits in the middle from 720 px, with no motion under `prefers-reduced-motion`. A tap while the sheet is up does nothing, so a double tap still sends one request. Then it calls `api.kill()` unchanged. Turning on calls `api.resume()` unchanged, no confirm. Server behaviour does not change. `/d` gets the same switch.

## Read-only API (`read_only_routes`)

`GET /api/upcoming` → `{ events, wishlist }`: calendar events (trips, guests, occasions) from the data folder's calendar and its dated overlays up to today, from today on for 30 days by the dashboard clock, each with `daysLeft` and, for an occasion, the person's name and gift budget; and the wishlist with target prices. Empty when the dashboard has no data folder. It also carries `checkEveryMinutes`, the scheduler's minutes between price checks (`null` without a scheduler); Radar reads the last check from the newest finished price-check run in the event stream, on the page clock. `GET /api/goals` → `{ diet }`: the diet goals from the data folder's `week/diet.json`, or null when it is missing or bad. No write route is added.

`GET /api/household` → `{ pantry, fitness, workouts }`: each pantry item with its name, what is left, `daysLeft` and the date it `runsOut` (null when nothing uses it), soonest first; the last 7 fitness days, where the days the sync job stored win over the week file; and calendar races and workouts from today for 30 days. Feeds **Pantry** (`#pantry`) and **Fitness** (`#fitness`), reached from Home, each with a back link and empty states. Read-only, like `/api/upcoming`.

## PR plan

Phase 1 (this), stacked: tokens + kit + this spec → `/api/upcoming` → the phone pages on the kit with the switch and tabs → Today. Phase 2, each under 300 lines, stacked on phase 1: (1) Radar (a read-only last-check time from `/api/timeline`); (2) Week; (3) You (diet goals and taste rules via read-only routes); (4) Session review and mid-week in the chat-result style; (5) What Alfred did and Details for nerds (trace → plain sentences); (6) `/d` on the same kit, with the switch. Screenshots at 390×844 and 1440×900, light and dark, in `docs/specs/screens/customer/`.

`GET /api/orders` → `{ orders }`: the latest checkout result per session and store, newest first, with when it was recorded and the store's latest status from the follow-up (`alfred/docs/specs/mobile-gifts-orders.md`). Read-only.
