# Phone: Gifts and Orders

Goal: two small screens on `/m`, reached from the home grid, in the Today look (navy hero, white cards, pills, date tiles) and customer words only (`plain_words` in `docs/specs/ui-customer.md`).

## Screens

- **`#gifts`** (`public/ui/mobile-gifts.js`): a hero ("1 gift needs you" / "Your gifts are sorted", occasions, total budget, picked), **Coming up**: the occasions from `/api/upcoming` with their date tile, gift budget and where the gift stands, and **Gift picks**: every gift decision in the Sunday session and recent top-ups, with the chosen option, its price and a pill (Waiting for your pick, My suggestion, You picked this, Ordered, Ready to pay, Check with the store, Didn't go through, Needs your OK again, Left out). A pick that needs the user links to `#session`.
- **`#orders`** (`public/ui/mobile-orders.js`): a hero (orders placed, spent, delivered) and one card per store result that was sent, newest first: store, items, Sunday order or Mid-week top-up, the time, the amount, and a pill: Placed, Handed off to you to pay, Delivered, Didn't go through, Check with the store, Needs your OK again (links to `#session`).
- Both: a back link to Home (`#today`) and empty states. Orders refetches the route at most every 15 s, and waits 60 s after a failure.

## Interface

`GET /api/orders` → `{ orders: OrderUpdate[] }` (`src/server/orders.ts`), read-only:
`{ sessionId, storeId, status, orderId?, at, tracking?, trackedAt? }`. It reads the last 500 `trace.store_result` and `order_status` step events through `Db.orderEvents(limit)`: the latest result per session and store, newest first, with the latest status the follow-up read for its order id. Stamps are mapped to the page's clock. Rows that fail validation are skipped. No write route.

## Rules

- `orders_from_trace`: amounts, items and statuses come from the session `results` and carts; the route adds only times and the store's latest word.
- `delivered_or_cancelled`: tracking `delivered` shows Delivered; `cancelled` shows Didn't go through; any other tracking shows Placed with "Latest from <store>: <status>".
- `gift_follows_the_order`: a gift shows its store result like Orders does: unknown outcome is Check with the store, failed is Didn't go through.
- `gift_never_picked_for_you`: a gift without a chosen option is shown as waiting, never as decided.

## Owned files

`public/ui/mobile-gifts.js`, `mobile-gifts.css`, `mobile-orders.js`, `mobile-orders.css`, `src/server/orders.ts`, `tests/orders.test.ts`, this spec. Shared one-liners: `Db.orderEvents` in `src/core/db.ts`, two imports and one `VIEWS` line in `mobile.js`, two stylesheet links in `mobile.html`, one import and one route in `src/server/http.ts`.

## Tests

`tests/orders.test.ts`: latest result per store, newest first, with the follow-up status and mapped times; bad rows skipped; empty db; `GET /api/orders` served and a POST refused.

## Out of scope

The home grid itself, lighting a tab for these pages, writing orders, notifications.
