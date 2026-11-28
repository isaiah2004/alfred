# Gifting

Goal: do the legwork for a gift (find up to 3 options within budget that arrive in time) and
leave the pick to the user. Alfred never decides on taste.

## Interface (`src/domain/gifting.ts`, pure)

- `giftNeeds(people, occasions) -> { needs, adjustments }`. `occasions` are the `CalendarEvent`s
  already limited to the coming window; this module does not read or filter the calendar.
- `arrivesInTime(deliveryDays, weekStart, byDate) -> boolean`.
- `giftShortlist(need, products, weekStart) -> { keep, dropped }`, where each product is
  `{ productId, price, deliveryDays, inStock, rating? }`.

The weekly run calls `giftNeeds` for its extra needs, searches stores with `need.item`, and passes
only the kept ids to the decision step, which builds the taste card.

Inputs: `data/week/people.json` (`Person[]`). `Need` gains an optional `byDate`.

## Rules

- One need per occasion whose `personId` matches a person: source `gift`, id
  `need_gift_<personId>_<date>`, item = first interest (`gift` if none), 1 pc,
  `maxPrice` = gift budget, `byDate` = occasion start, reason naming occasion, date and budget.
- `gift_person_unknown`: an occasion with no matching person is skipped and recorded.
- `gift_arrives_in_time`: an order placed on `weekStart` arrives at least one day before `byDate`
  (UTC dates). Negative delivery days or unreadable dates fail.
- A shortlist drops, in this order of checks: `gift_out_of_stock`; `gift_over_budget` (price not
  above 0 and within `maxPrice`; no `maxPrice` drops all); `gift_arrives_late` (no `byDate` drops
  all). The rest sort by rating (high first, unrated last), then price (low first), ties keeping
  input order. The first 3 are kept; the others are recorded as `gift_shortlist_full`.
- Every product not kept has exactly one adjustment naming it.

## Owned files

`data/week/people.json`, `src/domain/gifting.ts`, `src/domain/schemas.ts` (optional field only),
`tests/gifting.test.ts`, this spec.

## Tests

Sample people and one birthday; unknown person; no occasions; delivery boundary; shortlist cap,
every drop rule, sort order and stability; missing data fails closed.

## Out of scope

Calendar parsing, store calls, the decision card, recurring dates, learning tastes.
