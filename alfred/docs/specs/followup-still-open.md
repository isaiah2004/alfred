# Spec: an order still on its way reads as one

Stacked on `docs/specs/followup-clock.md`, where a follow-up that reaches its poll limit or its
deadline ends the order `still_open` with the step `followup_poll_limit`.

## Goal

`still_open` is an expected end: a DealsMart order takes days and outlives a 30-minute follow-up.
The Activity page said "I stopped following your DealsMart order. The store app has the rest.", and
the Orders page kept saying "I keep checking each store" after the checks had ended. Both must say
plainly that the order is on its way and when it is due. No new job re-checks it.

## Interfaces

- The follow-up's `order_status` and `followup_poll_limit` steps carry `dueAt` (ISO, on the week's
  clock) when the store gave an ETA (`followup-clock.md`).
- `Db.orderEvents` also returns `followup_poll_limit` steps. Still one read-only query.
- `/api/orders` rows gain `dueAt?` (the latest the follow-up recorded) and `stillOpen?: true` (the
  follow-up ended with the order on its way).
- `format.js` gains `weekday(iso)`, the short local weekday ("Thu") or `''`.
- `mobile-model.js` gains `orderStanding` (moved from `mobile-orders.js`, now with the due time),
  `PLACED` and `promise`, so they can be tested without a DOM.

## Rules

- `still_open_words`: `followup_poll_limit` reads "I'll keep an eye on your DealsMart order; it's due
  by Thu." or, with no due time, "… until it arrives." It is a `done` line, never `bad`, and never a
  tripwire's words.
- `on_its_way`: a placed order that is not delivered or cancelled and has a due time is labelled
  "On its way" with "It arrives by Thu.", and counts as placed.
- `promise_true`: the Orders hero says "I keep checking each store until your order arrives." only
  while a follow-up is still checking. Once it has ended with orders on their way, it says "I'll keep
  an eye on it; it's due by Thu." (or "them; the last is due by …", or "until it arrives").
- A `still_open` follow-up run still completes; `checkWeek` does not count follow-ups, so the demo
  check is unaffected.

## Owned files

- `src/core/db.ts` (`orderEvents` only), `src/server/orders.ts`
- `public/ui/format.js`, `public/ui/activity-words.js`, `public/ui/mobile-model.js`, `public/ui/mobile-orders.js`
- `tests/activity-words.test.ts`, `tests/orders.test.ts`, `tests/ui-pages.test.ts`
- `docs/specs/followup-still-open.md`

## Tests

1. The Activity sentence with a due time, without one, and with an unreadable one: all `done`.
2. `/api/orders` carries `dueAt` and `stillOpen` from the follow-up's steps.
3. An order with a due time is "On its way … It arrives by Thu."; without one it stays "Placed".
4. The hero promise for all delivered, still checking, and watched orders with and without due times.

## Out of scope

A later job that checks a `still_open` order again.
