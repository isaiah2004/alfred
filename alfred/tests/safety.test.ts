import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { Db } from '../src/core/db.ts';
import { Bus } from '../src/core/bus.ts';
import { TraceWriter, verifyTrace } from '../src/core/trace.ts';
import { PolicyEngine, type PolicyContext } from '../src/core/policy.ts';
import { ToolRegistry, type ToolSpec } from '../src/core/tools.ts';
import { IntentJournal } from '../src/core/journal.ts';
import { ToolRunner } from '../src/core/runner.ts';
import { ApprovalTokens } from '../src/core/tokens.ts';
import { ToolError } from '../src/core/errors.ts';
import { CircuitBreaker, retry } from '../src/core/reliability.ts';

function tmp() {
  return mkdtempSync(join(tmpdir(), 'alfred-test-'));
}

function setup(over: Partial<PolicyContext> = {}) {
  const db = new Db(':memory:');
  const bus = new Bus(db);
  db.createRun({ id: 'run1', kind: 'session', trigger: 'test' });
  const trace = new TraceWriter(tmp(), 'run1', bus);
  const tokens = new ApprovalTokens(db, randomBytes(32));
  const cart = new Map<string, number>();
  const prices: Record<string, number> = { p1: 100, p2: 2500 };
  const total = () => [...cart].reduce((s, [p, q]) => s + prices[p] * q, 0);
  let lease = true;
  const ctx: PolicyContext = {
    runId: 'run1',
    runState: () => db.getRun('run1')?.state,
    killAll: () => db.getControl('kill_all') === 'on',
    leaseValid: () => lease,
    costUsd: () => db.getRun('run1')?.cost_usd ?? 0,
    costBudgetUsd: 0.5,
    capPerOrder: 4000,
    capPerWeek: 9000,
    weekSpend: () => 0,
    quarantined: (pid) => pid === 'evil',
    verifyApproval: (tok, h) => tokens.verify(tok, { cartHash: h.cartHash, total: h.spendAmount }),
    live: false,
    ...over,
  };
  let execCount = 0;
  const reg = new ToolRegistry();
  const setItem: ToolSpec<{ productId: string; qty: number }> = {
    name: 'cart_set_item', kind: 'write', description: 'set qty', idempotent: true,
    args: z.object({ productId: z.string(), qty: z.number().int().min(0) }),
    hints: (a) => {
      const next = new Map(cart); next.set(a.productId, a.qty);
      return { productIds: [a.productId], projectedCartTotal: [...next].reduce((s, [p, q]) => s + (prices[p] ?? 0) * q, 0) };
    },
    execute: async (a) => { execCount++; cart.set(a.productId, a.qty); return { ok: true }; },
    readBack: async (a) => cart.get(a.productId) === a.qty,
  };
  const place: ToolSpec<{ cartHash: string }> = {
    name: 'place_order', kind: 'irreversible', description: 'pay',
    args: z.object({ cartHash: z.string() }),
    hints: (a) => ({ cartHash: a.cartHash, spendAmount: total() }),
    execute: async () => ({ orderId: 'o1' }),
  };
  const read: ToolSpec<{}> = { name: 'cart_get', kind: 'read', description: 'get', args: z.object({}), execute: async () => Object.fromEntries(cart) };
  reg.register(setItem).register(place).register(read);
  const runner = new ToolRunner({ registry: reg, policy: new PolicyEngine(), policyCtx: ctx, trace, journal: new IntentJournal(db), bus });
  return { db, trace, tokens, runner, cart, total, setLease: (v: boolean) => { lease = v; }, execs: () => execCount };
}

const signal = new AbortController().signal;

test('trace hash chain verifies and detects tampering', () => {
  const dir = tmp();
  const t = new TraceWriter(dir, 'r');
  for (let i = 0; i < 5; i++) t.write('step', { i });
  assert.equal(verifyTrace(t.path).ok, true);
  const lines = readFileSync(t.path, 'utf8').trim().split('\n');
  const rec = JSON.parse(lines[2]); rec.data.i = 99; lines[2] = JSON.stringify(rec);
  writeFileSync(t.path, lines.join('\n') + '\n');
  const v = verifyTrace(t.path);
  assert.equal(v.ok, false);
  assert.equal(v.brokenAt, 2);
});

