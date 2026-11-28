// Checks what a store really holds against what the intent journal says a run did to it.
import { z } from 'zod';
import type { Intent } from './journal.ts';
import { canonicalJson } from './util.ts';

export interface Reconciliation {
  /** False means the store holds something the journal cannot account for. */
  consistent: boolean;
  matches: 'baseline' | 'last_committed' | 'unknown_landed' | 'none';
  /** Writes of unknown effect after the last committed one. */
  unresolved: number;
}

const CartWrite = z.object({ items: z.array(z.object({ spinId: z.string().optional(), productId: z.string().optional(), quantity: z.number() })) });

/** A cart as one comparable string: total quantity per id, ignoring order and empty lines. */
export function cartTally(rows: Array<[string, number]>): string {
  const sums: Record<string, number> = {};
  for (const [id, qty] of rows) if (qty > 0) sums[id] = (sums[id] ?? 0) + qty;
  return canonicalJson(sums);
}

function asked(intent: Intent): string {
  if (intent.tool.endsWith('.clear_cart')) return cartTally([]);
  const { items } = CartWrite.parse(JSON.parse(intent.args));
  return cartTally(items.map((i) => [i.spinId ?? i.productId ?? '', i.quantity]));
}

/**
 * Cart writes replace the whole cart and commit only after an exact read-back. So the real cart
 * must be what the last committed write asked for (the starting cart if none), or what a later
 * write of unknown effect asked for.
 */
export function reconcile(intents: Intent[], storeId: string, real: Array<{ productId: string; qty: number }>, baseline: typeof real): Reconciliation {
  const writes = intents.filter((i) => i.tool === `${storeId}.update_cart` || i.tool === `${storeId}.clear_cart`);
  const last = writes.findLastIndex((i) => i.status === 'committed');
  const unknown = writes.slice(last + 1).filter((i) => ['pending', 'acted', 'unknown'].includes(i.status));
  const tally = (lines: typeof real) => cartTally(lines.map((l) => [l.productId, l.qty]));
  const held = tally(real);
  let matches: Reconciliation['matches'] = 'none';
  if (held === (last < 0 ? tally(baseline) : asked(writes[last]))) matches = last < 0 ? 'baseline' : 'last_committed';
  else if (unknown.some((i) => asked(i) === held)) matches = 'unknown_landed';
  return { consistent: matches !== 'none', matches, unresolved: unknown.length };
}
