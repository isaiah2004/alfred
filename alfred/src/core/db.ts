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
CREATE TABLE IF NOT EXISTS sessions (
  run_id TEXT PRIMARY KEY,
  week TEXT NOT NULL,
  card TEXT NOT NULL,
  auto_decisions INTEGER NOT NULL,
  total_decisions INTEGER NOT NULL,
  created_at TEXT NOT NULL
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
CREATE TABLE IF NOT EXISTS control (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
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
}
