# Treg market check

## Goal
Before Alfred stages a mid-week order for a wishlist deal, it checks the price online through
Treg (Google Shopping via `serper.google.serp.shopping`). It stages only a deal at or under the
usual online price; otherwise it queues the deal for Sunday and says why. Without a Treg token
the check uses a committed snapshot, and a failing Treg never blocks the week.

## Interfaces
- **Gateway** (`proc/treg.ts`, PR a): `TregPort.call(ctx, toolId, args)` →
  `{ source: 'live' | 'snapshot' | 'none', toolId, costUsd, recordedAt?, label?, fallback?, callId?, body? }`.
  The gateway routes tool names `treg.<toolId>` to it, after the lease check and with the same
  kill check as a model call just before the request is sent.
- **Config**: `TREG_TOKEN` (read only by `tregToken()` in `config.ts`, called only in the gateway
  process; workers have a scrubbed environment), `ALFRED_TREG_CAP_RUN_USD` (default 0.02, hard
  ceiling 0.05), `ALFRED_TREG_CAP_WEEK_USD` (default 0.20, hard ceiling 0.50).
- **Snapshot**: `data/treg/shopping.json`: `{ label, recordedAt, handWritten, replies: { <q>: <Treg body> } }`.
  `npm run treg:snapshot` re-records it from the real API once a token exists (PR b).
- **Worker** (PR b): tool `treg.shopping` (`read`), `domain/market.ts` (pure): `marketPrices(body, query)`
  → `{ offers, medianInr, lowestInr }`, `dealVsMarket(price, market)`.

## Rules
- `treg_allowlist`: only the tool ids in `TREG_TOOLS` (read-only data tools) are ever sent.
- `treg_cap_run`, `treg_cap_week`: each call reserves its tool's `maxCostUsd` before it is sent,
  and is refused (`CAP_EXCEEDED`) if the run's or the week's Treg spend would pass its cap. The
  reservation settles to the real cost afterwards.
- Every request carries `X-Treg-Route-Max-Cost` (the tool's `maxCostUsd`) and an `Idempotency-Key`,
  so the one retry (timeout or 5xx) never pays twice.
- Cost is read only from the `X-Treg-Cost-Micro` header, added to the run's `cost_usd` (the live
  cost meter and the run's cost budget) and returned in the reply, so it lands in the trace.
- 402, 429, 5xx, a timeout or an unreadable reply falls back to the snapshot (labelled with the
  reason), or to `source: 'none'` ("no market check"). An abort is a kill, never a fallback.
- `deal_vs_market` (PR b): a mid-week order is staged only if the deal price is at or under the
  market median of matching INR offers. Over it, the deal is queued for Sunday with the reason
  ("₹2,299 vs ₹2,150 usual online"). No market data: the deal is handled as before, marked
  "no market check".

## Owned files
This spec, `src/proc/treg.ts`, `data/treg/shopping.json`, `tests/treg.test.ts`; one line each in
`proc/gateway.ts`; additive lines in `config.ts`, `.env.example`. PR b: `src/domain/market.ts`,
`src/agent/tregtools.ts`, `scripts/tregsnapshot.ts`, `tests/market.test.ts`, small additions to
`agent/runtime.ts`, `agent/jobs/checkin.ts`, `public/ui/activity-words.js`, `README.md`.

## Tests
Allowlist refusal; headers sent and cost from the header into `cost_usd`; fallback on 402, 429,
503 and a timeout; per-run and per-week caps deny; no token reads the snapshot without a request.
PR b: median and lowest from a fixture; stage under median, queue over; cost in the trace.

## Out of scope
Weather rules; other Treg tools; MCP access to Treg; paying with a wallet.
