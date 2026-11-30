// A gateway request's JSON body, read before any route runs: refused over the size cap or when it is not JSON.
import type { IncomingMessage } from 'node:http';
import { ToolError } from '../core/errors.ts';

const MAX_BODY_BYTES = 256_000;

export async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new ToolError('INVALID_ARGS', 'request body too large');
    chunks.push(chunk as Buffer);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new ToolError('INVALID_ARGS', 'request body is not JSON'); }
}
