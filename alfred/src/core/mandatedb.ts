// Mandate rows in the agent database: the signed mandate, the tokens minted under it, what it spent, and
// the mid-week requests that wait for the user. Kept beside db.ts, which is at its size limit; tables are
// created on first use. Times are the week's clock (simulated in the demo), in ms.
import { CLOCK_MARK, followClock } from './clock.ts';
import type { Db } from './db.ts';
import { ToolError } from './errors.ts';
import { rememberedPicks } from './tastedb.ts';
import { newId, round2 } from './util.ts';
import { checkCart, MandateRules, type MandateCart } from '../domain/mandate.ts';
import { parseMemory } from '../domain/memory.ts';

export interface Mandate { id: string; rules: MandateRules; signedBy: string; signedAt: number; endsAt: number; status: 'active' | 'revoked' | 'replaced'; revokedBy?: string; revokedAt?: number; epoch: number }
interface Row { id: string; rules: string; signed_by: string; signed_at: number; ends_at: number; status: Mandate['status']; revoked_by: string | null; revoked_at: number | null; epoch: number }

const DAY_MS = 86_400_000;
const ready = new WeakSet<Db>();
function table(db: Db): Db {
  if (!ready.has(db)) {
    db.raw.exec(`CREATE TABLE IF NOT EXISTS mandates (id TEXT PRIMARY KEY, rules TEXT NOT NULL, signed_by TEXT NOT NULL, signed_at INTEGER NOT NULL, ends_at INTEGER NOT NULL, status TEXT NOT NULL, revoked_by TEXT, revoked_at INTEGER, epoch INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS mandate_tokens (token_id TEXT PRIMARY KEY, mandate_id TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS mandate_spend (key TEXT PRIMARY KEY, mandate_id TEXT NOT NULL, amount REAL NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS midweek_asks (session_id TEXT PRIMARY KEY, raised_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);`);
    ready.add(db);
  }
  return db;
}

const parse = (r: Row | undefined): Mandate | undefined => r && {
  id: r.id, rules: MandateRules.parse(JSON.parse(r.rules)), signedBy: r.signed_by, signedAt: r.signed_at, endsAt: r.ends_at, status: r.status, epoch: r.epoch,
  ...(r.revoked_by !== null && { revokedBy: r.revoked_by }), ...(r.revoked_at !== null && { revokedAt: r.revoked_at }),
};

/** How many times the kill switch has been turned on: a mandate signed before the last kill is never active. */
const killEpoch = (db: Db): number => Number(db.getControl('kill_epoch') ?? 0);

const bumpEpoch = (db: Db): void => void db.run("INSERT INTO control(key,value,updated_at) VALUES('kill_epoch','1',?) ON CONFLICT(key) DO UPDATE SET value=CAST(value AS INTEGER)+1, updated_at=excluded.updated_at", new Date().toISOString());
const revokeAll = (db: Db): void => void table(db).run("UPDATE mandates SET status='revoked', revoked_by='kill_switch' WHERE status='active'");
export function revokeOnKill(db: Db): void { bumpEpoch(db); revokeAll(db); }

/**
 * `Db.setControl`'s kill write: the latch, the epoch and every mandate's revoke in one transaction (`revoked_at` waits
 * for the trace). The latch never depends on mandate code: if that throws, it lands with the epoch alone, or by itself.
 */
export function killLatch(db: Db, write: () => void, revoke = revokeOnKill): void {
  try { db.tx(() => { write(); revoke(db); }); } catch {
    try { db.tx(() => { write(); bumpEpoch(db); }); } catch {
      write(); // the latch first; then best effort, each on its own, so a mandate is not left revivable
      try { bumpEpoch(db); } catch { /* the watcher revokes on the next epoch */ }
      try { revokeAll(db); } catch { /* the epoch, if bumped, still retires it */ }
    }
  }
}

/** Mandates the kill switch revoked that no trace records yet; each is stamped `at` as it is returned. */
export function untracedRevokes(db: Db, at: number): Mandate[] {
  // One a failed kill write left active is retired by the epoch already; revoke it for the record.
  table(db).run("UPDATE mandates SET status='revoked', revoked_by='kill_switch' WHERE status='active' AND epoch<?", killEpoch(db));
  const rows = table(db).all<Row>("SELECT * FROM mandates WHERE status='revoked' AND revoked_at IS NULL");
  for (const r of rows) db.run('UPDATE mandates SET revoked_at=? WHERE id=?', at, r.id);
  return rows.map((r) => parse({ ...r, revoked_at: at })!);
}

/** The week's time, as every process sees it. */
export const weekNow = (db: Db): number => followClock(() => db.getControl(CLOCK_MARK)).now();

