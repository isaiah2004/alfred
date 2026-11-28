// A tiny MCP store for tests: real streamable HTTP, cart kept in memory. Same start() as a mock store.
import { writeFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';

const PRODUCTS = [
  { productId: 'dal', name: 'Toor dal 1kg', price: 180 },
  { productId: 'rice', name: 'Rice 1kg', price: 120 },
  { productId: 'milk', name: 'Milk 1l', price: 66 },
  { productId: 'oil', name: 'Oil 1l', price: 210 },
  { productId: 'atta', name: 'Atta 5kg', price: 260 },
  { productId: 'ghee', name: 'Ghee 5l', price: 3200 },
];

/** Knobs and counters for tests, shared by every fake store in this process. */
export const fake = { hold: false, dropWrites: false, writes: 0, cancelled: 0 };

const reply = (body: Record<string, unknown>, isError = false) =>
  ({ content: [{ type: 'text' as const, text: JSON.stringify(body) }], structuredContent: body, isError });
const ok = (data: unknown) => reply({ success: true, data });

function tools(cart: Map<string, number>, res: ServerResponse): McpServer {
  const mcp = new McpServer({ name: 'fake-store', version: '1.0.0' });
  const view = () => ({ items: [...cart].map(([id, quantity]) => ({ ...PRODUCTS.find((p) => p.productId === id)!, quantity })) });
  mcp.registerTool('search_products', {}, () => ok({ products: PRODUCTS }));
  mcp.registerTool('get_cart', {}, () => ok(view()));
  mcp.registerTool('update_cart', { inputSchema: { items: z.array(z.object({ productId: z.string(), quantity: z.number() })) } }, async ({ items }) => {
    fake.writes++;
    if (fake.hold) await new Promise<void>((done) => res.once('close', () => { fake.cancelled++; done(); }));
    const unknown = items.find((i) => !PRODUCTS.some((p) => p.productId === i.productId));
    if (unknown) return reply({ success: false, error: { code: 'NOT_FOUND', message: `no product ${unknown.productId}` } }, true);
    if (!fake.dropWrites && !res.destroyed) {
      cart.clear();
      for (const i of items) if (i.quantity > 0) cart.set(i.productId, i.quantity);
    }
    return ok(view());
  });
  mcp.registerTool('checkout', {}, () => {
    cart.clear();
    return ok({ orderId: 'order-1' });
  });
  return mcp;
}

export async function start(o: { port: number; token: string; dbPath: string }): Promise<{ port: number; close(): Promise<void> }> {
  const cart = new Map<string, number>();
  const server = createServer(async (req, res) => {
    if (req.headers.authorization !== `Bearer ${o.token}`) return void res.writeHead(401).end();
    if (req.method !== 'POST') return void res.writeHead(405).end();
    const mcp = tools(cart, res);
    res.on('close', () => void mcp.close());
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await mcp.connect(transport);
    await transport.handleRequest(req, res);
  });
  await new Promise<void>((done) => server.listen(o.port, '127.0.0.1', done));
  return {
    port: (server.address() as AddressInfo).port,
    close: () => new Promise<void>((done) => { server.closeAllConnections(); server.close(() => done()); }),
  };
}

/** Writes a stores.json with two fake stores into `dir` and returns its path. */
export function writeStores(dir: string, change: Record<string, unknown> = {}): string {
  const stores = ['instamart', 'dealsmart'].map((id) => ({
    id, name: `Fake ${id}`, url: 'http://127.0.0.1:{port}/mcp', tokenEnv: `FAKE_${id.toUpperCase()}_TOKEN`,
    mock: true, mockModule: '../tests/helpers/fakestore.ts',
    capabilities: {
      search: { tool: 'search_products', kind: 'read' },
      get_cart: { tool: 'get_cart', kind: 'read' },
      update_cart: { tool: 'update_cart', kind: 'write' },
      checkout: { tool: 'checkout', kind: 'irreversible' },
    },
    ...change,
  }));
  const path = join(dir, 'stores.json');
  writeFileSync(path, JSON.stringify({ stores }));
  return path;
}
