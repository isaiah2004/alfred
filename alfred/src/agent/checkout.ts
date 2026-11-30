import { z } from 'zod';
import { ToolError, asToolError } from '../core/errors.ts';
import type { Db } from '../core/db.ts';
import type { ApprovalTokens } from '../core/tokens.ts';
import { maybeSent, type ToolOutcome } from '../core/runner.ts';
import { comboHash, storeCart } from '../domain/cart.ts';
import { applyPick, checkCaps, settleUnanswerable, staleStores } from '../domain/combo.ts';
import { parseMemory, picksToRemember } from '../domain/memory.ts';
import { rememberPick, rememberedPicks } from '../core/tastedb.ts';
import { linkToken } from '../core/mandatedb.ts';
import { istDate } from '../domain/signals.ts';
import { cartArgs } from './normalise.ts';
import { CartLine, Session, type StoreCart, type StoreResult } from '../domain/schemas.ts';

/** What the Session page calls. Each method saves the session and returns it. */
export interface SessionActions {
  pick(sessionId: string, decisionId: string, optionId: string): Promise<Session>;
  /** `authority` is who approved: the user's click, or `mandate:<id>` for a cart inside a signed mandate. */
  approveAll(sessionId: string, authority?: string): Session;
  submit(sessionId: string): Promise<Session>;
}

