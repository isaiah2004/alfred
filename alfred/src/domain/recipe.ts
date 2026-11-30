// Reads a fetched recipe page as data. The injection scan runs first; then each ingredient line is mapped to
// a catalogue id and a quantity in the catalogue's unit. Only ids, numbers and short unmatched lines come out.
import { z } from 'zod';
import { round2, sha256 } from '../core/util.ts';
import { hiddenInstruction } from './injection.ts';
import { Unit } from './schemas.ts';

/** Pages fetched as markdown mostly drop their serving count; this is the usual one, and it is said so. */
export const DEFAULT_SERVES = 4;
const MAX_LINE_CHARS = 60;

export const RecipeLine = z.object({ ingredientId: z.string(), qty: z.number().positive(), unit: Unit });
export type RecipeLine = z.infer<typeof RecipeLine>;
/** What a page yields. A saved copy stores exactly this plus its URL and date: never the page text. */
export const Extraction = z.object({
  contentHash: z.string(), serves: z.number().int().positive(), servesStated: z.boolean(),
  lines: z.array(RecipeLine), unmatched: z.array(z.string().max(MAX_LINE_CHARS)), flagged: z.string().optional(),
});
export type Extraction = z.infer<typeof Extraction>;
export const SavedCopy = Extraction.extend({ url: z.string(), fetchedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).strict();
export type SavedCopy = z.infer<typeof SavedCopy>;
export const RecipeArgs = z.object({ url: z.string().max(2048).regex(/^https?:\/\/\S+$/), guests: z.number().int().min(1).max(50) }).strict();
/** What the gateway returns for a page: the extraction, scaled to `guests`, and where it came from. */
export const RecipeReading = SavedCopy.extend({
  source: z.enum(['keenable', 'saved_copy']), tier: z.enum(['keyless', 'keyed', 'offline']), costUsd: z.number().nonnegative(),
  attempts: z.number().int().nonnegative(), guests: z.number().int().positive(), fetchError: z.string().optional(),
});
export type RecipeReading = z.infer<typeof RecipeReading>;

export interface CatalogueItem { id: string; name: string; unit: Unit }

/** Names a page uses for catalogue items whose own name differs. */
const SYNONYMS: Record<string, string> = {
  chickpea: 'kabuli_chana', garbanzo: 'kabuli_chana', 'ground coriander': 'coriander_powder', 'chilli powder': 'red_chilli_powder',
  turmeric: 'turmeric_powder', cilantro: 'coriander_leaves', yogurt: 'curd', yoghurt: 'curd', 'vegetable oil': 'sunflower_oil', jeera: 'cumin_seeds',
};
/** Grams in one counted piece, for catalogue items sold by weight. A count of anything else is asked about. */
export const PIECE_G: Record<string, number> = { onion: 150, tomato: 100, garlic: 5, green_chilli: 5, potato: 150, carrot: 80, capsicum: 150 };
/** Unit words: the catalogue unit they convert to ('spoon' fits g or ml) and the factor. */
const UNITS: Record<string, ['g' | 'ml' | 'spoon', number]> = {
  g: ['g', 1], gram: ['g', 1], kg: ['g', 1000], ml: ['ml', 1], l: ['ml', 1000], litre: ['ml', 1000], liter: ['ml', 1000], cup: ['ml', 240],
  tbsp: ['spoon', 15], tablespoon: ['spoon', 15], tsp: ['spoon', 5], teaspoon: ['spoon', 5],
};
const FRACTIONS: Record<string, number> = { '½': 0.5, '¼': 0.25, '¾': 0.75, '⅓': 1 / 3, '⅔': 2 / 3, '⅛': 0.125 };
const NUM = String.raw`(?:\d+(?:\.\d+)?(?:\s?[½¼¾⅓⅔⅛])?|[½¼¾⅓⅔⅛])`;
const QTY = new RegExp(String.raw`^(${NUM})(?:\s*(?:-|–|to)\s*(${NUM}))?(\s*)([a-zA-Z]+)?`);
const SERVES = /\b(?:serves|servings|yield|makes)\s*:?\s*(\d{1,2})\b/i;

const num = (s: string): number => s.split(/(?=[½¼¾⅓⅔⅛])/).reduce((sum, part) => sum + (FRACTIONS[part.trim()] ?? Number(part)), 0);
const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** List items between the first "ingredients" line and the method; indented lines continue the item above. */
function ingredientItems(text: string): string[] {
  const lines = text.split(/\r?\n/);
  const items: string[] = [];
  for (const raw of lines.slice(lines.findIndex((l) => /ingredients/i.test(l)) + 1)) {
    if (/^\s*#*\s*(method|instructions|directions)\b/i.test(raw)) break;
    const item = /^\s*(?:[-*+]|\d+\.)\s+(.*)$/.exec(raw);
    if (item) items.push(item[1]!);
    else if (/^\s+\S/.test(raw) && items.length) items[items.length - 1] += ` ${raw.trim()}`;
  }
  return items.map((i) => i.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_]/g, '').replace(/\s+/g, ' ').trim());
}

