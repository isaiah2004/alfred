# Pantry model

## Goal

Turn what is in the pantry into restock needs, so the week's grocery list covers every item that
would run out inside its cover window. Pure domain logic; no I/O.

## Inputs

- `PantryItem[]` from the shared contract in `src/domain/schemas.ts` (`ingredientId`, `qty`,
  `unit`, `dailyUse`, `coverDays`). Parsed by `parsePantry`.
- `isPerishable(ingredientId): boolean`, supplied by the caller.
- Sample: `data/week/pantry.json`, a two-person vegetarian household.

## Outputs

- `daysLeft(item): number`: `qty / dailyUse`, or `Infinity` when `dailyUse` is 0.
- `pantryNeeds(pantry, isPerishable): Need[]`, the shared `Need` type with `source: 'pantry'`,
  sorted by `daysLeft` ascending (most urgent first).

## Rules

- **`restock_below_cover`**: `need = dailyUse × coverDays − qty`. Emit a need only when `need > 0`.
  - `id: 'need_pantry_<ingredientId>'`, `item: ingredientId`, `unit` unchanged.
  - `qty: Math.ceil(need)`.
  - `reason`: one sentence, for example `runs out in 2.5 days; restocking to cover 7 days`.
  - `perishable: isPerishable(ingredientId)`.
- An item with `dailyUse` 0 is stocked but unused: `daysLeft` is `Infinity`, and it yields no need.
- The input array and its items are never mutated.
- Malformed rows (negative `qty`, a unit outside `g`, `ml`, `pc`) make `parsePantry` throw, naming
  the bad field.

## Owned files

- `data/week/pantry.json`
- `src/domain/pantry.ts`
- `tests/pantry.test.ts`
- `docs/specs/pantry-model.md`

## Tests

`tests/pantry.test.ts`, one test per rule plus edge cases:

1. The shipped sample yields nine needs, with the most urgent (`curd`) first.
2. Stock exactly equal to the cover window yields no need.
3. `dailyUse` 0 yields no need and `daysLeft` is `Infinity`.
4. A fractional shortfall is rounded up to a whole unit.
5. The perishable flag comes from the lookup.
6. Negative quantity and a bad unit each make `parsePantry` throw.
7. `pantryNeeds` leaves its input unchanged.

## Out of scope

- Learning `dailyUse` from order history.
- Reading files from `domain/`. The test reads the sample; the runtime caller does not yet.
