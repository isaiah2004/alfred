// How a store's MCP replies become Alfred's data and errors.
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { ErrorCode, McpError, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { TOOL_ERROR_CODES, ToolError } from '../core/errors.ts';
import { storeCart } from '../domain/cart.ts';
import { CartLine, type StoreCart } from '../domain/schemas.ts';

const Envelope = z.object({ success: z.boolean(), data: z.unknown().optional(), error: z.object({ code: z.string().optional(), message: z.string() }).optional() });
const RawCart = z.object({ items: z.array(z.record(z.string(), z.unknown())) });
const RawOrder = z.looseObject({ status: z.union([z.string(), z.object({ statusMessage: z.string() })]) });

/** Turns any store's cart reply into the shared shape. One unreadable line fails the whole read. */
export function toStoreCart(storeId: string, raw: unknown): StoreCart {
  const lines = RawCart.safeParse(raw).data?.items.map((i) => CartLine.safeParse({
    storeId, productId: i.spinId ?? i.productId, name: i.itemName ?? i.title ?? i.name,
    qty: i.quantity ?? i.qty, unitPrice: i.discountedFinalPrice ?? i.unitPrice ?? i.price,
  }));
  if (!lines || lines.some((l) => !l.success)) throw new ToolError('INTERNAL', `${storeId} returned a malformed cart`);
  return storeCart(storeId, lines.map((l) => l.data!));
}

/** An order reply with `status` as one lower-case string, whichever shape the store uses. */
export function toOrderStatus(storeId: string, raw: unknown): Record<string, unknown> {
  const order = RawOrder.safeParse(raw).data;
  if (!order) throw new ToolError('INTERNAL', `${storeId} returned an order without a status`);
  const status = typeof order.status === 'string' ? order.status : order.status.statusMessage;
  return { ...order, status: status.trim().toLowerCase() };
}

/** The data of a store tool reply, or the ToolError it refused with. */
export function unwrap(res: CallToolResult): unknown {
  const text = res.content?.[0]?.type === 'text' ? res.content[0].text : '';
  let body: unknown = res.structuredContent;
  if (body === undefined) {
    try { body = JSON.parse(text); } catch { body = text; /* a plain-text reply */ }
  }
  const env = Envelope.safeParse(body).data;
  if (res.isError || env?.success === false) {
    const code = TOOL_ERROR_CODES.find((c) => c === env?.error?.code) ?? 'INTERNAL';
    throw new ToolError(code, env?.error?.message ?? (text || 'the store refused the call'));
  }
  return env ? env.data : body;
}

/** One store tool call through `client`: its data, or the ToolError it failed with. */
export async function callStore(client: Client, name: string, args: Record<string, unknown>, signal: AbortSignal, timeoutMs: number): Promise<unknown> {
  let res;
  try {
    res = await client.callTool({ name, arguments: args }, undefined, { signal, timeout: timeoutMs });
  } catch (e) {
    throw upstreamError(e, signal);
  }
  return unwrap(res as CallToolResult);
}

/** Why a store request failed. A revoked lease wins over whatever the transport reported. */
export function upstreamError(e: unknown, signal: AbortSignal): ToolError {
  if (signal.aborted) return new ToolError('ABORTED', 'lease revoked: store call cancelled');
  if (e instanceof McpError && e.code === ErrorCode.RequestTimeout) return new ToolError('TIMEOUT', e.message);
  return new ToolError('UNAVAILABLE', `store call failed: ${e instanceof Error ? e.message : String(e)}`);
}
