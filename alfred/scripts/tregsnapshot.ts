// Re-records data/treg/shopping.json from the real Treg API: `npm run treg:snapshot`.
// It calls through the gateway's own TregPort, so the allowlist, the price cap per call and the
// spend caps apply here too. It needs TREG_TOKEN in alfred/.env and never prints it.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig, tregToken } from '../src/config.ts';
import { Db } from '../src/core/db.ts';
import { TregPort } from '../src/proc/treg.ts';

const cfg = loadConfig();
const token = tregToken();
if (!token) {
  console.error('treg:snapshot needs TREG_TOKEN in alfred/.env; the committed snapshot is unchanged.');
  process.exit(1);
}
const file = join(cfg.dataDir, 'treg', 'shopping.json');
const old = JSON.parse(readFileSync(file, 'utf8')) as { replies: Record<string, unknown> };
const db = new Db(':memory:');
db.createRun({ id: 'snapshot', kind: 'script', trigger: 'manual' });
const port = new TregPort({ token, caps: cfg, snapshotDir: '' });
const ctx = { db, runId: 'snapshot', signal: AbortSignal.timeout(60_000), admit: () => {} };
const replies: Record<string, unknown> = {};
for (const q of Object.keys(old.replies)) {
  const r = await port.call(ctx, 'serper.google.serp.shopping', { q, gl: 'in', hl: 'en', num: 40 });
  if (r.source !== 'live') {
    console.error(`"${q}": Treg did not answer (${r.fallback}); the committed snapshot is unchanged.`);
    process.exit(1);
  }
  replies[q] = r.body;
  console.log(`"${q}": recorded, cost $${r.costUsd.toFixed(4)}`);
}
const now = new Date();
const label = `snapshot from ${now.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })}`;
writeFileSync(file, `${JSON.stringify({ label, recordedAt: now.toISOString().slice(0, 10), handWritten: false, note: 'Recorded from Treg by npm run treg:snapshot.', replies }, null, 2)}\n`);
console.log(`wrote ${file} (${label}); total Treg cost $${(db.getRun('snapshot')?.cost_usd ?? 0).toFixed(4)}`);
db.close();
