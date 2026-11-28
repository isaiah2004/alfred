import { round2 } from '../core/util.ts';
import type { Adjustment, Need, WishItem } from './schemas.ts';

const DAY_MS = 86_400_000;
const FAKE_DISCOUNT_MIN_MRP_PCT = 30;

export interface PricePoint {
  date: string;
  price: number;
}

export interface DealSignal {
  lowest60: number;
  isLowest60: boolean;
  /** Positive when the price is below the average, negative when above. */
  dropPctFrom30dAvg: number;
  dropPctFromMrp?: number;
  noHistory?: true;
}

export function wishNeedId(wishId: string): string {
  return `need_wish_${wishId}`;
}

function rupees(n: number): string {
  return `₹${n.toLocaleString('en-IN')}`;
}

export function wishlistNeeds(items: WishItem[]): Need[] {
  return items.map((w) => ({
    id: wishNeedId(w.id), source: 'wishlist', item: w.query, qty: 1, unit: 'pc', perishable: false,
    maxPrice: w.targetPrice, reason: `on your wishlist; target ${rupees(w.targetPrice)}`,
  }));
}

function dropPct(from: number, price: number): number {
  return round2(((from - price) / from) * 100);
}

/** Judges a price against the store's history, which is taken to be its 60-day window. */
export function dealSignal(priceHistory: PricePoint[], price: number, mrp?: number): DealSignal {
  const newest = Math.max(...priceHistory.map((p) => Date.parse(p.date)));
  const recent = priceHistory.filter((p) => newest - Date.parse(p.date) < 30 * DAY_MS);
  const low = Math.min(...priceHistory.map((p) => p.price));
  return {
    lowest60: Math.min(price, low),
    isLowest60: priceHistory.length > 0 && price <= low,
    dropPctFrom30dAvg: recent.length ? dropPct(recent.reduce((sum, p) => sum + p.price, 0) / recent.length, price) : 0,
    ...(mrp ? { dropPctFromMrp: dropPct(mrp, price) } : {}),
    ...(priceHistory.length ? {} : { noHistory: true }),
  };
}

export function dealNote(signal: DealSignal): string {
  if (signal.noHistory) return 'no price history yet';
  const pct = Math.round(Math.abs(signal.dropPctFrom30dAvg));
  const vsAverage = pct === 0 ? 'at the 30-day average'
    : `${pct}% ${signal.dropPctFrom30dAvg > 0 ? 'below' : 'above'} the 30-day average`;
  return signal.isLowest60
    ? `lowest price in 60 days (${rupees(signal.lowest60)}, ${vsAverage})`
    : `${vsAverage}; the 60-day low is ${rupees(signal.lowest60)}`;
}

/** Rule fake_discount_guard: a large MRP discount proves nothing if the item usually sells for less. */
export function fakeDiscountGuard(signal: DealSignal, needId: string): Adjustment | undefined {
  const offMrp = signal.dropPctFromMrp ?? 0;
  if (signal.dropPctFrom30dAvg >= 0 || offMrp < FAKE_DISCOUNT_MIN_MRP_PCT) return undefined;
  return {
    rule: 'fake_discount_guard', needId,
    reason: `shown as ${Math.round(offMrp)}% off MRP, but the price is above its 30-day average`,
  };
}
