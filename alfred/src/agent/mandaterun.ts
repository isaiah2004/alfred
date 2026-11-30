// The mandate in the main process, which alone holds approval tokens. Signing, revoking, the cart mandate
// check on each mid-week request, and the expiry of requests nobody answered. Each action is its own traced run.
import type { Bus, BusEvent } from '../core/bus.ts';
import type { Db } from '../core/db.ts';
import { ToolError, asToolError } from '../core/errors.ts';
import { activeMandate, dueAsks, latestMandate, linkToken, raiseAsk, recordSpend, revokeMandate, settleAsk, signMandate, usedBy, type Mandate } from '../core/mandatedb.ts';
import { rememberedPicks } from '../core/tastedb.ts';
import { TraceWriter } from '../core/trace.ts';
import { newId } from '../core/util.ts';
import { checkCart, DEFAULT_TERMS, narrow, type Break } from '../domain/mandate.ts';
import { parseMemory } from '../domain/memory.ts';
import { Session } from '../domain/schemas.ts';
import type { CheckoutActions } from './checkoutrun.ts';

/** How long a mid-week request waits for the user before it expires unbought. */
export const ASK_MS = 48 * 3_600_000;
const WATCH_MS = 250;

export type Signer = 'user' | 'demo_standin';
export interface MandateView { id: string; status: Mandate['status'] | 'expired'; rules: Mandate['rules']; signedBy: string; from: string; to: string; used: number; left: number; revokedBy?: string }

export interface Mandates {
  sign(by: Signer): MandateView;
  revoke(by: 'user'): MandateView | undefined;
  view(): { mandate: MandateView | null; active: boolean };
  /** Mandate checkouts in flight; the demo's clock waits for them. */
  readonly pending: number;
  stop(): void;
}

const iso = (ms: number) => new Date(ms).toISOString();

