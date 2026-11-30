// The front page's live research, worker side. The search goes through the gateway, which holds the key and maps
// the reply to typed results; this side checks every card's link against what the search returned, again.
import { z } from 'zod';
import { ToolError, type ToolErrorCode } from '../core/errors.ts';
import type { ToolSpec } from '../core/tools.ts';
import { ResearchArgs, linkedOnly, type Mapped } from '../domain/research.ts';
import type { GatewayClient } from '../proc/gatewayclient.ts';
import type { Rt } from './jobs/dealwatch.ts';

const Reply = z.object({ query: z.string(), tools: z.array(z.string()), costUsd: z.number().nonnegative(), results: z.array(z.unknown()), returned: z.array(z.string()),
  dropped: z.array(z.object({ reason: z.enum(['flagged', 'untyped', 'link_not_in_results']), url: z.string().optional(), why: z.string() })) });

/** `research.search`: one read-only web search for an interest. No retries: a repeated search is billed twice. */
export function researchTool(gw: Pick<GatewayClient, 'call'>): ToolSpec {
  return { name: 'research.search', kind: 'read', dependency: 'keenable', description: 'search the web for one interest, through the gateway',
    args: ResearchArgs, timeoutMs: 8000, retries: 0, execute: (args, ctx) => gw.call('research.search', args, ctx.signal) };
}

/** A refusal that stops the run (abort, lost lease, kill, pause), never a fallback to the mock feed. */
const stopsRun = ({ code, details }: { code: string; details?: Record<string, unknown> }) => code === 'ABORTED' || code === 'NO_LEASE'
  || (code === 'POLICY_DENIED' && (details?.rule === undefined || ['kill_switch', 'run_paused', 'run_not_active'].includes(String(details.rule))));

/**
 * One interest's live results, traced as `interest_research` with the tools called and the cost, each dropped hit
 * as `card_dropped`. Undefined when the run has no live research, or the search failed: the mock feed is used then.
 */
export async function liveResults(rt: Rt & { readonly research?: boolean }, interest: string, city: string): Promise<Mapped['results'] | undefined> {
  if (rt.research !== true) return undefined;
  const r = await rt.call('research.search', { interest, city }, `look for ${interest} in ${city} this week`);
  if (!r.ok && stopsRun(r.error)) throw new ToolError(r.error.code as ToolErrorCode, r.error.message, (r.error as { details?: Record<string, unknown> }).details);
  const reply = r.ok ? Reply.safeParse(r.result).data : undefined;
  if (!reply) {
    await rt.step('interest_research', { interest, source: 'keenable', tools: ['keenable.search'], fallback: r.ok ? 'unreadable reply' : r.error.code });
    return undefined;
  }
  const checked = linkedOnly(reply.results, reply.returned);
  const dropped = [...reply.dropped, ...checked.dropped];
  await rt.step('interest_research', { interest, source: 'keenable', query: reply.query, tools: reply.tools, results: checked.results.length, dropped: dropped.length, costUsd: reply.costUsd });
  for (const d of dropped) await rt.step('card_dropped', { interest, card: d.reason === 'flagged' ? '(flagged)' : d.url ?? '(untyped)', reason: d.reason, why: d.why });
  return checked.results;
}
