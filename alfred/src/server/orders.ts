// GET /api/orders: read-only follow-up of placed orders, from the stored trace events.
import { z } from 'zod';
import type { Db } from '../core/db.ts';

// How many store results and order checks to read back; older ones drop off the page.
const SCAN_EVENTS = 500;

const Placed = z.object({ sessionId: z.string(), storeId: z.string(), status: z.string(), orderId: z.string().optional() });
// An order_status check has a status; a followup_poll_limit step ends the follow-up with the order still on its way.
const Checked = z.object({ title: z.string(), orderId: z.string(), status: z.string().optional(), dueAt: z.string().datetime().optional() });

export interface OrderUpdate {
  sessionId: string;
  storeId: string;
  status: string;
  orderId?: string;
  /** When checkout recorded this store's result. */
  at: string;
  /** The store's latest word on the order, lower case ("packing your order", "delivered"), and when. */
  tracking?: string;
  trackedAt?: string;
  /** When the store last said the order would arrive, on the week's clock. */
  dueAt?: string;
  /** The follow-up ended with the order still on its way: Alfred stopped checking, the store app has it. */
  stillOpen?: true;
}

type Tracking = Pick<OrderUpdate, 'dueAt' | 'stillOpen'> & { status?: string; at?: string };

/**
 * The latest result per session and store, newest first, with the last status the follow-up
 * read for its order. `shown` maps a stored wall-clock stamp to the page's clock.
 * A row that fails validation is skipped, never shown.
 */
export function orderUpdates(db: Db, shown: (wall: string) => string = (w) => w): { orders: OrderUpdate[] } {
  const rows = db.orderEvents(SCAN_EVENTS);
  const orders = new Map<string, OrderUpdate>();
  const tracking = new Map<string, Tracking>();
  for (const row of rows) {
    let data: unknown;
    try { data = JSON.parse(row.data); } catch { continue; }
    if (row.type === 'trace.step') {
      const c = Checked.safeParse(data).data;
      if (!c) continue;
      const t: Tracking = { ...tracking.get(c.orderId), ...(c.dueAt && { dueAt: c.dueAt }) };
      if (c.title === 'followup_poll_limit') t.stillOpen = true;
      else if (c.status) Object.assign(t, { status: c.status, at: shown(row.ts) });
      tracking.set(c.orderId, t);
      continue;
    }
    const p = Placed.safeParse(data).data;
    if (!p) continue;
    const key = `${p.sessionId}\n${p.storeId}`;
    orders.delete(key); // a later result (a re-approval) replaces the earlier one and moves it to the front
    orders.set(key, { sessionId: p.sessionId, storeId: p.storeId, status: p.status, ...(p.orderId && { orderId: p.orderId }), at: shown(row.ts) });
  }
  return {
    orders: [...orders.values()].reverse().map((o) => {
      const t = o.orderId ? tracking.get(o.orderId) : undefined;
      if (!t) return o;
      return { ...o, ...(t.status && { tracking: t.status, trackedAt: t.at }), ...(t.dueAt && { dueAt: t.dueAt }), ...(t.stillOpen && { stillOpen: t.stillOpen }) };
    }),
  };
}
