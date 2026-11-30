// What last week leaves for this Sunday: delivered orders restock the pantry, a queued training spike
// adds a fresh protein food, and an item a mid-week order already delivered is not bought again.
import { z } from 'zod';
import { round2 } from '../core/util.ts';
import { allowedFor } from './diet.ts';
import type { Ingredient } from './nutrition.ts';
import { Unit, type Adjustment, type DietGoals, type Need, type PantryItem, type Session } from './schemas.ts';
import type { Signal } from './signals.ts';
import type { Stages } from './week.ts';

/** The `control` row that holds the delivery log. */
export const DELIVERIES_KEY = 'pantry_deliveries';
const DAY_MS = 86_400_000;
const IST_OFFSET_MS = 330 * 60_000;
/** Extra protein one heavy day calls for, per queued spike. */
const SPIKE_PROTEIN_G = 50;
const FRESH_MIN_PROTEIN_PER_100G = 8;
const PACK_STEP = 50;
const GROCERY = new Set<Need['source']>(['pantry', 'diet', 'calendar', 'fitness']);

export const Delivery = z.object({
  storeId: z.string(), orderId: z.string(), sessionId: z.string(), at: z.iso.datetime(),
  items: z.array(z.object({ ingredientId: z.string(), qty: z.number().positive(), unit: Unit })),
});
export type Delivery = z.infer<typeof Delivery>;
type SpikeData = Extract<Signal, { kind: 'workload_spike' }>['data'];

const words = (id: string) => id.replaceAll('_', ' ');
const weekday = (ms: number) => new Date(ms).toUTCString().slice(0, 3);

/** Rule delivery_restocks: each grocery line of a store's delivered cart brings what its need asked for (its packs hold at least that). */
export function deliveredItems(session: Session, storeId: string): Delivery['items'] {
  const needs = new Map(session.needs.map((n) => [n.id, n]));
  return session.carts.filter((c) => c.storeId === storeId).flatMap((c) => c.lines).flatMap((l) => {
    const need = needs.get(l.needId ?? '');
    return need && GROCERY.has(need.source) ? [{ ingredientId: need.item, qty: need.qty, unit: need.unit }] : [];
  });
}

/** Deliveries in the planning window: after the previous Sunday run, i.e. the 7 days up to `now`. Older stock is already counted as used. */
function recent(deliveries: Delivery[], now: string): Delivery[] {
  const end = Date.parse(now);
  return deliveries.filter((d) => Date.parse(d.at) <= end && Date.parse(d.at) > end - 7 * DAY_MS);
}

/** The pantry with every delivery of the past 7 days added to its row (same ingredient and unit). Items it does not track are left out. */
export function restock(pantry: PantryItem[], deliveries: Delivery[], now: string): PantryItem[] {
  const items = recent(deliveries, now).flatMap((d) => d.items);
  return pantry.map((row) => {
    const added = items.filter((i) => i.ingredientId === row.ingredientId && i.unit === row.unit).reduce((sum, i) => sum + i.qty, 0);
    return added ? { ...row, qty: round2(row.qty + added) } : row;
  });
}

/** The stored log, or undefined if it is unreadable. Readers treat that as no deliveries: Alfred may buy again, never skip an item. */
export function parseDeliveries(text: string | undefined): Delivery[] | undefined {
  try {
    return text === undefined ? [] : z.array(Delivery).parse(JSON.parse(text));
  } catch {
    return undefined; // the caller decides: read as empty, but never overwritten
  }
}

/** Rule workload_spike_protein: the fresh food with the most protein per kcal the diet allows, not already planned. */
function spikeNeed(spikes: SpikeData[], diet: DietGoals, ingredients: Ingredient[], planned: Need[]): { needs: Need[]; adjustments: Adjustment[] } {
  const have = new Set(planned.map((n) => n.item));
  const food = ingredients
    .filter((i) => i.perishable && !i.caffeine && i.per100g.protein >= FRESH_MIN_PROTEIN_PER_100G && allowedFor(diet, i) && !have.has(i.id))
    .sort((a, b) => b.per100g.protein * a.per100g.kcal - a.per100g.protein * b.per100g.kcal || a.id.localeCompare(b.id))[0];
  if (!spikes.length) return { needs: [], adjustments: [] };
  if (!food) return { needs: [], adjustments: [{ rule: 'workload_spike_no_food', reason: 'Your week looks heavy, but no extra protein food fits your diet.' }] };
  const grams = (SPIKE_PROTEIN_G * spikes.length * 100) / food.per100g.protein;
  const qty = food.unit === 'pc' ? Math.ceil(grams / food.typicalServingG) : Math.ceil(grams / PACK_STEP) * PACK_STEP;
  const top = spikes.reduce((a, b) => (b.exerciseMinutes > a.exerciseMinutes ? b : a));
  const reason = `Added ${words(food.id)} because your week looks heavy: ${top.exerciseMinutes} exercise minutes on ${weekday(Date.parse(top.date))} against a usual ${Math.round(top.meanMinutes)}.`;
  const need: Need = { id: `need_fitness_${food.id}`, source: 'fitness', item: food.id, qty, unit: food.unit, perishable: true, reason };
  return { needs: [need], adjustments: [{ rule: 'workload_spike_protein', needId: need.id, before: 0, after: qty, reason }] };
}

/** The stages plus what the week left: spikes add protein; rule bought_midweek removes pantry needs (reported by an extra, which runs after). */
export function carryStages(stages: Stages<Ingredient>, c: { signals: Signal[]; deliveries: Delivery[]; now: string }): Stages<Ingredient> {
  const spikes = c.signals.flatMap((s) => (s.kind === 'workload_spike' ? [s.data] : []));
  const bought = new Map(recent(c.deliveries, c.now).filter((d) => d.sessionId.startsWith('mid_'))
    .flatMap((d) => d.items.map((i) => [i.ingredientId, weekday(Date.parse(d.at) + IST_OFFSET_MS)] as const)));
  let removed: Need[] = [];
  return {
    ...stages,
    pantryNeeds: (pantry, isPerishable) => {
      const needs = stages.pantryNeeds(pantry, isPerishable);
      removed = needs.filter((n) => bought.has(n.item));
      return needs.filter((n) => !bought.has(n.item));
    },
    dietNeeds: (diet, ingredients, existing) => {
      const r = stages.dietNeeds(diet, ingredients, existing);
      const spike = spikeNeed(spikes, diet, ingredients, [...existing, ...r.needs]);
      return { needs: [...r.needs, ...spike.needs], adjustments: [...r.adjustments, ...spike.adjustments] };
    },
    extraNeeds: [...(stages.extraNeeds ?? []), () => ({ needs: [], adjustments: removed.map((n): Adjustment => ({ rule: 'bought_midweek', needId: n.id,
      before: n.qty, after: 0, reason: `Skipped ${words(n.item)}, bought on ${bought.get(n.item)}.` })) })],
  };
}
