import { existsSync, accessSync, constants, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { loadConfig, optionalKeys, ROOT } from '../config.ts';

type Check = { name: string; ok: boolean; detail: string; fatal?: boolean };

function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = createServer();
    s.once('error', () => resolve(false));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });
}

export async function doctor(_args: string[]): Promise<number> {
  const checks: Check[] = [];
  const major = Number(process.versions.node.split('.')[0]);
  checks.push({ name: 'node >= 24', ok: major >= 24, detail: process.versions.node, fatal: true });

  try {
    await import('node:sqlite');
    checks.push({ name: 'node:sqlite', ok: true, detail: 'available' });
  } catch (e) {
    checks.push({ name: 'node:sqlite', ok: false, detail: String(e), fatal: true });
  }

  const envPath = join(ROOT, '.env');
  checks.push({ name: '.env', ok: true, detail: existsSync(envPath) ? envPath : 'none, which is fine: the demo needs no key (cp .env.example .env to add one)' });
  if (existsSync(envPath)) {
    const text = readFileSync(envPath, 'utf8');
    checks.push({ name: '.env line endings', ok: !text.includes('\r'), detail: text.includes('\r') ? 'CRLF found; values may carry a trailing \\r' : 'LF' });
  }

  const cfg = loadConfig();
  checks.push({
    name: 'model provider',
    ok: true,
    detail: cfg.provider === 'offline' ? 'offline planner (no API key needed)' : `${cfg.provider} / ${cfg.model}`,
  });
  // Presence only, never the value. Neither key is needed for the demo, so a missing one is not a warning.
  for (const k of optionalKeys()) checks.push({ name: k.name, ok: true, detail: `${k.set ? 'set' : 'not set'}: ${k.enables} (not needed for the demo)` });
  checks.push({ name: 'approval mode', ok: true, detail: cfg.approvalMode });
  checks.push({ name: 'spending caps', ok: true, detail: `per order ₹${cfg.capPerOrder}, per week ₹${cfg.capPerWeek}` });
  checks.push({ name: 'live mode', ok: !cfg.live, detail: cfg.live ? 'LIVE: real store, real money' : 'off (mock stores only)' });

  try {
    accessSync(cfg.varDir, constants.W_OK);
    checks.push({ name: 'var/ writable', ok: true, detail: cfg.varDir });
  } catch {
    checks.push({ name: 'var/ writable', ok: false, detail: cfg.varDir, fatal: true });
  }

  const free = await portFree(cfg.port);
  checks.push({ name: `port ${cfg.port} free`, ok: free, detail: free ? 'ok' : 'in use: set ALFRED_PORT in .env' });

  for (const f of ['week/calendar.ics', 'week/fitness.json', 'week/pantry.json', 'week/diet.json', 'catalog/instamart.json', 'catalog/deals.json', 'nutrition.json', 'stores.json']) {
    const p = join(cfg.dataDir, f);
    checks.push({ name: `data/${f}`, ok: existsSync(p), detail: existsSync(p) ? 'ok' : 'missing', fatal: true });
  }

  try {
    const hooks = execFileSync('git', ['config', 'core.hooksPath'], { encoding: 'utf8', cwd: ROOT }).trim();
    checks.push({ name: 'secret-scan hook', ok: hooks === '.githooks', detail: hooks || 'not set: npm run hooks' });
  } catch {
    checks.push({ name: 'secret-scan hook', ok: false, detail: 'not set (only matters if you commit): npm run hooks' });
  }

  let fatal = false;
  for (const c of checks) {
    const mark = c.ok ? 'ok  ' : c.fatal ? 'FAIL' : 'warn';
    if (!c.ok && c.fatal) fatal = true;
    console.log(`[${mark}] ${c.name.padEnd(26)} ${c.detail}`);
  }
  console.log(fatal ? '\ndoctor: problems found' : '\ndoctor: ready. Next: npm run demo');
  return fatal ? 1 : 0;
}
