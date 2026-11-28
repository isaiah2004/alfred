// Check-in rules: which actions a signal allows, the keyless choice, and the need a signal stands for.
// Signal data shapes follow domain/signals.ts (feat/signals-sync); align imports once it merges.
import { z } from 'zod';
import { wishNeedId } from './deals.ts';
import { nextRun } from './schedule.ts';
import type { Need, WeekInputs } from './schemas.ts';

const DAY_MS = 86_400_000;

export const SignalKind = z.enum(['deal_hit', 'calendar_changed', 'workload_spike', 'runs_out_before_sunday']);
export type SignalKind = z.infer<typeof SignalKind>;
export interface Signal { id: string; kind: SignalKind; at: string; urgent: boolean; data: unknown }

/** Signal rows as the check-in and the weekly job see them (backed by the `signals` table). */
export interface SignalStore {
  unhandled(): Signal[];
  queued(): Signal[];
  mark(id: string, handledBy: 'queued' | 'midweek' | 'noted' | 'weekly'): void;
}

export const CheckinAction = z.enum(['midweek', 'queue', 'note']);
export type CheckinAction = z.infer<typeof CheckinAction>;

// `wishId` and `query` are optional extras (c) asks deals.watch to carry: search needs a query, and the
// wish id keeps a deal from duplicating its wishlist need.
const DealHit = z.object({ productId: z.string(), storeId: z.string(), price: z.number().positive(),
  endsAt: z.iso.datetime({ offset: true }).optional(), wishId: z.string().optional(), query: z.string().optional() });
const RunsOut = z.object({ ingredientId: z.string(), daysLeft: z.number().nonnegative() });
const CalendarChanged = z.object({ added: z.array(z.string()), removed: z.array(z.string()), changed: z.array(z.string()) });

/** Days (fractional) from `nowIso` to the next Sunday 09:00 IST session. */
export function daysToSunday(nowIso: string): number {
  return (Date.parse(nextRun(nowIso)) - Date.parse(nowIso)) / DAY_MS;
}

const dealOf = (s: Signal) => (s.kind === 'deal_hit' ? DealHit.safeParse(s.data).data : undefined);
const runsOutOf = (s: Signal) => (s.kind === 'runs_out_before_sunday' ? RunsOut.safeParse(s.data).data : undefined);

/**
 * Rule `wait_loses_value`: `midweek` only when waiting for Sunday loses something (a deal that ends first,
 * an item that runs out first). Missing or malformed data never allows it. `queue` and `note` always are.
 */
export function allowedActions(signal: Signal, nowIso: string): CheckinAction[] {
  const deal = dealOf(signal);
  const out = runsOutOf(signal);
  // An already-ended deal cannot be bought, so it never justifies a mid-week order.
  const losesValue = (deal?.endsAt !== undefined && Date.parse(deal.endsAt) > Date.parse(nowIso) && Date.parse(deal.endsAt) < Date.parse(nextRun(nowIso)))
    || (out !== undefined && out.daysLeft < daysToSunday(nowIso));
  return losesValue ? ['midweek', 'queue', 'note'] : ['queue', 'note'];
}

/** The keyless choice: buy now if waiting loses value, else Sunday for plan-changing signals, else just note it. */
export function fallbackAction(signal: Signal, allowed: CheckinAction[]): CheckinAction {
  if (allowed.includes('midweek')) return 'midweek';
  return signal.kind === 'calendar_changed' || signal.kind === 'workload_spike' ? 'queue' : 'note';
}

/** The need a deal or run-out signal stands for, with its store; undefined for other kinds or bad data. */
export function signalNeed(signal: Signal): { need: Need; storeId: string } | undefined {
  const deal = dealOf(signal);
  if (deal) {
    return { storeId: deal.storeId, need: { id: deal.wishId ? wishNeedId(deal.wishId) : `need_deal_${deal.productId}`, source: 'wishlist',
      item: deal.query ?? deal.productId, qty: 1, unit: 'pc', perishable: false, maxPrice: deal.price,
      reason: `deal at ₹${deal.price}${deal.endsAt ? ` ends ${deal.endsAt}` : ''}` } };
  }
  const out = runsOutOf(signal);
  return out && { storeId: 'instamart', need: { id: `need_mid_${out.ingredientId}`, source: 'pantry', item: out.ingredientId, qty: 1,
    unit: 'pc', perishable: false, reason: `runs out in ${out.daysLeft} days, before Sunday; one pack bridges the gap` } };
}

/**
 * Folds queued signals into the week: events a calendar change removed leave the calendar input (added and
 * changed events arrive through the calendar loader), and each deal adds its wishlist need.
 */
export function foldSignals(inputs: WeekInputs, signals: Signal[]): { inputs: WeekInputs; needs: Need[] } {
  const removed = new Set(signals.flatMap((s) => (s.kind === 'calendar_changed' ? CalendarChanged.safeParse(s.data).data?.removed ?? [] : [])));
  const needs = signals.flatMap((s) => (s.kind === 'deal_hit' ? signalNeed(s)?.need ?? [] : []));
  return { inputs: { ...inputs, calendar: inputs.calendar.filter((e) => !removed.has(e.id)) }, needs };
}
