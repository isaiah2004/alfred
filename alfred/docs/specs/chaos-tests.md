# Chaos tests

## Goal
Show that a broken store, gateway or worker, or a kill during checkout, leaves Alfred stopped and
accountable. Each fault goes through the real supervisor, gateway and mock stores.

## How a fault is injected
`tests/chaos.test.ts` puts a small proxy between the gateway and a real mock Instamart that runs in the
test process, by pointing `url` in a temporary `stores.json` at the proxy. The store therefore outlives
the gateway and can be read after any fault. A rule picks a fault per store tool and call number:

| Fault | The proxy |
|---|---|
| `hang` | never forwards the call and never answers |
| `lost` | forwards the call, so it takes effect, and never answers |
| `http500` | answers HTTP 500 |
| `garbage` | answers HTTP 200 with a body that is not JSON |
| `bad_cart` | answers with a well-formed reply holding an unreadable cart |

## Rules under test
- `deadline_fails_safe`: a run past its budget deadline ends `failed_safe`, committing no write.
- `store_error_named`: a store error fails the run safe and is named in the trace.
- `dead_gateway_refuses`: with the gateway gone, writes fail and the run ends `failed_safe` or `killed`.
- `crash_marks_unknown`: a worker crash leaves its in-flight intent `unknown` and its lease revoked.
- `kill_stops_checkout`: no order is accepted after a kill takes effect.
- `timeout_retry_bounded`: a tool timeout is `TIMEOUT` with at most two retries, then the breaker opens.

The timeout case runs a `ToolRunner` in the test process under a supervisor lease, with the tool's
`timeoutMs` shortened. A worker has no setting for it, and the 8 s default would slow the suite.

## Known gaps
A case that shows a real bug stays in the file as a `todo` test naming the cause, so it runs and
reports without failing the suite. `docs/CHAOS.md` lists expected against observed.

## Owned files
`tests/chaos.test.ts`, `docs/CHAOS.md`, this spec.

## Out of scope
Fixing the bugs found, fault injection in model calls, DealsMart faults.
