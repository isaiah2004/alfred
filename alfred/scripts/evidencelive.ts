// The live runs for `npm run evidence -- --live`, each in its own process with the environment the parent started
// with; the parent's own environment holds no key.
//   host: the host persona's week with a real model and a real Keenable read (keyless unless KEENABLE_API_KEY is set).
//         The parent blanks TREG_TOKEN for it, so Treg is never live here.
//   deal: the default week with a real model and a real Treg market check; skipped (exit 3) without TREG_TOKEN.
//   node scripts/evidencelive.ts <varDir> <host|deal> --live
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runDemo } from '../src/commands/demo.ts';
import { apiKeyFor, keenableKey, loadConfig, tregToken, type KeyedProvider } from '../src/config.ts';
import { Db } from '../src/core/db.ts';
import { readTrace } from '../src/core/trace.ts';
import { notLiveDeal, pathLeaks, TREG_TOOL } from './evidenceindex.ts';

const [varDir, mode] = [process.argv[2]!, process.argv[3]];
if (mode !== 'host' && mode !== 'deal') throw new Error('evidencelive: the mode is host or deal');
const deal = mode === 'deal';
const cfg = loadConfig();
// The live deal exists to prove a real Treg call: without a token it is skipped, never run on a snapshot.
if (deal && !tregToken()) { console.log('live-deal: skipped, TREG_TOKEN not set'); process.exit(3); }
if (!cfg.live || cfg.provider === 'offline' || cfg.provider === 'replay') throw new Error('evidence --live needs a model key in alfred/.env');
console.log(deal ? 'evidence: live-deal (default week with a real model and Treg)' : 'evidence: live-week (host persona week with a real model and Keenable)');
const r = await runDemo({ speed: 1e9, varDir, ...(!deal && { persona: 'host' }) });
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
const treg = results('treg.').map((x) => ({ ok: x.data.ok === true, ...(x.data.result ?? {}) as { source?: string; costUsd?: number; costClamped?: true } }));
const tregSources = [...new Set(treg.map((x) => x.source ?? 'error'))];
const market = records.find((x) => x.data.title === 'deal_vs_market')?.data;
// A deal the live market says to wait on is not ordered mid-week, which the week's check otherwise expects.
const problems = r.problems.filter((p) => !(deal && market?.stage === false && p.startsWith('expected one ordered mid-week session')));
if (problems.length) throw new Error(`evidence: the live ${mode} week did not tell its story: ${problems.join('; ')}`);
const notLive = deal ? notLiveDeal(treg, market !== undefined) : undefined;
if (notLive) throw new Error(`evidence: the live deal made no live Treg market check (${notLive}); nothing is kept`);
const handled = market && records.find((x) => x.data.title === 'signal_handled' && x.data.signalId === market.signalId)?.data;
writeFileSync(join(varDir, 'live.json'), JSON.stringify({
  date: new Date().toISOString().slice(0, 10), provider: cfg.provider, model: cfg.model, costUsd,
  modelCalls: results('model.').filter((x) => x.data.ok === true).length, modelCallsFailed: results('model.').filter((x) => x.data.ok !== true).length,
  keenable: recipe ? `${String(recipe.tier)}, ${String(recipe.source)}, ${String(recipe.attempts)} attempt(s)` : 'no recipe read',
  treg: `${tregToken() ? 'token set' : 'no TREG_TOKEN'}; ${tregSources.length ? tregSources.join(', ') : 'no Treg call'}`,
  ...(deal && market && { deal: {
    tool: TREG_TOOL, calls: treg.length, costUsd: treg.reduce((n, x) => n + (x.costUsd ?? 0), 0), costClamped: treg.some((x) => x.costClamped === true),
    outcome: `${market.stage ? 'buy now' : 'wait'} (signal handled: ${String(handled?.action)}, rule ${String(handled?.rule)})`, reason: String(market.reason),
  } }),
}, null, 2) + '\n');
