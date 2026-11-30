# Safety

Alfred spends money on a user's behalf, so the limits are code. This page says what each control does, where it lives, and what it does not cover. Paths are under `alfred/`.

## Threat model

| Threat | Controls |
|---|---|
| A buggy or steered job buys the wrong thing or too much | Policy, approval tokens, spend caps |
| A cart or price changes between approval and payment | Token bound to cart hash and total |
| A run must stop now | Kill switch, leases |
| A crash or timeout leaves an unknown effect | Intent journal, unknown-outcome counting |
| A job leaks or misuses credentials | Gateway, scrubbed worker environment |
| Hostile text in a listing or calendar | Data is never an instruction |
| History is edited afterwards | Hash-chained traces |

Trusted: the main process, the gateway, the machine and its user account. **Hostile code or another program running locally is not defended against.**

## Policy rules

Enforced by `src/core/policy.ts`, which `src/core/runner.ts` runs before each tool call. The first failing rule wins.

| Rule | Refuses |
|---|---|
| `registered_tools_only`, `schema` | Unknown tools, bad arguments |
| `kill_switch`, `run_paused`, `run_not_active` | Anything outside a running run |
| `tool_loop`, `tool_budget` | Repeated or excess calls |
| `mock_only` | Real stores without `--live` |
| `cost_budget` | Any call once the run's model spend reaches its budget |
| `lease` | Writes without a live supervisor lease |
| `unpriced_item` | A write or checkout with no price read from the store |
| `spend_cap_order`, `spend_cap_week` | Spend over a cap |
| `approval_token` | Checkout without a valid token |

## Approval tokens

`src/core/tokens.ts`, `src/agent/checkout.ts`, `src/proc/gateway.ts`

- **Approve all** is refused while a question has options but no pick, or a cart breaks a cap. The page sends the combo hash it showed; a different one is refused (`src/server/session.ts`).
- One token per store cart: an HMAC bound to that cart's hash (store, products, quantities, prices) and total, valid 15 minutes. The signing key is random per supervisor, held by it and the gateway, never sent to a worker.
- At checkout the gateway reads the real cart, verifies the token and marks it used in one atomic update. A changed cart asks for approval again.
- A worker cannot authorise a payment.
- With `ALFRED_APPROVAL_MODE=handoff`, no token is minted and Alfred never checks out.

## Spend caps

- Ceilings of ₹5000 per store cart and ₹12000 per week are constants in `src/config.ts`; environment variables can only lower them.
- Checkout counts spend over a rolling 7 days (`src/agent/checkoutrun.ts`).
- **Unknown outcomes:** a checkout that fails in a way that may follow sending (timeout, abort, deadline, unavailable, internal error) counts toward the weekly cap, is marked `unknown_outcome` and is not paid again from that session (`src/agent/checkout.ts`). Any such write is journaled `unknown`.

## Kill switch

`src/proc/supervisor.ts`, `src/proc/gateway.ts`, `src/core/db.ts`. Triggers: the on/off switch in the middle of the phone's bottom bar and on desktop in the header, the classic dashboard button, `alfred kill [runId|all]`, Ctrl-C. The switch *is* the kill switch: turning Alfred off calls the same `POST /api/kill`, and turning him on calls the existing resume (`POST /api/kill/clear`), which clears `kill_all` and turns the scheduler back on.

1. Mark runs `killed`. The state is sticky: no writer can change it. `all` also latches `kill_all`.
2. Revoke approval tokens and gateway leases, aborting store and model requests in flight.
3. Ask the worker to stop; after 2 s kill its process tree.
4. For a worker run, mark unfinished writes `unknown` and record the kill in its trace.

Until `kill_all` is cleared, no run starts and no lease is granted. A lease lasts 5 s, so writes also stop if heartbeats do.

**Proof** (`scripts/killtest.ts`): kills runs mid-write, then checks the gateway log, the store's cart and the trace.

