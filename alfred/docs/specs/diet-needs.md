# Diet goals to item needs

## Goal
Turn the household's diet goals into grocery needs: remove what the household must not eat, and add
protein sources when the week's list falls short.

## Inputs
- `DietGoals` (`data/week/diet.json`).
- Ingredients parsed from `data/nutrition.json`.
- The `Need`s produced by earlier stages.

## Outputs
`{ needs, adjustments }`. Inputs are never mutated. `wishlist` and `gift` needs pass through
untouched; every other need is a grocery need.

## Rules, in order
1. `diet_filter`: drop a grocery need whose ingredient breaks the diet (vegan ⊂ vegetarian ⊂
   eggetarian ⊂ omnivore), contains a listed allergen, has its id or category in `avoid`, or has
   caffeine while `caffeine` is in `avoid`. One adjustment per drop, naming the cause.
2. `protein_gap_fill`:
   - target = `proteinGPerDay × householdSize × 7`.
   - covered = protein in the remaining grocery needs (`g`/`ml` against `per100g`; one `pc`
     weighs `typicalServingG`).
   - gap = `max(0, 0.4 × target − covered)`; about 60% is assumed to come from staples at home.
   - Split the gap equally over the 3 allowed, non-caffeinated ingredients with at least 10 g
     protein per 100 g and the most protein per kcal (ties by id).
   - Round up to 50 g/ml or a whole piece. Emit a `diet` need `need_diet_<id>`, or increase the
     existing grocery need for that ingredient.
   - One summary adjustment states target, covered and gap.
3. `kcal_check`: if grocery kcal is below 30% of `kcalPerDay × householdSize × 7`, add an
   adjustment. Quantities do not change.

A grocery need whose item is not in the table cannot be judged: it is kept and counts for no
protein or kcal.

## Owned files
`data/nutrition.json`, `data/week/diet.json`, `src/domain/nutrition.ts`, `src/domain/diet.ts`,
`tests/diet.test.ts`, `docs/specs/diet-needs.md`.

## Tests
Diet order; allergen drop; caffeine block; deterministic three-source fill with rounding; increase
without duplicates; no gap; wishlist and gift untouched; shipped data has no violations; malformed
nutrition JSON throws.

## Out of scope
Meal-by-meal recipes, file reading, store product mapping.
