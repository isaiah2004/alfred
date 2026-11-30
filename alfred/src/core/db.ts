import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type RunState =
  | 'running'
  | 'paused'
  | 'completed'
  | 'awaiting_approval'
  | 'needs_input'
  | 'blocked_by_policy'
  | 'failed_safe'
  | 'killed';

export const TERMINAL_STATES: RunState[] = [
  'completed', 'awaiting_approval', 'needs_input', 'blocked_by_policy', 'failed_safe', 'killed',
];

const SCHEMA = `
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  trigger TEXT NOT NULL,
  state TEXT NOT NULL,
  reason TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  cost_usd REAL NOT NULL DEFAULT 0,
  provider TEXT,
  model TEXT,
  parent_run TEXT,
  week TEXT
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT,
  ts TEXT NOT NULL,
  type TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS events_run ON events(run_id);
CREATE TABLE IF NOT EXISTS intents (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  idem_key TEXT NOT NULL UNIQUE,
  tool TEXT NOT NULL,
  args TEXT NOT NULL,
  status TEXT NOT NULL,
  result TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS intents_run ON intents(run_id);
CREATE TABLE IF NOT EXISTS tokens (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  cart_hash TEXT NOT NULL,
  total REAL NOT NULL,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT
);
CREATE TABLE IF NOT EXISTS spend (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  amount REAL NOT NULL,
  ts TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS week_sessions (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  week_start TEXT NOT NULL,
  status TEXT NOT NULL,
  json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS taste_picks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  decision_key TEXT NOT NULL,
  choice TEXT NOT NULL,
  run_id TEXT NOT NULL,
  ts TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS taste_rules (
  decision_key TEXT PRIMARY KEY,
  choice TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS remembered_picks (item TEXT PRIMARY KEY, store_id TEXT NOT NULL, product_id TEXT NOT NULL, unit_price REAL NOT NULL, picked_on TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS control (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS signals (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  source TEXT NOT NULL,
  key TEXT NOT NULL UNIQUE,
  data TEXT NOT NULL,
  urgent INTEGER NOT NULL,
  handled_at TEXT,
  handled_by TEXT
);
`;

export type SqlParam = string | number | bigint | null | Uint8Array;

export interface RunRow {
  id: string;
  kind: string;
  trigger: string;
  state: RunState;
  reason: string | null;
  started_at: string;
  ended_at: string | null;
  cost_usd: number;
  provider: string | null;
  model: string | null;
  parent_run: string | null;
  week: string | null;
}

/** One stored signal; callers parse it with the Signal schema in domain/signals.ts. */
export interface SignalRow {
  id: string;
  at: string;
  kind: string;
  source: string;
  key: string;
  data: unknown;
  urgent: boolean;
}

