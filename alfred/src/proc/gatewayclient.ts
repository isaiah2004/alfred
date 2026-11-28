import { z } from 'zod';
import { ToolError, asToolError } from '../core/errors.ts';

const Reply = z.object({
  ok: z.boolean(),
  result: z.unknown().optional(),
  error: z.object({ code: z.string(), message: z.string(), details: z.record(z.string(), z.unknown()).optional() }).optional(),
});

/** A worker's only way to a store: loopback HTTP to the gateway with this run's capability. No store credentials. */
export class GatewayClient {
  private url: string;
  private headers: Record<string, string>;

  constructor(url: string, runId: string, capability: string) {
    this.url = url;
    this.headers = { 'content-type': 'application/json', 'x-alfred-run': runId, 'x-alfred-capability': capability };
  }

  /** Calls `<store>.<capability>`; throws the gateway's ToolError on refusal. */
  async call(tool: string, args: Record<string, unknown>, signal: AbortSignal, approvalToken?: string): Promise<unknown> {
    let reply: z.infer<typeof Reply>;
    try {
      const res = await fetch(`${this.url}/call`, { method: 'POST', headers: this.headers, body: JSON.stringify({ tool, args, approvalToken }), signal });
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
