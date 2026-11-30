// Records the saved copy of a recipe page: one live keyless Keenable fetch through the gateway's own reader and
// quarantine, then only the extraction (ids, quantities, topics, URL, date, content hash) is written. Never the text.
// It never reads a key: keyed fetches happen only in the gateway.
//   node scripts/saverecipe.ts <url> [--out data/recipes]
//   node scripts/saverecipe.ts <url> --from <file>   (a page we wrote ourselves, such as the trap's hostile page)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { ROOT } from '../src/config.ts';
import { RecipeArgs, SavedCopy, extractRecipe } from '../src/domain/recipe.ts';
import { RecipePort } from '../src/proc/recipeport.ts';

const USAGE = 'usage: node scripts/saverecipe.ts <http(s) url> [--out <dir>] [--from <file>]';
const { values, positionals } = parseArgs({ allowPositionals: true, options: { from: { type: 'string' }, out: { type: 'string' } } });
const url = RecipeArgs.shape.url.safeParse(positionals[0]);
if (!url.success || positionals.length !== 1) {
  console.error(USAGE);
  process.exit(2);
}
const port = new RecipePort({ fetch, dataDir: join(ROOT, 'data'), addCost: () => {} });
const extraction = values.from ? extractRecipe(readFileSync(values.from, 'utf8'), port.catalogue())
  : (await port.fetchPage(url.data, AbortSignal.timeout(30_000))).extraction;
const copy = SavedCopy.parse({ url: url.data, fetchedAt: new Date().toISOString().slice(0, 10), ...extraction });
const out = resolve(values.out ?? join(ROOT, 'data', 'recipes'));
const page = new URL(url.data);
const file = join(out, `${`${page.host.replace(/^www\./, '').split('.')[0]}${page.pathname.replace(/[^a-z0-9]+/gi, '').toLowerCase()}`.slice(0, 60)}.json`);
mkdirSync(out, { recursive: true });
writeFileSync(file, `${JSON.stringify(copy, null, 2)}\n`);
console.log(`saved ${file}: ${copy.lines.length} lines (${copy.lines.map((l) => `${l.ingredientId} ${l.qty} ${l.unit}`).join(', ')}), `
  + `asks about ${copy.unmatched.join(', ') || 'nothing'}, serves ${copy.serves}${copy.servesStated ? '' : ' (assumed)'}${copy.flagged ? ', flagged' : ''}`);