const ReadCart = z.object({ lines: z.array(CartLine) });
const Order = z.object({ orderId: z.string() });
const UNKNOWN = 'unknown_outcome';
/** Done for this session: ordered, or maybe ordered and waiting for someone to check the store. */
const settled = (r: StoreResult | undefined) => r?.status === 'submitted' || !!r?.detail?.startsWith(UNKNOWN);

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
  /** Called as soon as a store accepts an order, with the total the user approved for it. */
  ordered?: (orderId: string, amount: number) => void;
  /** Called when a checkout may have reached the store but gave no answer: the amount still counts toward the weekly cap. */
  unknown?: (key: string, amount: number) => void;
  /** The week's date (IST `YYYY-MM-DD`) stamped on each remembered pick; defaults to today. */
  today?: () => string;
}): SessionActions {
  const { db, tokens, step } = deps;
  // Token strings stay in memory: the saved session (and the dashboard) only sees token ids.
  const held = new Map<string, string>();
  const key = (s: Session, storeId: string) => `${s.id}:${storeId}`;
  // A session being picked or submitted is locked: a double click or a pick mid-submit cannot race it.
  const submitting = new Set<string>();
  const unlocked = (id: string) => { if (submitting.has(id)) throw new ToolError('POLICY_DENIED', `session ${id} is busy`); };

  const load = (id: string): Session => {
    const raw = db.getSession(id);
    if (!raw) throw new ToolError('NOT_FOUND', `no session ${id}`);
    return Session.parse(raw);
  };
  const save = (s: Session): Session => { db.saveSession(s); return s; };
  /**
   * Taste memory: what the user settled on, so next week does not ask again. An explicit pick (`item`)
   * always writes; Approve all writes only choices that differ from the remembered product.
   */
  const remember = (s: Session, item?: string) => {
    const memory = item === undefined ? parseMemory(rememberedPicks(db)) : {};
    for (const { item: it, ...pick } of picksToRemember(s, deps.today?.() ?? istDate(new Date().toISOString()), memory)) {
      if (item === undefined || it === item) rememberPick(db, it, pick);
    }
  };
  const refuse = (s: Session, rule: string, reason: string): never => {
    step('approval_refused', { sessionId: s.id, rule, reason });
    throw new ToolError(rule.startsWith('spend_cap') ? 'CAP_EXCEEDED' : 'POLICY_DENIED', reason, { rule });
  };
  const revoke = (s: Session, r: StoreResult | undefined) => {
    if (r?.tokenId) tokens.revoke(r.tokenId);
    if (r) held.delete(key(s, r.storeId));
  };

  /**
   * One store: re-read its cart, and check out only if it still matches what was approved.
   * A store-side change replaces the session cart with the live one, so the next Approve all
   * approves what the store really holds instead of asking again forever.
   */
  const checkout = async (s: Session, cart: StoreCart, r: StoreResult | undefined): Promise<StoreResult & { live?: StoreCart }> => {
    const base = { storeId: cart.storeId, tokenId: r?.tokenId, approvedHash: r?.approvedHash };
    const token = held.get(key(s, cart.storeId));
    if (!token || r?.approvedHash !== cart.hash) return { ...base, status: 'needs_reapproval', detail: 'not approved at this cart' };
    const lines = ReadCart.parse(resultOf(await deps.call(`${cart.storeId}.get_cart`, {}, {}))).lines;
    const needOf = (productId: string) => cart.lines.find((l) => l.productId === productId)?.needId;
    const live = storeCart(cart.storeId, lines.map((l) => ({ ...l, needId: l.needId ?? needOf(l.productId) })));
    if (live.hash !== cart.hash) {
      revoke(s, r);
      return { ...base, live, status: 'needs_reapproval', detail: `cart_changed_since_approval: store cart is now ₹${live.total}` };
    }
    held.delete(key(s, cart.storeId));   // single use: spent or refused, never offered again
    const outcome = await deps.call(`${cart.storeId}.checkout`, {}, { approvalToken: token });
    // Fail closed: an order the store may have placed counts toward the cap, and is never paid for again
    // from here, until someone checks the store.
    if (!outcome.ok && maybeSent(outcome.error)) {
      deps.unknown?.(`unknown:${r?.tokenId ?? cart.hash}`, cart.total);
      return { ...base, status: 'failed', detail: `${UNKNOWN}: ${outcome.error.code}: check ${cart.storeId} before paying again` };
    }
    const order = Order.parse(resultOf(outcome));
    deps.ordered?.(order.orderId, cart.total);
    return { ...base, status: 'submitted', orderId: order.orderId };
  };

  return {
    async pick(sessionId, decisionId, optionId) {
      unlocked(sessionId);
      submitting.add(sessionId);
      try {
        const s = load(sessionId);
        const decision = s.decisions.find((d) => d.id === decisionId);
        if (!decision?.options.some((o) => o.id === optionId)) throw new ToolError('NOT_FOUND', `no option ${optionId} on decision ${decisionId}`);
        const next = applyPick(s, decisionId, optionId);
        // Write each changed cart to its store first, so the store holds what will be approved.
        // A failed write throws and leaves the saved session as it was.
        const changed = next.carts.filter((c) => s.carts.find((o) => o.storeId === c.storeId)?.hash !== c.hash);
        const ordered = changed.find((c) => s.results.some((r) => r.storeId === c.storeId && settled(r)));
        if (ordered) throw new ToolError('POLICY_DENIED', `${ordered.storeId} is already ordered; its cart can no longer change`);
        for (const c of changed) resultOf(await deps.call(`${c.storeId}.update_cart`, cartArgs(c, s.skus ?? {}), {}));
        const stale = staleStores(next);
        for (const id of stale) revoke(s, s.results.find((r) => r.storeId === id));
        step('taste_pick', { sessionId, decisionId, optionId, written: changed.map((c) => c.storeId), reapprove: stale });
        save(next);
        remember(next, decision.topic);
        return next;
      } finally {
        submitting.delete(sessionId);
      }
    },

    approveAll(sessionId, authority = 'user_click') {
      const mandateId = authority.startsWith('mandate:') ? authority.slice('mandate:'.length) : undefined;
      unlocked(sessionId);
      const before = load(sessionId);
      if (before.status === 'expired') refuse(before, 'midweek_expired', 'this request expired unanswered; nothing was bought');
      const s = settleUnanswerable(before);
      for (const d of s.decisions) {
        if (before.decisions.find((b) => b.id === d.id)?.status !== d.status) step('decision_settled', { sessionId, decisionId: d.id, rule: d.rule, reason: d.reason });
      }
      const pending = s.decisions.find((d) => d.kind === 'taste' && d.status === 'pending' && d.chosenId === undefined);
      if (pending) refuse(s, 'taste_decision_pending', `decision ${pending.id} (${pending.topic}) still needs your pick`);
      const caps = checkCaps(s.carts, deps.caps);
      if (!caps.ok) refuse(s, caps.rule ?? 'spend_cap_combo', caps.reason);
      const carts = s.carts.filter((c) => c.lines.length > 0);
      // A replayed approval of a finished session teaches nothing new.
      if (s.status !== 'submitted' && s.status !== 'killed') remember(s);
      if (deps.approvalMode === 'handoff') {
        const results = carts.map((c): StoreResult => ({ storeId: c.storeId, status: 'handed_off', detail: `Open ${c.storeId} and pay for the ready cart (₹${c.total}).` }));
        step('approval', { sessionId, mode: 'handoff', stores: results.map((r) => r.storeId), reason: caps.reason });
        return save({ ...s, comboHash: comboHash(s.carts), results, status: 'submitted' });
      }
      let results = s.results;
      for (const c of carts) {
        const r = s.results.find((x) => x.storeId === c.storeId);
        if (settled(r) || (r?.approvedHash === c.hash && held.has(key(s, c.storeId)))) continue;
        revoke(s, r);
        // A mandate's token is linked to it in the write that mints it: the gateway never sees it unlinked.
        const mint = () => tokens.mint(s.runId, c.hash, c.total);
        const token = mandateId ? db.tx(() => { const t = mint(); linkToken(db, t.split('.')[0]!, mandateId); return t; }) : mint();
        held.set(key(s, c.storeId), token);
        results = [...results.filter((x) => x.storeId !== c.storeId), { storeId: c.storeId, status: 'pending', tokenId: token.split('.')[0], approvedHash: c.hash }];
      }
      step('approval', { sessionId, mode: 'token', authority, comboHash: comboHash(s.carts), stores: carts.map((c) => ({ storeId: c.storeId, hash: c.hash, total: c.total })), reason: caps.reason });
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
      if (settled(r)) continue;
      const out = await checkout(s, cart, r).catch((e): StoreResult & { live?: StoreCart } => {
        // The token may already be spent by policy: drop it so Approve all re-asks this store.
        revoke(s, r);
        const err = asToolError(e);
        return { storeId: cart.storeId, tokenId: r?.tokenId, approvedHash: r?.approvedHash, status: 'failed', detail: `${err.code}: ${err.message}` };
      });
      const { live, ...result } = out;
      const next = live ? s.carts.map((c) => (c.storeId === live.storeId ? live : c)) : s.carts;
      s = save({ ...s, carts: next, comboHash: comboHash(next), results: [...s.results.filter((x) => x.storeId !== result.storeId), result] });
      step('store_result', { sessionId, storeId: result.storeId, status: result.status, orderId: result.orderId, detail: result.detail, ...(live && { newTotal: live.total }) });
    }
    const ok = carts.filter((c) => s.results.find((r) => r.storeId === c.storeId)?.status === 'submitted').length;
    const status = ok === carts.length ? 'submitted' : ok === 0 ? 'failed' : 'partial';
    step('session_submitted', { sessionId, status });
    return save({ ...s, status });
  }
}
