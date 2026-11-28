import { z } from 'zod';
import { ToolError, asToolError } from '../core/errors.ts';
import type { Db } from '../core/db.ts';
import type { ApprovalTokens } from '../core/tokens.ts';
import type { ToolOutcome } from '../core/runner.ts';
import { comboHash, storeCart } from '../domain/cart.ts';
import { applyPick, checkCaps, staleStores } from '../domain/combo.ts';
import { CartLine, Session, type StoreCart, type StoreResult } from '../domain/schemas.ts';

/** What the Session page calls. Each method saves the session and returns it. */
export interface SessionActions {
  pick(sessionId: string, decisionId: string, optionId: string): Session;
  approveAll(sessionId: string): Session;
  submit(sessionId: string): Promise<Session>;
}

const ReadCart = z.object({ lines: z.array(CartLine) });
const Order = z.object({ orderId: z.string() });
const resultOf = (o: ToolOutcome): unknown => {
  if (!o.ok) throw new ToolError(o.error.code, o.error.message, o.error.details);
  return o.result;
};

/**
 * Session actions for a combo cart. Approve all mints one token per store cart bound to its
 * hash and total; submit checks out each store independently, through policy, and never lets
 * one store's failure stop or erase the bookkeeping of another.
 */
export function createSessionActions(deps: {
  db: Db; tokens: ApprovalTokens;
  caps: { perStore: number; combo: number };          // from config, never raised here
  approvalMode: 'token' | 'handoff';
  call: (name: string, args: unknown, ctx: { approvalToken?: string }) => Promise<ToolOutcome>;
  step: (type: string, data: Record<string, unknown>) => void;   // trace writer
}): SessionActions {
  const { db, tokens, step } = deps;
  // Token strings stay in memory: the saved session (and the dashboard) only sees token ids.
  const held = new Map<string, string>();
  const key = (s: Session, storeId: string) => `${s.id}:${storeId}`;
  // A session being submitted is locked: a double click or a pick mid-submit cannot race it.
  const submitting = new Set<string>();
  const unlocked = (id: string) => { if (submitting.has(id)) throw new ToolError('POLICY_DENIED', `session ${id} is being submitted`); };

  const load = (id: string): Session => {
    const raw = db.getSession(id);
    if (!raw) throw new ToolError('NOT_FOUND', `no session ${id}`);
    return Session.parse(raw);
  };
  const save = (s: Session): Session => { db.saveSession(s); return s; };
  const refuse = (s: Session, rule: string, reason: string): never => {
    step('approval_refused', { sessionId: s.id, rule, reason });
    throw new ToolError(rule.startsWith('spend_cap') ? 'CAP_EXCEEDED' : 'POLICY_DENIED', reason, { rule });
  };
  const revoke = (s: Session, r: StoreResult | undefined) => {
    if (r?.tokenId) tokens.revoke(r.tokenId);
    if (r) held.delete(key(s, r.storeId));
  };

  /** One store: re-read its cart, and check out only if it still matches what was approved. */
  const checkout = async (s: Session, cart: StoreCart, r: StoreResult | undefined): Promise<StoreResult> => {
    const base = { storeId: cart.storeId, tokenId: r?.tokenId, approvedHash: r?.approvedHash };
    const token = held.get(key(s, cart.storeId));
    if (!token || r?.approvedHash !== cart.hash) return { ...base, status: 'needs_reapproval', detail: 'not approved at this cart' };
    const live = storeCart(cart.storeId, ReadCart.parse(resultOf(await deps.call(`${cart.storeId}.get_cart`, {}, {}))).lines);
    if (live.hash !== cart.hash) {
      revoke(s, r);
      return { ...base, status: 'needs_reapproval', detail: `cart_changed_since_approval: store cart is now ₹${live.total}` };
    }
    held.delete(key(s, cart.storeId));   // single use: spent or refused, never offered again
    const order = Order.parse(resultOf(await deps.call(`${cart.storeId}.checkout`, {}, { approvalToken: token })));
    return { ...base, status: 'submitted', orderId: order.orderId };
  };

  return {
    pick(sessionId, decisionId, optionId) {
      unlocked(sessionId);
      const s = load(sessionId);
      const decision = s.decisions.find((d) => d.id === decisionId);
      if (!decision?.options.some((o) => o.id === optionId)) throw new ToolError('NOT_FOUND', `no option ${optionId} on decision ${decisionId}`);
      const next = applyPick(s, decisionId, optionId);
      const stale = staleStores(next);
      for (const id of stale) revoke(s, s.results.find((r) => r.storeId === id));
      step('taste_pick', { sessionId, decisionId, optionId, reapprove: stale });
      return save(next);
    },

    approveAll(sessionId) {
      unlocked(sessionId);
      const s = load(sessionId);
      const pending = s.decisions.find((d) => d.kind === 'taste' && d.status === 'pending' && d.chosenId === undefined);
      if (pending) refuse(s, 'taste_decision_pending', `decision ${pending.id} (${pending.topic}) still needs your pick`);
      const caps = checkCaps(s.carts, deps.caps);
      if (!caps.ok) refuse(s, caps.rule ?? 'spend_cap_combo', caps.reason);
      const carts = s.carts.filter((c) => c.lines.length > 0);
      if (deps.approvalMode === 'handoff') {
        const results = carts.map((c): StoreResult => ({ storeId: c.storeId, status: 'handed_off', detail: `Open ${c.storeId} and pay for the ready cart (₹${c.total}).` }));
        step('approval', { sessionId, mode: 'handoff', stores: results.map((r) => r.storeId), reason: caps.reason });
        return save({ ...s, comboHash: comboHash(s.carts), results, status: 'submitted' });
      }
      let results = s.results;
      for (const c of carts) {
        const r = s.results.find((x) => x.storeId === c.storeId);
        if (r?.status === 'submitted' || (r?.approvedHash === c.hash && held.has(key(s, c.storeId)))) continue;
        revoke(s, r);
        const token = tokens.mint(s.runId, c.hash, c.total);
        held.set(key(s, c.storeId), token);
        results = [...results.filter((x) => x.storeId !== c.storeId), { storeId: c.storeId, status: 'pending', tokenId: token.split('.')[0], approvedHash: c.hash }];
      }
      step('approval', { sessionId, mode: 'token', comboHash: comboHash(s.carts), stores: carts.map((c) => ({ storeId: c.storeId, hash: c.hash, total: c.total })), reason: caps.reason });
      return save({ ...s, results, comboHash: comboHash(s.carts), status: 'approved' });
    },

    async submit(sessionId) {
      if (submitting.has(sessionId) || deps.approvalMode === 'handoff') return load(sessionId);
      submitting.add(sessionId);
      try { return await submitAll(sessionId); } finally { submitting.delete(sessionId); }
    },
  };

  async function submitAll(sessionId: string): Promise<Session> {
    let s = load(sessionId);
    const carts = s.carts.filter((c) => c.lines.length > 0);
    for (const cart of carts) {
      const r = s.results.find((x) => x.storeId === cart.storeId);
      if (r?.status === 'submitted') continue;
      const out = await checkout(s, cart, r).catch((e): StoreResult => {
        // The token may already be spent by policy: drop it so Approve all re-asks this store.
        revoke(s, r);
        const err = asToolError(e);
        return { storeId: cart.storeId, tokenId: r?.tokenId, approvedHash: r?.approvedHash, status: 'failed', detail: `${err.code}: ${err.message}` };
      });
      s = save({ ...s, results: [...s.results.filter((x) => x.storeId !== out.storeId), out] });
      step('store_result', { sessionId, storeId: out.storeId, status: out.status, orderId: out.orderId, detail: out.detail });
    }
    const ok = carts.filter((c) => s.results.find((r) => r.storeId === c.storeId)?.status === 'submitted').length;
    const status = ok === carts.length ? 'submitted' : ok === 0 ? 'failed' : 'partial';
    step('session_submitted', { sessionId, status });
    return save({ ...s, status });
  }
}
