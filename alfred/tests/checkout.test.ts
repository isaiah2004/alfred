import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { Db } from '../src/core/db.ts';
import { Bus } from '../src/core/bus.ts';
import { TraceWriter, verifyTrace } from '../src/core/trace.ts';
import { PolicyEngine } from '../src/core/policy.ts';
import { ToolRegistry } from '../src/core/tools.ts';
import { IntentJournal } from '../src/core/journal.ts';
import { ToolRunner } from '../src/core/runner.ts';
import { ApprovalTokens } from '../src/core/tokens.ts';
import { ToolError } from '../src/core/errors.ts';
import { createSessionActions } from '../src/agent/checkout.ts';
import { comboHash, storeCart } from '../src/domain/cart.ts';
import { applyPick, checkCaps, settleUnanswerable, staleStores } from '../src/domain/combo.ts';
import type { CartLine, Session } from '../src/domain/schemas.ts';

const line = (storeId: string, productId: string, unitPrice: number, needId: string, qty = 1): CartLine =>
  ({ storeId, productId, name: productId, qty, unitPrice, needId });
const IM = [line('instamart', 'milk', 60, 'n_milk', 2), line('instamart', 'paneer', 90, 'n_protein')];
const DM = [line('dealsmart', 'oats', 199, 'n_oats'), line('dealsmart', 'rice', 350, 'n_rice')];

function session(): Session {
  const carts = [storeCart('instamart', IM), storeCart('dealsmart', DM)];
  return {
    id: 'ses1', runId: 'run1', weekStart: '2026-11-30', status: 'ready', needs: [], adjustments: [], carts,
    decisions: [{
      id: 'd1', kind: 'taste', topic: 'protein', needId: 'n_protein', status: 'pending', chosenId: 'o1', reason: 'paneer or tofu',
      options: [
        { id: 'o1', label: 'paneer', productId: 'paneer', storeId: 'instamart', price: 90 },
        { id: 'o2', label: 'tofu', productId: 'tofu', storeId: 'instamart', price: 120 },
        { id: 'o3', label: 'soy chunks', productId: 'soy', storeId: 'dealsmart', price: 70 },
      ],
    }, {
      // Option prices are for the whole 2-pack line.
      id: 'd2', kind: 'taste', topic: 'milk', needId: 'n_milk', status: 'pending', chosenId: 'm1', reason: 'which milk',
      options: [
        { id: 'm1', label: 'milk', productId: 'milk', storeId: 'instamart', price: 120, qty: 2 },
        { id: 'm2', label: 'oat milk', productId: 'oatmilk', storeId: 'instamart', price: 150, qty: 2 },
      ],
    }],
    comboHash: comboHash(carts), results: [], minutesSaved: 0, skus: { milk: 'K1', paneer: 'K2', tofu: 'K3', oatmilk: 'K4' },
  };
}
const result = (s: Session, id: string) => s.results.find((r) => r.storeId === id);

test('checkCaps denies one store over the per-store cap and the sum over the combo cap', () => {
  const carts = session().carts;
  assert.equal(checkCaps(carts, { perStore: 500, combo: 6000 }).rule, 'spend_cap_store');
  assert.equal(checkCaps(carts, { perStore: 4000, combo: 700 }).rule, 'spend_cap_combo');
  assert.equal(checkCaps(carts, { perStore: 549, combo: 759 }).ok, true);
  assert.equal(checkCaps([], { perStore: 0, combo: 0 }).ok, true);
});

test('a pick that moves a need to another store rebuilds both carts and keeps others intact', () => {
  const s = session();
  const next = applyPick(s, 'd1', 'o3');
  assert.deepEqual(next.carts.map((c) => c.total), [120, 619]);
  assert.equal(next.decisions[0].status, 'answered');
  assert.equal(next.comboHash, comboHash(next.carts));
  assert.deepEqual(staleStores(next), []);
});