/** Signs a new mandate from `at` for its days; one signed before it is replaced. */
export function signMandate(db: Db, rules: MandateRules, signedBy: string, at: number): Mandate {
  const id = newId('mdt');
  table(db).run("UPDATE mandates SET status='replaced' WHERE status='active'");
  db.run('INSERT INTO mandates(id,rules,signed_by,signed_at,ends_at,status,epoch) VALUES(?,?,?,?,?,?,?)', id, JSON.stringify(MandateRules.parse(rules)), signedBy, at, at + rules.days * DAY_MS, 'active', killEpoch(db));
  return latestMandate(db)!;
}

/** The newest mandate whatever its state, for the mandate card. */
export const latestMandate = (db: Db): Mandate | undefined => parse(table(db).get<Row>('SELECT * FROM mandates ORDER BY signed_at DESC, rowid DESC LIMIT 1'));

/** The mandate Alfred may buy under at `at`: signed, not revoked, inside its window, and Alfred is on. */
export function activeMandate(db: Db, at: number): Mandate | undefined {
  if (db.getControl('kill_all') === 'on') return undefined;
  const m = parse(table(db).get<Row>("SELECT * FROM mandates WHERE status='active' ORDER BY signed_at DESC LIMIT 1"));
  return m && m.epoch === killEpoch(db) && m.signedAt <= at && at < m.endsAt ? m : undefined;
}

/** Revokes the active mandate, if any. Switching Alfred back on never restores it: the user signs again. */
export function revokeMandate(db: Db, by: string, at: number): Mandate | undefined {
  const m = parse(table(db).get<Row>("SELECT * FROM mandates WHERE status='active' LIMIT 1"));
  if (!m) return undefined;
  db.run("UPDATE mandates SET status='revoked', revoked_by=?, revoked_at=? WHERE id=? AND status='active'", by, at, m.id);
  return latestMandate(db);
}

export const linkToken = (db: Db, tokenId: string, mandateId: string): void => void table(db).run('INSERT OR REPLACE INTO mandate_tokens(token_id,mandate_id) VALUES(?,?)', tokenId, mandateId);
export const recordSpend = (db: Db, mandateId: string, key: string, amount: number, at: number): void => void table(db).run('INSERT OR IGNORE INTO mandate_spend(key,mandate_id,amount,at) VALUES(?,?,?,?)', key, mandateId, round2(amount), at);
export const usedBy = (db: Db, mandateId: string): number => round2(table(db).get<{ t: number }>('SELECT COALESCE(SUM(amount),0) AS t FROM mandate_spend WHERE mandate_id=?', mandateId)!.t);

/** Burns a token. A mandate's token must pass `assertMandate`; its total is charged in the burn's transaction. */
export function consumeToken(db: Db, tokenId: string, cart: MandateCart, consume: () => boolean): boolean {
  return db.tx(() => {
    const mandateId = assertMandate(db, tokenId, cart);
    if (!consume()) return false;
    if (mandateId) recordSpend(db, mandateId, `tok:${tokenId}`, cart.total, weekNow(db));
    return true;
  });
}

/**
 * The gateway's cart mandate check, in the tick it checks out: a token minted under a mandate is good only
 * while that mandate is active and the store's cart still fits it. A user's own token passes untouched.
 */
export function assertMandate(db: Db, tokenId: string, cart: MandateCart): string | undefined {
  const link = table(db).get<{ mandate_id: string }>('SELECT mandate_id FROM mandate_tokens WHERE token_id=?', tokenId);
  if (!link) return undefined;
  const m = activeMandate(db, weekNow(db));
  if (m?.id !== link.mandate_id) throw new ToolError('POLICY_DENIED', `mandate:${link.mandate_id} is no longer active: ask the user`, { rule: 'mandate_inactive' });
  const breaks = checkCart(m.rules, cart, parseMemory(rememberedPicks(db)), usedBy(db, m.id));
  if (breaks.length) throw new ToolError('POLICY_DENIED', `cart is outside mandate:${m.id}: ${breaks.map((b) => b.reason).join('; ')}`, { rule: 'mandate_refused', breaks });
  return m.id;
}

/** A mid-week request that waits for the user until `expiresAt`. */
export const raiseAsk = (db: Db, sessionId: string, at: number, expiresAt: number): void => void table(db).run('INSERT OR IGNORE INTO midweek_asks(session_id,raised_at,expires_at) VALUES(?,?,?)', sessionId, at, expiresAt);
export const dueAsks = (db: Db, at: number): Array<{ sessionId: string; raisedAt: number; expiresAt: number }> =>
  table(db).all('SELECT session_id AS sessionId, raised_at AS raisedAt, expires_at AS expiresAt FROM midweek_asks WHERE expires_at<=? ORDER BY expires_at', at);
export const settleAsk = (db: Db, sessionId: string): void => void table(db).run('DELETE FROM midweek_asks WHERE session_id=?', sessionId);
/** Revokes the tokens an expired request still holds, so none of them can check out. */
export const revokeTokens = (db: Db, ids: string[]): void => ids.forEach((id) => db.run("UPDATE tokens SET status='revoked' WHERE id=? AND status='active'", id));
