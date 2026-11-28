# Chaos tests

Faults are injected between the gateway and a real mock Instamart, or by killing a real process; see
`docs/specs/chaos-tests.md`. Run them with `node --test tests/chaos.test.ts`. A row marked **Fixed** was a bug
until the named change.

A write that fails after its request may have left (`TIMEOUT`, `ABORTED`, `BUDGET_DEADLINE`, `UNAVAILABLE`,
`INTERNAL`) is journaled `unknown`, so reconcile checks the store. Errors raised before the send carry
`details: { sent: false }` (an aborted run, a refused connection to the gateway) and stay `failed`, as do
policy refusals.

| Fault | Expected | Observed | Test name |
|---|---|---|---|
| 1. A store never answers a write | Run ends `failed_safe` within its deadline, nothing committed | As expected | a write the store never answers ends the run failed_safe at its deadline with nothing committed |
| 1. Same, the write took effect | Intent `unknown` | **Fixed** (`core/runner.ts`): intent `unknown`, and reconcile accounts for the store's cart | a write cut off by the deadline is journaled unknown |
| 1. A cart read hangs before a write | Run ends `failed_safe` within its 1.5 s deadline | **Fixed** (`agent/storetools.ts`): the read honours the run signal; the run ends within the deadline plus 1 s | a cart read that hangs before a write does not outlast the run deadline |
| 2. HTTP 500 on a write | `failed_safe`, error named in the trace, intent `unknown` | As expected: `UNAVAILABLE` with the store's text, 3 attempts | a store answering http500 fails the run safe and the trace names the error |
| 2. A body that is not JSON | `failed_safe`, error named in the trace, intent `unknown` | As expected: `UNAVAILABLE` with the parse error, 3 attempts | a store answering garbage fails the run safe and the trace names the error |
| 2. An unreadable cart | Write not sent, `failed_safe` | As expected | an unreadable cart reply stops the write before it is sent |
| 2. Same, the trace | Error named in the trace | **Fixed** (`agent/storetools.ts`, `core/policy.ts`): the `unpriced_item` denial names the failed cart read | the trace names the unreadable cart |
| 3. Gateway process killed mid-run | No further write, `failed_safe` or `killed` | As expected: `failed_safe`, `gateway unreachable` in the trace | a gateway that dies mid-run gets no further write through and the run ends failed_safe |
| 3. Same, the write in flight | Intent `unknown` | **Fixed** (`core/runner.ts`, `proc/gatewayclient.ts`): intent `unknown` | the write in flight when the gateway died is journaled unknown |
| 4. Worker killed mid-write | Intent `unknown`, lease revoked | As expected: `NO_LEASE` for the dead run's capability | a worker that crashes mid-write leaves the intent unknown and its lease revoked |
| 4. Same, approval tokens | No token of the run stays active | **Fixed** (`proc/supervisor.ts`): `finish()` revokes the run's tokens | no approval token of the crashed run stays active |
| 5. Kill during checkout, order not yet sent | No order, no active token | As expected; DealsMart is never asked; the amount still counts toward the weekly cap as `unknown_outcome`, although nothing was sent | a kill before the order is sent lets no order through after it takes effect |
| 5. Kill while the store holds an order | No order after the kill; the first one stays tracked | As expected: `unknown_outcome`, counted toward the cap and journaled `unknown`; DealsMart is never asked | a kill while the store holds the order lets no order through after it takes effect |
| 6. A write slower than the tool timeout | `TIMEOUT`, bounded retries | As expected: 3 attempts, intent `unknown`, then `CIRCUIT_OPEN` | a store slower than the tool timeout gives TIMEOUT after a bounded number of retries |
| 6. Supervisor stop with writes still in flight | Gateway exits cleanly | **Fixed** (`proc/gateway.ts` on main, `proc/worker.ts`): every IPC send has a callback, so a send on a closing channel is not an error; the test holds a write in flight before stopping | the gateway exits cleanly when stopped with writes in flight |

Also seen, with no test: a dead gateway is not restarted or announced. The supervisor notices only when a
call or a lease grant fails.