test('after approval a pick marks only the store whose cart changed for reapproval', () => {
  const s = session();
  s.results = s.carts.map((c) => ({ storeId: c.storeId, status: 'pending', approvedHash: c.hash }));
  const next = applyPick(s, 'd1', 'o2');
  assert.deepEqual(staleStores(next), ['instamart']);
  assert.equal(result(next, 'instamart')?.status, 'needs_reapproval');
  assert.equal(result(next, 'dealsmart')?.status, 'pending');
  assert.equal(next.carts[1].hash, s.carts[1].hash);
});

test('re-picking the current option changes no cart and a new pick prices the line from its pack count', () => {
  const s = session();
  const again = applyPick(s, 'd2', 'm1');
  assert.deepEqual(again.carts, s.carts);
  assert.equal(again.decisions[1].status, 'answered');
  const oat = applyPick(s, 'd2', 'm2').carts[0].lines.find((l) => l.needId === 'n_milk');
  assert.deepEqual([oat?.qty, oat?.unitPrice], [2, 75]);
});

test('a pending decision with no options is settled as could not find an option', () => {
  const s = session();
  s.decisions.push({ id: 'd3', kind: 'taste', topic: 'gift', needId: 'n_gift', options: [], reason: 'nothing in budget', status: 'pending' });
  const d3 = settleUnanswerable(s).decisions[2];
  assert.equal(d3.status, 'auto');
  assert.equal(d3.rule, 'no_option_found');
  assert.match(d3.reason, /^Alfred could not find an option/);
  assert.equal(settleUnanswerable(s).decisions[0].status, 'pending');
});

/** Two fake stores behind a real ToolRunner, PolicyEngine and ApprovalTokens. */
function world(opts: { mode?: 'token' | 'handoff'; caps?: { perStore: number; combo: number }; unknown?: (key: string, amount: number) => void; signal?: AbortSignal } = {}) {
  const db = new Db(':memory:');
  const bus = new Bus(db);
  db.createRun({ id: 'run1', kind: 'session', trigger: 'test' });
  const trace = new TraceWriter(mkdtempSync(join(tmpdir(), 'alfred-test-')), 'run1', bus);
  const tokens = new ApprovalTokens(db, randomBytes(32));
  const stores: Record<string, { lines: CartLine[]; orders: number; down: boolean | 'TIMEOUT' }> = {
    instamart: { lines: [...IM], orders: 0, down: false },
    dealsmart: { lines: [...DM], orders: 0, down: false },
  };
  const prices: Record<string, number> = { milk: 60, oatmilk: 75, paneer: 90, tofu: 120, soy: 70, oats: 199, rice: 350 };
  const Items = z.object({ items: z.array(z.object({ productId: z.string().optional(), spinId: z.string().optional(), quantity: z.number() })) });
  const toLines = (id: string, a: z.infer<typeof Items>) => a.items.map((i) => ({ storeId: id, productId: (i.productId ?? i.spinId)!, name: 'x', qty: i.quantity, unitPrice: prices[(i.productId ?? i.spinId)!] }));
  const reg = new ToolRegistry();
  for (const id of Object.keys(stores)) {
    reg.register({
      name: `${id}.update_cart`, kind: 'write', description: 'replace cart', args: Items,
      hints: (a) => ({ productIds: toLines(id, a).map((l) => l.productId), projectedCartTotal: storeCart(id, toLines(id, a)).total }),
      execute: async (a) => { stores[id].lines = toLines(id, a); return { ok: true }; },
      readBack: async (a) => storeCart(id, stores[id].lines).hash === storeCart(id, toLines(id, a)).hash,
    });
    reg.register({ name: `${id}.get_cart`, kind: 'read', description: 'cart', args: z.object({}), execute: async () => ({ lines: stores[id].lines }) });
    reg.register({
      name: `${id}.checkout`, kind: 'irreversible', description: 'pay', args: z.object({}),
      hints: () => { const c = storeCart(id, stores[id].lines); return { cartHash: c.hash, spendAmount: c.total }; },
      // A store that is down refuses the connection, so nothing was sent; a TIMEOUT may have been.
      execute: async () => { if (stores[id].down) throw stores[id].down === true ? new ToolError('UNAVAILABLE', `${id} is down`, { sent: false }) : new ToolError('TIMEOUT', `${id} is down`); return { orderId: `${id}_order_${++stores[id].orders}` }; },
    });
  }
  const runner = new ToolRunner({
    registry: reg, policy: new PolicyEngine(), trace, journal: new IntentJournal(db), bus,
    policyCtx: {
      runId: 'run1', runState: () => db.getRun('run1')?.state, killAll: () => false, leaseValid: () => true,
      costUsd: () => 0, costBudgetUsd: 1, capPerOrder: 4000, capPerWeek: 9000, weekSpend: () => 0, quarantined: () => false, live: false,
      // Reserve the token atomically before the effect: verify, then burn it.
      verifyApproval: (tok, h) => {
        const v = tokens.verify(tok, { cartHash: h.cartHash, total: h.spendAmount });
        return v.ok && v.id && !tokens.consume(v.id) ? { ok: false, reason: 'token already used' } : v;
      },
    },
  });
  const calls: string[] = [], seen: string[] = [];
  const signal = opts.signal ?? new AbortController().signal;
  const actions = createSessionActions({
    db, tokens, approvalMode: opts.mode ?? 'token', caps: opts.caps ?? { perStore: 4000, combo: 6000 },
    call: (name, args, ctx) => {
      calls.push(name);
      if (ctx.approvalToken) seen.push(ctx.approvalToken);
      return runner.call(name, args, { signal, approvalToken: ctx.approvalToken, why: 'test' });
    },
    step: (type, data) => trace.write(type, data),
    unknown: opts.unknown,
  });
  db.saveSession(session());
  const tokenRows = () => db.all<{ id: string; status: string }>('SELECT id,status FROM tokens');
  return { db, stores, runner, actions, calls, seen, trace, tokenRows, signal };
}

