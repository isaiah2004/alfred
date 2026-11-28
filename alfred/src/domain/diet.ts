import { DietGoals } from './schemas.ts';
import type { Adjustment, Need, Unit } from './schemas.ts';
import type { Ingredient } from './nutrition.ts';

/** Share of the weekly protein target the list must cover; staples at home supply the rest. */
const LIST_PROTEIN_SHARE = 0.4;
const MIN_PROTEIN_PER_100G = 10;
const PROTEIN_SOURCES = 3;
const MIN_KCAL_SHARE = 0.3;
const PACK_STEP = 50;

/** Why the household must not eat this ingredient, or undefined if it may. */
function rejection(diet: DietGoals, ing: Ingredient): string | undefined {
  // The schema lists diets from strictest to widest, so each one includes those before it.
  const order = DietGoals.shape.diet.options;
  if (order.indexOf(ing.diet) > order.indexOf(diet.diet)) return `it is ${ing.diet} and the household is ${diet.diet}`;
  const allergen = ing.allergens.find((a) => diet.allergens.includes(a));
  if (allergen) return `it contains the allergen ${allergen}`;
  const avoided = [ing.id, ing.category].find((a) => diet.avoid.includes(a));
  if (avoided) return `${avoided} is on the avoid list`;
  if (ing.caffeine && diet.avoid.includes('caffeine')) return 'it has caffeine, which is on the avoid list';
  return undefined;
}

/** True only if diet, allergens and the avoid list all permit the ingredient. */
export function allowedFor(diet: DietGoals, ing: Ingredient): boolean {
  return rejection(diet, ing) === undefined;
}

const isGrocery = (n: Need) => n.source !== 'wishlist' && n.source !== 'gift';

const gramsOf = (qty: number, unit: Unit, ing: Ingredient) => (unit === 'pc' ? qty * ing.typicalServingG : qty);

/** Smallest quantity, in 50 g/ml steps or whole pieces, that holds at least `grams`. */
function qtyFor(grams: number, unit: Unit, ing: Ingredient): number {
  const step = unit === 'pc' ? ing.typicalServingG : PACK_STEP;
  // The tolerance stops floating-point noise from adding a whole extra step.
  const steps = Math.ceil(grams / step - 1e-9);
  return unit === 'pc' ? steps : steps * PACK_STEP;
}

function total(needs: Need[], table: Map<string, Ingredient>, nutrient: 'protein' | 'kcal'): number {
  return needs.filter(isGrocery).reduce((sum, n) => {
    const ing = table.get(n.item);
    return ing ? sum + (gramsOf(n.qty, n.unit, ing) * ing.per100g[nutrient]) / 100 : sum;
  }, 0);
}

/** Applies diet_filter, protein_gap_fill and kcal_check to the week's needs, without mutating them. */
export function dietNeeds(diet: DietGoals, ingredients: Ingredient[], existing: Need[]): { needs: Need[]; adjustments: Adjustment[] } {
  const table = new Map(ingredients.map((i) => [i.id, i]));
  const adjustments: Adjustment[] = [];

  const needs = existing.filter((n) => {
    const ing = table.get(n.item);
    const why = isGrocery(n) && ing ? rejection(diet, ing) : undefined;
    if (why) adjustments.push({ rule: 'diet_filter', needId: n.id, before: n.qty, after: 0, reason: `dropped ${n.item}: ${why}` });
    return !why;
  });

  const target = diet.proteinGPerDay * diet.householdSize * 7;
  const covered = total(needs, table, 'protein');
  const gap = Math.max(0, LIST_PROTEIN_SHARE * target - covered);
  adjustments.push({
    rule: 'protein_gap_fill',
    reason: `weekly protein target ${Math.round(target)} g, list covers ${Math.round(covered)} g, gap ${Math.round(gap)} g after assuming staples at home`,
  });

  if (gap > 0) {
    const sources = ingredients
      .filter((i) => allowedFor(diet, i) && !i.caffeine && i.per100g.protein >= MIN_PROTEIN_PER_100G)
      // Protein per kcal, highest first, cross-multiplied to avoid dividing by zero.
      .sort((a, b) => b.per100g.protein * a.per100g.kcal - a.per100g.protein * b.per100g.kcal || a.id.localeCompare(b.id))
      .slice(0, PROTEIN_SOURCES);
    for (const ing of sources) {
      const at = needs.findIndex((n) => isGrocery(n) && n.item === ing.id);
      const old = needs[at];
      const unit = old?.unit ?? ing.unit;
      const qty = qtyFor(((gap / sources.length) * 100) / ing.per100g.protein, unit, ing);
      const protein = Math.round((gramsOf(qty, unit, ing) * ing.per100g.protein) / 100);
      const reason = `adds ${protein} g protein toward the ${Math.round(target)} g weekly target`;
      if (old) needs[at] = { ...old, qty: old.qty + qty, reason: `${old.reason.replace(/\.$/, '')}; ${reason}` };
      else needs.push({ id: `need_diet_${ing.id}`, source: 'diet', item: ing.id, qty, unit, reason, perishable: ing.perishable });
    }
  }

  const kcal = total(needs, table, 'kcal');
  const weeklyKcal = diet.kcalPerDay * diet.householdSize * 7;
  if (kcal < MIN_KCAL_SHARE * weeklyKcal) {
    adjustments.push({
      rule: 'kcal_check',
      reason: `the list holds ${Math.round(kcal)} kcal, under ${MIN_KCAL_SHARE * 100}% of the ${Math.round(weeklyKcal)} kcal weekly need`,
    });
  }

  return { needs, adjustments };
}