/** The catalogue id a line names: the longest name or synonym found as words, the earliest on a tie. */
function matchItem(text: string, catalogue: CatalogueItem[]): CatalogueItem | undefined {
  const words = text.toLowerCase().replace(/\bchil+(?:i|ie|y)s?\b/g, 'chilli');
  const names: Array<[string, string]> = [...catalogue.flatMap((c): Array<[string, string]> =>
    [[c.name.replace(/\(.*?\)/g, '').trim().toLowerCase(), c.id], [c.id.replaceAll('_', ' '), c.id]]), ...Object.entries(SYNONYMS)];
  let best: { at: number; len: number; id: string } | undefined;
  for (const [name, id] of names) {
    const at = words.search(new RegExp(String.raw`\b${escape(name)}(?:s|es)?\b`));
    if (at >= 0 && (!best || name.length > best.len || (name.length === best.len && at < best.at))) best = { at, len: name.length, id };
  }
  return catalogue.find((c) => c.id === best?.id);
}

/** One line as a catalogue quantity, or undefined when its amount cannot be converted without a guess. */
function toLine(item: string, catalogue: CatalogueItem[]): RecipeLine | undefined {
  const m = QTY.exec(item)!;
  const word = m[4]?.toLowerCase().replace(/s$/, '');
  const unit = word !== undefined ? UNITS[word] : undefined;
  // "5cm" is an amount in a unit Alfred cannot convert; "3 onions" is a count.
  if (word !== undefined && !unit && m[3] === '') return undefined;
  const found = matchItem(unit ? item.slice(m[0].length) : item.slice(m[0].length - (m[4]?.length ?? 0)), catalogue);
  if (!found) return undefined;
  const amount = num(m[2] ?? m[1]!);
  const qty = unit ? (unit[0] === found.unit || (unit[0] === 'spoon' && found.unit !== 'pc') ? amount * unit[1] : undefined)
    : found.unit === 'pc' ? amount : PIECE_G[found.id] !== undefined ? amount * PIECE_G[found.id]! : undefined;
  return qty === undefined || !(qty > 0) ? undefined : { ingredientId: found.id, qty: round2(qty), unit: found.unit };
}

/** Rule recipe_extract: a page with a hidden instruction yields nothing; otherwise ids and quantities, and lines to ask about. */
export function extractRecipe(text: string, catalogue: CatalogueItem[]): Extraction {
  const stated = SERVES.exec(text);
  const base = { contentHash: sha256(text), serves: Number(stated?.[1]) || DEFAULT_SERVES, servesStated: Number(stated?.[1]) > 0 };
  const flagged = hiddenInstruction(text);
  if (flagged) return { ...base, lines: [], unmatched: [], flagged };
  const lines = new Map<string, RecipeLine>();
  const unmatched: string[] = [];
  // A list item that does not start with an amount is not an ingredient line (a nutrition row, "salt to taste").
  for (const item of ingredientItems(text).filter((i) => QTY.test(i))) {
    const line = toLine(item, catalogue);
    if (!line) unmatched.push(item.slice(0, MAX_LINE_CHARS).trim());
    else lines.set(line.ingredientId, { ...line, qty: round2((lines.get(line.ingredientId)?.qty ?? 0) + line.qty) });
  }
  return { ...base, lines: [...lines.values()], unmatched };
}

/** Rule recipe_scale_guests: quantities for `guests` people, rounded up to whole units. */
export function scaleLines(lines: RecipeLine[], serves: number, guests: number): RecipeLine[] {
  return lines.map((l) => ({ ...l, qty: Math.ceil(round2((l.qty * guests) / serves)) }));
}
