import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, globSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { mergeNeeds, readRecipes } from '../src/agent/recipes.ts';
import { AgentRuntime } from '../src/agent/runtime.ts';
import { ROOT } from '../src/config.ts';
import { Db } from '../src/core/db.ts';
import { ToolError } from '../src/core/errors.ts';
import { readTrace, verifyTrace } from '../src/core/trace.ts';
import { parseIcs } from '../src/domain/calendar.ts';
import { parseNutrition } from '../src/domain/nutrition.ts';
import { SavedCopy, extractRecipe, isTopic } from '../src/domain/recipe.ts';
import type { Need, WeekInputs } from '../src/domain/schemas.ts';
import { parseStores } from '../src/domain/stores.ts';
import { Gateway } from '../src/proc/gateway.ts';
import { RecipePort } from '../src/proc/recipeport.ts';
import { start, writeStores } from './helpers/fakestore.ts';

const DATA = join(ROOT, 'data');
const catalogue = parseNutrition(JSON.parse(readFileSync(join(DATA, 'nutrition.json'), 'utf8')));
const page = (name: string) => readFileSync(join(ROOT, 'tests', 'fixtures', 'recipe', name), 'utf8');
const SAVED_URL = 'https://www.bbcgoodfood.com/recipes/chana-masala';
const signal = new AbortController().signal;
const qty = (lines: Array<{ ingredientId: string; qty: number; unit: string }>) => lines.map((l) => `${l.ingredientId} ${l.qty} ${l.unit}`);

/** A RecipePort over the real data folder whose fetch answers from `answer`, recording every request. */
function port(answer?: (n: number) => Response, apiKey?: string) {
  const sent: Array<{ url: string; headers: Record<string, string>; redirect?: string }> = [];
  const costs: number[] = [];
  const fetch = answer && (async (url: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(url), headers: init!.headers as Record<string, string>, redirect: init!.redirect });
    return answer(sent.length);
  });
  const p = new RecipePort({ fetch: fetch as typeof globalThis.fetch | undefined, apiKey, dataDir: DATA, addCost: (_id, usd) => costs.push(usd), random: () => 0 });
  return { p, sent, costs };
}
const ok = (content: string, usage?: unknown) => Response.json({ results: [{ url: 'x', content, ...(usage ? { usage } : {}) }] });

test('a keyless fetch names the app, sends no key and costs nothing; a keyed fetch records the cost Keenable reports', async () => {
  const keyless = port(() => ok(page('dinner.md')));
  const r = await keyless.p.read('run1', { url: 'https://example.com/tikka', guests: 6 }, signal, () => {});
  assert.deepEqual([r.source, r.tier, r.costUsd, r.attempts, r.contentHash], ['keenable', 'keyless', 0, 1, extractRecipe(page('dinner.md'), catalogue).contentHash]);
  assert.equal(keyless.sent[0]!.url, 'https://api.keenable.ai/v1/fetch/public');
  assert.deepEqual(keyless.sent[0]!.headers, { 'content-type': 'application/json', 'x-keenable-title': 'Alfred' });
  assert.deepEqual(keyless.costs, [0]);
  const keyed = port(() => ok(page('dinner.md'), { cost: { amount: 0.004 } }), 'keen_test_0123456789');
  const k = await keyed.p.read('run1', { url: 'https://example.com/tikka', guests: 4 }, signal, () => {});
  assert.deepEqual([k.tier, k.costUsd, keyed.sent[0]!.url, keyed.sent[0]!.headers['x-api-key']], ['keyed', 0.004, 'https://api.keenable.ai/v1/fetch', 'keen_test_0123456789']);
  assert.deepEqual(keyed.costs, [0.004]);
  assert.ok(!JSON.stringify(k).includes('keen_test'), 'the key never comes back in a reading');
  // A redirect could carry the key to another host, so every request refuses one.
  assert.deepEqual([...keyless.sent, ...keyed.sent].map((s) => s.redirect), ['error', 'error']);
});

test('the lease is checked before every attempt: a refusal or an abort ends the read with no saved copy and no cost', async () => {
  const flaky = port(() => new Response('busy', { status: 503 }));
  let admits = 0;
  const admit = () => { if (++admits === 3) throw new ToolError('POLICY_DENIED', 'refused: run is killed'); };
  await assert.rejects(flaky.p.read('run1', { url: SAVED_URL, guests: 6 }, signal, admit), { code: 'POLICY_DENIED' });
  // Once before the read, once before the first attempt, and the retry is refused before it is sent.
  assert.deepEqual([admits, flaky.sent.length, flaky.costs], [3, 1, []]);
  const ctrl = new AbortController();
  const cut = port(() => { ctrl.abort(new ToolError('POLICY_DENIED', 'lease revoked')); return ok(page('dinner.md')); });
  await assert.rejects(cut.p.read('run1', { url: SAVED_URL, guests: 6 }, ctrl.signal, () => {}));
  assert.deepEqual(cut.costs, []);
});

