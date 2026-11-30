// The week's time saved, read from the trace files. Read-only. Each file's counts are kept, keyed on its
// size and modified time, so a poll re-reads only the traces that changed and holds no records.
import { statSync } from 'node:fs';
import { listTraces, readTrace } from '../core/trace.ts';
import { countPart, fromCounts, mergeParts, type StepPart, type TimeSaved } from '../domain/timesaved.ts';

const WEEK_MS = 7 * 24 * 3_600_000;

/** A reader over `tracesDir`: the estimate over every trace written in the last 7 days by file time. It never throws. */
export function weekTimeSaved(tracesDir: string): (nowMs?: number) => TimeSaved {
  const cache = new Map<string, { key: string; part: StepPart }>();
  return (nowMs = Date.now()) => {
    const parts: StepPart[] = [];
    const seen = new Set<string>();
    let paths: string[] = [];
    try {
      paths = listTraces(tracesDir);
    } catch {
      // An unreadable traces folder counts as no steps, so the session route still answers.
    }
    for (const path of paths) {
      try {
        const { size, mtimeMs } = statSync(path);
        if (mtimeMs < nowMs - WEEK_MS) continue;
        const key = `${size}:${mtimeMs}`;
        let hit = cache.get(path);
        if (hit?.key !== key) cache.set(path, hit = { key, part: countPart(readTrace(path)) });
        seen.add(path);
        parts.push(hit.part);
      } catch {
        continue; // removed between listing and reading: it is simply not counted
      }
    }
    for (const path of cache.keys()) if (!seen.has(path)) cache.delete(path);
    return fromCounts(mergeParts(parts));
  };
}
