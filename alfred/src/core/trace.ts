import { appendFileSync, existsSync, readFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { canonicalJson, sha256 } from './util.ts';
import type { Bus } from './bus.ts';

export const GENESIS = '0'.repeat(64);

export interface TraceRecord {
  seq: number;
  ts: string;
  runId: string;
  type: string;
  data: Record<string, unknown>;
  prev: string;
  hash: string;
}

export function hashRecord(r: Omit<TraceRecord, 'hash'>): string {
  return sha256(r.prev + canonicalJson({ seq: r.seq, ts: r.ts, runId: r.runId, type: r.type, data: r.data }));
}

/**
 * Append-only, hash-chained JSONL trace, one file per run. Each record
 * commits to the previous record's hash, so any edit, deletion or reorder
 * breaks the chain and `alfred verify` reports where.
 */
export class TraceWriter {
  readonly runId: string;
  readonly path: string;
  private seq = 0;
  private prev = GENESIS;
  private bus: Bus | null;

  constructor(dir: string, runId: string, bus: Bus | null = null) {
    mkdirSync(dir, { recursive: true });
    this.runId = runId;
    this.path = join(dir, `${runId}.jsonl`);
    this.bus = bus;
    if (existsSync(this.path)) {
      // Resume the chain (e.g. the supervisor appending a kill record after the worker died).
      const recs = readTrace(this.path);
      const last = recs[recs.length - 1];
      if (last) {
        this.seq = last.seq + 1;
        this.prev = last.hash;
      }
    }
  }

  write(type: string, data: Record<string, unknown> = {}): TraceRecord {
    const base = { seq: this.seq, ts: new Date().toISOString(), runId: this.runId, type, data: JSON.parse(JSON.stringify(data)) as Record<string, unknown>, prev: this.prev };
    const rec: TraceRecord = { ...base, hash: hashRecord(base) };
    appendFileSync(this.path, JSON.stringify(rec) + '\n');
    this.seq++;
    this.prev = rec.hash;
    this.bus?.publish(`trace.${type}`, { seq: rec.seq, ...data }, this.runId);
    return rec;
  }
}

export function readTrace(path: string): TraceRecord[] {
  const text = readFileSync(path, 'utf8');
  const out: TraceRecord[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as TraceRecord);
    } catch {
      // A torn final line from a hard kill is tolerated by verify (reported separately).
      out.push({ seq: -1, ts: '', runId: '', type: '__torn__', data: { raw: line.slice(0, 200) }, prev: '', hash: '' });
    }
  }
  return out;
}

export interface VerifyResult {
  ok: boolean;
  records: number;
  error?: string;
  brokenAt?: number;
  tornTail?: boolean;
}

export function verifyTrace(path: string): VerifyResult {
  const recs = readTrace(path);
  let prev = GENESIS;
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i];
    if (r.type === '__torn__') {
      if (i === recs.length - 1) return { ok: true, records: i, tornTail: true };
      return { ok: false, records: recs.length, brokenAt: i, error: `unparseable line ${i + 1}` };
    }
    if (r.seq !== i) return { ok: false, records: recs.length, brokenAt: i, error: `seq ${r.seq} at line ${i + 1}, expected ${i}` };
    if (r.prev !== prev) return { ok: false, records: recs.length, brokenAt: i, error: `prev hash mismatch at seq ${i}` };
    const { hash, ...rest } = r;
    if (hashRecord(rest) !== hash) return { ok: false, records: recs.length, brokenAt: i, error: `content hash mismatch at seq ${i} (record edited)` };
    prev = hash;
  }
  return { ok: true, records: recs.length };
}

export function listTraces(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith('.jsonl')).sort().map((f) => join(dir, f));
}
