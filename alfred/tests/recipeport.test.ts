import { test } from 'node:test';
import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../src/config.ts';
import { ToolError } from '../src/core/errors.ts';
import { parseNutrition } from '../src/domain/nutrition.ts';
import { SavedCopy, extractRecipe, isTopic } from '../src/domain/recipe.ts';
import { RecipePort } from '../src/proc/recipeport.ts';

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
