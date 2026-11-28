import type { StoreResult } from '../../domain/schemas.ts';
import { sleep as sleepMs } from '../../core/util.ts';

/** The slice of the job runtime this job uses. The real runtime lands with the supervisor PR. */
export interface Rt {
  readonly runId: string;
  readonly signal: AbortSignal;
  call(name: string, args: Record<string, unknown>, why: string): Promise<CallOutcome>;
  step(title: string, data: Record<string, unknown>): void | Promise<void>;
}

export type CallOutcome =
  | { ok: true; result: unknown }
  | { ok: false; error: { code: string; message: string } };

export interface FollowUpOpts {
  maxPolls: number;
  intervalMs: number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

export interface FollowUpOutcome {
  storeId: string;
  orderId: string;
  final: string;
  polls: number;
}

const TERMINAL = new Set(['delivered', 'cancelled']);

interface Order {
  storeId: string;
  orderId: string;
  status?: string;
  polls: number;
  final?: string;
}

/**
 * Polls every submitted order, one round at a time, until each is terminal, the poll limit is
 * reached, or the run is aborted. Reads only; a failed call is recorded and never thrown.
 */
export async function followUp(
  rt: Rt,
  results: StoreResult[],
  opts: FollowUpOpts,
): Promise<FollowUpOutcome[]> {
  const pause = opts.sleep ?? sleepMs;
  const orders: Order[] = results.flatMap((r) =>
    r.status === 'submitted' && r.orderId ? [{ storeId: r.storeId, orderId: r.orderId, polls: 0 }] : [],
  );

  for (let round = 1; round <= opts.maxPolls; round++) {
    const open = orders.filter((o) => o.final === undefined);
    if (open.length === 0 || rt.signal.aborted) break;
    await Promise.all(open.map((o) => poll(rt, o)));
    if (round < opts.maxPolls && orders.some((o) => o.final === undefined) && !rt.signal.aborted) {
      // An abort rejects the wait; the loop's own signal check handles it, so the rejection is ignored.
      await pause(opts.intervalMs, rt.signal).catch(() => undefined);
    }
  }

  for (const o of orders) {
    if (o.final !== undefined) continue;
    if (rt.signal.aborted) {
      o.final = 'aborted';
    } else {
      o.final = 'still_open';
      await rt.step('followup_poll_limit', { storeId: o.storeId, orderId: o.orderId, polls: o.polls });
    }
  }

  return orders.map(({ storeId, orderId, final, polls }) => ({ storeId, orderId, final: final ?? 'still_open', polls }));
}

async function poll(rt: Rt, o: Order): Promise<void> {
  o.polls++;
  const r = await rt.call(`${o.storeId}.order_status`, { orderId: o.orderId }, `follow order ${o.orderId}`);
  if (!r.ok) {
    // An error during an abort is the abort itself, not a store failure.
    if (rt.signal.aborted) return;
    await rt.step('followup_tool_error', { storeId: o.storeId, orderId: o.orderId, code: r.error.code, poll: o.polls });
    return;
  }
  const status = statusOf(r.result);
  if (status !== o.status) {
    o.status = status;
    await rt.step('order_status', { storeId: o.storeId, orderId: o.orderId, status });
  }
  if (TERMINAL.has(status)) o.final = status;
}

function statusOf(result: unknown): string {
  if (result && typeof result === 'object' && 'status' in result && typeof result.status === 'string') {
    return result.status;
  }
  return 'unknown';
}
