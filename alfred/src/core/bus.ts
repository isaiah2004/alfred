import { EventEmitter } from 'node:events';
import type { Db } from './db.ts';

export interface BusEvent {
  id?: number;
  runId: string | null;
  ts: string;
  type: string;
  data: Record<string, unknown>;
}

type EventRow = { id: number; run_id: string | null; ts: string; type: string; data: string };

/**
 * Event bus. Every event is persisted to SQLite and emitted in-process.
 * In a child process the event is also forwarded to the parent over IPC,
 * so the supervisor can fan it out to the dashboard's live stream.
 */
export class Bus extends EventEmitter {
  private db: Db | null;
  constructor(db: Db | null) {
    super();
    this.db = db;
    this.setMaxListeners(100);
  }

  publish(type: string, data: Record<string, unknown> = {}, runId: string | null = null): BusEvent {
    const ev: BusEvent = { runId, ts: new Date().toISOString(), type, data };
    if (this.db) {
      try {
        const r = this.db.run('INSERT INTO events(run_id,ts,type,data) VALUES(?,?,?,?)', runId, ev.ts, type, JSON.stringify(data));
        ev.id = Number(r.lastInsertRowid);
      } catch { /* db closed during shutdown */ }
    }
    this.emit('event', ev);
    if (process.send && process.connected) {
      try { process.send({ kind: 'bus', event: ev }); } catch { /* parent gone */ }
    }
    return ev;
  }

  /** Re-emit an event that arrived from a child process (already persisted). */
  relay(ev: BusEvent): void {
    this.emit('event', ev);
  }

  recent(limit = 200, runId?: string): BusEvent[] {
    if (!this.db) return [];
    const rows = runId
      ? this.db.all<EventRow>('SELECT * FROM events WHERE run_id=? ORDER BY id DESC LIMIT ?', runId, limit)
      : this.db.all<EventRow>('SELECT * FROM events ORDER BY id DESC LIMIT ?', limit);
    return rows.reverse().map((r) => ({ id: r.id, runId: r.run_id, ts: r.ts, type: r.type, data: JSON.parse(r.data) }));
  }
}
