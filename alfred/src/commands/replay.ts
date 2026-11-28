import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { PriceBook, storeTools } from '../agent/storetools.ts';
import { loadConfig, type Config } from '../config.ts';
import { Db } from '../core/db.ts';
import { ToolError, asToolError } from '../core/errors.ts';
import { recheckPolicy, type Recheck } from '../core/recheck.ts';
import { ToolRegistry } from '../core/tools.ts';
import { readTrace, verifyTrace, type TraceRecord, type VerifyResult } from '../core/trace.ts';
import { parseStores } from '../domain/stores.ts';

const USAGE = 'usage: alfred replay [runId|path] [--json]';
const MAX_VALUE = 90;
/** Control, format and line or paragraph separator characters. */
const UNSAFE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;
const Shape = z.looseObject({ seq: z.number(), ts: z.string(), type: z.string(), data: z.record(z.string(), z.unknown()) });

/** The fields worth a line, per record type (a `step` goes by its title); others show only why. */
const FIELDS: Record<string, string[]> = {
  run_start: ['job', 'trigger'], run_end: ['state', 'reason'], kill: ['trigger', 'stopMs', 'hardKilled', 'unknownIntents'],
  tool_call: ['tool', 'kind', 'args', 'why'], tool_result: ['tool', 'ok', 'replayed', 'error', 'result', 'ms'],
  policy: ['tool', 'verdict', 'rule', 'reason', 'tripwire'], decision: ['id', 'kind', 'status', 'rule', 'chosenId', 'reason'],
  approval: ['sessionId', 'mode', 'comboHash', 'stores', 'reason'], store_result: ['storeId', 'status', 'orderId', 'detail', 'newTotal'],
  budget: ['deadlineMs', 'toolCalls', 'tokens'], intent: ['tool', 'status'],
};

/** Trace text can come from a store, so control and format characters never reach the terminal. */
function clean(value: unknown): string {
  const text = (typeof value === 'string' ? value : JSON.stringify(value) ?? '').replace(UNSAFE, ' ');
  return text.length > MAX_VALUE ? `${text.slice(0, MAX_VALUE - 1)}…` : text;
}

function line(r: TraceRecord, start: number, check: Recheck | undefined): string {
  const label = r.type === 'step' && typeof r.data.title === 'string' ? r.data.title : r.type;
  const fields = (Object.hasOwn(FIELDS, label) ? FIELDS[label] : ['rule', 'reason'])
    .filter((f) => r.data[f] !== undefined).map((f) => `${f}=${clean(r.data[f])}`);
  const offset = (Date.parse(r.ts) - start) / 1000;
  const note = !check ? ''
    : check.status === 'differs' ? `  [DIFFERS TODAY: ${check.today}]`
    : check.status === 'same' ? '  [re-checked: same]' : '  [not re-checkable]';
  return `  ${`+${offset.toFixed(3)}s`.padStart(10)}  ${clean(label).padEnd(14)} ${fields.join(' ')}${note}`;
}

/** Today's tool table: names, kinds and argument schemas. Its gateway refuses every call. */
function todaysTools(dataDir: string): ToolRegistry {
  const stores = parseStores(JSON.parse(readFileSync(join(dataDir, 'stores.json'), 'utf8')));
  const gateway = { call: async () => { throw new ToolError('POLICY_DENIED', 'replay never reaches a store'); } };
  const registry = new ToolRegistry();
  for (const tool of storeTools(gateway, stores, new PriceBook())) registry.register(tool);
  return registry;
}

function recentRuns(cfg: Config, json: boolean, out: (text: string) => void): number {
  const db = new Db(cfg.dbPath);
  const runs = db.listRuns(10);
  db.close();
  if (json) out(JSON.stringify({ runs }));
  else if (!runs.length) out('no runs yet');
  else for (const r of runs) out(clean(`${r.id}  ${r.state.padEnd(18)} ${r.kind.padEnd(10)} ${r.started_at}`));
  return 0;
}

/**
 * alfred replay [runId|path] [--json] : verifies one run's trace, prints its timeline and re-checks its
 * policy decisions offline. Exits 1 if the chain is broken or any decision would differ today.
 */
export async function replay(args: string[], cfg: Config = loadConfig(), out: (text: string) => void = console.log): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({ args, options: { json: { type: 'boolean', default: false } }, allowPositionals: true });
  } catch (e) {
    out(`${asToolError(e).message}\n${USAGE}`);
    return 2;
  }
  const { values: { json }, positionals: [target, ...extra] } = parsed;
  if (extra.length) {
    out(USAGE);
    return 2;
  }
  if (target === undefined) return recentRuns(cfg, json, out);
  const path = existsSync(target) ? target : join(cfg.tracesDir, target.endsWith('.jsonl') ? target : `${target}.jsonl`);
  if (!existsSync(path)) {
    out(json ? JSON.stringify({ path, error: 'not found' }) : `no trace at ${path}`);
    return 1;
  }
  let chain: VerifyResult;
  try {
    chain = verifyTrace(path);
  } catch {
    // A line that is valid JSON but not a record makes the verifier throw: that is a broken chain.
    chain = { ok: false, records: 0, error: 'a line is not a trace record' };
  }
  const records = readTrace(path).filter((r) => Shape.safeParse(r).success);
  const checks = await recheckPolicy(records, todaysTools(cfg.dataDir));
  const count = (status: Recheck['status']) => [...checks.values()].filter((c) => c.status === status).length;
  const policy = { same: count('same'), differs: count('differs'), notRechecked: count('not_rechecked') };
  const code = chain.ok && !policy.differs ? 0 : 1;
  if (json) {
    out(JSON.stringify({ path, chain, policy, records: records.map((r) => ({ ...r, recheck: r.type === 'policy' ? checks.get(r.seq) : undefined })) }));
    return code;
  }
  const torn = chain.tornTail ? ', torn final line from a hard kill' : '';
  out(chain.ok ? `chain: INTACT (${chain.records} records${torn})  ${path}`
    : `chain: BROKEN: ${chain.error}. Do not trust the records below.  ${path}`);
  const start = Date.parse(records[0]?.ts ?? '');
  for (const r of records) out(line(r, start, r.type === 'policy' ? checks.get(r.seq) : undefined));
  out(`policy: ${policy.same} re-checked the same, ${policy.differs} differ, ${policy.notRechecked} not re-checkable (the trace lacks their inputs)`);
  return code;
}
