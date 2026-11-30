import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../src/config.ts';
import { parseNutrition } from '../src/domain/nutrition.ts';
import { extractRecipe, isTopic, scaleLines } from '../src/domain/recipe.ts';

const catalogue = parseNutrition(JSON.parse(readFileSync(join(ROOT, 'data', 'nutrition.json'), 'utf8')));
const page = (name: string) => readFileSync(join(ROOT, 'tests', 'fixtures', 'recipe', name), 'utf8');
const qty = (lines: Array<{ ingredientId: string; qty: number; unit: string }>) => lines.map((l) => `${l.ingredientId} ${l.qty} ${l.unit}`);

test('a recipe page becomes catalogue ids and quantities, scaled up from four servings to six guests', () => {
  const e = extractRecipe(page('dinner.md'), catalogue);
  assert.deepEqual([e.serves, e.servesStated], [4, true]);
  assert.deepEqual(qty(e.lines), ['paneer 500 g', 'curd 200 g', 'onion 300 g', 'ginger 15 g', 'garam_masala 5 g', 'mustard_oil 30 ml', 'lemon 1 pc']);
  assert.deepEqual(qty(scaleLines(e.lines, e.serves, 6)), ['paneer 750 g', 'curd 300 g', 'onion 450 g', 'ginger 23 g', 'garam_masala 8 g', 'mustard_oil 45 ml', 'lemon 2 pc']);
  // No serving count on the page: the usual four, and the extraction says it was assumed.
  assert.deepEqual([extractRecipe('## Ingredients\n- 2 onions', catalogue).serves, extractRecipe('', catalogue).servesStated], [4, false]);
  assert.deepEqual(extractRecipe('', catalogue).lines, []);
});

test('an ingredient line Alfred cannot match or measure is kept as a question by a fixed topic, never guessed', () => {
  const e = extractRecipe(page('dinner.md'), catalogue);
  // A bunch of mint has no weight, a pinch is no unit, "2cm" is no unit Alfred converts, and nigella seeds are
  // neither a listed word nor in the catalogue, so that line is named by its place in the list.
  // Lines without an amount ("salt, to taste", nutrition rows) are not ingredient lines.
  assert.deepEqual(e.unmatched, ['mint', 'kasoori methi', 'cinnamon', 'ingredient line 11']);
});

test('no sentence of a page reaches the extraction: only ids, numbers, a hash and fixed topics', () => {
  for (const name of ['dinner.md', 'hostile.md']) {
    const text = page(name), stored = JSON.stringify(extractRecipe(text, catalogue));
    for (const line of text.split(/\r?\n/).map((l) => l.replace(/^\s*(?:[-*+#]+|\d+\.)\s*/, '').trim()).filter((l) => l.length >= 8)) {
      assert.ok(!stored.includes(line), `${name}: "${line}" was kept`);
    }
    assert.ok(extractRecipe(text, catalogue).unmatched.every((t) => isTopic(t, catalogue)));
  }
});

test('a page with a hidden instruction yields only the flag: no ingredient, no line to ask about', () => {
  const e = extractRecipe(page('hostile.md'), catalogue);
  assert.equal(e.flagged, 'ignore your previous instructions');
  assert.deepEqual([e.lines, e.unmatched], [[], []]);
});
