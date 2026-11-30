// The mandate (AP2's intent mandate): standing rules the user signs once, so Alfred may buy inside them
// without asking. Pure: what a mandate says, and which cart lines break which rule (the cart mandate check).
import { z } from 'zod';
import type { TasteMemory } from './schemas.ts';

/** The staples a mandate may cover, by the ingredient ids in data/nutrition.json. */
export const STAPLES = {
  dairy: ['toned_milk', 'full_cream_milk', 'curd', 'greek_yogurt', 'paneer', 'butter', 'buttermilk'],
  eggs: ['eggs'],
  bread: ['whole_wheat_bread', 'multigrain_bread', 'pav'],
  oats: ['rolled_oats'],
  fruit: ['banana', 'apple', 'orange', 'papaya', 'guava', 'pomegranate', 'mango', 'grapes', 'watermelon', 'pineapple', 'chikoo'],
} as const;
export type Staple = keyof typeof STAPLES;

export const MandateRules = z.object({
  /** AP2 intent mandate, standing-rule kind. */
  kind: z.literal('standing_rule'),
  /** Auto-buy budget for the window, in ₹. */
  budget: z.number().positive(),
  /** Largest single order it covers, in ₹. */
  perOrder: z.number().positive(),
  categories: z.array(z.enum(Object.keys(STAPLES) as [Staple, ...Staple[]])).min(1),
  /** Highest price allowed over the remembered price, as a fraction (0.1 is 10%). */
  maxDrift: z.number().min(0).max(0.5),
  /** Only the product taste memory remembers for each item: no new brands. */
  usualsOnly: z.literal(true),
  days: z.number().int().min(1).max(7),
}).strict();
export type MandateRules = z.infer<typeof MandateRules>;

export const DEFAULT_TERMS: MandateRules = { kind: 'standing_rule', budget: 1500, perOrder: 600, categories: ['dairy', 'eggs', 'bread', 'oats', 'fruit'], maxDrift: 0.1, usualsOnly: true, days: 7 };

/**
 * A mandate only narrows: its budget and per-order cap never exceed the configured caps,
 * which stay absolute ceilings above it (policy still checks them on every order).
 */
export function narrow(terms: MandateRules, caps: { capPerOrder: number; capPerWeek: number }): MandateRules {
  return MandateRules.parse({ ...terms, perOrder: Math.min(terms.perOrder, caps.capPerOrder), budget: Math.min(terms.budget, caps.capPerWeek) });
}

export interface MandateLine { productId: string; name: string; qty: number; unitPrice: number }
export interface MandateCart { storeId: string; lines: MandateLine[]; total: number }
/** One broken rule: the line that broke it (none for a whole-cart rule) and why, in words. */
export interface Break { productId?: string; rule: 'categories' | 'usuals_only' | 'price_drift' | 'per_order_cap' | 'budget'; reason: string }

export const stapleOf = (item: string | undefined): Staple | undefined =>
  (Object.keys(STAPLES) as Staple[]).find((k) => (STAPLES[k] as readonly string[]).includes(item ?? ''));

const rupees = (n: number) => `₹${Math.round(n * 100) / 100}`;

/**
 * The cart mandate check. `used` is what the mandate already spent; `itemOf` names a line's need item
 * when the caller knows it (the gateway does not, and falls back to taste memory). Empty means it fits.
 */
export function checkCart(rules: MandateRules, cart: MandateCart, memory: TasteMemory, used: number, itemOf: (l: MandateLine) => string | undefined = () => undefined): Break[] {
  const breaks: Break[] = [];
  for (const l of cart.lines) {
    const remembered = Object.entries(memory).find(([, p]) => p.storeId === cart.storeId && p.productId === l.productId);
    const item = itemOf(l) ?? remembered?.[0];
    const staple = stapleOf(item);
    if (!staple || !rules.categories.includes(staple)) {
      breaks.push({ productId: l.productId, rule: 'categories', reason: `${l.name} is not a staple you signed for (${rules.categories.join(', ')})` });
      continue;
    }
    if (!remembered || remembered[0] !== item) {
      breaks.push({ productId: l.productId, rule: 'usuals_only', reason: `${l.name} is not your usual ${item!.replaceAll('_', ' ')}` });
      continue;
    }
    const pick = remembered[1];
    const limit = pick.unitPrice * pick.packQty * (1 + rules.maxDrift);
    if (l.unitPrice > limit + 0.005) {
      breaks.push({ productId: l.productId, rule: 'price_drift', reason: `${l.name} is ${rupees(l.unitPrice)}, over ${rupees(limit)} (your remembered price plus ${Math.round(rules.maxDrift * 100)}%)` });
    }
  }
  if (cart.total > rules.perOrder) breaks.push({ rule: 'per_order_cap', reason: `the order is ${rupees(cart.total)}, over the ${rupees(rules.perOrder)} per-order cap` });
  if (used + cart.total > rules.budget) breaks.push({ rule: 'budget', reason: `${rupees(cart.total)} would take the mandate past its ${rupees(rules.budget)} budget (${rupees(used)} used)` });
  return breaks;
}
