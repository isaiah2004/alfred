// Online market prices for a deal: pure functions over a Google Shopping reply (through Treg).
import { z } from 'zod';
import { round2 } from '../core/util.ts';

const Body = z.object({ shopping: z.array(z.unknown()) });
const Offer = z.object({ title: z.string(), price: z.string() });

export interface Market {
  offers: number;
  medianInr: number;
  lowestInr: number;
}

export interface MarketVerdict {
  stage: boolean;
  /** Positive when the deal is under the market median. */
  pctUnder: number;
  reason: string;
}

const rupees = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;

/** An INR price ("₹2,299.00", "Rs. 2,29,999", "INR 2299"); undefined for another currency, a range, bad grouping or junk. */
export function parseInr(text: string): number | undefined {
  const m = /^\s*(?:₹|rs\.?|inr)\s*((?:\d{1,3}(?:,\d{2,3})+|\d+)(?:\.\d{1,2})?)\s*$/i.exec(text);
  const n = m ? Number(m[1].replaceAll(',', '')) : NaN;
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/** Median and lowest INR price of the offers whose title names every word of the query; undefined if none. */
export function marketPrices(body: unknown, query: string): Market | undefined {
  const words = query.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1);
  const prices = (Body.safeParse(body).data?.shopping ?? []).flatMap((row) => {
    const offer = Offer.safeParse(row).data;
    const title = offer?.title.toLowerCase() ?? '';
    const price = offer && parseInr(offer.price);
    return price !== undefined && words.length > 0 && words.every((w) => new RegExp(`\\b${w}\\b`).test(title)) ? [price] : [];
  }).sort((a, b) => a - b);
  if (!prices.length) return undefined;
  const mid = prices.length >> 1;
  const median = prices.length % 2 ? prices[mid] : (prices[mid - 1] + prices[mid]) / 2;
  return { offers: prices.length, medianInr: round2(median), lowestInr: prices[0] };
}

export type PriceSource = 'live' | 'snapshot' | 'sample'; // a live check, a recorded snapshot, or hand-written prices

/**
 * Rule `deal_vs_market`: a mid-week order only for a deal at or under the usual online price. Only a
 * live check says it checked shops online; recorded and sample prices say they were compared.
 */
export function dealVsMarket(price: number, market: Market, from: PriceSource = 'live'): MarketVerdict {
  const pctUnder = Math.round(((market.medianInr - price) / market.medianInr) * 100);
  const stage = price <= market.medianInr;
  const s = market.offers === 1 ? '' : 's';
  const shops = from === 'live' ? `Checked ${market.offers} shop${s} online` : `Compared with ${market.offers} ${from === 'sample' ? 'sample ' : ''}shop price${s}`;
  const usual = { live: 'online', snapshot: 'in recorded prices', sample: 'in sample prices' }[from];
  if (!stage) return { stage, pctUnder, reason: `${rupees(price)} vs ${rupees(market.medianInr)} usual ${usual}` };
  return { stage, pctUnder, reason: `${shops}: ${pctUnder > 0 ? `${pctUnder}% under` : 'at'} the usual price` };
}
