# Decision split

Turn each need and normalized store candidates into a deterministic rule or taste decision.
Inputs are Need, Candidate[] and TasteMemory; output is the shared Decision contract.
Filter stock first, then apply no candidates, gift, wishlist target, remembered pick,
single option, 15% unit-price winner, and brand taste rules in that order.
Options show capped, rounded-up pack line prices; ties sort by store and product id.
Gift ceilings apply to line prices. Missing wishlist ceilings do not authorize a purchase.
Owned files: this spec, src/domain/schemas.ts (append only), src/domain/decide.ts,
and tests/decide.test.ts. Tests cover every rule, stock, packs and price boundaries.
Store calls and memory persistence are out of scope.
