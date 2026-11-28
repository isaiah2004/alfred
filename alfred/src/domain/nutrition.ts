import { z } from 'zod';
import { DietGoals, Unit } from './schemas.ts';

const amount = z.number().nonnegative();

export const Ingredient = z.object({
  id: z.string(),
  name: z.string(),
  category: z.string(),
  diet: DietGoals.shape.diet,
  allergens: z.array(z.string()),
  per100g: z.object({ kcal: amount, protein: amount, carbs: amount, fat: amount, fiber: amount }),
  perishable: z.boolean(),
  shelfLifeDays: z.number().int().positive(),
  caffeine: z.boolean(),
  carbDense: z.boolean(),
  unit: Unit,
  typicalServingG: z.number().positive(),
});
export type Ingredient = z.infer<typeof Ingredient>;

const NutritionFile = z.object({ ingredients: z.array(Ingredient).min(1) });

export function parseNutrition(json: unknown): Ingredient[] {
  return NutritionFile.parse(json).ingredients;
}

/** Unknown ids count as not perishable. */
export function isPerishable(ingredients: Ingredient[]): (id: string) => boolean {
  const ids = new Set(ingredients.filter((i) => i.perishable).map((i) => i.id));
  return (id) => ids.has(id);
}
