// Online market prices for the worker. The tool reaches Treg only through the gateway, which holds
// the token; the reply is cut down to numbers here, so no shop text reaches the trace or a model.
import { z } from 'zod';
import { ToolError } from '../core/errors.ts';
import type { ToolOutcome } from '../core/runner.ts';
import type { ToolSpec } from '../core/tools.ts';
import { dealVsMarket, marketPrices, type Market, type MarketVerdict } from '../domain/market.ts';
import { DealHit, type Signal } from '../domain/signals.ts';
import type { GatewayClient } from '../proc/gatewayclient.ts';

const Reply = z.object({
  source: z.enum(['live', 'snapshot', 'none']), costUsd: z.number().nonnegative(),
  costClamped: z.literal(true).optional(), sample: z.literal(true).optional(),
  recordedAt: z.string().optional(), label: z.string().optional(), fallback: z.string().optional(), body: z.unknown().optional(),
});
const Checked = Reply.omit({ body: true }).extend({ market: z.object({ offers: z.number(), medianInr: z.number(), lowestInr: z.number() }).optional() });

/** `treg.shopping`: Google Shopping prices for a query. The gateway retries and falls back itself. */
export function tregTools(gw: Pick<GatewayClient, 'call'>): ToolSpec[] {
  return [{
    name: 'treg.shopping', kind: 'read', dependency: 'treg', description: 'online prices for a product, through Treg',
    args: z.object({ query: z.string().trim().min(1).max(120) }).strict(), retries: 0, timeoutMs: 20_000,
    execute: async ({ query }: { query: string }, ctx): Promise<z.infer<typeof Checked>> => {
      const { body, ...meta } = Reply.parse(await gw.call('treg.serper.google.serp.shopping', { q: query, gl: 'in', hl: 'en', num: 40 }, ctx.signal));
      return { ...meta, market: marketPrices(body, query) };
    },
  }];
}

type Call = (name: string, args: unknown, why: string) => Promise<ToolOutcome>;
export type MarketCheck = MarketVerdict & Market & { label?: string; sample?: true };

/** A refusal that stops the run (abort, lost lease, kill, pause; the gateway's run-state refusal names no rule), never "no market check". */
const stopsRun = ({ code, details }: { code: string; details?: Record<string, unknown> }) => code === 'ABORTED' || code === 'NO_LEASE'
  || (code === 'POLICY_DENIED' && (details?.rule === undefined || ['kill_switch', 'run_paused', 'run_not_active'].includes(String(details.rule))));

/**
 * Rule `deal_vs_market` for a deal signal. Undefined when there is nothing to judge (not a deal, no
 * query, or no market data): the deal is then handled as before, recorded as "no market check".
 * Throws when the run is stopped, so a killed run never goes on to order.
 */
export async function marketCheck(rt: { step: (title: string, data: Record<string, unknown>) => void }, call: Call, signal: Signal): Promise<MarketCheck | undefined> {
  const deal = signal.kind === 'deal_hit' ? DealHit.safeParse(signal.data).data : undefined;
  if (!deal) return undefined;
  const unchecked = (why: Record<string, unknown>) => { rt.step('market_unchecked', { signalId: signal.id, rule: 'deal_vs_market', reason: 'no market check', ...why }); return undefined; };
  if (!deal.query) return unchecked({ cause: 'no_query' });
  const r = await call('treg.shopping', { query: deal.query }, `check ${deal.query} prices online before a mid-week order`);
  if (!r.ok && stopsRun(r.error)) throw new ToolError(r.error.code, r.error.message, r.error.details);
  const checked = r.ok ? Checked.safeParse(r.result).data : undefined;
  const market = checked?.market;
  if (!market) return unchecked(r.ok ? { source: checked?.source } : { code: r.error.code });
  // A snapshot always says so ("snapshot from <date>"), and hand-written prices say they are sample data.
  const label = checked.source === 'snapshot' ? checked.label : undefined;
  const verdict = { ...dealVsMarket(deal.price, market, checked.sample ? 'sample' : checked.source === 'snapshot' ? 'snapshot' : 'live'), ...market, ...(label && { label }), ...(checked.sample && { sample: true as const }) };
  rt.step('deal_vs_market', { signalId: signal.id, rule: 'deal_vs_market', price: deal.price, ...verdict, source: checked.source, costUsd: checked.costUsd, costClamped: checked.costClamped });
  return verdict;
}
