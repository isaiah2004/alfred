// The mandate in the main process, which alone holds tokens: sign, revoke, check each mid-week request, expire unanswered ones.
import type { Bus, BusEvent } from '../core/bus.ts';
import type { Db } from '../core/db.ts';
import { ToolError, asToolError } from '../core/errors.ts';
import { activeMandate, dueAsks, latestMandate, raiseAsk, revokeMandate, revokeTokens, settleAsk, signMandate, untracedRevokes, usedBy, type Mandate } from '../core/mandatedb.ts';
import { rememberedPicks } from '../core/tastedb.ts';
import { TraceWriter } from '../core/trace.ts';
import { newId } from '../core/util.ts';
import { checkCart, DEFAULT_TERMS, narrow, type Break } from '../domain/mandate.ts';
import { parseMemory } from '../domain/memory.ts';
import { Session } from '../domain/schemas.ts';
import type { CheckoutActions } from './checkoutrun.ts';

/** How long a mid-week request waits for the user before it expires unbought. */
export const ASK_MS = 48 * 3_600_000;

export interface MandateView { id: string; status: Mandate['status'] | 'expired'; rules: Mandate['rules']; signedBy: string; from: string; to: string; used: number; left: number; revokedBy?: string }

export interface Mandates {
  sign(by: 'user' | 'demo_standin'): MandateView;
  revoke(by: 'user'): MandateView | undefined;
  /** `terms` is what signing now would grant: the default terms, narrowed to the caps. */
  view(): { mandate: MandateView | null; active: boolean; terms: Mandate['rules'] };
  /** Mandate checkouts in flight; the demo's clock waits for them. */
  readonly pending: number;
  stop(): void;
}

