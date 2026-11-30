// Shared data contract for the weekly pipeline:
// week inputs -> needs -> store carts + decisions -> one Sunday session.
// Every stage is a pure function over these types; features own their stage, not these shapes.
import { z } from 'zod';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const inr = z.number().nonnegative();

/** Canonical units. Quantities are always in these. */
export const Unit = z.enum(['g', 'ml', 'pc']);
export type Unit = z.infer<typeof Unit>;

// ---- Week inputs (one parser per source, in data/week/) ----------------------

export const CalendarEvent = z.object({
  id: z.string(),
  title: z.string(),
  start: isoDate,
  end: isoDate,
  /** race: a running or multisport event, from CATEGORIES:RACE or its title. */
  kind: z.enum(['away', 'guests', 'occasion', 'race', 'other']),
  /** Guests: extra people eating at home. */
  guests: z.number().int().nonnegative().optional(),
  /** Occasion: who it is for (Person.id). */
  personId: z.string().optional(),
  /** A recipe link (the ICS URL property, http or https only). Only this link is read, never the event's description. */
  url: z.string().max(2048).optional(),
});
export type CalendarEvent = z.infer<typeof CalendarEvent>;

/** One day of fitness records, shaped after Health Connect aggregates. */
export const FitnessDay = z.object({
  date: isoDate,
  steps: z.number().int().nonnegative(),
  sleepMinutes: z.number().int().nonnegative(),
  exerciseMinutes: z.number().int().nonnegative(),
  activeKcal: z.number().nonnegative(),
  restingHeartRate: z.number().positive().optional(),
});
export type FitnessDay = z.infer<typeof FitnessDay>;

export const PantryItem = z.object({
  ingredientId: z.string(),
  qty: z.number().nonnegative(),
  unit: Unit,
  /** Average use per day, learned from past weeks. */
  dailyUse: z.number().nonnegative(),
  /** Restock to cover this many days. */
  coverDays: z.number().int().positive().default(7),
});
export type PantryItem = z.infer<typeof PantryItem>;

export const DietGoals = z.object({
  kcalPerDay: z.number().positive(),
  proteinGPerDay: z.number().positive(),
  diet: z.enum(['vegan', 'vegetarian', 'eggetarian', 'omnivore']),
  allergens: z.array(z.string()),
  avoid: z.array(z.string()),
  householdSize: z.number().int().positive(),
  weeklyBudget: inr,
});
export type DietGoals = z.infer<typeof DietGoals>;

export const WishItem = z.object({
  id: z.string(),
  query: z.string(),
  targetPrice: inr,
  storeId: z.string().optional(),
});
export type WishItem = z.infer<typeof WishItem>;

export const Person = z.object({
  id: z.string(),
  name: z.string(),
  relation: z.string(),
  interests: z.array(z.string()),
  giftBudget: inr,
});
export type Person = z.infer<typeof Person>;

export const WeekInputs = z.object({
  weekStart: isoDate,
  calendar: z.array(CalendarEvent),
  fitness: z.array(FitnessDay),
  pantry: z.array(PantryItem),
  diet: DietGoals,
  wishlist: z.array(WishItem),
  people: z.array(Person),
});
export type WeekInputs = z.infer<typeof WeekInputs>;

// ---- Needs: what the week requires, before any store is asked ----------------

export const NeedSource = z.enum(['pantry', 'diet', 'calendar', 'fitness', 'wishlist', 'gift']);
export type NeedSource = z.infer<typeof NeedSource>;

export const Need = z.object({
  id: z.string(),
  source: NeedSource,
  /** Ingredient id for groceries, free query for wishlist and gifts. */
  item: z.string(),
  qty: z.number().positive(),
  unit: Unit,
  /** Why Alfred thinks this is needed, in one sentence. Shown in the session and the trace. */
  reason: z.string(),
  perishable: z.boolean().default(false),
  /** Price ceiling per unit of qty, if any (wishlist target price, gift budget). */
  maxPrice: inr.optional(),
  /** Date the item is needed on, if it has one (gift occasion). */
  byDate: isoDate.optional(),
});
export type Need = z.infer<typeof Need>;

