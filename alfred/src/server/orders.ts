// GET /api/orders: read-only follow-up of placed orders, from the stored trace events.
import { z } from 'zod';
import type { Db } from '../core/db.ts';

// How many store results and order checks to read back; older ones drop off the page.
const SCAN_EVENTS = 500;

const Placed = z.object({ sessionId: z.string(), storeId: z.string(), status: z.string(), orderId: z.string().optional() });
const Checked = z.object({ orderId: z.string(), status: z.string() });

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
}

/**
 * The latest result per session and store, newest first, with the last status the follow-up
 * read for its order. `shown` maps a stored wall-clock stamp to the page's clock.
 * A row that fails validation is skipped, never shown.
 */
export function orderUpdates(db: Db, shown: (wall: string) => string = (w) => w): { orders: OrderUpdate[] } {
  const rows = db.all<{ ts: string; type: string; data: string }>(
    "SELECT ts, type, data FROM events WHERE type = 'trace.store_result' OR (type = 'trace.step' AND json_extract(data, '$.title') = 'order_status') ORDER BY id DESC LIMIT ?",
    SCAN_EVENTS,
  ).reverse();
  const orders = new Map<string, OrderUpdate>();
  const tracking = new Map<string, { status: string; at: string }>();
  for (const row of rows) {
    let data: unknown;
    try { data = JSON.parse(row.data); } catch { continue; }
    if (row.type === 'trace.step') {
      const c = Checked.safeParse(data).data;
      if (c) tracking.set(c.orderId, { status: c.status, at: shown(row.ts) });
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
      return t ? { ...o, tracking: t.status, trackedAt: t.at } : o;
    }),
  };
}
