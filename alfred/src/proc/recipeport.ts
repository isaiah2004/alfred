// The gateway's recipe reader. It fetches a linked page with Keenable and quarantines the text right here
// (injection scan, then the deterministic extractor), so only ids and numbers leave this file.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { keenableKey } from '../config.ts';
import { ToolError, asToolError } from '../core/errors.ts';
import { retry, withTimeout } from '../core/reliability.ts';
import { readJson } from '../core/util.ts';
import { parseNutrition } from '../domain/nutrition.ts';
import { RecipeArgs, SavedCopy, extractRecipe, scaleLines, type CatalogueItem, type Extraction, type RecipeReading } from '../domain/recipe.ts';

export const KEENABLE_API = 'https://api.keenable.ai/v1';
const FETCH_TIMEOUT_MS = 6000;
const FETCH_RETRIES = 2;
/** Keenable's standard keyed price per page, used when a reply reports none. Keyless calls are free. */
const KEYED_PAGE_USD = 0.004;
const MAX_PAGE_CHARS = 200_000;
/** A reply is read only this far: a page's characters as UTF-8, plus its JSON. */
const MAX_REPLY_BYTES = 1_000_000;

const Usage = z.object({ cost: z.object({ amount: z.number().nonnegative() }) }).optional();
const Reply = z.object({
  results: z.array(z.object({ content: z.string().max(MAX_PAGE_CHARS).optional(), error: z.object({ code: z.string() }).optional(), usage: Usage })).min(1),
  usage: Usage,
});

export interface RecipePortOptions {
  /** Given only with --live. Without it, pages come from the saved copies alone. */
  fetch?: typeof fetch;
  /** KEENABLE_API_KEY, read through config.ts. Without it the keyless tier is used. */
  apiKey?: string;
  /** Holds nutrition.json (the catalogue) and recipes/*.json (the saved copies). */
  dataDir: string;
  addCost: (runId: string, usd: number) => void;
  now?: () => number;
  random?: () => number;
}

/** The gateway's reader: real fetches only with --live, the key from config, costs on the run's row. */
export function recipePort(o: { live: boolean; storesPath: string }, db: { addCost: (runId: string, usd: number) => void }): RecipePort {
  return new RecipePort({ fetch: o.live ? fetch : undefined, apiKey: keenableKey(), dataDir: dirname(o.storesPath), addCost: (id, usd) => db.addCost(id, usd) });
}

/** Reads recipe pages for leased runs: one Keenable fetch with a deadline and retries, else the saved copy. */
export class RecipePort {
  private o: RecipePortOptions;

  constructor(o: RecipePortOptions) {
    this.o = o;
  }

  catalogue(): CatalogueItem[] {
    return parseNutrition(JSON.parse(readFileSync(join(this.o.dataDir, 'nutrition.json'), 'utf8')));
  }

  /**
   * One page through Keenable and the quarantine. `onAttempt` runs before every attempt and may refuse it.
   * 429, 5xx, timeouts and a dropped connection are retried; 402 and other 4xx are not. A redirect is an error.
   */
  async fetchPage(url: string, signal: AbortSignal, onAttempt: () => void = () => {}): Promise<{ extraction: Extraction; costUsd: number }> {
    const { fetch: get, apiKey } = this.o;
    if (!get) throw new ToolError('UNAVAILABLE', 'fetching a page needs --live', { sent: false });
    const reply = await retry(() => withTimeout(FETCH_TIMEOUT_MS, signal, async (s) => {
      onAttempt();
      let res: Response;
      try {
        res = await get(`${KEENABLE_API}/fetch${apiKey ? '' : '/public'}`, {
          method: 'POST', signal: s, redirect: 'error', body: JSON.stringify({ urls: [url] }),
          headers: { 'content-type': 'application/json', 'x-keenable-title': 'Alfred', ...(apiKey && { 'x-api-key': apiKey }) },
        });
      } catch (e) {
        if (s.aborted) throw asToolError(s.reason);
        throw new ToolError('UNAVAILABLE', `Keenable unreachable: ${e instanceof Error ? e.name : 'error'}`);
      }
      if (res.status === 429 || res.status >= 500) throw new ToolError('UNAVAILABLE', `Keenable answered ${res.status}`);
      if (!res.ok) throw new ToolError('NOT_FOUND', `Keenable answered ${res.status}`);
      // Node's web streams are async iterable; the DOM types do not say so.
      const parsed = Reply.safeParse(await readJson(res.body as AsyncIterable<Uint8Array> | null, MAX_REPLY_BYTES, 'INTERNAL', 'Keenable reply'));
      if (!parsed.success) throw new ToolError('INTERNAL', 'Keenable reply is not a fetch result');
      return parsed.data;
    }), { retries: FETCH_RETRIES, baseMs: 200, maxMs: 2000, signal, random: this.o.random });
    const page = reply.results[0]!;
    if (page.content === undefined) throw new ToolError('NOT_FOUND', `page unreadable: ${page.error?.code ?? 'no content'}`);
    // Failed calls are never billed, so only a page that came back carries a cost.
    const costUsd = apiKey ? page.usage?.cost.amount ?? reply.usage?.cost.amount ?? KEYED_PAGE_USD : 0;
    return { extraction: extractRecipe(page.content, this.catalogue()), costUsd };
  }

  /**
   * The gateway's /recipe endpoint. `admit` re-checks the lease and run state before anything is sent and again
   * before every retry; a refusal ends the read. Any other fetch failure but an abort falls back to the saved copy.
   */
  async read(runId: string, body: unknown, signal: AbortSignal, admit: () => void): Promise<RecipeReading> {
    const args = RecipeArgs.safeParse(body);
    if (!args.success) throw new ToolError('INVALID_ARGS', 'expected { url, guests }');
    const { url, guests } = args.data;
    admit();
    let attempts = 0;
    let refused: unknown;
    let fetched: Awaited<ReturnType<RecipePort['fetchPage']>> | undefined;
    let fetchError: string | undefined;
    if (this.o.fetch) {
      const gate = () => { try { admit(); } catch (e) { refused = e; throw e; } attempts++; };
      try {
        fetched = await this.fetchPage(url, signal, gate);
      } catch (e) {
        if (refused !== undefined) throw refused;
        if (signal.aborted) throw asToolError(signal.reason);
        fetchError = `${asToolError(e).code}: ${asToolError(e).message}`;
      }
    }
    // A revoked lease records nothing more on the run.
    if (signal.aborted) throw asToolError(signal.reason);
    const costUsd = fetched?.costUsd ?? 0;
    this.o.addCost(runId, costUsd);
    const copy = fetched ? { ...fetched.extraction, url, fetchedAt: new Date((this.o.now ?? Date.now)()).toISOString().slice(0, 10) } : this.saved(url);
    if (!copy) throw new ToolError('NOT_FOUND', `recipe page not fetched${fetchError ? ` (${fetchError})` : ''} and no saved copy of it`);
    const tier = !this.o.fetch ? 'offline' : this.o.apiKey ? 'keyed' : 'keyless';
    return { ...copy, lines: scaleLines(copy.lines, copy.serves, guests), guests, source: fetched ? 'keenable' : 'saved_copy',
      tier, costUsd, attempts, ...(fetchError && { fetchError }) };
  }

  /** The committed extraction for `url`, from recipes/*.json. */
  private saved(url: string): SavedCopy | undefined {
    const dir = join(this.o.dataDir, 'recipes');
    const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json')).sort() : [];
    return files.map((f) => SavedCopy.parse(JSON.parse(readFileSync(join(dir, f), 'utf8')))).find((c) => c.url === url);
  }
}
