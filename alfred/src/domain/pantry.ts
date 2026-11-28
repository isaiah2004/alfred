import { z } from 'zod';
import { round2 } from '../core/util.ts';
import { PantryItem } from './schemas.ts';
import type { Need } from './schemas.ts';

/** Validates pantry rows. Throws naming the bad field; never returns partial data. */
export function parsePantry(json: unknown): PantryItem[] {
  const parsed = z.array(PantryItem).safeParse(json);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`invalid pantry: ${problems}`);
  }
  return parsed.data;
}

/** Days until the item runs out at its current use; Infinity when nothing is used. */
export function daysLeft(item: PantryItem): number {
  return item.dailyUse === 0 ? Infinity : item.qty / item.dailyUse;
}

/**
 * Rule restock_below_cover: an item that would run out inside its cover window needs
 * enough to cover that window. Most urgent first. The input is not mutated.
 */
export function pantryNeeds(pantry: PantryItem[], isPerishable: (ingredientId: string) => boolean): Need[] {
  return pantry
    .map((item) => ({ item, need: item.dailyUse * item.coverDays - item.qty }))
    .filter(({ need }) => need > 0)
    .sort((a, b) => daysLeft(a.item) - daysLeft(b.item))
    .map(({ item, need }): Need => ({
      id: `need_pantry_${item.ingredientId}`,
      source: 'pantry',
      item: item.ingredientId,
      qty: Math.ceil(need),
      unit: item.unit,
      reason: `runs out in ${round2(daysLeft(item))} days; restocking to cover ${item.coverDays} days`,
      perishable: isPerishable(item.ingredientId),
    }));
}
