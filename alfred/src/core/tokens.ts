import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Db } from './db.ts';
import { newId, round2 } from './util.ts';

export interface TokenCheck {
  ok: boolean;
  reason: string;
  id?: string;
}

/**
 * Single-use approval tokens. "Approve all" mints one, bound by HMAC to the
 * exact cart hash and total. The gateway accepts place_order only with a
 * token whose binding matches the cart it reads back from the store at that
 * moment; any price or item change invalidates it. Kill revokes all tokens.
 */
export class ApprovalTokens {
  private db: Db;
  private secret: Buffer;
  constructor(db: Db, secret: Buffer) {
    if (secret.length < 32) throw new Error('approval secret must be at least 32 bytes');
    this.db = db;
    this.secret = secret;
  }

  private sign(id: string, runId: string, cartHash: string, total: number, exp: number): string {
    return createHmac('sha256', this.secret).update(`${id}|${runId}|${cartHash}|${round2(total).toFixed(2)}|${exp}`).digest('hex');
  }

  mint(runId: string, cartHash: string, total: number, ttlMs = 15 * 60_000): string {
    const id = newId('tok');
    const exp = Date.now() + ttlMs;
    this.db.run(
      'INSERT INTO tokens(id,run_id,cart_hash,total,status,created_at,expires_at) VALUES(?,?,?,?,?,?,?)',
      id, runId, cartHash, round2(total), 'active', new Date().toISOString(), new Date(exp).toISOString(),
    );
    return `${id}.${exp}.${this.sign(id, runId, cartHash, total, exp)}`;
  }

  verify(token: string | undefined, actual: { cartHash?: string; total?: number }): TokenCheck {
    if (!token) return { ok: false, reason: 'no approval token: the user has not approved this cart' };
    const [id, expStr, sig] = token.split('.');
    if (!id || !expStr || !sig) return { ok: false, reason: 'malformed token' };
    const row = this.db.get<{ run_id: string; cart_hash: string; total: number; status: string }>('SELECT run_id,cart_hash,total,status FROM tokens WHERE id=?', id);
    if (!row) return { ok: false, reason: 'unknown token', id };
    const exp = Number(expStr);
    const expected = Buffer.from(this.sign(id, row.run_id, row.cart_hash, row.total, exp));
    const given = Buffer.from(sig);
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) return { ok: false, reason: 'bad token signature', id };
    if (row.status !== 'active') return { ok: false, reason: `token is ${row.status}`, id };
    // A token minted for a run that was killed is dead, even one minted after the kill revoked the rest.
    if (this.db.getRun(row.run_id)?.state === 'killed') return { ok: false, reason: 'token belongs to a killed run', id };
    if (Date.now() > exp) return { ok: false, reason: 'token expired', id };
    if (actual.cartHash !== row.cart_hash) return { ok: false, reason: 'cart changed since approval (hash mismatch): ask the user again', id };
    if (actual.total === undefined || round2(actual.total) !== round2(row.total)) return { ok: false, reason: `total changed since approval (₹${row.total} approved, ₹${actual.total} now): ask the user again`, id };
    return { ok: true, reason: 'token valid for this exact cart', id };
  }

  /** Atomically burns the token. Returns false if it was already used or revoked. */
  consume(id: string): boolean {
    const r = this.db.run("UPDATE tokens SET status='used', used_at=? WHERE id=? AND status='active'", new Date().toISOString(), id);
    return Number(r.changes) === 1;
  }

  /** Revokes one active token, e.g. when only its store's cart changed. Returns false if it was not active. */
  revoke(id: string): boolean {
    const r = this.db.run("UPDATE tokens SET status='revoked' WHERE id=? AND status='active'", id);
    return Number(r.changes) === 1;
  }

  revokeAll(runId?: string): number {
    const r = runId
      ? this.db.run("UPDATE tokens SET status='revoked' WHERE status='active' AND run_id=?", runId)
      : this.db.run("UPDATE tokens SET status='revoked' WHERE status='active'");
    return Number(r.changes);
  }
}
