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
  /** The run's tool-call budget: polls per order are capped so every order's polls fit in it. */
  calls?: number;
  /** The shortest wait between rounds; a store's stated ETA makes it longer. */
  intervalMs: number;
  /** Waits on the job's clock. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** The job's clock, to turn a store's ETA into the time an order is due. */
  now?: () => number;
  /** Ends the follow-up, not the run: orders still open then are reported `still_open`. */
  stop?: AbortSignal;
  /** Called once per order, when its status first reads `delivered`. */
  onDelivered?: (storeId: string, orderId: string) => void | Promise<void>;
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
  etaMs?: number;
  /** When the store last said the order would arrive, on the job's clock. */
  dueAt?: string;
}

/**
 * Polls every submitted order, one round at a time, until each is terminal, the poll limit is
 * reached, `stop` fires, or the run is aborted. The next round comes when the soonest open order
 * is due by its store's ETA. Reads only; a failed call is recorded and never thrown.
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

  const rounds = Math.min(opts.maxPolls, opts.calls === undefined ? Infinity : Math.floor(opts.calls / Math.max(1, orders.length)));
  // An abort or stop rejects a wait between rounds.
  const wake = opts.stop ? AbortSignal.any([rt.signal, opts.stop]) : rt.signal;
  for (let round = 1; round <= rounds; round++) {
    const open = orders.filter((o) => o.final === undefined);
    if (open.length === 0 || rt.signal.aborted || opts.stop?.aborted) break;
    await Promise.all(open.map((o) => poll(rt, o, opts)));
    const left = orders.filter((o) => o.final === undefined);
    if (round < rounds && left.length && !rt.signal.aborted) {
      const wait = Math.max(opts.intervalMs, Math.min(...left.map((o) => o.etaMs ?? opts.intervalMs)));
      // The loop's own checks handle an abort or stop, so the wait's rejection is ignored.
      await pause(wait, wake).catch(() => undefined);
    }
  }

  for (const o of orders) {
    if (o.final !== undefined) continue;
    if (rt.signal.aborted) {
      o.final = 'aborted';
    } else {
      o.final = 'still_open';
      // Not a failure: the order is on its way and the store app has it. The due time says when.
      await rt.step('followup_poll_limit', { storeId: o.storeId, orderId: o.orderId, polls: o.polls, ...(o.dueAt && { dueAt: o.dueAt }) });
    }
  }

  return orders.map(({ storeId, orderId, final, polls }) => ({ storeId, orderId, final: final ?? 'still_open', polls }));
}

async function poll(rt: Rt, o: Order, { now = Date.now, onDelivered }: FollowUpOpts): Promise<void> {
  o.polls++;
  const r = await rt.call(`${o.storeId}.order_status`, { orderId: o.orderId }, `follow order ${o.orderId}`);
  if (!r.ok) {
    // An error during an abort is the abort itself, not a store failure.
    if (rt.signal.aborted) return;
    await rt.step('followup_tool_error', { storeId: o.storeId, orderId: o.orderId, code: r.error.code, poll: o.polls });
    return;
  }
  const status = statusOf(r.result);
  o.etaMs = etaOf(r.result);
  if (o.etaMs !== undefined) o.dueAt = new Date(now() + o.etaMs).toISOString();
  if (status !== o.status) {
    o.status = status;
    await rt.step('order_status', { storeId: o.storeId, orderId: o.orderId, status, ...(o.dueAt && { dueAt: o.dueAt }) });
  }
  if (TERMINAL.has(status)) o.final = status;
  if (status === 'delivered') await onDelivered?.(o.storeId, o.orderId);
}

/** The store's ETA in ms, from a finite `etaMinutes` of 0 or more; anything else means none. */
function etaOf(result: unknown): number | undefined {
  const eta = result && typeof result === 'object' && 'etaMinutes' in result ? result.etaMinutes : undefined;
  return typeof eta === 'number' && Number.isFinite(eta) && eta >= 0 ? eta * 60_000 : undefined;
}

function statusOf(result: unknown): string {
  if (result && typeof result === 'object' && 'status' in result && typeof result.status === 'string') {
    return result.status;
  }
  return 'unknown';
}