export class Db {
  readonly raw: DatabaseSync;
  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.raw = new DatabaseSync(path, { timeout: 5000 });
    this.raw.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
    this.raw.exec(SCHEMA);
  }

  run(sql: string, ...params: SqlParam[]) {
    return this.raw.prepare(sql).run(...params);
  }
  get<T = Record<string, unknown>>(sql: string, ...params: SqlParam[]): T | undefined {
    return this.raw.prepare(sql).get(...params) as T | undefined;
  }
  all<T = Record<string, unknown>>(sql: string, ...params: SqlParam[]): T[] {
    return this.raw.prepare(sql).all(...params) as T[];
  }
  tx<T>(fn: () => T): T {
    this.raw.exec('BEGIN IMMEDIATE');
    try {
      const r = fn();
      this.raw.exec('COMMIT');
      return r;
    } catch (e) {
      this.raw.exec('ROLLBACK');
      throw e;
    }
  }
  close(): void {
    try { this.raw.close(); } catch { /* already closed */ }
  }

  // ---- control flags (kill / pause / scheduler) --------------------------
  setControl(key: string, value: string): void {
    this.run(
      'INSERT INTO control(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at',
      key, value, new Date().toISOString(),
    );
  }
  getControl(key: string): string | undefined {
    return this.get<{ value: string }>('SELECT value FROM control WHERE key=?', key)?.value;
  }

  // ---- runs ------------------------------------------------------------
  createRun(r: { id: string; kind: string; trigger: string; provider?: string; model?: string; parentRun?: string; week?: string }): void {
    this.run(
      'INSERT INTO runs(id,kind,trigger,state,started_at,provider,model,parent_run,week) VALUES(?,?,?,?,?,?,?,?,?)',
      r.id, r.kind, r.trigger, 'running', new Date().toISOString(), r.provider ?? null, r.model ?? null, r.parentRun ?? null, r.week ?? null,
    );
  }
  /**
   * Move a run to a new state. `killed` is sticky: once a run is killed no
   * other writer can move it anywhere else. Returns false if the update was refused.
   */
  setRunState(id: string, state: RunState, reason?: string): boolean {
    const ended = TERMINAL_STATES.includes(state) ? new Date().toISOString() : null;
    const r = this.run(
      "UPDATE runs SET state=?, reason=COALESCE(?,reason), ended_at=COALESCE(?,ended_at) WHERE id=? AND state!='killed'",
      state, reason ?? null, ended, id,
    );
    return Number(r.changes) > 0;
  }
  getRun(id: string): RunRow | undefined {
    return this.get<RunRow>('SELECT * FROM runs WHERE id=?', id);
  }
  listRuns(limit = 20): RunRow[] {
    return this.all<RunRow>('SELECT * FROM runs ORDER BY started_at DESC LIMIT ?', limit);
  }
  addCost(id: string, usd: number): number {
    this.run('UPDATE runs SET cost_usd = cost_usd + ? WHERE id=?', usd, id);
    return this.getRun(id)?.cost_usd ?? 0;
  }

  // ---- week sessions (stored as validated JSON; the shape lives in domain/schemas.ts) ----
  saveSession(s: { id: string; runId: string; weekStart: string; status: string }): void {
    this.run(
      'INSERT INTO week_sessions(id,run_id,week_start,status,json,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status, json=excluded.json, updated_at=excluded.updated_at',
      s.id, s.runId, s.weekStart, s.status, JSON.stringify(s), new Date().toISOString(),
    );
  }
  /** Raw session JSON; callers parse it with the Session schema. */
  getSession(id: string): unknown {
    const row = this.get<{ json: string }>('SELECT json FROM week_sessions WHERE id=?', id);
    return row ? JSON.parse(row.json) : undefined;
  }
  latestSession(): unknown {
    const row = this.get<{ json: string }>('SELECT json FROM week_sessions ORDER BY updated_at DESC LIMIT 1');
    return row ? JSON.parse(row.json) : undefined;
  }

  /** The newest Sunday (non mid-week) session, so a mid-week top-up never hides it. */
  latestWeekSession(): unknown {
    const row = this.get<{ json: string }>("SELECT json FROM week_sessions WHERE id NOT LIKE 'mid~_%' ESCAPE '~' ORDER BY updated_at DESC, rowid DESC LIMIT 1");
    return row ? JSON.parse(row.json) : undefined;
  }

  /** The newest mid-week sessions in any state, newest first. */
  recentMidweekSessions(limit: number): unknown[] {
    return this.all<{ json: string }>("SELECT json FROM week_sessions WHERE id LIKE 'mid~_%' ESCAPE '~' ORDER BY updated_at DESC, rowid DESC LIMIT ?", limit)
      .map((r) => JSON.parse(r.json));
  }

  /** Mid-week sessions still waiting for the user, newest first; callers parse each one. */
  pendingMidweekSessions(): unknown[] {
    return this.all<{ json: string }>(
      "SELECT json FROM week_sessions WHERE id LIKE 'mid~_%' ESCAPE '~' AND status NOT IN ('submitted','killed') ORDER BY updated_at DESC, rowid DESC",
    ).map((r) => JSON.parse(r.json));
  }

  /** The newest checkout results, order-status checks and follow-up ends, oldest first; callers parse `data`. */
  orderEvents(limit: number): Array<{ ts: string; type: string; data: string }> {
    return this.all<{ ts: string; type: string; data: string }>(
      "SELECT ts, type, data FROM events WHERE type = 'trace.store_result' OR (type = 'trace.step' AND json_extract(data, '$.title') IN ('order_status', 'followup_poll_limit')) ORDER BY id DESC LIMIT ?", limit,
    ).reverse();
  }

  // ---- taste memory: the product last chosen per need item ----------------
  rememberPick(item: string, p: { storeId: string; productId: string; unitPrice: number; pickedOn: string }): void {
    this.run('INSERT OR REPLACE INTO remembered_picks(item,store_id,product_id,unit_price,picked_on) VALUES(?,?,?,?,?)', item, p.storeId, p.productId, p.unitPrice, p.pickedOn);
  }
  /** Callers parse each row with the RememberedPick schema. */
  rememberedPicks(): Array<Record<string, unknown> & { item: string }> {
    return this.all('SELECT item, store_id AS storeId, product_id AS productId, unit_price AS unitPrice, picked_on AS pickedOn FROM remembered_picks ORDER BY item');
  }

  // ---- spend ledger (weekly caps) --------------------------------------
  addSpend(runId: string, orderId: string, amount: number): void {
    this.run('INSERT INTO spend(run_id,order_id,amount,ts) VALUES(?,?,?,?)', runId, orderId, amount, new Date().toISOString());
  }
  spendSince(iso: string): number {
    return this.get<{ total: number }>('SELECT COALESCE(SUM(amount),0) AS total FROM spend WHERE ts>=?', iso)!.total;
  }

  // ---- signals ---------------------------------------------------------
  /** Stores a signal unless its key was seen before; true if it is new. */
  addSignal(s: SignalRow): boolean {
    const r = this.run(
      'INSERT INTO signals(id,at,kind,source,key,data,urgent) VALUES(?,?,?,?,?,?,?) ON CONFLICT(key) DO NOTHING',
      s.id, s.at, s.kind, s.source, s.key, JSON.stringify(s.data), s.urgent ? 1 : 0,
    );
    return Number(r.changes) > 0;
  }
  /** Oldest first. */
  unhandledSignals(): SignalRow[] {
    return this.all<Omit<SignalRow, 'data' | 'urgent'> & { data: string; urgent: number }>(
      'SELECT id,at,kind,source,key,data,urgent FROM signals WHERE handled_at IS NULL ORDER BY at, rowid',
    ).map((r) => ({ ...r, data: JSON.parse(r.data), urgent: r.urgent === 1 }));
  }
  /** Signals a check-in queued for the Sunday session, not yet folded in. */
  queuedSignals(): SignalRow[] {
    return this.all<Omit<SignalRow, 'data' | 'urgent'> & { data: string; urgent: number }>(
      "SELECT id,at,kind,source,key,data,urgent FROM signals WHERE handled_by='queued' ORDER BY at, rowid",
    ).map((r) => ({ ...r, data: JSON.parse(r.data), urgent: r.urgent === 1 }));
  }
  /** The first handler wins; only a queued signal can be handled again (when the Sunday run folds it in). */
  markSignal(id: string, handledBy: string): void {
    this.run("UPDATE signals SET handled_at=?, handled_by=? WHERE id=? AND (handled_at IS NULL OR handled_by='queued')", new Date().toISOString(), handledBy, id);
  }
}