test('trace chain continues across writers (supervisor appends after worker dies)', () => {
  const dir = tmp();
  new TraceWriter(dir, 'r').write('a');
  new TraceWriter(dir, 'r').write('b');
  assert.deepEqual(verifyTrace(join(dir, 'r.jsonl')), { ok: true, records: 2 });
});

test('unregistered tools and shell-like tools are refused', async () => {
  const s = setup();
  const r = await s.runner.call('run_shell', { cmd: 'rm -rf /' }, { signal });
  assert.equal(r.ok, false);
  assert.throws(() => new ToolRegistry().register({ name: 'shell_exec', kind: 'read', description: '', args: z.object({}), execute: async () => 1 }));
});

test('registering the same tool name twice throws', () => {
  const t = { name: 'get_cart', kind: 'read' as const, description: '', args: z.object({}), execute: async () => 1 };
  const reg = new ToolRegistry().register(t);
  assert.throws(() => reg.register(t), /already registered/);
});

test('write within caps passes, is journaled and read back', async () => {
  const s = setup();
  const r = await s.runner.call('cart_set_item', { productId: 'p1', qty: 2 }, { signal });
  assert.equal(r.ok, true);
  assert.equal(s.cart.get('p1'), 2);
});

test('write over the per-order cap is denied by policy', async () => {
  const s = setup();
  const r = await s.runner.call('cart_set_item', { productId: 'p2', qty: 2 }, { signal }); // 5000 > 4000
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.error.code, 'POLICY_DENIED');
  assert.equal(s.cart.has('p2'), false);
});

test('writes without a lease are denied (dead man switch)', async () => {
  const s = setup();
  s.setLease(false);
  const r = await s.runner.call('cart_set_item', { productId: 'p1', qty: 1 }, { signal });
  assert.equal(!r.ok && r.decision?.rule, 'lease');
});

test('quarantined product ids are refused', async () => {
  const s = setup();
  const r = await s.runner.call('cart_set_item', { productId: 'evil', qty: 1 }, { signal });
  assert.equal(!r.ok && r.decision?.rule, 'injection_quarantine');
});

test('killed run denies every call', async () => {
  const s = setup();
  s.db.setRunState('run1', 'killed', 'test');
  const r = await s.runner.call('cart_get', {}, { signal });
  assert.equal(!r.ok && r.decision?.rule, 'kill_switch');
});

test('irreversible needs a token bound to the exact cart; token is single-use', async () => {
  const s = setup();
  await s.runner.call('cart_set_item', { productId: 'p1', qty: 3 }, { signal });
  const noTok = await s.runner.call('place_order', { cartHash: 'h1' }, { signal });
  assert.equal(!noTok.ok && noTok.error.code, 'NEEDS_APPROVAL');
  const tok = s.tokens.mint('run1', 'h1', 300);
  const wrongCart = await s.runner.call('place_order', { cartHash: 'h2' }, { signal, approvalToken: tok });
  assert.equal(!wrongCart.ok && wrongCart.error.code, 'NEEDS_APPROVAL');
  const ok = await s.runner.call('place_order', { cartHash: 'h1' }, { signal, approvalToken: tok });
  assert.equal(ok.ok, true);
  const id = tok.split('.')[0];
  assert.equal(s.tokens.consume(id), true);
  assert.equal(s.tokens.consume(id), false);
  assert.equal(s.tokens.verify(tok, { cartHash: 'h1', total: 300 }).ok, false);
});

test('price change invalidates an approval token', () => {
  const s = setup();
  const tok = s.tokens.mint('run1', 'h1', 300);
  assert.equal(s.tokens.verify(tok, { cartHash: 'h1', total: 320 }).ok, false);
  assert.equal(s.tokens.verify(tok, { cartHash: 'h1', total: 300 }).ok, true);
  s.tokens.revokeAll();
  assert.equal(s.tokens.verify(tok, { cartHash: 'h1', total: 300 }).ok, false);
});

