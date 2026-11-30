// Occasions: a partner's anniversary or birthday within 14 days raises a nudge; a plan turns into an occasion cart.
// Plans are typed data only. Model text (theme, reason) is shown HTML-escaped and never fed back into anything.
import { z } from 'zod';
import { shortDate } from './gifting.ts';
import { detectInstruction } from './injection.ts';
import type { CalendarEvent, Person } from './schemas.ts';

const DAY_MS = 86_400_000;
export const NUDGE_DAYS = 14;
export const OCCASION_KEY = 'occasion';

export const OccasionKind = z.enum(['anniversary', 'birthday']);
export type OccasionKind = z.infer<typeof OccasionKind>;
export const ItemCategory = z.enum(['flowers', 'cake', 'gift', 'dinner_ingredients']);

/** The user's own words about their partner: still scanned and capped before any model sees them. */
const Words = z.string().max(120);
export const Profile = z.object({
  name: z.string().regex(/^[A-Za-z ]{1,40}$/),
  likes: z.array(Words).max(8).default([]),
  dislikes: z.array(Words).max(8).default([]),
  diet: z.string().max(40).default(''),
  notes: z.string().max(300).default(''),
});
export type Profile = z.infer<typeof Profile>;

export const PlanArgs = z.object({
  kind: OccasionKind, daysUntil: z.number().int().min(1).max(NUDGE_DAYS), budget: z.number().int().positive().max(20_000), profile: Profile,
}).strict();
export type PlanArgs = z.infer<typeof PlanArgs>;
const Item = z.object({ category: ItemCategory, term: z.string().min(2).max(30).regex(/^[a-z ]+$/) }).strict();
export const Plan = z.object({
  theme: z.string().min(1).max(40),
  reason: z.string().min(1).max(120),
  split: z.partialRecord(ItemCategory, z.number().int().nonnegative()),
  items: z.array(Item).min(1).max(5),
}).strict();
export type Plan = z.infer<typeof Plan>;
/** 2 or 3 plans whose budget splits each sum to no more than `budget`. */
export const modelPlans = (budget: number) => z.object({ plans: z.array(Plan).min(2).max(3) }).strict()
  .refine((r) => r.plans.every((p) => Object.values(p.split).reduce((a, b) => a + (b ?? 0), 0) <= budget), 'a split is over the budget');

/**
 * What the model is asked for. Its split is a list of {category, amount}: OpenAI-style structured output drops a record's
 * key constraint (`propertyNames`), so the model never saw which categories exist. `fromWire` turns it into a `Plan`'s record.
 */
const WireSplit = z.array(z.object({ category: ItemCategory, amount: z.number().int().nonnegative() }).strict()).min(1).max(4);
/**
 * Text lengths and the term's pattern are not enforced by structured output either, so the wire takes any strings and
 * `fromWire` normalises them; the strict `Plan` parse still decides. A store only ever sees a term of [a-z ]{2,30}.
 */
export const wirePlans = z.object({ plans: z.array(z.object({ theme: z.string(), reason: z.string(), split: WireSplit,
  items: z.array(z.object({ category: ItemCategory, term: z.string() }).strict()).min(1).max(5) }).strict()).min(2).max(3) }).strict();
/** Cut at the last word boundary that fits. */
const fit = (s: string, max: number): string => {
  const t = s.replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max + 1).lastIndexOf(' ');
  return (cut > 0 ? t.slice(0, cut) : t.slice(0, max)).trim();
};
/** A search term as a store takes it: lowercase letters and spaces, at most 30 characters. */
export const searchTerm = (s: string): string => fit(s.toLowerCase().replace(/[^a-z ]+/g, ' '), 30);
/** The model's reply normalised: wire split folded into a record, text fitted. Anything else passes through for the strict parse to judge. */
export function fromWire(output: unknown): unknown {
  const wire = wirePlans.safeParse(output);
  if (!wire.success) return output;
  return { plans: wire.data.plans.map((p) => ({ theme: fit(p.theme, 40), reason: fit(p.reason, 120),
    split: p.split.reduce<Record<string, number>>((a, x) => ({ ...a, [x.category]: (a[x.category] ?? 0) + x.amount }), {}),
    items: p.items.map((i) => ({ category: i.category, term: searchTerm(i.term) })) })) };
}

/** What the job keeps between the nudge, the plans and the choice. */
export const OccasionState = z.object({
  id: z.string(), kind: OccasionKind, date: z.string(), name: z.string(), budget: z.number(),
  status: z.enum(['noticed', 'dismissed', 'planning', 'planned', 'chosen', 'cart_ready']),
  source: z.enum(['model', 'keyless']).optional(), why: z.string().max(60).optional(), plans: z.array(Plan).optional(), chosen: z.number().int().optional(), sessionId: z.string().optional(),
});
export type OccasionState = z.infer<typeof OccasionState>;
export const daysUntil = (date: string, today: string) => Math.round((Date.parse(date) - Date.parse(today)) / DAY_MS);

/** The first partner occasion 1 to 14 days after `today`, with the partner it is for. */
export function nextOccasion(events: CalendarEvent[], people: Person[], today: string): { event: CalendarEvent; person: Person; kind: OccasionKind } | undefined {
  for (const event of [...events].sort((a, b) => a.start.localeCompare(b.start))) {
    const person = people.find((p) => p.id === event.personId && p.relation === 'partner');
    const days = daysUntil(event.start, today);
    if (event.kind !== 'occasion' || !person || days < 1 || days > NUDGE_DAYS) continue;
    return { event, person, kind: /birthday/i.test(event.title) ? 'birthday' : 'anniversary' };
  }
  return undefined;
}

export const nudgeText = (s: Pick<OccasionState, 'kind' | 'date'>) => `Your ${s.kind} is ${shortDate(s.date)}. Want me to plan something?`;

/** The partner's profile from people.json, or undefined if it is unreadable or any field carries an instruction. */
export function partnerProfile(raw: unknown, name: string): { profile?: Profile; flagged?: string } {
  const parsed = Profile.safeParse({ ...(raw as object), name });
  if (!parsed.success) return { flagged: 'profile_invalid' };
  const p = parsed.data;
  const hit = [...p.likes, ...p.dislikes, p.diet, p.notes].map((t) => detectInstruction(t)).find(Boolean);
  return hit ? { flagged: `profile_instruction:${hit.hiding}` } : { profile: p };
}
/** Keyless: the existing gift shortlist for the partner's first interest, nothing more. */
export function keylessPlan(person: Person, budget: number): Plan {
  const term = (person.interests[0] ?? 'gift').toLowerCase().replace(/[^a-z ]/g, '').slice(0, 30) || 'gift';
  return { theme: 'A gift from the shortlist', reason: `No planner model, so this is the usual gift shortlist for ${person.name}.`,
    split: { gift: budget }, items: [{ category: 'gift', term }] };
}