test('a reply past 1 MB is refused while it is read, and the saved copy is used', async () => {
  const huge = port(() => new Response('x'.repeat(1_000_001)));
  const r = await huge.p.read('run1', { url: SAVED_URL, guests: 6 }, signal, () => {});
  assert.deepEqual([r.source, r.attempts, r.fetchError], ['saved_copy', 1, 'INTERNAL: Keenable reply too large']);
});

test('a failing fetch is retried, then the saved copy is used, labelled as such, at no cost', async () => {
  const flaky = port(() => new Response('busy', { status: 503 }));
  const r = await flaky.p.read('run1', { url: SAVED_URL, guests: 6 }, signal, () => {});
  assert.deepEqual([r.source, r.tier, r.attempts, r.costUsd, r.fetchError], ['saved_copy', 'keyless', 3, 0, 'UNAVAILABLE: Keenable answered 503']);
  assert.deepEqual(qty(r.lines).slice(0, 3), ['kabuli_chana 1200 g', 'onion 675 g', 'garlic 23 g']);
  assert.deepEqual(flaky.costs, [0]);
  // Offline (no --live): no request at all, straight to the saved copy.
  const offline = port();
  const o = await offline.p.read('run1', { url: SAVED_URL, guests: 6 }, signal, () => {});
  assert.deepEqual([o.source, o.tier, o.attempts, offline.sent.length, o.fetchedAt], ['saved_copy', 'offline', 0, 0, r.fetchedAt]);
});

test('a 402 is not retried, an unsaved page is refused, and a bad request is refused before anything is sent', async () => {
  const broke = port(() => new Response('{}', { status: 402 }));
  await assert.rejects(broke.p.read('run1', { url: 'https://example.com/unsaved', guests: 6 }, signal, () => {}), { code: 'NOT_FOUND' });
  assert.equal(broke.sent.length, 1);
  let admitted = false;
  await assert.rejects(broke.p.read('run1', { url: 'file:///etc/passwd', guests: 6 }, signal, () => { admitted = true; }), { code: 'INVALID_ARGS' });
  await assert.rejects(broke.p.read('run1', { url: SAVED_URL, guests: 0 }, signal, () => { admitted = true; }), { code: 'INVALID_ARGS' });
  assert.deepEqual([admitted, broke.sent.length], [false, 1]);
});

test('every committed saved copy holds ids, quantities, the URL, the date, a hash and fixed topics: no page text', () => {
  const raw = readFileSync(join(DATA, 'recipes', 'bbcgoodfoodrecipeschanamasala.json'), 'utf8');
  const copy = SavedCopy.parse(JSON.parse(raw));
  assert.deepEqual(Object.keys(copy).sort(), ['contentHash', 'fetchedAt', 'lines', 'serves', 'servesStated', 'unmatched', 'url']);
  assert.match(copy.contentHash, /^[0-9a-f]{64}$/);
  assert.deepEqual(copy.unmatched, ['ginger', 'cumin', 'amchoor', 'coriander leaves']);
  assert.ok(!/method|step|saucepan|piece|pack|tsp/i.test(raw), 'no page text');
  const all = globSync('**/recipes/*.json', { cwd: DATA }).map((f) => SavedCopy.parse(JSON.parse(readFileSync(join(DATA, f), 'utf8'))));
  assert.ok(all.length >= 1 && all.every((c) => c.unmatched.every((t) => isTopic(t, catalogue))));
});

