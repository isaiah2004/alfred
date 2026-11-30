// `npm run treg:snapshot`: re-records data/treg/shopping.json through the gateway's own TregPort on the real agent
// database, so the allowlist and every Treg cap hold across runs. It needs TREG_TOKEN and never prints it.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig, tregToken } from '../src/config.ts';
import { Db } from '../src/core/db.ts';
import { ToolError } from '../src/core/errors.ts';
import { newId } from '../src/core/util.ts';
import { TregPort } from '../src/proc/treg.ts';

const TRACKING = /^(utm_.*|gclid|gbraid|wbraid|srsltid|fbclid|msclkid|affid|aff_id|tag|ref|ref_)$/i;

/** Drops tracking query parameters from every merchant link, so no click id is committed. */
function untrack(value: unknown, key = ''): unknown {
  if (Array.isArray(value)) return value.map((v) => untrack(v, key));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, untrack(v, k)]));
  if (typeof value !== 'string' || !/link|url/i.test(key) || !URL.canParse(value)) return value;
  const url = new URL(value);
  for (const name of [...url.searchParams.keys()]) if (TRACKING.test(name)) url.searchParams.delete(name);
  return url.toString();
}

const cfg = loadConfig();
const token = tregToken();
if (!token) {
  console.error('treg:snapshot needs TREG_TOKEN in alfred/.env; the committed snapshot is unchanged.');
  process.exit(1);
}
const file = join(cfg.dataDir, 'treg', 'shopping.json');
const old = JSON.parse(readFileSync(file, 'utf8')) as { replies: Record<string, unknown> };
const db = new Db(cfg.dbPath);
const port = new TregPort({ token, caps: cfg, snapshotDir: '' });
const admit = () => { if (db.getControl('kill_all') === 'on') throw new ToolError('POLICY_DENIED', 'kill_all is on'); };
const replies: Record<string, unknown> = {};
let failed = '';
for (const q of Object.keys(old.replies)) {
  // One run per query: the run cap holds each query to its own calls, and the week's cap bounds the total.
  const runId = newId('run');
  db.createRun({ id: runId, kind: 'treg_snapshot', trigger: 'manual' });
  const r = await port.call({ db, runId, signal: AbortSignal.timeout(60_000), admit }, 'serper.google.serp.shopping', { q, gl: 'in', hl: 'en', num: 40 }).catch((e: unknown) => ({ source: 'none', fallback: (e as Error).message, costUsd: 0, body: undefined }));
  db.setRunState(runId, r.source === 'live' ? 'completed' : 'failed_safe', r.source === 'live' ? `recorded "${q}"` : `"${q}" not recorded`);
  if (r.source !== 'live') { failed = `"${q}": Treg did not answer (${r.fallback})`; break; }
  replies[q] = untrack(r.body);
  console.log(`"${q}": recorded, cost $${r.costUsd.toFixed(4)}`);
}
if (failed) {
  console.error(`${failed}; the committed snapshot is unchanged.`);
} else {
  const now = new Date();
  const label = `snapshot from ${now.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })}`;
  writeFileSync(file, `${JSON.stringify({ label, recordedAt: now.toISOString().slice(0, 10), handWritten: false, note: 'Recorded from Treg by npm run treg:snapshot.', replies }, null, 2)}\n`);
  console.log(`wrote ${file} (${label})`);
}
db.close();
process.exitCode = failed ? 1 : 0;
