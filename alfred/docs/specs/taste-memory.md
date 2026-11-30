# Taste memory

## Goal
A brand the user picked once is not asked again. Alfred remembers the product chosen for each
grocery need and, next week, settles that need itself while the usual is still a fair buy. When it
is not, the user is asked, and told why. The count of choices left to the user is shown, so the
drop from one week to the next is visible.

## Interfaces
- `TasteMemory` (`domain/schemas.ts`): need item -> `RememberedPick { storeId, productId, unitPrice, pickedOn }`.
  `unitPrice` is the price of one pack, like `CartLine.unitPrice`; `pickedOn` is an IST `YYYY-MM-DD`.
- `picksToRemember(session, pickedOn)` (`domain/memory.ts`): the chosen product of every decided
  grocery need. Gifts and wishlist items are never remembered.
- `Db.rememberPick(item, pick)` stores one, replacing the item's older pick; `Db.rememberedPicks()`
  returns the rows. The jobs parse them with `RememberedPick`; a bad row is left out.
- `createSessionActions({ …, today })`: `today()` is the week's date (simulated in the demo).
  An explicit pick remembers that need; Approve all remembers every chosen need.
- `Session.choices` (optional, stacked PR): `{ yours, total, lastWeek? }`, shown as the session
  header and in the demo summary.

## Rules
| Rule | Kind | When |
|---|---|---|
| `remembered_pick` | rule | The remembered product is in stock at its store and its pack price is at most 10% above the remembered one. Reason: "Your usual · picked 29 Nov" |
| `usual_changed` | taste | A pick is remembered but is out of stock ("Your usual is out of stock.") or more than 10% dearer ("Your usual is up 18% …"). Suggests the cheapest; the usual stays among the options |
| `gift_needs_you` | taste | Unchanged: gifts never read or write memory |

## Owned files
`domain/memory.ts`, `tests/tastememory.test.ts`; small edits to `domain/decide.ts`,
`domain/schemas.ts`, `core/db.ts` (one table, two methods), `agent/checkout.ts`,
`agent/checkoutrun.ts`, `agent/jobs.ts`, `tests/decide.test.ts`, `AGENT.md`.
Stacked PR: `agent/jobs/weekly.ts`, `commands/demoweek.ts`, `commands/demo.ts`,
`scripts/demo-check.ts`, `public/ui/mobile-session.js`, `README.md`.

## Tests
A remembered pick within 10% settles (and exactly 10% does); out of stock asks with the reason;
more than 10% asks with the reason; a gift is never settled by memory; a pick and Approve all write
the memory and a changed pick replaces it; the demo's second Sunday leaves fewer choices to the user.

## Out of scope
Learning from several weeks, per-store preferences, quantity memory, forgetting old picks.