test('identical write repeated trips the loop tripwire', async () => {
  const s = setup();
  let last;
  for (let i = 0; i < 5; i++) last = await s.runner.call('cart_set_item', { productId: 'p1', qty: 1 }, { signal });
  assert.equal(last && !last.ok && last.decision?.tripwire, 'tool_loop');
});

test('retry with backoff recovers from transient failures; non-retryable fails fast', async () => {
  let n = 0;
  const r = await retry(async () => { if (n++ < 2) throw new ToolError('UNAVAILABLE', 'flaky'); return 'ok'; }, { retries: 3, baseMs: 1, maxMs: 2 });
  assert.equal(r, 'ok');
  let m = 0;
  await assert.rejects(retry(async () => { m++; throw new ToolError('OUT_OF_STOCK', 'gone'); }, { retries: 3, baseMs: 1, maxMs: 2 }));
  assert.equal(m, 1);
});

test('circuit breaker opens after repeated failures and half-opens after cooldown', async () => {
  let now = 0;
  const b = new CircuitBreaker('store', 2, 1000, () => now);
  const fail = () => b.exec(async () => { throw new ToolError('UNAVAILABLE', 'down'); });
  await assert.rejects(fail());
  await assert.rejects(fail());
  assert.equal(b.state, 'open');
  await assert.rejects(b.exec(async () => 1), /open/);
  now = 2000;
  assert.equal(await b.exec(async () => 1), 1);
  assert.equal(b.state, 'closed');
});

test('abort during a write marks the intent unknown', async () => {
  const s = setup();
  const ctl = new AbortController();
  const db = s.db;
  const reg = new ToolRegistry().register({
    name: 'slow_write', kind: 'write', description: '', args: z.object({}),
    execute: (_a, ctx) => new Promise((_, rej) => ctx.signal.addEventListener('abort', () => rej(new ToolError('ABORTED', 'stop')))),
  });
  const runner = new ToolRunner({ registry: reg, policy: new PolicyEngine(), policyCtx: { ...(s.runner as any).d.policyCtx }, trace: s.trace, journal: new IntentJournal(db), bus: new Bus(db) });
  const p = runner.call('slow_write', {}, { signal: ctl.signal });
  setTimeout(() => ctl.abort(), 20);
  const r = await p;
  assert.equal(!r.ok && r.error.code, 'ABORTED');
  const intents = new IntentJournal(db).forRun('run1');
  assert.equal(intents.at(-1)?.status, 'unknown');
});

test('a later failure never turns an unknown intent back into failed', () => {
  const db = new Db(':memory:');
  db.createRun({ id: 'r1', kind: 'session', trigger: 'test' });
  const journal = new IntentJournal(db);
  const { intent } = journal.begin('r1', 'instamart.update_cart', {}, 'idem-1');
  journal.markInFlightUnknown('r1');
  journal.fail(intent.id, { code: 'POLICY_DENIED' });
  assert.equal(journal.get(intent.id)?.status, 'unknown');
  const other = journal.begin('r1', 'instamart.update_cart', { x: 1 }, 'idem-2').intent;
  journal.fail(other.id, { code: 'POLICY_DENIED' });
  assert.equal(journal.get(other.id)?.status, 'failed');
});

test('a token minted for a run after it was killed is refused', () => {
  const db = new Db(':memory:');
  db.createRun({ id: 'r1', kind: 'checkin', trigger: 'test' });
  const tokens = new ApprovalTokens(db, randomBytes(32));
  db.setRunState('r1', 'killed', 'killed: test');
  const late = tokens.mint('r1', 'h1', 100);
  assert.deepEqual(tokens.verify(late, { cartHash: 'h1', total: 100 }).reason, 'token belongs to a killed run');
  db.createRun({ id: 'r2', kind: 'checkin', trigger: 'test' });
  db.setRunState('r2', 'completed', 'done');
  assert.equal(tokens.verify(tokens.mint('r2', 'h2', 50), { cartHash: 'h2', total: 50 }).ok, true);
});
