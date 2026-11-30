# Taste memory

## Goal
A brand the user picked once is not asked again. Alfred remembers the product chosen for each
grocery need and, next week, settles that need itself while the usual is still a fair buy. When it
is not, the user is asked, and told why. The count of choices left to the user is shown, so the
drop from one week to the next is visible.

## Interfaces
- `TasteMemory` (`domain/schemas.ts`): need item -> `RememberedPick { storeId, productId, packQty, unitPrice, pickedOn }`.
  `unitPrice` is per unit (₹/g, ₹/ml, ₹/pc) and positive; `pickedOn` is an IST `YYYY-MM-DD`.
  `Option.packQty` (optional) carries the pack size from the candidate.
- `picksToRemember(session, pickedOn, memory)` (`domain/memory.ts`): the chosen product of every
  decided grocery need that differs from the remembered one. Gifts and wishlist items are never remembered.
- `core/tastedb.ts` (`db.ts` is at its size limit): `rememberPick(db, item, pick)` replaces the
  item's pick; `rememberedPicks(db)` returns rows, parsed by `parseMemory`; a bad row is left out.
- `createSessionActions({ …, today })`: `today()` is the week's date (simulated in the demo).
  An explicit pick always remembers its need. Approve all, unless the session is already submitted,
  remembers only choices that changed, so the first price and date stay the 10% reference.
- `Session.choices` (optional, stacked PR): `{ yours, total, lastWeek? }`, shown as the session
  header and in the demo summary.

## Rules
| Rule | Kind | When |
|---|---|---|
| `remembered_pick` | rule | The remembered product is in stock at its store, in the same pack size, and its price per unit is at most 10% above the remembered one. Reason: "Your usual · picked 29 Nov" |
| `usual_changed` | taste | A pick is remembered but the store no longer lists it, it is out of stock, its pack size changed, or it is more than 10% dearer per unit ("Your usual is up 18% …", never rounded down to 10%). Suggests the cheapest other option; the usual stays among the options and is the default only when it is the only one |
| `gift_needs_you` | taste | Unchanged: gifts never read or write memory |

## Owned files
`domain/memory.ts`, `core/tastedb.ts`, `tests/tastememory.test.ts`; small edits to `domain/decide.ts`,
`domain/schemas.ts`, `agent/checkout.ts`,
`agent/checkoutrun.ts`, `agent/jobs.ts`, `tests/decide.test.ts`, `AGENT.md`.
Stacked PR: `agent/jobs/weekly.ts`, `commands/demoweek.ts`, `commands/demo.ts`,
`scripts/demo-check.ts`, `public/ui/mobile-session.js`, `README.md`.

## Tests
A remembered pick within 10% settles (and exactly 10% does); out of stock, unlisted and a new
pack size ask with the reason; more than 10% asks with the reason and never preselects the usual;
three settled weeks stay anchored to the first price; a replayed approval writes nothing; a gift is never settled by memory; a pick and Approve all write
the memory and a changed pick replaces it; the demo's second Sunday leaves fewer choices to the user.

## Out of scope
Learning from several weeks, per-store preferences, quantity memory, forgetting old picks.
