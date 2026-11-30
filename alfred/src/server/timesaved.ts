// The week's time saved, read from the trace files. Read-only; each file is re-read only when it grew.
import { statSync } from 'node:fs';
import { listTraces, readTrace, type TraceRecord } from '../core/trace.ts';
import { timeSaved, type TimeSaved } from '../domain/timesaved.ts';

const WEEK_MS = 7 * 24 * 3_600_000;
// The only record types domain/timesaved.ts reads; the rest are not kept.
const COUNTED = new Set(['run_start', 'step', 'tool_result']);

/** A reader over `tracesDir`: the estimate over every trace written in the last 7 days by file time. */
export function weekTimeSaved(tracesDir: string): (nowMs?: number) => TimeSaved {
  const cache = new Map<string, { size: number; records: TraceRecord[] }>();
  return (nowMs = Date.now()) => {
    const records: TraceRecord[] = [];
    const seen = new Set<string>();
    for (const path of listTraces(tracesDir)) {
      let hit = cache.get(path);
      try {
        const { size, mtimeMs } = statSync(path);
        if (mtimeMs < nowMs - WEEK_MS) continue;
        if (hit?.size !== size) cache.set(path, hit = { size, records: readTrace(path).filter((r) => COUNTED.has(r.type)) });
      } catch {
        continue; // removed between listing and reading: it is simply not counted
      }
      seen.add(path);
      records.push(...hit.records);
    }
    for (const path of cache.keys()) if (!seen.has(path)) cache.delete(path);
    return timeSaved(records);
  };
}
