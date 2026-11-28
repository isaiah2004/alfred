# UI redesign and judge portal

Goal: a judge opens one URL and sees Alfred working in a UI that matches the reference phone design. They get a phone view (the main experience) and a desktop view built for watching runs live.

Scope is the UI only. Agent behaviour, policy, the gateway and the tests stay unchanged, with three exceptions from the foundation PRs (#72, #73): price formatting in reason text, two read-only fields on `/api/session`, and the static routes.

## Visual language (mobile and desktop)

Reference: a phone mockup the user supplied, viewed in a browser at 390 px wide. **Look, don't copy.** Write fresh markup and CSS. No HTML, CSS, text or names copied from the reference folder, and no comment that names it.

Tokens, all in `public/ui/tokens.css`:

| Token | Light | Dark |
|---|---|---|
| `--paper` (page) | `#F5F4F0` | `#121214` |
| `--card` | `#FFFFFF` | `#1C1C20` |
| `--ink` (text) | `#121214` | `#F5F4F0` |
| `--ink2` | `#3A3A3F` | `#C9C7CF` |
| `--muted` | `#77757F` | `#8F8D97` |
| `--line` (hairline) | `#E8E6E0` | `#2A2A30` |
| `--ok` (teal-green) | `#14B88A` | same |
| `--warn` (amber) | `#E8A23A` | same |
| `--bad` (red) | `#E5484D` | same |
| `--hero` (gradient) | coral `#FF7A59` → pink `#F0457A` → violet `#7A5CFA`, at 135° | same |

- **Type:**
  - headings: Inter Tight 600–800, tight tracking (−0.02em);
  - body: Inter 400–600;
  - both loaded from Google Fonts, with a `system-ui` fallback so the page still works offline;
  - scale: 28 / 20 / 16 / 14 / 12 px; money in tabular figures.
- **Shape:**
  - cards: radius 20 px, a 1 px `--line` border and a soft shadow (0 1px 2px, 4% black);
  - chips and pills: radius 999 px;
  - buttons: radius 16 px.
- **Components (sketched from the reference):**
  - **Hero card:** the gradient card with an uppercase eyebrow, a big headline, a short paragraph, a row of three glass stat tiles (white at 20% opacity, 12 px radius) and a white primary button.
  - **Steps list:** "Alfred is working" with check squares in `--ok`; the step in progress has a dashed square.
  - **Option card:** a gradient thumbnail block with the store initial; a "Best pick" chip; title, meta line and tag chips; a footer row with price on the left and a status pill (green "in budget", amber "tight") on the right.
  - **Budget card:** a big total, a gradient progress bar (ok→teal) and the remaining amount.
  - **Timeline strip:** coloured segments with a day and label under each.
  - **CTA:** a hero-gradient button with a 3 px darker bottom edge. The secondary button is a white card button.
  - **Floating bottom nav** (mobile): a white pill bar with icons and labels, and a raised round gradient centre button. Here the centre button is **Kill**: red gradient, confirm before acting.
- **Copy tone:** short and first person. For example: "Alfred noticed", "Morning", "Here's your week".

## Number formatting

This fixes judge findings 1 and 2. The helpers live in `public/ui/format.js`; the server strings were fixed in #72.

- **Money:** `₹3,000`, `₹2,593`, with en-IN grouping and no decimals for whole rupees.
- **Unit prices:** 2 decimals below ₹100, for example `₹7.58/pc` and `₹2.21/g`; 0 decimals at ₹100 and above.
- **Minutes:** "about 19 min saved".

## Sessions on screen

This fixes judge findings 3 and 4.

- The Sunday session stays visible after approval. Once it is submitted, the **finished state** shows:
  - "All orders are placed";
  - one row per store with its status and order id;
  - the total;
  - the time saved;
  - no decision list (it moves behind a "See what Alfred decided" disclosure).
- Mid-week top-ups are separate cards: "Mid-week top-up · ₹207 · Approve". They never replace the Sunday view.
- The data comes from `GET /api/session`, which #72 extended with two fields:
  - `week`: the newest Sunday session, never a mid-week one;
  - `recentMidweek`: up to 5 mid-week sessions in any state.

  `midweek` still holds the pending ones.

## Pages

| Path | Owner PR | What |
|---|---|---|
| `/` | portal | Judge portal: two big cards, Mobile (marked "main experience") and Desktop |
| `/m` | mobile | Phone UI, max-width 430 px, centred on desktop |
| `/d` | desktop | Desktop UI, min-width 1100 px; below that it links to `/m` |
| `/classic` | foundation | The current page, kept unchanged as a fallback |

- **Portal:**
  - It says how to open the phone view: Chrome DevTools, then the device toolbar (Ctrl+Shift+M, or Cmd+Shift+M on a Mac), then a phone such as an iPhone 14 Pro, then open `/m`. It also offers a plain "open /m" link.
  - One line on what judges will see, plus links to the README, the trace replay and the kill proof.
  - It works locally and deployed: relative links only, no hard-coded host.
- **Mobile `/m`:**
  - **Today:** a hero with this week's status ("Alfred noticed · Sunday session"), a headline with the count of decisions that need you, stat tiles (total, stores, minutes saved) and a CTA to review.
  - **Session:** the choice decisions as option cards, auto decisions as a steps list, the budget card, and a sticky "Approve all · ₹X" CTA.
  - **Finished state:** described above.
  - **Mid-week cards.**
  - **Activity:** the live trace as a steps list, newest first.
  - **Bottom nav:** Today, Session, Kill (centre), Activity, Rules.
- **Desktop `/d`:** three columns, each scrolling on its own, under one header bar. The header has the week, the run status pill and **Kill**, which is always visible.
  - Left (300 px): recent signals (the newest 100 kept) and the job timeline. Each run shows its job, time, state and whether it used the model.
  - Centre (fluid): the Sunday session review with **Approve all**, its finished state, and mid-week cards above it.
  - Right (360 px): **cost so far** at the top, as a large number. It is the sum of `cost_usd` over the recent runs `/api/status` returns (the last 20), and is labelled that way, with the per-run model spend and the cost budget. Below it, the live trace stream.
- **Both:** follow `prefers-color-scheme` and keep working in dark mode. They use the existing APIs: `/api/status`, `/api/events`, `/api/stream`, `/api/timeline`, `/api/session/:id/pick|approve` (with the token header from the `alfred-token` meta), and `/api/session` for `week` and `recentMidweek`. Untrusted text only ever becomes `textContent`.

## PR plan

1. **Foundation** (lead):
   - #72: price formatting in reason text, and `week` and `recentMidweek` on `/api/session`;
   - #73: `tokens.css`, `format.js` and `api.js` in `public/ui/`, static routes for `/m`, `/d`, `/portal`, `/classic` and `public/ui/*`, and a stub page for each new path.
2. **Mobile** (Sonnet): `public/ui/mobile.*`.
3. **Desktop** (Opus): `public/ui/desktop.*`.
4. **Portal** (Haiku): `public/ui/portal.*`, then `/` switches to the portal.

PRs 2–4 run in parallel after PR 1. Each one:
- owns only its own files;
- stays at 300 lines or fewer;
- includes before-and-after screenshots at 390 px and at 1440 px, light and dark;
- gets a Haiku review.

## Changes

- **Desktop:** `/api/status` also returns `costBudgetUsd`, the per-run model cost budget from config (`null` when the dashboard is started without one), so the right rail can show spend against it. It is read-only and the only server change the desktop PRs make.
- **Mobile shapes:** `/m` uses the reference's own values at 390 px where they differ from the table: cards radius 22 px, hero radius 28 px, and a 4 px edge under the hero's buttons.
- **Budget card:** the API exposes no spending cap, so the bar shows what stayed in the cart against what Alfred left out (`budget_trim` adjustments), not an amount remaining.
- **Mobile PRs:** three stacked PRs to stay under the size limit: Today and its finished state; the Session review; Activity, Rules, mid-week cards and the nav.
- **One clock (`one_clock`):** under a simulated clock (the demo), every time `/api/events`, `/api/stream`, `/api/status` and `/api/timeline` send is read off that clock. The mapping happens in `server/http.ts` on the way out; the trace files, trace hashing and stored rows keep wall-clock stamps. `alfred start` and `alfred serve` have no simulated clock: wall-clock time, no badge. Times show in the browser's local time zone, as before.
- **Caps (`caps_read_only`):** `/api/status` also returns `capPerOrder`, `capPerWeek` (`null` without config), `weekSpend` (the rolling seven wall-clock days policy counts against the weekly cap) and `clock: { simulated, now }`. All read-only.
- **Headline (`headline_counts_blocked_picks`):** `/d` and `/m` share the wording and counts in `mobile-model.js`. The headline counts only decisions with no option chosen; the suggested picks to check are named in the line under it, and on `/d` each is marked "Check my pick".
- **Simulated badge and budget:** both pages show "Simulated week · <day and time>" while `/api/status` says the clock is simulated. The mobile budget card adds "₹X left this week" (`capPerWeek` less `weekSpend`), which lifts the limit in the Budget card note above.
