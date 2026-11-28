# Deal watch

Map wishlist targets to needs and inspect supplied price histories without a clock. The latest 30 history entries determine the average; the full history determines the minimum. Empty histories use the current price. Flag an advertised discount of at least 30% when the current price exceeds the history average.

The job calls each store through the runtime, records numeric results and identifiers, continues after failed searches, and stops on abort. Tests cover mapping, signals, guard, empty history, job failures, abort, and fixture validation.

Owned: data/week/wishlist.json, src/domain/deals.ts, src/agent/jobs/dealwatch.ts, tests/deals.test.ts, docs/specs/deal-watch.md, and an appended registry line when available. Store implementation and weekly session integration are out of scope.
