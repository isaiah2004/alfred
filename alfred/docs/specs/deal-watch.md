# Deal watch

## Goal
Watch the wishlist. A deal at or below the user's target is a rule hit (the target was their
choice); above it, the price is reported and nothing is bought.

## Inputs and outputs
- `data/week/wishlist.json`: `WishItem[]`.
- `domain/deals.ts` (pure): `wishlistNeeds(items)` gives one `wishlist` need per item
  (`need_wish_<id>`, qty 1 pc, `maxPrice` = target). `dealSignal(priceHistory, price, mrp?)` gives
  `{ lowest60, isLowest60, dropPctFrom30dAvg, dropPctFromMrp?, noHistory? }`; `dealNote(signal)`
  words it; `fakeDiscountGuard(signal, needId)` returns an `Adjustment` or nothing.
- `agent/jobs/dealwatch.ts`: `dealWatch(rt, items)` returns
  `{ hits: [{ wishId, productId, price, targetMet, note }] }`. Until the runtime merges it declares
  the slice it uses: `Rt { signal; call(name, args, why): Promise<{ok:true,result} |
  {ok:false,error:{code,message}}>; step(title, data) }`.

## Rules
- The history is taken as the store's 60-day window; no clock is read. The 30-day average covers
  entries within 30 days of the newest date. An empty history claims no low and no drop.
- `fake_discount_guard`: price above the 30-day average while at least 30% under MRP. It flags and
  is recorded; it does not change `targetMet`.
- Each item is searched at `<storeId or dealsmart>.search`; the cheapest in-stock listing wins.
  Rows with a non-positive price or unreadable fields are ignored.
- Each match records `deal_checked` (ids, numbers, flags; no store text). A failed search, an
  unreadable reply or no usable listing records `deal_check_failed` and the next item runs.
- An aborted `rt.signal` throws before any further call or record.

## Owned files
This spec, `data/week/wishlist.json`, `src/domain/deals.ts`, `src/agent/jobs/dealwatch.ts`,
`tests/deals.test.ts`; one appended line in `agent/jobs.ts` once it exists.

## Tests
Field mapping; low and averages; the guard and its boundaries; empty history; the job's hits; one
failed search; abort; the shipped wishlist.

## Out of scope
The store, carts and decisions, weekly-run wiring, checkout.