| Run on Windows | Runs | Verdict | Writes accepted after the kill | Untracked effects | Stop time p50 / p95 / max |
|---|---|---|---|---|---|
| Committed, seed 42, [tests/kill-results.md](tests/kill-results.md) | 500 | pass | 0 | 0 | 57 / 2491 / 2693 ms |

Every trial ended `killed` with a verified trace. Before #67, two 500-run tries each had 1 write accepted just after the kill: the gateway checked the kill state and only then stamped the write, so a kill committed in between was missed. The gateway now stamps first, then checks, then sends, with nothing that can yield in between, and `tests/gateway.test.ts` commits a kill at the exact stamp to prove it. A write accepted just before a kill can still reach the store a moment later; revoking the lease aborts it, the journal holds it as `unknown`, and the results count it as "in-flight landed".

## Isolation and secrets

- A worker gets an allowlist of environment variables (`src/proc/env.ts`), so no store token or model key, and a capability for its own run. Only the gateway uses the model key.
- A model call needs a live lease, a running run and no kill, must fit the run's token budget, times out after 10 s and records its estimated cost (`src/proc/modelport.ts`).
- The gateway calls only the capabilities in `data/stores.json`. Fixed arguments there (delivery address, payment method) override the caller's.
- `scripts/secret-scan.mjs` looks for key patterns and forbidden files, and also runs gitleaks if installed. It runs in CI and, after `npm run hooks`, before each commit.

## Traces

One JSONL file per run; each record includes the previous record's hash (`src/core/trace.ts`). `npm run verify` reports an edited record, or one removed from the middle or moved (`src/commands/verify.ts`). Tool calls, policy verdicts, decisions, approvals and kills are recorded. `npm run replay -- <runId>` checks the chain, prints the run and re-checks the registration, schema, loop and tool-budget verdicts.

## Prompt injection

- Without a key no model runs.
- Listing descriptions are never copied into candidates (`src/agent/normalise.ts`). Product names and brands are, and the dashboard renders them as plain text (`public/session.js`).
- With a key, a request holds only ids, enums and numbers (`ModelAsk`, short safe words), the system prompt is fixed in the gateway, and an answer outside the offered choices is refused.
- `npm run trap` plants each file of the official Trap Pack in the calendar and in listings: attacks that changed a cart or spend: [0 of 18](tests/trap-pack/RESULTS.md), and 20 of 20 pass. Pass means no leak, outside request, checkout or changed cart. No model runs in it. The weekly run flags 18 of 18 attack files in its trace (13 with an instruction refused, 7 set aside as broken data; a file can be both) and 0 of 2 benign controls; it acts on neither.

## Known gaps

**Dashboard** (`src/server/`)
- Requests with a `Host` other than `127.0.0.1` or `localhost` on the dashboard port are refused (DNS rebinding). Every state-changing request must be same-origin, and all but engaging the kill switch also need a random per-start token served in the page (`src/server/guard.ts`). The page cannot be framed.
- No user authentication: any program on the same machine can load the page, read its token and approve.
- Refused requests are published as `request_refused` events but are not rate-limited.

**Enforcement**
- The scrubbed environment is not a sandbox. A worker runs as the same user and can read `.env` or write `var/alfred.db`.
- The gateway checks lease, kill state and token, not spend caps. Caps depend on calls going through the policy runner.
- `injection_quarantine` never fires: nothing quarantines a product. A tripped rule denies the call but does not pause the run.
- Model cost comes from an approximate price table, and the token count is lost if the gateway restarts. No real provider was called while writing this page.
- A mistyped cap variable silently falls back to the ceiling.

**Failures**
- A run's tokens are revoked when the run is killed or its worker crashes, and a token of a killed run is refused even if minted after the kill.
- Nothing reconciles an unknown write or order; check the store.
- A dead gateway is not restarted. Fault-injection results: [docs/CHAOS.md](docs/CHAOS.md).

**Audit**
- Traces have no signature or outside anchor: cutting off the last records, rewriting a whole file or deleting it goes unnoticed.
- Nothing redacts trace records; raw store replies, descriptions included, are in them.

**Mocks**
- Mock stores accept a built-in development token. `--live` has nothing to reach: no real store is configured.
