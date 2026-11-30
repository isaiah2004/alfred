// The live week for `npm run evidence -- --live`: the host persona's week with a real model and a real Keenable
// read (keyless unless KEENABLE_API_KEY is set). The parent blanks TREG_TOKEN, so Treg is never live here. It runs
// in its own process, with the environment the parent started with; the parent's own environment holds no key.
//   node scripts/evidencelive.ts <varDir> --live
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runDemo } from '../src/commands/demo.ts';
import { apiKeyFor, keenableKey, loadConfig, tregToken, type KeyedProvider } from '../src/config.ts';
import { Db } from '../src/core/db.ts';
import { readTrace } from '../src/core/trace.ts';
import { pathLeaks } from './evidenceindex.ts';

const varDir = process.argv[2]!;
const cfg = loadConfig();
if (!cfg.live || cfg.provider === 'offline' || cfg.provider === 'replay') throw new Error('evidence --live needs a model key in alfred/.env');
const r = await runDemo({ speed: 1e9, varDir, persona: 'host' });
if (r.problems.length) throw new Error(`evidence: the live week did not tell its story: ${r.problems.join('; ')}`);
const db = new Db(join(varDir, 'alfred.db'));
const costUsd = db.get<{ usd: number }>('SELECT COALESCE(SUM(cost_usd), 0) AS usd FROM runs')!.usd;
db.close();

const dir = join(varDir, 'traces');
const files = readdirSync(dir).filter((f) => f.endsWith('.jsonl'));
// Every secret this process holds, whole and as a 12-character prefix. Only a file and line are ever reported.
const secrets = [apiKeyFor(cfg.provider as KeyedProvider), keenableKey(), tregToken()].filter((s): s is string => !!s);
const leaks = files.flatMap((f) => pathLeaks(readFileSync(join(dir, f), 'utf8'), secrets.flatMap((s) => [s, s.slice(0, 12)])).map((n) => `${f}:${n}`));
if (leaks.length) throw new Error(`evidence: a key-like string in the live traces at ${leaks.slice(0, 10).join(', ')}`);

const records = files.flatMap((f) => readTrace(join(dir, f)));
const results = (prefix: string) => records.filter((x) => x.type === 'tool_result' && String(x.data.tool).startsWith(prefix));
const recipe = records.find((x) => x.data.title === 'recipe_read')?.data;
const tregSources = [...new Set(results('treg.').map((x) => String((x.data.result as { source?: unknown } | undefined)?.source ?? 'error')))];
writeFileSync(join(varDir, 'live.json'), JSON.stringify({
  date: new Date().toISOString().slice(0, 10), provider: cfg.provider, model: cfg.model, costUsd,
  modelCalls: results('model.').filter((x) => x.data.ok === true).length, modelCallsFailed: results('model.').filter((x) => x.data.ok !== true).length,
  keenable: recipe ? `${String(recipe.tier)}, ${String(recipe.source)}, ${String(recipe.attempts)} attempt(s)` : 'no recipe read',
  treg: `${tregToken() ? 'token set' : 'no TREG_TOKEN'}; ${tregSources.length ? tregSources.join(', ') : 'no Treg call'}`,
}, null, 2) + '\n');