const iso = (ms: number) => new Date(ms).toISOString();
export function createMandates(o: { db: Db; bus: Bus; tracesDir: string; caps: { capPerOrder: number; capPerWeek: number }; now: () => number; checkout?: CheckoutActions }): Mandates {
  const { db, bus } = o;
  let pending = 0;
  const inflight = new Set<string>();
  /** One short run with its own trace, so every mandate step is in a verifiable trace. `work` may be async. */
  const traced = (trigger: string, work: (write: (type: string, data: Record<string, unknown>) => void) => unknown): void => {
    const id = newId('run');
    db.createRun({ id, kind: 'mandate', trigger });
    const trace = new TraceWriter(o.tracesDir, id, bus);
    trace.write('run_start', { job: 'mandate', trigger });
    const done = (e?: unknown) => {
      const [state, reason] = e === undefined ? ['completed', trigger] as const : ['failed_safe', asToolError(e).message] as const;
      db.setRunState(id, state, reason);
      trace.write('run_end', { state, reason });
    };
    try {
      const out = work((type, data) => trace.write(type, data));
      if (out instanceof Promise) out.then(() => done(), done); else done();
    } catch (e) { done(e); }
  };

  const view = (m: Mandate): MandateView => {
    const used = usedBy(db, m.id);
    const lapsed = m.status === 'active' && o.now() >= m.endsAt;
    return { id: m.id, status: lapsed ? 'expired' : m.status, rules: m.rules, signedBy: m.signedBy, from: iso(m.signedAt), to: iso(m.endsAt), used, left: Math.max(0, m.rules.budget - used), ...(m.revokedBy && { revokedBy: m.revokedBy }) };
  };

  /** Why session `s` is outside mandate `m`, line by line; empty means it fits. */
  const breaksOf = (m: Mandate, s: Session): Break[] => {
    const memory = parseMemory(rememberedPicks(db));
    const itemOf = (productId: string) => s.needs.find((n) => n.id === s.carts.flatMap((c) => c.lines).find((l) => l.productId === productId)?.needId)?.item;
    const used = usedBy(db, m.id);
    const breaks = s.carts.filter((c) => c.lines.length).flatMap((c) => checkCart(m.rules, c, memory, used, (l) => itemOf(l.productId)));
    if (s.decisions.some((d) => d.kind === 'taste' && d.status === 'pending' && d.chosenId === undefined)) breaks.push({ rule: 'usuals_only', reason: 'a pick still needs you' });
    return breaks;
  };
  const placed = (r: Session['results'][number]) => r.status === 'submitted' || !!r.detail?.startsWith('unknown_outcome');
  const settled = (s: Session) => s.results.some(placed);

  /** A mid-week request: inside the mandate it checks out with no tap; outside, it asks. */
  const onMidweek = (sessionId: string) => {
    const at = o.now();
    const expiresAt = iso(at + ASK_MS);
    raiseAsk(db, sessionId, at, at + ASK_MS);
    const m = activeMandate(db, at);
    const checkout = o.checkout;
    if (!m || !checkout) return void traced('midweek', (write) => write('midweek_asks', { sessionId, reason: 'no signed mandate', expiresAt }));
    pending++;
    inflight.add(sessionId);
    void traced('midweek', async (write) => {
      try {
        // The cart mandate check runs in the checkout queue, on the session as it stands right before approval.
        const s = await checkout.underMandate(sessionId, (now) => {
          const still = activeMandate(db, o.now())?.id === m.id;
          if (now.status !== 'ready' || !still) return void write('midweek_asks', { sessionId, reason: still ? `the request is ${now.status}` : 'the mandate is no longer active', expiresAt });
          const breaks = breaksOf(m, now);
          if (breaks.length) return void write('mandate_refused', { sessionId, mandateId: m.id, breaks, asks: 'user', expiresAt });
          write('mandate_check', { sessionId, mandateId: m.id, ap2: 'cart_mandate', fits: true, used: usedBy(db, m.id), budget: m.rules.budget });
          return `mandate:${m.id}`;
        });
        if (!s.results.length) return; // refused, or not ours to buy: it asks
        if (!settled(s)) return void write('mandate_checkout_failed', { sessionId, mandateId: m.id, reason: s.results.map((r) => r.detail ?? r.status).join('; '), asks: 'user' });
        settleAsk(db, sessionId);
        // The gateway charged the mandate as it burned each token; this only reports it.
        const used = usedBy(db, m.id);
        write('checkout_authority', { sessionId, authority: `mandate:${m.id}`, ap2: 'cart_mandate', status: s.status,
          orders: s.results.filter((r) => r.orderId).map((r) => ({ storeId: r.storeId, orderId: r.orderId })),
          spent: s.carts.filter((c) => s.results.some((r) => r.storeId === c.storeId && placed(r))).reduce((t, c) => t + c.total, 0),
          used, left: Math.max(0, m.rules.budget - used), budget: m.rules.budget });
      } catch (e) {
        write('mandate_checkout_failed', { sessionId, mandateId: m.id, reason: asToolError(e).message, asks: 'user' });
      } finally {
        pending--;
        inflight.delete(sessionId);
      }
    });
  };

  /** A request nobody answered expires unbought, even one a failed checkout left approved; one ordered or stopped just leaves the list. */
  const expire = () => {
    for (const ask of dueAsks(db, o.now())) {
      if (inflight.has(ask.sessionId)) continue; // a mandate checkout is under way: look again later
      const s = Session.safeParse(db.getSession(ask.sessionId)).data;
      settleAsk(db, ask.sessionId);
      if (!s || !['ready', 'approved', 'failed'].includes(s.status) || settled(s)) continue;
      // Expired, and every token it still holds revoked with it.
      db.tx(() => { db.saveSession({ ...s, status: 'expired' }); revokeTokens(db, s.results.flatMap((r) => (r.tokenId ? [r.tokenId] : []))); });
      traced('midweek', (write) => write('midweek_expired', { sessionId: s.id, raisedAt: iso(ask.raisedAt), expiredAt: iso(o.now()), reason: 'Nobody answered, so nothing was bought.' }));
    }
  };

  const watch = () => {
    try {
      // The kill switch's own write revoked the mandate (core/mandatedb.ts); this puts it in a trace.
      for (const m of untracedRevokes(db, o.now())) traced('kill_switch', (write) => write('mandate_revoked', { mandateId: m.id, by: 'kill_switch' }));
      expire();
    } catch { /* the next tick tries again */ }
  };
  const onEvent = (e: BusEvent) => {
    if (e.type === 'trace.step' && e.data.title === 'midweek_ready') onMidweek(String(e.data.sessionId));
    if (e.type === 'kill_requested' || e.type === 'run_finished') watch();
  };
  bus.on('event', onEvent);
  const timer = setInterval(watch, 250);

  return {
    sign(by) {
      if (db.getControl('kill_all') === 'on') throw new ToolError('POLICY_DENIED', 'Alfred is off: turn him on, then sign again');
      const at = o.now();
      const m = signMandate(db, narrow(DEFAULT_TERMS, o.caps), by, at);
      traced(by, (write) => write('mandate_signed', { mandateId: m.id, ap2: 'intent_mandate', rules: m.rules, window: { from: iso(m.signedAt), to: iso(m.endsAt) }, signedBy: by, ceilings: { capPerOrder: o.caps.capPerOrder, capPerWeek: o.caps.capPerWeek } }));
      return view(m);
    },
    revoke(by) {
      const m = revokeMandate(db, by, o.now());
      if (m) traced(by, (write) => write('mandate_revoked', { mandateId: m.id, by }));
      return m && view(m);
    },
    view() {
      const m = latestMandate(db);
      return { mandate: m ? view(m) : null, active: !!activeMandate(db, o.now()), terms: narrow(DEFAULT_TERMS, o.caps) };
    },
    get pending() { return pending; },
    stop() { clearInterval(timer); bus.off('event', onEvent); },
  };
}