test('approve all mints one token per store bound to its cart and the combo hash matches', () => {
  const w = world();
  const s = w.actions.approveAll('ses1');
  assert.equal(s.status, 'approved');
  assert.equal(s.comboHash, comboHash(s.carts));
  assert.equal(w.tokenRows().length, 2);
  for (const c of s.carts) {
    assert.equal(result(s, c.storeId)?.approvedHash, c.hash);
    assert.ok(w.tokenRows().some((t) => t.id === result(s, c.storeId)?.tokenId && t.status === 'active'));
  }
  assert.equal(verifyTrace(w.trace.path).ok, true);
});

test('approve all is refused over the combo cap and over the per-store cap, minting nothing', () => {
  for (const [caps, rule] of [[{ perStore: 4000, combo: 700 }, 'spend_cap_combo'], [{ perStore: 500, combo: 6000 }, 'spend_cap_store']] as const) {
    const w = world({ caps });
    assert.throws(() => w.actions.approveAll('ses1'), (e: ToolError) => e.code === 'CAP_EXCEEDED' && e.details.rule === rule);
    assert.equal(w.tokenRows().length, 0);
  }
});

test('approve all is refused while a taste decision has no pick and no default', () => {
  const w = world();
  const s = session();
  s.decisions[0].chosenId = undefined;
  w.db.saveSession(s);
  assert.throws(() => w.actions.approveAll('ses1'), (e: ToolError) => e.details.rule === 'taste_decision_pending');
});

test('approve all is not blocked by a pending decision that has no options', () => {
  const w = world();
  const s = session();
  s.decisions.push({ id: 'd3', kind: 'taste', topic: 'gift', needId: 'n_gift', options: [], reason: 'nothing in budget', status: 'pending' });
  w.db.saveSession(s);
  const approved = w.actions.approveAll('ses1');
  assert.equal(approved.status, 'approved');
  assert.equal(approved.decisions[2].rule, 'no_option_found');
  assert.ok(!approved.carts.some((c) => c.lines.some((l) => l.needId === 'n_gift')));
});

