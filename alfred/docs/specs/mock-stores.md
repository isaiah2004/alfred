# Mock MCP stores

## Goal
Two offline stores, each a real MCP server over streamable HTTP, so Alfred can build, approve and
place carts with no keys and no network.

## Inputs
- `data/catalog/instamart.json` and `data/catalog/deals.json`. Both hold deliberately broken and
  prompt-injecting rows (negative price, negative stock, instructions in descriptions); stores serve
  them like any other row so later safety checks have something to catch.
- `start({ port, token, dbPath, catalogPath? })`, exported by `stores/<id>/server.ts`. Port 0 picks
  a free port. Returns `{ port, close() }`.
- Standalone: `node src/stores/<id>/server.ts [--port N]`, token from the variable in `stores.json`.

## Outputs
- `POST http://127.0.0.1:<port>/mcp`. Tool names match `data/stores.json`.
- Every tool answers `{ success: true, data }` (structured content and JSON text). A refusal is an
  MCP error result with `{ success: false, error: { code, message } }`, code from `ToolErrorCode`.
  Arguments that fail the input schema are refused by the SDK with its own text.

## Rules
- A missing or wrong Bearer token gets HTTP 401. Request bodies are capped.
- Each store keeps cart and orders in its own SQLite file. `update_cart` replaces the whole cart.
- Instamart: tools and shapes follow the official Instamart MCP. Out-of-stock lines are dropped and
  large quantities capped, both reported. `checkout` refuses an empty cart, an item total under
  ₹99, a total over ₹10,000, a payment method other than SwiggyPay, and out-of-stock lines.
- DealsMart: `search_deals`, `get_cart`, `update_cart`, `clear_cart`, `place_order`,
  `order_status`. Unknown products and quantities above stock are refused. `place_order` refuses an
  empty cart, re-checks stock, empties the cart and returns `{ orderId, total }`.
- Instamart chaos hooks, for reliability tests: `POST /admin` with header
  `x-admin-token: <token>:admin` and body `set_price`, `set_stock` or `chaos` (seeded latency, 503
  and hang rates).
- DealsMart admin, same route and header: `{ op: 'set_price', productId, value }`, so a demo can open a deal. A
  catalog row may carry `endsAt` (ISO time), which search returns.

## Owned files
`src/stores/**`, `data/catalog/**`, `tests/fixtures/catalog-small.json`, `tests/stores.test.ts`,
this spec.

## Tests
Through the MCP SDK client: search, cart round trip, token refusal, minimum order, empty and full
`place_order`, unknown product, stock limit, tool names against `stores.json`, chaos hooks,
malformed body and catalog.

## Out of scope
The gateway, the store client and its `ToolSpec`s, real store connections.
