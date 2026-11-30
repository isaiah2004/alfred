import { z } from 'zod';
import { ToolError, asToolError } from '../core/errors.ts';

const Reply = z.object({
  ok: z.boolean(),
  result: z.unknown().optional(),
  error: z.object({ code: z.string(), message: z.string(), details: z.record(z.string(), z.unknown()).optional() }).optional(),
});

/** Ids, enums and short codes only: no free text from a store or calendar can reach a model prompt. */
const SafeWord = z.string().regex(/^[A-Za-z0-9_.:-]{1,64}$/);
/** A request to the gateway's model: pick one of `choices` for `task` from `facts`. */
export const ModelAsk = z.object({
  task: SafeWord,
  facts: z.record(SafeWord, z.union([z.number(), z.boolean(), SafeWord, z.array(SafeWord).max(16)]))
    .refine((f) => Object.keys(f).length <= 16, 'at most 16 facts'),
  choices: z.array(SafeWord).min(1).max(8),
}).strict();
export type ModelAsk = z.infer<typeof ModelAsk>;
export const ModelAnswer = z.object({ choice: z.string(), costUsd: z.number().nonnegative() });

/** A worker's only way to a store, model or web page: loopback HTTP to the gateway with this run's capability. No credentials. */
export class GatewayClient {
  private url: string;
  private headers: Record<string, string>;

  constructor(url: string, runId: string, capability: string) {
    this.url = url;
    this.headers = { 'content-type': 'application/json', 'x-alfred-run': runId, 'x-alfred-capability': capability };
  }

  /** Calls `<store>.<capability>`; throws the gateway's ToolError on refusal. */
  call(tool: string, args: Record<string, unknown>, signal: AbortSignal, approvalToken?: string): Promise<unknown> {
    return this.post('/call', { tool, args, approvalToken }, signal);
  }

  /** Asks the gateway's model; throws the gateway's ToolError on refusal. */
  async choose(ask: ModelAsk, signal: AbortSignal): Promise<z.infer<typeof ModelAnswer>> {
    return ModelAnswer.parse(await this.post('/model', ask, signal));
  }

  /** Asks the gateway to read a recipe page; only its extraction (ids and numbers) comes back. */
  recipe(args: { url: string; guests: number }, signal: AbortSignal): Promise<unknown> {
    return this.post('/recipe', args, signal);
  }

  /** Asks the gateway to plan an occasion; only typed plans (or `keyless`) come back. */
  occasionPlan(args: unknown, signal: AbortSignal): Promise<unknown> {
    return this.post('/occasion-plan', args, signal);
  }

  private async post(path: string, body: unknown, signal: AbortSignal): Promise<unknown> {
    let reply: z.infer<typeof Reply>;
    try {
      const res = await fetch(`${this.url}${path}`, { method: 'POST', headers: this.headers, body: JSON.stringify(body), signal });
      reply = Reply.parse(await res.json());
    } catch (e) {
      if (signal.aborted) throw new ToolError('ABORTED', 'gateway call aborted');
      // A refused connection means the request never left, so a write is known not to have happened.
      const refused = (e as { cause?: { code?: unknown } }).cause?.code === 'ECONNREFUSED';
      throw new ToolError('UNAVAILABLE', `gateway unreachable: ${e instanceof Error ? e.message : String(e)}`, refused ? { sent: false } : {});
    }
    if (!reply.ok) throw asToolError(reply.error);
    return reply.result;
  }
}
