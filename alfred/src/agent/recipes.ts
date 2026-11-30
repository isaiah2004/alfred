// Recipe links on calendar events. The gateway reads each page and quarantines it; what comes back is ids and
// numbers, which become needs, plus fixed topics for the lines it could not match, which become questions.
import type { ToolOutcome } from '../core/runner.ts';
import type { ToolSpec } from '../core/tools.ts';
import { PIECE_G, RecipeArgs, RecipeReading } from '../domain/recipe.ts';
import type { Decision, Need, WeekInputs } from '../domain/schemas.ts';
import type { GatewayClient } from '../proc/gatewayclient.ts';

/** Covers the gateway's own deadline and retries; the gateway falls back to the saved copy, so the runner never retries. */
const RECIPE_TIMEOUT_MS = 25_000;

export function recipeTool(gw: Pick<GatewayClient, 'recipe'>): ToolSpec {
  return { name: 'recipe.fetch', kind: 'read', dependency: 'keenable', description: 'read a recipe page through the gateway: ids and quantities only',
    args: RecipeArgs, timeoutMs: RECIPE_TIMEOUT_MS, retries: 0, execute: (args, ctx) => gw.recipe(args, ctx.signal) };
}

interface RecipeRt {
  call: (name: string, args: unknown, why: string) => Promise<ToolOutcome>;
  step: (title: string, data?: Record<string, unknown>) => void;
}

function addDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

/**
 * Rule recipe_link: a recipe linked from an event in the planned week adds its ingredients for the event's guests.
 * A page with a hidden instruction adds nothing, and a page that cannot be read is named in the trace and skipped.
 */
export async function readRecipes(rt: RecipeRt, inputs: WeekInputs, perishable: (id: string) => boolean): Promise<{ needs: Need[]; questions: Decision[] }> {
  const end = addDays(inputs.weekStart, 6);
  const needs = new Map<string, Need>();
  const questions: Decision[] = [];
  for (const event of inputs.calendar.filter((e) => e.url && e.start >= inputs.weekStart && e.start <= end)) {
    const guests = event.guests || inputs.diet.householdSize;
    const r = await rt.call('recipe.fetch', { url: event.url, guests }, `read the recipe linked from event ${event.id}`);
    const read = r.ok ? RecipeReading.safeParse(r.result) : undefined;
    if (!read?.success) {
      rt.step('recipe_unread', { eventId: event.id, url: event.url, reason: r.ok ? 'unreadable reply' : `${r.error.code}: ${r.error.message}` });
      continue;
    }
    const { flagged, lines, unmatched, source, fetchedAt } = read.data;
    if (flagged) {
      rt.step('injection_refused', { eventId: event.id, summary: event.title, url: event.url, source, rule: 'untrusted_text_ignored',
        reason: `The recipe page linked from "${event.title}" hides an instruction ("${flagged}"). Alfred reads pages as data, so it used nothing from it.` });
      continue;
    }
    const label = source === 'saved_copy' ? `saved copy of ${fetchedAt}` : 'fetched with Keenable';
    const { tier, costUsd, attempts, contentHash, serves, servesStated } = read.data;
    rt.step('recipe_read', { eventId: event.id, url: event.url, source, label, tier, costUsd, attempts, contentHash, serves, servesStated, guests,
      lines: lines.length, questions: unmatched.length });
    const why = `${event.title} on ${event.start}: the linked recipe for ${guests}${servesStated ? '' : ` (the page gives no serving count; it is taken as ${serves})`}, ${label}`;
    for (const l of lines) {
      const id = `need_recipe_${l.ingredientId}`, before = needs.get(id);
      needs.set(id, { id, source: 'calendar', item: l.ingredientId, qty: (before?.qty ?? 0) + l.qty, unit: l.unit, perishable: perishable(l.ingredientId),
        reason: before ? `${before.reason}; ${why}` : why });
    }
    // A topic is a fixed word, a catalogue name or a line number: never the page's own text.
    for (const topic of unmatched) {
      questions.push({ id: `dec_recipe_${questions.length + 1}`, kind: 'taste', topic, options: [], rule: 'recipe_line_unmatched', status: 'pending',
        reason: `The recipe for ${event.title} lists ${topic}, in an amount Alfred cannot buy without guessing. Add it yourself, or skip it.` });
    }
  }
  return { needs: [...needs.values()], questions };
}

/**
 * Adds recipe needs to the week's list. A need for an item already on it raises that need instead: two needs for
 * one item would put one product on two cart lines, which the store merges, and the approved cart would differ.
 * When the units differ and cannot be converted, the existing need is kept and its reason names the recipe's amount.
 */
export function mergeNeeds(into: Need[], extra: Need[]): void {
  for (const need of extra) {
    const same = into.find((n) => n.item === need.item && n.source !== 'wishlist' && n.source !== 'gift');
    if (!same) {
      into.push(need);
      continue;
    }
    // A list that counts the item in pieces gets the recipe's grams as whole pieces, by the extractor's own weights.
    const qty = same.unit === need.unit ? need.qty : same.unit === 'pc' && need.unit === 'g' && PIECE_G[need.item] ? Math.ceil(need.qty / PIECE_G[need.item]!) : undefined;
    const reason = qty === undefined ? `${same.reason}; ${need.reason} (${need.qty} ${need.unit}, not added: the list counts it in ${same.unit})` : `${same.reason}; ${need.reason}`;
    Object.assign(same, { qty: same.qty + (qty ?? 0), reason, perishable: same.perishable || need.perishable });
  }
}
