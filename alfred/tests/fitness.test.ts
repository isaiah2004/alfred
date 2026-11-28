import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fitnessTargets, parseFitness } from '../src/domain/fitness.ts';
import type { DietGoals, FitnessDay } from '../src/domain/schemas.ts';

const diet: DietGoals = {
  kcalPerDay: 2000,
  proteinGPerDay: 90,
  diet: 'vegetarian',
  allergens: [],
  avoid: [],
  householdSize: 2,
  weeklyBudget: 4000,
};

/** A calm, rested day unless overridden; dates run 2026-11-23 onward. */
const week = (overrides: Partial<FitnessDay>[]): FitnessDay[] =>
  overrides.map((o, i) => ({
    date: `2026-11-${String(23 + i).padStart(2, '0')}`,
    steps: 8000,
    sleepMinutes: 420,
    exerciseMinutes: 0,
    activeKcal: 200,
    ...o,
  }));

const sample = (): unknown =>
  JSON.parse(readFileSync(new URL('../data/week/fitness.json', import.meta.url), 'utf8'));

test('the shipped sample week triggers protein, kcal and caffeine rules with exact numbers', () => {
  const days = parseFitness(sample());
  const out = fitnessTargets(diet, days);
  assert.deepEqual(
    out.adjustments.map((a) => a.rule),
    ['training_load_protein', 'active_kcal_topup', 'short_sleep_less_caffeine'],
  );
  assert.equal(out.diet.proteinGPerDay, 108);
  assert.equal(out.diet.kcalPerDay, 2229);
  assert.deepEqual(out.diet.avoid, ['caffeine']);
  const [protein, kcal, caffeine] = out.adjustments;
  assert.equal(protein?.before, 90);
  assert.equal(protein?.after, 108);
  assert.match(protein?.reason ?? '', /340 exercise minutes/);
  assert.equal(kcal?.before, 2000);
  assert.equal(kcal?.after, 2229);
  assert.match(kcal?.reason ?? '', /459 kcal/);
  assert.match(caffeine?.reason ?? '', /6\.3 h/);
});

test('parsing the shipped sample returns seven days from 2026-11-23 to 2026-11-29', () => {
  const days = parseFitness(sample());
  assert.equal(days.length, 7);
  assert.equal(days[0]?.date, '2026-11-23');
  assert.equal(days[6]?.date, '2026-11-29');
});

test('exactly 240 exercise minutes raises protein and 239 does not', () => {
  const at240 = fitnessTargets(diet, week([{ exerciseMinutes: 80 }, { exerciseMinutes: 80 }, { exerciseMinutes: 80 }]));
  const at239 = fitnessTargets(diet, week([{ exerciseMinutes: 80 }, { exerciseMinutes: 80 }, { exerciseMinutes: 79 }]));
  assert.equal(at240.diet.proteinGPerDay, 108);
  assert.ok(at240.adjustments.some((a) => a.rule === 'training_load_protein'));
  assert.equal(at239.diet.proteinGPerDay, 90);
  assert.ok(!at239.adjustments.some((a) => a.rule === 'training_load_protein'));
});

test('the kcal top-up is capped at 500 for a very active week', () => {
  const busy = week([{ activeKcal: 1400 }, { activeKcal: 1400 }, { activeKcal: 1400 }]);
  const out = fitnessTargets(diet, busy);
  assert.equal(out.diet.kcalPerDay, 2500);
  assert.equal(out.adjustments.find((a) => a.rule === 'active_kcal_topup')?.after, 2500);
});

test('caffeine is not duplicated in avoid when it is already listed', () => {
  const tired = week([{ sleepMinutes: 330 }, { sleepMinutes: 330 }, { sleepMinutes: 330 }]);
  const out = fitnessTargets({ ...diet, avoid: ['caffeine', 'alcohol'] }, tired);
  assert.deepEqual(out.diet.avoid, ['caffeine', 'alcohol']);
  assert.ok(out.adjustments.some((a) => a.rule === 'short_sleep_less_caffeine'));
});

test('two days of fitness data change nothing and report fitness_data_insufficient', () => {
  const out = fitnessTargets(diet, week([{ exerciseMinutes: 200, sleepMinutes: 300 }, { exerciseMinutes: 200 }]));
  assert.deepEqual(out.diet, diet);
  assert.deepEqual(out.adjustments.map((a) => a.rule), ['fitness_data_insufficient']);
});

test('a negative step count makes parseFitness throw', () => {
  const bad = [{ date: '2026-11-23', steps: -1, sleepMinutes: 420, exerciseMinutes: 0, activeKcal: 200 }];
  assert.throws(() => parseFitness(bad), /at 0\.steps/);
});

test('a missing date makes parseFitness throw', () => {
  const noDate = { steps: 8000, sleepMinutes: 420, exerciseMinutes: 0, activeKcal: 200 };
  assert.throws(() => parseFitness([noDate]), /at 0\.date/);
});

test('fitness targets never mutate the input diet goals', () => {
  const input: DietGoals = { ...diet, avoid: [], allergens: ['peanut'] };
  const before = structuredClone(input);
  const out = fitnessTargets(input, parseFitness(sample()));
  assert.deepEqual(input, before);
  assert.notEqual(out.diet, input);
  assert.notEqual(out.diet.avoid, input.avoid);
  assert.deepEqual(out.diet.allergens, ['peanut']);
});
