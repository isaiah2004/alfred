/**
 * Mock Instamart MCP server (streamable HTTP, stateless), mirroring the tool names of Swiggy's
 * official Instamart MCP. Standalone: node src/stores/instamart/server.ts [--port 4318]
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
import { seededRandom, sha256, sleep } from '../../core/util.ts';
import { loadCatalog } from './catalog.ts';
import { InstamartState } from './state.ts';
import { InstamartStore } from './store.ts';

const MAX_BODY_BYTES = 64 * 1024;
const HANG_MS = 30_000;

const rate = z.number().min(0).max(1).default(0);
const delay = z.number().nonnegative();
const Chaos = z.object({
  op: z.literal('chaos'),
  seed: z.number().int().default(1),
  /** Probability a request fails with 503. */
  failRate: rate,
  /** Probability a request stalls for HANG_MS, past a client's timeout. */
  hangRate: rate,
  latencyMs: z.tuple([delay, delay]).default([0, 0]),
});
const AdminOp = z.discriminatedUnion('op', [
  z.object({ op: z.literal('set_price'), spinId: z.string(), value: z.number().nonnegative() }),
  z.object({ op: z.literal('set_stock'), spinId: z.string(), value: z.number().int().nonnegative() }),
  Chaos,
]);

const id = z.string().min(1);
const optional = z.string().optional();
const count = z.number().int().nonnegative();

function buildMcp(store: InstamartStore): McpServer {
  const mcp = new McpServer({ name: 'mock-instamart', version: '1.0.0' });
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
  tool('get_addresses', 'read', 'List saved delivery addresses.', {}, () => store.getAddresses());
  tool('create_address', 'write', 'Create a delivery address.', { fullAddress: id, addressLine: id, addressLine2: z.string(), city: id, postalCode: id, addressCategory: id, addressTag: optional, locality: optional, userName: id, userPhone: id }, (a) => store.createAddress(a));
  tool('delete_address', 'irreversible', 'Delete a saved address. Permanent.', { addressId: id }, (a) => store.deleteAddress(a));
  tool('search_products', 'read', 'Search products with variations.', { query: z.string(), addressId: optional, offset: count.optional() }, (a) => store.searchProducts(a));
  tool('your_go_to_items', 'read', 'Frequently ordered items.', { addressId: id }, (a) => store.goToItems(a));
  tool('get_cart', 'read', 'Get the current cart.', {}, () => store.getCart());
  tool('update_cart', 'write', 'Replaces the entire cart.', { selectedAddressId: optional, items: z.array(z.object({ spinId: id, skuId: id, quantity: count })) }, (a) => store.updateCart(a));
  tool('clear_cart', 'write', 'Empty the cart.', {}, () => store.clearCart());
  tool('get_payment_options', 'read', 'Payment methods.', {}, () => store.getPaymentOptions());
  tool('checkout', 'irreversible', 'Place the order and pay. Get explicit user confirmation first.', { addressId: id, paymentMethod: optional }, (a) => store.checkout(a));
  tool('check_payment_status', 'read', 'Payment status.', { paasId: id, orderId: optional }, (a) => store.checkPaymentStatus(a));
  tool('confirm_order', 'irreversible', 'Confirm a UPI order.', { orderId: id, paasId: optional }, (a) => store.confirmOrder(a));
  tool('get_orders', 'read', 'Recent orders.', { count: count.optional() }, (a) => store.getOrders(a));
  tool('track_order', 'read', 'Track an order.', { orderId: id, lat: z.number(), lng: z.number() }, (a) => store.trackOrder(a));
  tool('get_delivery_status', 'read', 'Delivery ETA.', { orderId: id, addressId: id }, (a) => store.getDeliveryStatus(a));
  tool('report_error', 'write', 'Report an error to support.', { tool: id, errorMessage: z.string() }, (a) => store.reportError(a));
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
  const catalog = loadCatalog(o.catalogPath ?? join(ROOT, 'data', 'catalog', 'instamart.json'));
  const state = new InstamartState(o.dbPath);
  const store = new InstamartStore(state, catalog, o.now);
  const stopping = new AbortController();
  let chaos = Chaos.parse({ op: 'chaos' });
  let random = seededRandom(chaos.seed);

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.url === '/admin' && req.method === 'POST') {
      if (!secretOk(req.headers['x-admin-token'], `${o.token}:admin`)) return reply(res, 401, 'Unauthenticated');
      const op = AdminOp.safeParse(await readJson(req));
      if (!op.success) return reply(res, 400, 'invalid admin operation');
      if (op.data.op === 'set_price') store.setPrice(op.data.spinId, op.data.value);
      else if (op.data.op === 'set_stock') store.setStock(op.data.spinId, op.data.value);
      else {
        chaos = op.data;
        random = seededRandom(chaos.seed);
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
      return;
    }
    if (req.url !== '/mcp') return reply(res, 404, 'Not found');
    if (!secretOk(req.headers.authorization, `Bearer ${o.token}`)) return reply(res, 401, 'Unauthenticated');
    // Stateless server: there is no stream to GET and no session to DELETE.
    if (req.method !== 'POST') return reply(res, 405, 'Method not allowed');
    const [low, high] = chaos.latencyMs;
    if (high > 0) await sleep(low + random() * (high - low), stopping.signal);
    const roll = random();
    if (roll < chaos.hangRate) await sleep(HANG_MS, stopping.signal);
    else if (roll < chaos.hangRate + chaos.failRate) return reply(res, 503, 'Upstream unavailable');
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
        stopping.abort();
        server.close(() => {
          state.close();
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
    const { port } = await start({ port: Number(values.port), token: process.env.MOCK_INSTAMART_TOKEN ?? '', dbPath: join(ROOT, 'var', 'alfred-instamart.db') });
    process.stdout.write(`mock Instamart MCP listening on http://127.0.0.1:${port}/mcp\n`);
  } catch (e) {
    process.stderr.write(`mock Instamart failed to start: ${asToolError(e).message}\n`);
    process.exitCode = 1;
  }
}
