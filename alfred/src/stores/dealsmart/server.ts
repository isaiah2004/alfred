/**
 * Mock DealsMart MCP server (streamable HTTP, stateless).
 * Standalone: node src/stores/dealsmart/server.ts [--port 4319]
 */
import { timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { loadEnv, ROOT } from '../../config.ts';
import { asToolError, ToolError } from '../../core/errors.ts';
import { sha256 } from '../../core/util.ts';
import { loadCatalog } from './catalog.ts';
import { DealsMartState } from './state.ts';

// The HTTP host below mirrors the Instamart one on purpose: one store never imports another.
const MAX_BODY_BYTES = 64 * 1024;

const id = z.string().min(1);
const AdminOp = z.object({ op: z.literal('set_price'), productId: id, value: z.number().positive() });

function buildMcp(store: DealsMartState): McpServer {
  const mcp = new McpServer({ name: 'mock-dealsmart', version: '1.0.0' });
  function tool<S extends z.ZodRawShape>(name: string, kind: 'read' | 'write' | 'irreversible', description: string, shape: S, run: (args: z.infer<z.ZodObject<S>>) => unknown) {
    const schema = z.object(shape);
    const annotations = { readOnlyHint: kind === 'read', destructiveHint: kind === 'irreversible' };
    mcp.registerTool(name, { description, inputSchema: schema, annotations }, async (args: unknown) => {
      try {
        const out = { success: true, data: run(schema.parse(args)) };
        return { content: [{ type: 'text' as const, text: JSON.stringify(out) }], structuredContent: out };
      } catch (e) {
        const { code, message } = asToolError(e);
        return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify({ success: false, error: { code, message } }) }] };
      }
    });
  }
  tool('search_deals', 'read', 'Search deals, with price history, delivery days and stock.', { query: z.string().trim().min(1), category: z.string().optional() }, (a) => store.search(a));
  tool('get_cart', 'read', 'Get the current cart.', {}, () => store.getCart());
  tool('update_cart', 'write', 'Replaces the entire cart.', { items: z.array(z.object({ productId: id, quantity: z.number().int().positive() })) }, (a) => store.updateCart(a));
  tool('clear_cart', 'write', 'Empty the cart.', {}, () => store.clearCart());
  tool('place_order', 'irreversible', 'Place the order and pay. Get explicit user confirmation first.', {}, () => store.placeOrder());
  tool('order_status', 'read', 'Status of an order.', { orderId: id }, (a) => store.orderStatus(a));
  return mcp;
}

/** Constant-time check; hashing first gives both sides the same length. */
function secretOk(given: string | string[] | undefined, expected: string): boolean {
  return typeof given === 'string' && timingSafeEqual(Buffer.from(sha256(given)), Buffer.from(sha256(expected)));
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  // An oversized body is drained but not kept, so the client still gets a reply.
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size <= MAX_BODY_BYTES) chunks.push(chunk);
  }
  if (size > MAX_BODY_BYTES) throw new ToolError('INVALID_ARGS', 'request body too large');
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new ToolError('INVALID_ARGS', 'request body is not JSON');
  }
}

function reply(res: ServerResponse, status: number, message: string): void {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message }, id: null }));
}

/** Serves the store on 127.0.0.1; only callers holding `token` reach it. Port 0 picks a free port. */
export async function start(o: { port: number; token: string; dbPath: string; catalogPath?: string; now?: () => number }): Promise<{ port: number; close(): Promise<void> }> {
  if (!o.token) throw new ToolError('INVALID_ARGS', 'a store token is required');
  const store = new DealsMartState(o.dbPath, loadCatalog(o.catalogPath ?? join(ROOT, 'data', 'catalog', 'deals.json')), o.now);

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.url === '/admin' && req.method === 'POST') {
      if (!secretOk(req.headers['x-admin-token'], `${o.token}:admin`)) return reply(res, 401, 'Unauthenticated');
      const op = AdminOp.safeParse(await readJson(req));
      if (!op.success) return reply(res, 400, 'invalid admin operation');
      store.setPrice(op.data.productId, op.data.value);
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
      return;
    }
    if (req.url !== '/mcp') return reply(res, 404, 'Not found');
    if (!secretOk(req.headers.authorization, `Bearer ${o.token}`)) return reply(res, 401, 'Unauthenticated');
    // Stateless server: there is no stream to GET and no session to DELETE.
    if (req.method !== 'POST') return reply(res, 405, 'Method not allowed');
    const body = await readJson(req);
    const mcp = buildMcp(store);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    // Closing a finished per-request server cannot lose anything.
    res.on('close', () => void mcp.close().catch(() => {}));
    await mcp.connect(transport);
    await transport.handleRequest(req, res, body);
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((e: unknown) => {
      const { code, message } = asToolError(e);
      if (!res.headersSent) reply(res, code === 'INTERNAL' ? 500 : 400, message);
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(o.port, '127.0.0.1', resolve);
  });
  const address = server.address();
  return {
    port: typeof address === 'object' && address ? address.port : o.port,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          store.close();
          resolve();
        });
        server.closeAllConnections();
      }),
  };
}

if (import.meta.main) {
  loadEnv();
  const { values } = parseArgs({ options: { port: { type: 'string', default: '0' } } });
  try {
    const { port } = await start({ port: Number(values.port), token: process.env.MOCK_DEALSMART_TOKEN ?? '', dbPath: join(ROOT, 'var', 'alfred-dealsmart.db') });
    process.stdout.write(`mock DealsMart MCP listening on http://127.0.0.1:${port}/mcp\n`);
  } catch (e) {
    process.stderr.write(`mock DealsMart failed to start: ${asToolError(e).message}\n`);
    process.exitCode = 1;
  }
}
