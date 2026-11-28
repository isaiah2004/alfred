# Processes

## Goal
Keep credentials away from the agent, and make every store effect stoppable from outside it.

## Gateway (`proc/gateway.ts`)
- Reads `data/stores.json`. Starts each mock store in-process on a free port; connects to a real
  store's URL only under `--live`. A `mockModule` must name one of the two built-in mock stores,
  imported statically; tests inject a start function instead.
- Credentials come from `process.env[tokenEnv]` (mock stores have a development default).
- Serves `POST /call { tool: "<store>.<capability>", args }` on loopback. The caller sends its run
  id and a per-run capability secret, never a store token.
- A call is forwarded only under a lease granted to that run, valid for `LEASE_MS`. Revoking is
  sticky and aborts the run's in-flight upstream requests.
- A write also needs the run to be `running` and `kill_all` off, checked in the database in the
  same tick the write is accepted. Accepted writes are logged as `WriteRecord`s.
- Checkout also needs a single-use approval token matching the cart read from the store just then.
- A config that marks `checkout` below `irreversible`, or a cart write as `read`, is refused.

## Store tools (`agent/storetools.ts`)
- One `ToolSpec` per configured capability, named `<store>.<capability>`, kind from the config.
- Cart contract: `update_cart` replaces the cart with `items`, each carrying `spinId` or
  `productId` and a `quantity`. `get_cart` is normalized by the gateway into a `StoreCart`.
- `update_cart` and `clear_cart` commit only if the cart read back is exactly what was asked.
- Prices for cap checks come only from store responses. An item without one is denied
  (`unpriced_item`). Checkout's amount and cart hash come from the cart read from the store.

## Tests
`tests/gateway.test.ts`, against the fake MCP store in `tests/helpers/fakestore.ts`.

## Out of scope
Minting approvals, the spend ledger, store-specific logic, the dashboard.
