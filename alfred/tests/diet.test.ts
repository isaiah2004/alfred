import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { allowedFor, dietNeeds } from '../src/domain/diet.ts';
import { isPerishable, parseNutrition, type Ingredient } from '../src/domain/nutrition.ts';
import { DietGoals, Need } from '../src/domain/schemas.ts';

function ing(id: string, protein: number, kcal: number, extra: Partial<Ingredient> = {}): Ingredient {
  return {
    id, name: id, category: 'pulse', diet: 'vegan', allergens: [], per100g: { kcal, protein, carbs: 0, fat: 0, fiber: 0 },
    perishable: false, shelfLifeDays: 30, caffeine: false, carbDense: false, unit: 'g', typicalServingG: 50, ...extra,
  };
}

const eggs = ing('eggs', 12.6, 143, { diet: 'eggetarian', allergens: ['egg'], unit: 'pc' });
const chicken = ing('chicken', 23, 120, { diet: 'omnivore', category: 'meat' });
const paneer = ing('paneer', 18, 265, { diet: 'vegetarian', perishable: true });
const dal = ing('dal', 22, 343);
const soya = ing('soya', 52, 345);
const tofu = ing('tofu', 12, 100);
const rice = ing('rice', 7, 350);
const coffee = ing('coffee', 60, 100, { caffeine: true });
const peanutButter = ing('peanut_butter', 25, 590, { allergens: ['peanut'] });
const table = [eggs, chicken, paneer, dal, soya, tofu, rice, coffee, peanutButter];

const goals: DietGoals = {
  kcalPerDay: 1900, proteinGPerDay: 95, diet: 'vegetarian', allergens: ['peanut'], avoid: [], householdSize: 2, weeklyBudget: 4500,
};

const need = (item: string, qty: number, extra: Partial<Need> = {}): Need => ({
  id: `need_${item}`, source: 'pantry', item, qty, unit: 'g', reason: 'running low.', perishable: false, ...extra,
});

test('a vegetarian rejects eggs and chicken and accepts paneer and dal', () => {
  assert.deepEqual([eggs, chicken, paneer, dal].map((i) => allowedFor(goals, i)), [false, false, true, true]);
  assert.equal(allowedFor({ ...goals, diet: 'vegan' }, paneer), false);
  assert.equal(allowedFor({ ...goals, diet: 'omnivore' }, chicken), true);
});

test('a peanut allergy drops a peanut butter pantry need and records diet_filter', () => {
  const r = dietNeeds(goals, table, [need('peanut_butter', 200)]);
  assert.ok(!r.needs.some((n) => n.item === 'peanut_butter'));
  const drops = r.adjustments.filter((a) => a.rule === 'diet_filter');
  assert.equal(drops.length, 1);
  assert.equal(drops[0]?.needId, 'need_peanut_butter');
  assert.match(drops[0]?.reason ?? '', /allergen peanut/);
});

test('caffeine, an id or a category in the avoid list blocks the ingredient', () => {
  assert.equal(allowedFor(goals, coffee), true);
  assert.equal(allowedFor({ ...goals, avoid: ['caffeine'] }, coffee), false);
  assert.equal(allowedFor({ ...goals, avoid: ['dal'] }, dal), false);
  assert.equal(allowedFor({ ...goals, avoid: ['pulse'] }, dal), false);
});

test('the protein gap is filled by the same three best sources with quantities rounded up', () => {
  const r = dietNeeds(goals, table, []);
  assert.deepEqual(r, dietNeeds(goals, [...table].reverse(), []));
  // Gap 532 g, so each source supplies at least 177.33 g.
  assert.deepEqual(r.needs.map((n) => [n.id, n.qty, n.perishable]), [
    ['need_diet_soya', 350, false],
    ['need_diet_tofu', 1500, false],
    ['need_diet_paneer', 1000, true],
  ]);
  assert.equal(r.needs[0]?.reason, 'adds 182 g protein toward the 1330 g weekly target');
  const summary = r.adjustments.filter((a) => a.rule === 'protein_gap_fill');
  assert.equal(summary.length, 1);
  assert.match(summary[0]?.reason ?? '', /target 1330 g, list covers 0 g, gap 532 g/);
});

