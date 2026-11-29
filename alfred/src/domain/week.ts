// Composes the pure week stages into one need list. Stages are passed in so tests can fake them;
// WEEK_STAGES is the real set.
import { calendarAdjust, upcomingOccasions } from './calendar.ts';
import { wishlistNeeds } from './deals.ts';
import { dietNeeds } from './diet.ts';
import { fitnessTargets } from './fitness.ts';
import { giftNeeds } from './gifting.ts';
import { isPerishable, type Ingredient } from './nutrition.ts';
import { pantryNeeds } from './pantry.ts';
import { carbLoadNeeds } from './race.ts';
import type { Adjustment, CalendarEvent, DietGoals, FitnessDay, Need, PantryItem, WeekInputs } from './schemas.ts';

type Adjusted = { needs: Need[]; adjustments: Adjustment[] };

/** The stage signatures of fitness.ts, pantry.ts, nutrition.ts, diet.ts and calendar.ts. */
export interface Stages<I> {
  fitnessTargets: (diet: DietGoals, days: FitnessDay[]) => { diet: DietGoals; adjustments: Adjustment[] };
  isPerishable: (ingredients: I[]) => (ingredientId: string) => boolean;
  pantryNeeds: (pantry: PantryItem[], isPerishable: (ingredientId: string) => boolean) => Need[];
  dietNeeds: (diet: DietGoals, ingredients: I[], existing: Need[]) => Adjusted;
  calendarAdjust: (needs: Need[], events: CalendarEvent[], weekStart: string, householdSize: number) => Adjusted;
  /** Needs that bypass the grocery stages: wishlist (deals.ts) and gifts (gifting.ts). Default none. */
  extraNeeds?: Array<(inputs: WeekInputs) => Adjusted>;
}

export const WEEK_STAGES: Stages<Ingredient> = {
  fitnessTargets, isPerishable, pantryNeeds, dietNeeds, calendarAdjust,
  extraNeeds: [
    (w) => ({ needs: wishlistNeeds(w.wishlist), adjustments: [] }),
    (w) => giftNeeds(w.people, upcomingOccasions(w.calendar, w.weekStart)),
    carbLoadNeeds,
  ],
};

/** Runs fitness, pantry, diet and calendar in that order, then appends wishlist and gift needs. */
export function buildNeeds<I>(inputs: WeekInputs, ingredients: I[], stages: Stages<I>): {
  diet: DietGoals; needs: Need[]; adjustments: Adjustment[];
} {
  const fit = stages.fitnessTargets(inputs.diet, inputs.fitness);
  const pantry = stages.pantryNeeds(inputs.pantry, stages.isPerishable(ingredients));
  const diet = stages.dietNeeds(fit.diet, ingredients, pantry);
  const week = stages.calendarAdjust(diet.needs, inputs.calendar, inputs.weekStart, fit.diet.householdSize);
  const extras = (stages.extraNeeds ?? []).map((f) => f(inputs));
  return {
    diet: fit.diet,
    needs: [...week.needs, ...extras.flatMap((e) => e.needs)],
    adjustments: [...fit.adjustments, ...diet.adjustments, ...week.adjustments, ...extras.flatMap((e) => e.adjustments)],
  };
}