/** A rule that changed a need list (e.g. "away Thu-Sun: perishables cut to 3 days"). */
export const Adjustment = z.object({
  rule: z.string(),
  needId: z.string().optional(),
  before: z.number().optional(),
  after: z.number().optional(),
  reason: z.string(),
});
export type Adjustment = z.infer<typeof Adjustment>;

// ---- Carts and decisions -----------------------------------------------------

export const CartLine = z.object({
  storeId: z.string(),
  productId: z.string(),
  name: z.string(),
  qty: z.number().int().positive(),
  unitPrice: inr,
  needId: z.string().optional(),
});
export type CartLine = z.infer<typeof CartLine>;

export const StoreCart = z.object({
  storeId: z.string(),
  lines: z.array(CartLine),
  total: inr,
  /** cartHash(storeId, lines, total): what an approval token is bound to. */
  hash: z.string(),
});
export type StoreCart = z.infer<typeof StoreCart>;

export const Option = z.object({
  id: z.string(),
  label: z.string(),
  productId: z.string().optional(),
  storeId: z.string().optional(),
  /** Price of the whole line (all `qty` packs), not of one pack. */
  price: inr.optional(),
  /** Packs on the line this option would buy. */
  qty: z.number().int().positive().optional(),
  /** Size of one pack, in the need's unit; taste memory compares price per unit with it. */
  packQty: z.number().positive().optional(),
});
export type Option = z.infer<typeof Option>;

/**
 * Every choice Alfred makes is a decision. `rule` decisions are settled by code
 * and logged with the rule name; `taste` decisions wait for the user.
 */
export const Decision = z.object({
  id: z.string(),
  kind: z.enum(['rule', 'taste']),
  topic: z.string(),
  needId: z.string().optional(),
  options: z.array(Option),
  chosenId: z.string().optional(),
  rule: z.string().optional(),
  reason: z.string(),
  status: z.enum(['auto', 'pending', 'answered']),
});
export type Decision = z.infer<typeof Decision>;

// ---- The Sunday session ------------------------------------------------------

export const StoreResult = z.object({
  storeId: z.string(),
  status: z.enum(['pending', 'submitted', 'failed', 'handed_off', 'needs_reapproval']),
  orderId: z.string().optional(),
  detail: z.string().optional(),
  /** Id (never the secret) of the approval token minted for this store's cart. */
  tokenId: z.string().optional(),
  /** Cart hash the user approved for this store. */
  approvedHash: z.string().optional(),
});
export type StoreResult = z.infer<typeof StoreResult>;

export const Session = z.object({
  id: z.string(),
  runId: z.string(),
  weekStart: isoDate,
  status: z.enum(['draft', 'ready', 'approved', 'submitted', 'partial', 'failed', 'killed', 'expired']),
  needs: z.array(Need),
  adjustments: z.array(Adjustment),
  carts: z.array(StoreCart),
  decisions: z.array(Decision),
  /** Hash over every store cart hash: what "Approve all" approves. */
  comboHash: z.string(),
  results: z.array(StoreResult),
  minutesSaved: z.number().nonnegative(),
  /** Store product id -> the store's own sku id, needed to write a cart back after a pick. */
  skus: z.record(z.string(), z.string()).optional(),
  /** Choices left to the user (taste decisions) of all decisions, and last Sunday's count if known. */
  choices: z.object({ yours: z.number().int().nonnegative(), total: z.number().int().nonnegative(), lastWeek: z.number().int().nonnegative().optional() }).optional(),
});
export type Session = z.infer<typeof Session>;

export const Candidate = z.object({
  storeId: z.string(), productId: z.string(), name: z.string(), brand: z.string(),
  packQty: z.number().positive(), unit: Unit, price: inr, mrp: inr,
  inStock: z.boolean(), maxQty: z.number().int().positive(),
});
export type Candidate = z.infer<typeof Candidate>;

/** The product last chosen for a grocery need; `unitPrice` is per unit of `packQty` (₹/g, ₹/ml, ₹/pc), `pickedOn` an IST date. */
export const RememberedPick = z.object({ storeId: z.string(), productId: z.string(), packQty: z.number().positive(), unitPrice: z.number().positive(), pickedOn: isoDate });
export type RememberedPick = z.infer<typeof RememberedPick>;

/** Need item -> the pick remembered for it. */
export const TasteMemory = z.record(z.string(), RememberedPick);
export type TasteMemory = z.infer<typeof TasteMemory>;