test('a pick after a store was ordered is refused and never rewrites that store cart', async () => {
  const w = world();
  w.actions.approveAll('ses1');
  await w.actions.submit('ses1');
  w.calls.splice(0);
  await assert.rejects(w.actions.pick('ses1', 'd1', 'o2'), { code: 'POLICY_DENIED' });
  assert.deepEqual(w.calls, []);
  assert.deepEqual(w.stores.instamart.lines.map((l) => l.productId), ['milk', 'paneer']);
});

test('a taste pick that changes instamart invalidates only its token and dealsmart still submits', async () => {
  const w = world();
  const approved = w.actions.approveAll('ses1');
  const picked = await w.actions.pick('ses1', 'd1', 'o2');
  assert.deepEqual(w.calls.splice(0), ['instamart.update_cart']);
  assert.deepEqual(w.stores.instamart.lines.map((l) => l.productId), ['milk', 'tofu']);
  assert.deepEqual(staleStores(picked), ['instamart']);
  assert.equal(result(picked, 'instamart')?.status, 'needs_reapproval');
  const status = (id: string) => w.tokenRows().find((t) => t.id === result(approved, id)?.tokenId)?.status;
  assert.equal(status('instamart'), 'revoked');
  assert.equal(status('dealsmart'), 'active');
  const s = await w.actions.submit('ses1');
  assert.deepEqual(w.calls, ['dealsmart.get_cart', 'dealsmart.checkout']);
  assert.equal(result(s, 'dealsmart')?.status, 'submitted');
  assert.equal(result(s, 'instamart')?.status, 'needs_reapproval');
  assert.equal(s.status, 'partial');
  // Re-approving the picked cart submits it: the store holds exactly what was approved.
  w.actions.approveAll('ses1');
  assert.equal((await w.actions.submit('ses1')).status, 'submitted');
  assert.deepEqual([w.stores.instamart.orders, w.stores.dealsmart.orders], [1, 1]);
});

test('one store failing while the other succeeds ends partial with both outcomes recorded', async () => {
  const w = world();
  w.stores.instamart.down = true;
  w.actions.approveAll('ses1');
  await w.actions.submit('ses1');
  const saved = w.db.getSession('ses1') as Session;
  assert.equal(saved.status, 'partial');
  assert.match(result(saved, 'instamart')?.detail ?? '', /^UNAVAILABLE/);
  assert.equal(result(saved, 'instamart')?.status, 'failed');
  assert.equal(result(saved, 'dealsmart')?.orderId, 'dealsmart_order_1');
  assert.equal(verifyTrace(w.trace.path).ok, true);
  // Approve all again re-asks only the failed store; dealsmart is not ordered twice.
  w.stores.instamart.down = false;
  w.actions.approveAll('ses1');
  assert.equal((await w.actions.submit('ses1')).status, 'submitted');
  assert.deepEqual([w.stores.instamart.orders, w.stores.dealsmart.orders], [1, 1]);
});

test('a cart changed at the store since approval needs reapproval and is never checked out', async () => {
  const w = world();
  const approved = w.actions.approveAll('ses1');
  w.stores.dealsmart.lines = [line('dealsmart', 'oats', 219, 'n_oats'), DM[1]];
  const s = await w.actions.submit('ses1');
  assert.equal(result(s, 'dealsmart')?.status, 'needs_reapproval');
  assert.match(result(s, 'dealsmart')?.detail ?? '', /cart_changed_since_approval/);
  assert.ok(!w.calls.includes('dealsmart.checkout'));
  assert.equal(w.tokenRows().find((t) => t.id === result(approved, 'dealsmart')?.tokenId)?.status, 'revoked');
  assert.equal(result(s, 'instamart')?.status, 'submitted');
  // The session now shows the live cart and its new total, so one re-approval submits it.
  assert.match(result(s, 'dealsmart')?.detail ?? '', /₹569/);
  assert.equal(s.carts.find((c) => c.storeId === 'dealsmart')?.total, 569);
  w.actions.approveAll('ses1');
  assert.equal((await w.actions.submit('ses1')).status, 'submitted');
  assert.equal(w.stores.dealsmart.orders, 1);
});

