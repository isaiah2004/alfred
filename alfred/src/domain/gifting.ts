// Gifts: Alfred finds options that fit the budget and the date; the user picks.
import { inr } from '../core/util.ts';
import type { Adjustment, CalendarEvent, Need, Person } from './schemas.ts';

const DAY_MS = 86_400_000;
const SHORTLIST_SIZE = 3;

interface GiftProduct {
  productId: string;
  price: number;
  deliveryDays: number;
  inStock: boolean;
  rating?: number;
}

export function shortDate(date: string): string {
  // toUTCString has a fixed English format, so the text does not depend on the host locale.
  const [weekday, day, month] = new Date(`${date}T00:00:00Z`).toUTCString().split(' ');
  return `${weekday!.slice(0, 3)} ${Number(day)} ${month}`;
}

export function giftNeeds(people: Person[], occasions: CalendarEvent[]): { needs: Need[]; adjustments: Adjustment[] } {
  const needs: Need[] = [];
  const adjustments: Adjustment[] = [];
  for (const occasion of occasions) {
    const person = people.find((p) => p.id === occasion.personId);
    // A partner's occasion is planned on its own (occasion.ts), never as a plain gift line.
    if (person?.relation === 'partner') continue;
    if (!person) {
      adjustments.push({ rule: 'gift_person_unknown', reason: `No gift for "${occasion.title}" on ${shortDate(occasion.start)}: it matches no known person.` });
      continue;
    }
    needs.push({
      id: `need_gift_${person.id}_${occasion.start}`, source: 'gift', item: person.interests[0] ?? 'gift',
      qty: 1, unit: 'pc', perishable: false, maxPrice: person.giftBudget, byDate: occasion.start,
      reason: `${occasion.title} on ${shortDate(occasion.start)}; budget ${inr(person.giftBudget)}`,
    });
  }
  return { needs, adjustments };
}

/** Rule gift_arrives_in_time: delivery lands at least one day before the date, or the gift is refused. */
export function arrivesInTime(deliveryDays: number, weekStart: string, byDate: string): boolean {
  const daysAvailable = (Date.parse(byDate) - Date.parse(weekStart)) / DAY_MS;
  return deliveryDays >= 0 && deliveryDays <= daysAvailable - 1;
}

/** Keeps only products that are in stock, within budget and on time; missing limits keep nothing. */
export function giftShortlist(need: Need, products: GiftProduct[], weekStart: string): { keep: string[]; dropped: Adjustment[] } {
  const dropped: Adjustment[] = [];
  const drop = (p: GiftProduct, rule: string, why: string) =>
    dropped.push({ rule, needId: need.id, reason: `${p.productId}: ${why}` });
  const fits = products.filter((p) => {
    if (!p.inStock) drop(p, 'gift_out_of_stock', 'out of stock');
    else if (!(p.price > 0 && p.price <= (need.maxPrice ?? 0))) {
      drop(p, 'gift_over_budget', `price ₹${p.price} is not within the budget of ₹${need.maxPrice ?? 'unset'}`);
    } else if (!need.byDate || !arrivesInTime(p.deliveryDays, weekStart, need.byDate)) {
      drop(p, 'gift_arrives_late', `${p.deliveryDays}-day delivery does not arrive a day before ${need.byDate ?? 'an unset date'}`);
    } else return true;
    return false;
  });
  fits.sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0) || a.price - b.price);
  for (const p of fits.slice(SHORTLIST_SIZE)) drop(p, 'gift_shortlist_full', `${SHORTLIST_SIZE} better-ranked options were kept`);
  return { keep: fits.slice(0, SHORTLIST_SIZE).map((p) => p.productId), dropped };
}
