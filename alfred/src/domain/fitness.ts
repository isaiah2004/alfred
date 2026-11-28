import { z } from 'zod';
import { FitnessDay, type Adjustment, type DietGoals } from './schemas.ts';

const MIN_DAYS = 3;
const TRAINING_MINUTES_FOR_PROTEIN = 240;
const KCAL_TOPUP_CAP = 500;
const SHORT_SLEEP_MINUTES = 390;

const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
const sum = (xs: number[]): number => xs.reduce((a, b) => a + b, 0);

/** Validates a week of fitness days; throws one error naming the first bad field. */
export function parseFitness(json: unknown): FitnessDay[] {
  const parsed = z.array(FitnessDay).safeParse(json);
  if (parsed.success) return parsed.data;
  const [issue] = parsed.error.issues;
  const where = issue?.path.length ? issue.path.join('.') : '(root)';
  throw new Error(`fitness: invalid day data at ${where}: ${issue?.message ?? 'unknown error'}`);
}

/**
 * Turns a week of fitness days into diet goal changes, one adjustment per rule that fires.
 * Returns new goals and never mutates `diet`. With fewer than 3 days nothing changes.
 */
export function fitnessTargets(
  diet: DietGoals,
  days: FitnessDay[],
): { diet: DietGoals; adjustments: Adjustment[] } {
  const next: DietGoals = { ...diet, allergens: [...diet.allergens], avoid: [...diet.avoid] };
  if (days.length < MIN_DAYS) {
    const reason = `Only ${days.length} day(s) of fitness data, below the ${MIN_DAYS} needed, so no diet goal changed.`;
    return { diet: next, adjustments: [{ rule: 'fitness_data_insufficient', reason }] };
  }
  const adjustments: Adjustment[] = [];

  const minutes = sum(days.map((d) => d.exerciseMinutes));
  if (minutes >= TRAINING_MINUTES_FOR_PROTEIN) {
    const before = next.proteinGPerDay;
    next.proteinGPerDay = Math.round(before * 1.2);
    adjustments.push({
      rule: 'training_load_protein',
      before,
      after: next.proteinGPerDay,
      reason: `${minutes} exercise minutes this week reached ${TRAINING_MINUTES_FOR_PROTEIN}, so protein rises from ${before} g to ${next.proteinGPerDay} g a day.`,
    });
  }

  const avgKcal = mean(days.map((d) => d.activeKcal));
  const topUp = Math.min(KCAL_TOPUP_CAP, Math.round(avgKcal * 0.5));
  const kcalBefore = next.kcalPerDay;
  next.kcalPerDay = kcalBefore + topUp;
  adjustments.push({
    rule: 'active_kcal_topup',
    before: kcalBefore,
    after: next.kcalPerDay,
    reason: `Average active energy is ${Math.round(avgKcal)} kcal a day, so kcalPerDay rises by half that, capped at +${KCAL_TOPUP_CAP}: ${kcalBefore} to ${next.kcalPerDay} kcal.`,
  });

  const avgSleep = mean(days.map((d) => d.sleepMinutes));
  if (avgSleep < SHORT_SLEEP_MINUTES) {
    const alreadyAvoided = next.avoid.includes('caffeine');
    if (!alreadyAvoided) next.avoid.push('caffeine');
    const status = alreadyAvoided ? 'was already avoided' : 'is now avoided';
    adjustments.push({
      rule: 'short_sleep_less_caffeine',
      reason: `Average sleep is ${(avgSleep / 60).toFixed(1)} h, under 6.5 h, so caffeine ${status}.`,
    });
  }

  return { diet: next, adjustments };
}
