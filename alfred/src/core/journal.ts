import type { Db } from './db.ts';
import { canonicalJson, newId, sha256 } from './util.ts';

export type IntentStatus = 'pending' | 'acted' | 'committed' | 'failed' | 'unknown' | 'reconciled';

export interface Intent {
  id: string;
  run_id: string;
  idem_key: string;
  tool: string;
  args: string;
  status: IntentStatus;
  result: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * Write-ahead intent journal for every write.
 *   1. record the intent (pending)
 *   2. act (acted)
 *   3. read the real state back
 *   4. commit (committed)
 * A crash or kill between 1 and 4 leaves the intent pending/acted; the
 * supervisor marks those `unknown` and `alfred resume` reconciles them
 * against the store's real cart. Idempotency keys stop a retried or resumed
 * call from applying twice.
 */
export class IntentJournal {
  private db: Db;
  private occurrences = new Map<string, number>();
  constructor(db: Db) {
    this.db = db;
  }

  keyFor(runId: string, tool: string, args: unknown): string {
    const base = `${runId}|${tool}|${canonicalJson(args)}`;
    const n = this.occurrences.get(base) ?? 0;
    this.occurrences.set(base, n + 1);
    return sha256(`${base}|${n}`).slice(0, 32);
  }

  begin(runId: string, tool: string, args: unknown, idemKey: string): { intent: Intent; replay: boolean } {
    const existing = this.db.get<Intent>('SELECT * FROM intents WHERE idem_key=?', idemKey);
    if (existing) return { intent: existing, replay: existing.status === 'committed' };
    const now = new Date().toISOString();
    const id = newId('int');
    this.db.run(
      'INSERT INTO intents(id,run_id,idem_key,tool,args,status,result,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)',
      id, runId, idemKey, tool, canonicalJson(args), 'pending', null, now, now,
    );
    return { intent: this.get(id)!, replay: false };
  }

  private set(id: string, status: IntentStatus, result?: unknown): void {
    this.db.run(
      'UPDATE intents SET status=?, result=COALESCE(?,result), updated_at=? WHERE id=?',
      status, result === undefined ? null : JSON.stringify(result), new Date().toISOString(), id,
    );
  }
  acted(id: string, result: unknown): void { this.set(id, 'acted', result); }
  commit(id: string): void { this.set(id, 'committed'); }
  /** An `unknown` intent may have reached the store: only reconcile settles it, never a later failure. */
  fail(id: string, err: unknown): void {
    this.db.run("UPDATE intents SET status='failed', result=?, updated_at=? WHERE id=? AND status<>'unknown'",
      JSON.stringify(err ?? null), new Date().toISOString(), id);
  }
  reconciled(id: string, note: unknown): void { this.set(id, 'reconciled', note); }

  get(id: string): Intent | undefined {
    return this.db.get<Intent>('SELECT * FROM intents WHERE id=?', id);
  }
  forRun(runId: string): Intent[] {
    return this.db.all<Intent>('SELECT * FROM intents WHERE run_id=? ORDER BY created_at, rowid', runId);
  }
  inFlight(runId?: string): Intent[] {
    return runId
      ? this.db.all<Intent>("SELECT * FROM intents WHERE run_id=? AND status IN ('pending','acted','unknown') ORDER BY rowid", runId)
      : this.db.all<Intent>("SELECT * FROM intents WHERE status IN ('pending','acted','unknown') ORDER BY rowid");
  }
  /** Called by the supervisor on kill: anything not committed is now of unknown effect. */
  markInFlightUnknown(runId: string): number {
    const r = this.db.run("UPDATE intents SET status='unknown', updated_at=? WHERE run_id=? AND status IN ('pending','acted')", new Date().toISOString(), runId);
    return Number(r.changes);
  }
}