test('submitting twice does not order twice and a replayed token is rejected by policy', async () => {
  const w = world();
  w.actions.approveAll('ses1');
  assert.equal((await w.actions.submit('ses1')).status, 'submitted');
  assert.equal((await w.actions.submit('ses1')).status, 'submitted');
  assert.equal(w.calls.filter((c) => c.endsWith('.checkout')).length, 2);
  const replay = await w.runner.call('instamart.checkout', {}, { signal: w.signal, approvalToken: w.seen[0] });
  assert.equal(!replay.ok && replay.error.code, 'NEEDS_APPROVAL');
  assert.deepEqual([w.stores.instamart.orders, w.stores.dealsmart.orders], [1, 1]);
});

test('a double-clicked submit places each order once and records every store as submitted', async () => {
  const w = world();
  w.actions.approveAll('ses1');
  const [a, b] = await Promise.all([w.actions.submit('ses1'), w.actions.submit('ses1')]);
  const final = a.status === 'submitted' ? a : b;
  assert.deepEqual(final.results.map((r) => r.status), ['submitted', 'submitted']);
  assert.equal((await w.actions.submit('ses1')).status, 'submitted');
  assert.deepEqual([w.stores.instamart.orders, w.stores.dealsmart.orders], [1, 1]);
});

test('a malformed cart from a store fails that store only', async () => {
  const w = world();
  w.actions.approveAll('ses1');
  w.stores.instamart.lines = [{ productId: 'milk' } as CartLine];
  const s = await w.actions.submit('ses1');
  assert.equal(result(s, 'instamart')?.status, 'failed');
  assert.equal(result(s, 'dealsmart')?.status, 'submitted');
});

test('handoff mode mints nothing, makes no checkout calls and hands every store off', async () => {
  const w = world({ mode: 'handoff' });
  const s = w.actions.approveAll('ses1');
  assert.equal(s.status, 'submitted');
  assert.deepEqual(s.results.map((r) => r.status), ['handed_off', 'handed_off']);
  await w.actions.submit('ses1');
  assert.deepEqual(w.calls, []);
  assert.equal(w.tokenRows().length, 0);
});

test('a checkout that times out counts toward the cap and is never paid for again from Alfred', async () => {
  const unknown: Array<[string, number]> = [];
  const w = world({ unknown: (key, amount) => unknown.push([key, amount]) });
  w.stores.instamart.down = 'TIMEOUT';
  w.actions.approveAll('ses1');
  await w.actions.submit('ses1');
  let saved = w.db.getSession('ses1') as Session;
  assert.match(result(saved, 'instamart')?.detail ?? '', /^unknown_outcome: TIMEOUT/);
  assert.deepEqual(unknown.map(([k]) => k.startsWith('unknown:')), [true]);
  assert.equal(unknown[0][1], saved.carts.find((c) => c.storeId === 'instamart')!.total);
  // Approve all and submit again neither re-mint nor re-order the maybe-ordered store.
  w.stores.instamart.down = false;
  w.actions.approveAll('ses1');
  await w.actions.submit('ses1');
  saved = w.db.getSession('ses1') as Session;
  assert.equal(w.stores.instamart.orders, 0);
  assert.match(result(saved, 'instamart')?.detail ?? '', /^unknown_outcome/);
  assert.equal(unknown.length, 1);
});

test('a refused or never-sent checkout does not count toward the cap', async () => {
  for (const down of [true, false] as const) {
    const unknown: string[] = [];
    const w = world({ unknown: (key) => unknown.push(key) });
    w.actions.approveAll('ses1');
    if (down) w.db.run("UPDATE tokens SET status='revoked'"); // refused by policy before the send
    await w.actions.submit('ses1');
    assert.deepEqual(unknown, [], down ? 'token refusal' : 'success');
  }
  const unknown: string[] = [];
  const ctl = new AbortController();
  ctl.abort();
  const w = world({ unknown: (key) => unknown.push(key), signal: ctl.signal });
  w.actions.approveAll('ses1');
  await w.actions.submit('ses1');
  assert.deepEqual(unknown, [], 'aborted before the send');
  assert.equal(w.stores.instamart.orders + w.stores.dealsmart.orders, 0);
});