export function createMandates(o: { db: Db; bus: Bus; tracesDir: string; caps: { capPerOrder: number; capPerWeek: number }; now: () => number; checkout?: CheckoutActions }): Mandates {
  const { db, bus } = o;
  let pending = 0;

  /** One short run with its own trace, so every mandate step is in a verifiable trace. */
  const traced = <T>(trigger: string, work: (write: (type: string, data: Record<string, unknown>) => void) => T): T => {
    const id = newId('run');
    db.createRun({ id, kind: 'mandate', trigger });
    const trace = new TraceWriter(o.tracesDir, id, bus);
    trace.write('run_start', { job: 'mandate', trigger });
    const end = (state: 'completed' | 'failed_safe', reason: string) => { db.setRunState(id, state, reason); trace.write('run_end', { state, reason }); };
    try {
      const out = work((type, data) => trace.write(type, data));
      if (out instanceof Promise) out.then(() => end('completed', trigger), (e: unknown) => end('failed_safe', asToolError(e).message));
      else end('completed', trigger);
      return out;
    } catch (e) {
      end('failed_safe', asToolError(e).message);
      throw e;
    }
  };

  const view = (m: Mandate): MandateView => {
    const used = usedBy(db, m.id);
    const lapsed = m.status === 'active' && o.now() >= m.endsAt;
    return { id: m.id, status: lapsed ? 'expired' : m.status, rules: m.rules, signedBy: m.signedBy, from: iso(m.signedAt), to: iso(m.endsAt), used, left: Math.max(0, m.rules.budget - used), ...(m.revokedBy && { revokedBy: m.revokedBy }) };
  };

  const revoke = (by: string) => {
    const m = revokeMandate(db, by, o.now());
    if (m) traced(by, (write) => write('mandate_revoked', { mandateId: m.id, by }));
    return m && view(m);
  };

  /** The cart mandate check on a mid-week request: inside the mandate it checks out with no tap; outside, it asks. */
  const onMidweek = (sessionId: string) => {
    const at = o.now();
    raiseAsk(db, sessionId, at, at + ASK_MS);
    const session = Session.safeParse(db.getSession(sessionId)).data;
    const m = activeMandate(db, at);
    if (!session || !m || !o.checkout) {
      traced('midweek', (write) => write('midweek_asks', { sessionId, reason: m ? 'not readable' : 'no signed mandate', expiresAt: iso(at + ASK_MS) }));
      return;
    }
    const memory = parseMemory(rememberedPicks(db));
    const itemOf = (productId: string) => session.needs.find((n) => n.id === session.carts.flatMap((c) => c.lines).find((l) => l.productId === productId)?.needId)?.item;
    const used = usedBy(db, m.id);
    const breaks: Break[] = session.carts.filter((c) => c.lines.length).flatMap((c) => checkCart(m.rules, c, memory, used, (l) => itemOf(l.productId)));
    if (session.decisions.some((d) => d.kind === 'taste' && d.status === 'pending' && d.chosenId === undefined)) breaks.push({ rule: 'usuals_only', reason: 'a pick still needs you' });
    if (breaks.length) {
      traced('midweek', (write) => write('mandate_refused', { sessionId, mandateId: m.id, breaks, asks: 'user', expiresAt: iso(at + ASK_MS) }));
      return;
    }
    const checkout = o.checkout;
    pending++;
    void traced('midweek', async (write) => {
      write('mandate_check', { sessionId, mandateId: m.id, ap2: 'cart_mandate', fits: true, used, budget: m.rules.budget });
      try {
        const s = await checkout.underMandate(sessionId, `mandate:${m.id}`, (ids) => ids.forEach((t) => linkToken(db, t, m.id)));
        const spent = s.carts.filter((c) => s.results.some((r) => r.storeId === c.storeId && (r.status === 'submitted' || r.detail?.startsWith('unknown_outcome'))));
        for (const c of spent) recordSpend(db, m.id, `${sessionId}:${c.storeId}`, c.total, o.now());
        if (spent.length) settleAsk(db, sessionId);
        const now = usedBy(db, m.id);
        write('checkout_authority', { sessionId, authority: `mandate:${m.id}`, ap2: 'cart_mandate', status: s.status,
          orders: s.results.filter((r) => r.orderId).map((r) => ({ storeId: r.storeId, orderId: r.orderId })), spent: spent.reduce((t, c) => t + c.total, 0), used: now, left: Math.max(0, m.rules.budget - now), budget: m.rules.budget });
      } catch (e) {
        write('mandate_checkout_failed', { sessionId, mandateId: m.id, reason: asToolError(e).message, asks: 'user' });
      } finally {
        pending--;
      }
    });
  };

  /** A request nobody answered expires unbought; one ordered or stopped meanwhile just leaves the list. */
  const expire = () => {
    for (const ask of dueAsks(db, o.now())) {
      const s = Session.safeParse(db.getSession(ask.sessionId)).data;
      if (s?.status === 'approved') continue; // a checkout is under way: look again later
      settleAsk(db, ask.sessionId);
      if (!s || !['ready', 'failed'].includes(s.status)) continue;
      db.saveSession({ ...s, status: 'expired' });
      traced('midweek', (write) => write('midweek_expired', { sessionId: s.id, raisedAt: iso(ask.raisedAt), expiredAt: iso(o.now()), reason: 'Nobody answered, so nothing was bought.' }));
    }
  };

  const watch = () => {
    try {
      if (db.getControl('kill_all') === 'on') revoke('kill_switch');
      expire();
    } catch { /* the next tick tries again */ }
  };
  const onEvent = (e: BusEvent) => {
    if (e.type === 'trace.step' && e.data.title === 'midweek_ready') onMidweek(String(e.data.sessionId));
    if (e.type === 'kill_requested' || e.type === 'run_finished') watch();
  };
  bus.on('event', onEvent);
  const timer = setInterval(watch, WATCH_MS);

  return {
    sign(by) {
      if (db.getControl('kill_all') === 'on') throw new ToolError('POLICY_DENIED', 'Alfred is off: turn him on, then sign again');
      const at = o.now();
      const m = signMandate(db, narrow(DEFAULT_TERMS, o.caps), by, at);
      traced(by, (write) => write('mandate_signed', { mandateId: m.id, ap2: 'intent_mandate', rules: m.rules, window: { from: iso(m.signedAt), to: iso(m.endsAt) }, signedBy: by, ceilings: o.caps }));
      return view(m);
    },
    revoke: (by) => revoke(by),
    view() {
      const m = latestMandate(db);
      return { mandate: m ? view(m) : null, active: !!activeMandate(db, o.now()) };
    },
    get pending() { return pending; },
    stop() { clearInterval(timer); bus.off('event', onEvent); },
  };
}