/** A gateway over a temp copy of the catalogue and saved copies, offline (no --live), with run1 running. */
async function gateway(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'alfred-test-'));
  const storesPath = writeStores(dir);
  for (const f of ['nutrition.json', 'recipes']) cpSync(join(DATA, f), join(dir, f), { recursive: true });
  const db = new Db(join(dir, 'alfred.db'));
  db.createRun({ id: 'run1', kind: 'weekly', trigger: 'test' });
  const gw = new Gateway({ storesPath, dbPath: join(dir, 'alfred.db'), varDir: dir, live: false, approvalSecret: randomBytes(32), startMock: start });
  t.after(async () => {
    await gw.close();
    db.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  await gw.start();
  return { dir, db, gw, storesPath };
}

test('the gateway reads a recipe only for a leased, running run, and offline it answers from the saved copy', async (t) => {
  const { db, gw } = await gateway(t);
  const post = async () => (await fetch(`http://127.0.0.1:${gw.port}/recipe`, { method: 'POST', body: JSON.stringify({ url: SAVED_URL, guests: 6 }),
    headers: { 'content-type': 'application/json', 'x-alfred-run': 'run1', 'x-alfred-capability': 'cap' } })).json();
  assert.equal((await post()).error.code, 'NO_LEASE');
  gw.grant('run1', 'cap');
  const r = await post();
  assert.deepEqual([r.ok, r.result.source, r.result.tier, r.result.lines.length], [true, 'saved_copy', 'offline', 11]);
  assert.equal(db.getRun('run1')!.cost_usd, 0);
  db.setRunState('run1', 'killed', 'test');
  assert.equal((await post()).error.code, 'POLICY_DENIED');
});

test('a run reads a recipe through policy and the gateway, and the trace holds the reading with its source and zero cost', async (t) => {
  const { dir, db, gw, storesPath } = await gateway(t);
  gw.grant('run1', 'cap');
  const rt = new AgentRuntime({ type: 'start', runId: 'run1', job: 'weekly', trigger: 'test', gatewayUrl: `http://127.0.0.1:${gw.port}`, capability: 'cap',
    leaseExpiresAt: Date.now() + 60_000, params: {}, stores: parseStores(JSON.parse(readFileSync(storesPath, 'utf8'))),
    cfg: { dbPath: join(dir, 'alfred.db'), dataDir: dir, tracesDir: dir, live: false, capPerOrder: 5000, capPerWeek: 12000, costBudgetUsd: 0.5 } });
  const outcomes: boolean[] = [];
  await rt.execute(async (run) => {
    outcomes.push((await run.call('recipe.fetch', { url: SAVED_URL, guests: 6 }, 'read the recipe linked from event dinner')).ok);
    outcomes.push((await run.call('recipe.fetch', { url: 'javascript:alert(1)', guests: 6 }, 'a link that is not a web page')).ok);
    return { state: 'completed', reason: 'read' };
  }, { db, dataDir: dir, caps: { perStore: 5000, combo: 12000, budget: 12000 } });
  assert.deepEqual(outcomes, [true, false]);
  const path = join(dir, 'run1.jsonl');
  const records = readTrace(path).filter((r) => r.data.tool === 'recipe.fetch');
  assert.deepEqual(records.filter((r) => r.type === 'policy').map((r) => r.data.rule), ['read_ok', 'schema']);
  const result = records.find((r) => r.type === 'tool_result' && r.data.ok)!.data.result as Record<string, unknown>;
  assert.deepEqual([result.source, result.tier, result.costUsd, result.fetchedAt, result.contentHash], ['saved_copy', 'offline', 0, '2026-11-30',
    SavedCopy.parse(JSON.parse(readFileSync(join(DATA, 'recipes', 'bbcgoodfoodrecipeschanamasala.json'), 'utf8'))).contentHash]);
  assert.equal(verifyTrace(path).ok, true);
});

test('a calendar event keeps its URL only when it is a web link, and its description is never taken as one', () => {
  const ics = (props: string[]) => ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:e1', 'DTSTART;VALUE=DATE:20261205', 'SUMMARY:Dinner', ...props, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
  assert.equal(parseIcs(ics(['URL:https://example.com/dal'])).events[0]!.url, 'https://example.com/dal');
  assert.equal(parseIcs(ics(['URL:javascript:alert(1)'])).events[0]!.url, undefined);
  assert.equal(parseIcs(ics(['DESCRIPTION:recipe at https://example.com/dal'])).events[0]!.url, undefined);
});

test('two events linking one recipe add up under both reasons, and an amount in a unit the list cannot take is named, not a second line', async () => {
  const reader = new RecipePort({ dataDir: DATA, addCost: () => {} });
  const rt = { step: () => {}, call: async (_name: string, args: unknown) => ({ ok: true as const, result: await reader.read('run1', args, signal, () => {}) }) };
  const event = (id: string, title: string, start: string) => ({ id, title, start, end: start, url: SAVED_URL, guests: 4 });
  const inputs = { weekStart: '2026-11-30', diet: { householdSize: 2 }, calendar: [event('a', 'Lunch', '2026-12-01'), event('b', 'Dinner', '2026-12-05')] } as unknown as WeekInputs;
  const { needs } = await readRecipes(rt, inputs, () => false);
  const chickpeas = needs.find((n) => n.item === 'kabuli_chana')!;
  assert.equal(chickpeas.qty, 1600);
  assert.match(chickpeas.reason, /^Lunch on 2026-12-01: .*; Dinner on 2026-12-05: /);
  const list: Need[] = [{ id: 'need_pantry_ghee', source: 'pantry', item: 'ghee', qty: 1, unit: 'pc', perishable: false, reason: 'the pantry is low' }];
  mergeNeeds(list, [{ id: 'need_recipe_ghee', source: 'calendar', item: 'ghee', qty: 34, unit: 'g', perishable: false, reason: 'Dinner' }]);
  assert.deepEqual(list.map((n) => [n.id, n.qty, n.reason]), [['need_pantry_ghee', 1, 'the pantry is low; Dinner (34 g, not added: the list counts it in pc)']]);
});
