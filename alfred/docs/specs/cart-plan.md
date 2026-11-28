# Cart plan

Build deterministic per-store carts from needs, candidates and taste memory.
Use decide and packsFor, then storeCart for totals and approval hashes.
Trim against the minimum combo/budget cap and each store cap, removing wishlist,
gift, non-perishable pantry, other lines, and finally perishable diet lines.
Removal priorities apply globally, including store-only violations; ties use stable ids.
Each removal logs budget_trim with the removed line amount and zero after.
Inputs and outputs use the shared schemas; summary counts rule automation and taste.
Owned files: this spec, src/domain/cartplan.ts and tests/cartplan.test.ts.
Tests cover grouping, hashes, defaults, empty stock, trim priorities, caps and summary.
Store calls and taste persistence are out of scope.
