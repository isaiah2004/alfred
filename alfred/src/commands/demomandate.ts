// The demo's log lines for the mandate: signed, bought under it, refused (it asks), revoked, and a request
// that expired unanswered. The recorder waits on these lines, so their words stay stable.
import type { BusEvent } from '../core/bus.ts';

type Break = { productId?: string; rule: string; reason: string };
const BY: Record<string, string> = { user: 'you', demo_standin: 'the demo stand-in (demo_standin)', kill_switch: 'the kill switch' };

/** The line for one mandate event, or undefined. `at` formats a time the way the demo does. */
export function mandateLine(e: BusEvent, at: (ms: number) => string): string | undefined {
  const d = e.data as Record<string, any>;
  switch (e.type) {
    case 'trace.mandate_signed': {
      const r = d.rules;
      return `mandate   signed mandate:${d.mandateId} by ${BY[d.signedBy] ?? d.signedBy}: ${r.categories.join(', ')}; ₹${r.budget} a week, ₹${r.perOrder} an order, price drift ${Math.round(r.maxDrift * 100)}%, usual brands only; until ${at(Date.parse(d.window.to))}`;
    }
    case 'trace.checkout_authority':
      return `mandate   bought ${d.sessionId} under mandate:${String(d.authority).slice(8)}, no tap: ${(d.orders as Array<{ storeId: string; orderId: string }>).map((x) => `${x.storeId} ${x.orderId}`).join(', ') || 'no order'}; ₹${d.used} of ₹${d.budget} used, ₹${d.left} left`;
    case 'trace.mandate_refused':
      return `mandate   refused ${d.sessionId}: ${(d.breaks as Break[]).map((b) => `${b.rule}: ${b.reason}`).join('; ')}; asking you until ${at(Date.parse(d.expiresAt))}`;
    case 'trace.midweek_asks':
      return `ask       ${d.sessionId} needs you (${d.reason}); asking you until ${at(Date.parse(d.expiresAt))}`;
    case 'trace.mandate_checkout_failed':
      return `mandate   checkout of ${d.sessionId} failed: ${d.reason}; asking you instead`;
    case 'trace.mandate_revoked':
      return `mandate   revoked mandate:${d.mandateId} by ${BY[d.by] ?? d.by}; switching back on does not restore it`;
    case 'trace.midweek_expired':
      return `expired   ${d.sessionId}: nobody answered, nothing was bought`;
    default:
      return undefined;
  }
}
