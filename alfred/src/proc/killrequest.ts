// The kill steps that need only the database, shared by the supervisor and `alfred kill`.
import { randomBytes } from 'node:crypto';
import type { Db } from '../core/db.ts';
import { ApprovalTokens } from '../core/tokens.ts';
import { monotonicMs } from './clock.ts';

/**
 * The kill steps that need only the database: mark runs `killed` (sticky), latch `kill_all` for
 * 'all', and revoke approval tokens. `startedMs` and `effectiveMs` are read just before and just
 * after that commit; the gateway refuses writes from `effectiveMs` on.
 */
export function requestKill(db: Db, target: string, trigger: string, runIds: string[] = [target]): { startedMs: number; effectiveMs: number; tokensRevoked: number } {
  const startedMs = monotonicMs();
  if (target === 'all') db.setControl('kill_all', 'on');
  for (const id of runIds) {
    const state = db.getRun(id)?.state;
    if (state === 'running' || state === 'paused') db.setRunState(id, 'killed', `killed: ${trigger}`);
  }
  // Read after the commits above, so any write accepted later than this saw the kill.
  const effectiveMs = monotonicMs();
  // Revoking needs no signing key, so any key will do.
  return { startedMs, effectiveMs, tokensRevoked: new ApprovalTokens(db, randomBytes(32)).revokeAll(target === 'all' ? undefined : target) };
}
