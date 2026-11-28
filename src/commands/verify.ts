import { basename } from 'node:path';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from '../config.ts';
import { listTraces, verifyTrace } from '../core/trace.ts';

/** xerxes verify [runId|path ...] : checks every trace's hash chain. */
export function verify(args: string[]): number {
  const cfg = loadConfig();
  const targets = args.length
    ? args.map((a) => (existsSync(a) ? a : join(cfg.tracesDir, a.endsWith('.jsonl') ? a : `${a}.jsonl`)))
    : listTraces(cfg.tracesDir);
  if (!targets.length) {
    console.log('no traces found in', cfg.tracesDir);
    return 0;
  }
  let bad = 0;
  for (const t of targets) {
    if (!existsSync(t)) {
      console.log(`[FAIL] ${t}: not found`);
      bad++;
      continue;
    }
    const v = verifyTrace(t);
    if (!v.ok) bad++;
    const note = v.tornTail ? ' (torn final line from a hard kill, chain intact up to it)' : '';
    console.log(`[${v.ok ? 'ok  ' : 'FAIL'}] ${basename(t).padEnd(36)} ${v.records} records${v.ok ? note : `  ${v.error}`}`);
  }
  console.log(bad ? `\nverify: ${bad} broken trace(s)` : `\nverify: all ${targets.length} trace(s) intact`);
  return bad ? 1 : 0;
}