test('sources that tie on protein per kcal are ordered by id', () => {
  const r = dietNeeds(goals, ['d', 'b', 'c', 'a'].map((id) => ing(id, 20, 200)), []);
  assert.deepEqual(r.needs.map((n) => n.item), ['a', 'b', 'c']);
});

test('a source sold by the piece is rounded up to whole pieces', () => {
  const r = dietNeeds({ ...goals, diet: 'eggetarian' }, [eggs], []);
  // 532 g protein at 6.3 g per 50 g piece is 84.4 pieces.
  assert.deepEqual(r.needs.map((n) => [n.qty, n.unit]), [[85, 'pc']]);
});

test('an existing need for a chosen ingredient is increased, not duplicated', () => {
  const existing = [need('soya', 100)];
  const r = dietNeeds(goals, table, existing);
  const soyaNeeds = r.needs.filter((n) => n.item === 'soya');
  assert.equal(soyaNeeds.length, 1);
  // Covered 52 g leaves a 480 g gap: 160 g each, which is 350 g more soya.
  assert.deepEqual([soyaNeeds[0]?.id, soyaNeeds[0]?.source, soyaNeeds[0]?.qty], ['need_soya', 'pantry', 450]);
  assert.match(soyaNeeds[0]?.reason ?? '', /^running low; adds 182 g protein/);
  assert.deepEqual(existing, [need('soya', 100)]);
});

test('a list that already covers the protein share gets no new needs', () => {
  const existing = [need('soya', 1100)];
  const r = dietNeeds(goals, table, existing);
  assert.deepEqual(r.needs, existing);
  assert.match(r.adjustments[0]?.reason ?? '', /gap 0 g/);
});

test('a list under 30 percent of weekly kcal is noted without changing quantities', () => {
  const low = dietNeeds(goals, table, [need('soya', 1100)]);
  assert.deepEqual(low.adjustments.map((a) => a.rule), ['protein_gap_fill', 'kcal_check']);
  const enough = dietNeeds(goals, table, [need('soya', 1100), need('rice', 1500)]);
  assert.deepEqual(enough.adjustments.map((a) => a.rule), ['protein_gap_fill']);
});

test('wishlist and gift needs are untouched and count for no protein', () => {
  const others = [need('chicken', 5000, { source: 'wishlist' }), need('soya', 5000, { source: 'gift' })];
  const r = dietNeeds(goals, table, others);
  assert.deepEqual(r.needs.slice(0, 2), others);
  assert.ok(r.needs.some((n) => n.id === 'need_diet_soya'));
  assert.match(r.adjustments[0]?.reason ?? '', /covers 0 g/);
});

const read = (...path: string[]): unknown => JSON.parse(readFileSync(join(import.meta.dirname, '..', 'data', ...path), 'utf8'));

test('the shipped data produces needs with no allergen or diet violations', () => {
  const shipped = parseNutrition(read('nutrition.json'));
  const diet = DietGoals.parse(read('week', 'diet.json'));
  const pantry = [need('peanut_butter', 200), need('eggs', 6, { unit: 'pc' }), need('toor_dal', 500)];
  const { needs } = dietNeeds(diet, shipped, pantry);
  assert.equal(needs.filter((n) => n.source === 'diet').length, 3);
  for (const n of needs) {
    Need.parse(n);
    const found = shipped.find((i) => i.id === n.item);
    assert.ok(found, n.item);
    assert.ok(['vegan', 'vegetarian'].includes(found.diet), n.item);
    assert.ok(!found.allergens.includes('peanut'), n.item);
  }
  assert.equal(isPerishable(shipped)('paneer'), true);
  assert.equal(isPerishable(shipped)('toor_dal'), false);
});

test('malformed nutrition JSON throws', () => {
  assert.throws(() => parseNutrition({}));
  assert.throws(() => parseNutrition({ ingredients: [] }));
  assert.throws(() => parseNutrition({ ingredients: [{ ...dal, diet: 'nonveg' }] }));
});
