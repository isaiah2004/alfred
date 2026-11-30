// The gateway's research port for the front page: one Keenable search per interest, read-only. It holds the key,
// caps calls and cost per run and per day, and maps the reply to typed results here, so no web text leaves it.
import { z } from 'zod';
import { keenableKey } from '../config.ts';
import { CLOCK_MARK, followClock } from '../core/clock.ts';
import type { Db } from '../core/db.ts';
import { ToolError, asToolError } from '../core/errors.ts';
import { withTimeout } from '../core/reliability.ts';
import { readJson } from '../core/util.ts';
import { ResearchArgs, mapHits, researchQuery, type Mapped } from '../domain/research.ts';
import { KEENABLE_API } from './recipeport.ts';

const SEARCH_TIMEOUT_MS = 5000;
const MAX_REPLY_BYTES = 200_000;
/** Keenable's keyed price per search: reserved before each call, and counted when a reply reports none. */
export const KEYED_SEARCH_USD = 0.004;
export const RESEARCH_CAPS = { run: { calls: 6, usd: 0.03 }, day: { calls: 30, usd: 0.15 } };
const DAY_KEY = 'research_day_spend';

const Reply = z.object({ results: z.array(z.unknown()).max(50), usage: z.object({ cost: z.object({ amount: z.number().nonnegative() }) }).optional() });
const Spend = z.object({ day: z.string(), calls: z.number().int().nonnegative(), usd: z.number().nonnegative() });
type Spend = z.infer<typeof Spend>;

export interface ResearchCtx { db: Pick<Db, 'getControl' | 'setControl'> & { addCost: (runId: string, usd: number) => unknown }; runId: string; signal: AbortSignal; admit: () => void }
export type ResearchReply = Mapped & { query: string; tools: string[]; costUsd: number };

let shared: ResearchPort | undefined;
/** The gateway process's one port, so the run caps hold across calls: live only with --live and a key, else every search is refused. */
export function researchPort(live: boolean): ResearchPort {
  return (shared ??= new ResearchPort({ fetch: live ? fetch : undefined, apiKey: keenableKey() }));
}

export class ResearchPort {
  private runs = new Map<string, Spend>();
  private o: { fetch?: typeof fetch; apiKey?: string; caps?: typeof RESEARCH_CAPS; now?: () => number };

  constructor(o: ResearchPort['o']) { this.o = o; }

  /** Admits the run, reserves one search at its top price against both caps, then sends it with no redirects. */
  async search(ctx: ResearchCtx, args: unknown): Promise<ResearchReply> {
    const parsed = ResearchArgs.safeParse(args);
    if (!parsed.success) throw new ToolError('INVALID_ARGS', 'expected { interest, city }');
    const { fetch: get, apiKey } = this.o;
    if (!get || !apiKey) throw new ToolError('POLICY_DENIED', 'research_live: research needs --live and KEENABLE_API_KEY', { rule: 'research_live' });
    ctx.admit();
    const day = new Date((this.o.now ?? followClock(() => ctx.db.getControl(CLOCK_MARK)).now)()).toISOString().slice(0, 10);
    this.book(ctx, day, KEYED_SEARCH_USD, true);
    const query = researchQuery(parsed.data.interest, parsed.data.city);
    let costUsd = KEYED_SEARCH_USD;
    try {
      const reply = await withTimeout(SEARCH_TIMEOUT_MS, ctx.signal, async (s) => {
        const res = await get(`${KEENABLE_API}/search`, {
          method: 'POST', signal: s, redirect: 'error', body: JSON.stringify({ query, max_results: 10 }),
          headers: { 'content-type': 'application/json', 'x-keenable-title': 'Alfred', 'x-api-key': apiKey },
        }).catch((e: unknown) => { throw s.aborted ? asToolError(s.reason) : new ToolError('UNAVAILABLE', `Keenable unreachable: ${e instanceof Error ? e.name : 'error'}`); });
        if (!res.ok) { await res.body?.cancel(); throw new ToolError(res.status === 429 || res.status >= 500 ? 'UNAVAILABLE' : 'NOT_FOUND', `Keenable answered ${res.status}`); }
        const body = Reply.safeParse(await readJson(res.body as AsyncIterable<Uint8Array> | null, MAX_REPLY_BYTES, 'INTERNAL', 'Keenable reply'));
        if (!body.success) throw new ToolError('INTERNAL', 'Keenable reply is not a search result');
        return body.data;
      });
      costUsd = Math.min(reply.usage?.cost.amount ?? KEYED_SEARCH_USD, KEYED_SEARCH_USD);
      return { ...mapHits(reply.results, parsed.data.interest, parsed.data.city), query, tools: ['keenable.search'], costUsd };
    } catch (e) {
      // A 4xx or unreadable reply is not billed; a timeout or dropped connection may have been, so it counts at the top price.
      if (['NOT_FOUND', 'INTERNAL'].includes(asToolError(e).code)) costUsd = 0;
      throw e;
    } finally {
      this.book(ctx, day, costUsd - KEYED_SEARCH_USD, false);
      if (costUsd > 0) ctx.db.addCost(ctx.runId, costUsd);
    }
  }

  /**
   * Adds `usd` (and a call, when `reserve`) to the run's and the day's spend. A reservation past either cap is refused
   * before anything is sent; an unreadable day's spend counts as the cap reached.
   */
  private book({ db, runId }: ResearchCtx, day: string, usd: number, reserve: boolean): void {
    const caps = this.o.caps ?? RESEARCH_CAPS;
    let stored: Spend | undefined;
    try { const raw = db.getControl(DAY_KEY); stored = raw === undefined ? undefined : Spend.parse(JSON.parse(raw)); } catch { stored = { day, calls: Infinity, usd: Infinity }; }
    const today = stored?.day === day ? stored : { day, calls: 0, usd: 0 };
    const run = this.runs.get(runId) ?? { day, calls: 0, usd: 0 };
    const add = (s: Spend): Spend => ({ day, calls: s.calls + (reserve ? 1 : 0), usd: Math.max(0, s.usd + usd) });
    for (const [name, s, cap] of [['run', run, caps.run], ['day', today, caps.day]] as const) {
      if (reserve && (add(s).calls > cap.calls || add(s).usd > cap.usd)) {
        throw new ToolError('CAP_EXCEEDED', `research_cap_${name}: ${s.calls} searches, $${s.usd.toFixed(4)} this ${name}`, { rule: `research_cap_${name}` });
      }
    }
    this.runs.set(runId, add(run));
    if (Number.isFinite(today.calls)) db.setControl(DAY_KEY, JSON.stringify(add(today)));
  }
}
