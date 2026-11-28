# Fitness signals

## Goal

Turn a week of Health Connect fitness days into small, explained changes to the diet goals,
so the weekly grocery plan matches how hard the user trained and slept. The rules are pure and
fail safe: too little data changes nothing.

## Inputs

- `FitnessDay[]` (shared contract in `src/domain/schemas.ts`), one record per day with `date`,
  `steps`, `sleepMinutes`, `exerciseMinutes`, `activeKcal` and optional `restingHeartRate`.
- The sample week is `data/week/fitness.json`: 7 days, 2026-11-23 to 2026-11-29.
- `DietGoals` (shared contract), the user's current goals.

## Outputs

- `parseFitness(json: unknown): FitnessDay[]`: validates the whole array or throws one error
  that names the bad field.
- `fitnessTargets(diet, days): { diet: DietGoals; adjustments: Adjustment[] }`: a new `DietGoals`
  and one `Adjustment` per rule that fired. The input `diet` is never mutated.

## Rules

Evaluated in this order. Each rule that fires adds one `Adjustment` with `rule`, `before`, `after`
where numeric, and a one-sentence reason that cites the numbers.

1. `fitness_data_insufficient`: fewer than 3 days. Change nothing; the only adjustment is this one.
2. `training_load_protein`: total `exerciseMinutes` at least 240. `proteinGPerDay` rises by 20%,
   rounded to a whole gram.
3. `active_kcal_topup`: `kcalPerDay` rises by `round(average activeKcal × 0.5)`, capped at +500.
   Average over all days in the input.
4. `short_sleep_less_caffeine`: average `sleepMinutes` under 390 (6.5 h). Adds `'caffeine'` to
   `avoid` unless it is already there; the cart builder then skips caffeinated items.

## Owned files

- `data/week/fitness.json`
- `src/domain/fitness.ts`
- `tests/fitness.test.ts`
- `docs/specs/fitness-signals.md`

## Tests

- The shipped sample triggers rules 2, 3 and 4, with exact new values.
- 239 vs 240 exercise minutes is the protein boundary.
- The kcal top-up is capped at +500 for a high average.
- Caffeine is not duplicated in `avoid`.
- Two days of data change nothing and report `fitness_data_insufficient`.
- A negative step count and a missing date each make `parseFitness` throw.
- The input `diet` object is not mutated.

## Out of scope

- Reading files (the caller passes parsed JSON).
- Live Health Connect access.
- Workout planning.
- Any change to the cart builder; it already reads `diet.avoid`.
