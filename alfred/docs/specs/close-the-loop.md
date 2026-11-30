# Close the loop: deliveries and queued signals shape the next Sunday

## Goal
What happened during the week changes what Alfred plans next. A delivered order updates the pantry the
pantry tick and the weekly job read. A queued training spike adds protein to next Sunday's plan, and an
item a mid-week order already delivered is skipped. Each change is a trace step or adjustment with a reason.

## Interfaces
- `src/domain/carryover.ts` (pure):
  - `Delivery`: `{ storeId, orderId, sessionId, at, items: [{ ingredientId, qty, unit }] }`.
  - `deliveredItems(session, storeId)`: the grocery lines of that store's cart, as what their needs asked for.
  - `restock(pantry, deliveries)`: the pantry with every delivered item added to its row.
  - `parseDeliveries(text)`: the stored log; unreadable reads as empty.
  - `carryStages(stages, { signals, deliveries, now })`: the week stages plus the two signal rules.
  - `DELIVERIES_KEY = 'pantry_deliveries'`: the `control` row holding the log (no schema change).
- `followUp(..., { onDelivered })` in `agent/jobs/followup.ts`: called once per order when its status turns `delivered`.
- `recordDelivery(db, delivery)` in `agent/jobs.ts`: appends inside one `BEGIN IMMEDIATE` transaction, once per order.

## Rules
- `delivery_restocks`: a delivered order adds each grocery line's need quantity to the pantry row with the same
  ingredient and unit. Items the pantry does not track, or in another unit, are left out. Recorded once per
  `storeId:orderId`, so a second delivered poll or a re-run follow-up adds nothing. Trace step
  `pantry_restocked`: "Your Instamart order arrived, so I updated your pantry."
- `workload_spike_protein`: each queued `workload_spike` adds 50 g of protein as the fresh (perishable) food
  with the most protein per kcal that the diet allows and the plan does not already hold, at least 8 g per 100 g.
  Reason: "Added greek yogurt because your week looks heavy: 120 exercise minutes on Tue against a usual 37."
- `bought_midweek`: an item a mid-week order delivered in the 7 days before the run is left out of the Sunday
  pantry restock. This covers a queued `runs_out_before_sunday` too. Reason: "Skipped rolled oats, bought on Mon."

## Owned files
`src/domain/carryover.ts`, `tests/carryover.test.ts`. Small edits: `agent/jobs.ts`, `agent/jobs/followup.ts`,
`agent/jobs/pantrytick.ts`, `public/ui/activity-words.js`, `scripts/demo-check.ts`, `README.md`, `AGENT.md`.

## Tests
A delivery updates the pantry once across repeated polls and a re-run follow-up. The pantry tick reads the
restocked pantry. A spike adds protein with its reason. A mid-week item is skipped with its reason. The
dashboard says each in plain words. `demo:check` asserts the default week's deliveries and both reasons.

## Out of scope
Use between Sundays (the pantry file is still the start-of-week stock), whole-pack quantities, converting
between units, and showing the restocked pantry on the household page.
