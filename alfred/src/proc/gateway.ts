/**
 * The gateway: the only holder of store credentials. A run reaches a store only
 * through it, over loopback HTTP, with its own capability and under a lease.
 */
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { z } from 'zod';
import { LEASE_MS, type Config } from '../config.ts';
import { CLOCK_MARK, followClock } from '../core/clock.ts';
import { Db } from '../core/db.ts';
import { ToolError, asToolError } from '../core/errors.ts';
import { consumeToken } from '../core/mandatedb.ts';
import { ApprovalTokens } from '../core/tokens.ts';
import { readJson, sha256 } from '../core/util.ts';
import type { StoreCart } from '../domain/schemas.ts';
import { parseStores, type Capability, type StoreConfig } from '../domain/stores.ts';
import { start as startDealsmart } from '../stores/dealsmart/server.ts';
import { start as startInstamart } from '../stores/instamart/server.ts';
import { monotonicMs } from './clock.ts';
import { createProvider, type ModelProvider } from './model.ts';
import { ModelPort } from './modelport.ts';
import { recipePort } from './recipeport.ts';
import { createPlanWriter, planOccasion, type PlanWriter } from './occasionport.ts';
import { callStore, toOrderStatus, toStoreCart, upstreamError } from './storereply.ts';
import { NO_TREG, tregPort, type TregPort } from './treg.ts';

const MOCK_DEV_TOKEN = 'mock-local-dev-token';
const UPSTREAM_TIMEOUT_MS = 8000;
const DRAIN_MS = 1500;
const MAX_BODY_BYTES = 256_000;

export interface GatewayOptions {
  storesPath: string;
  dbPath: string;
  varDir: string;
  live: boolean;
  approvalSecret: Buffer;
  /** Tests start a fake store with this in place of the built-in mocks. */
  startMock?: StartMock;
  /** Holds the model key; the entrypoint builds it with `createProvider`, tests inject a fake. */
  modelProvider?: ModelProvider;
  /** Writes occasion plans; it only plans, never touching a token. */
  planWriter?: PlanWriter;
  treg?: TregPort;
  /** Called when a write is accepted and again when it finishes. */
  onWrite?: (record: WriteRecord) => void;
  /** The monotonic clock for `WriteRecord` times; tests inject one to land a kill at an exact point. */
  clock?: () => number;
  now?: () => number;
}

/** IPC between the supervisor and the gateway process. */
export type GatewayCommand =
  | { type: 'init'; approvalSecret: string; options: Pick<GatewayOptions, 'storesPath' | 'dbPath' | 'varDir' | 'live'>; llm: Pick<Config, 'provider' | 'model' | 'tregCapRunUsd' | 'tregCapWeekUsd'> }
  | { type: 'grant'; reqId: string; runId: string; capability: string; tokens?: number }
  | { type: 'revoke'; reqId: string; target: string };
export type GatewayEvent =
  | { kind: 'ready'; port: number }
  | { kind: 'failed'; message: string }
  | { kind: 'ack'; reqId: string }
  | { kind: 'write'; record: WriteRecord };

/** One write or checkout the gateway let through. Times are `monotonicMs()`. */
export interface WriteRecord { id: number; runId: string; tool: string; acceptedMs: number; finishedMs?: number; ok?: boolean }

interface Lease { capability: string; tokens?: number; expiresAt: number; abort: AbortController; clients: Map<string, Promise<Client>> }
interface Upstream { config: StoreConfig; url?: string; token?: string }
type MockStore = { port: number; close(): Promise<void> };
type StartMock = (o: { port: number; token: string; dbPath: string; now?: () => number }) => Promise<MockStore>;

/** The only mock stores a config can name. Nothing else is ever loaded. */
const MOCK_STORES: Record<string, StartMock> = {
  'stores/instamart/server.ts': startInstamart,
  'stores/dealsmart/server.ts': startDealsmart,
};

const CallBody = z.object({ tool: z.string(), args: z.record(z.string(), z.unknown()), approvalToken: z.string().optional() });

const newLease = (capability: string, tokens?: number): Lease => ({ capability, tokens, expiresAt: 0, abort: new AbortController(), clients: new Map() });

/** Forwards a call only for a leased run; writes and checkouts face further checks in the same tick. */
export class Gateway {
  readonly writes: WriteRecord[] = [];
  port = 0;
  private leases = new Map<string, Lease>();
  private allRevoked = false;
  private upstreams = new Map<string, Upstream>();
  private mocks: MockStore[] = [];
  private db: Db;
  private tokens: ApprovalTokens;
  private models: ModelPort;
  private server: Server;
  private o: GatewayOptions;

  constructor(o: GatewayOptions) {
    this.o = o;
    this.db = new Db(o.dbPath);
    this.tokens = new ApprovalTokens(this.db, o.approvalSecret);
    this.models = new ModelPort(o.modelProvider, this.db);
    this.server = createServer(async (req, res) => {
      const reply = (status: number, body: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      if (req.method !== 'POST' || !['/call', '/model', '/recipe', '/occasion-plan'].includes(req.url ?? '')) return void reply(404, {});
      try {
        reply(200, { ok: true, result: await this.handle(req) });
      } catch (e) {
        reply(200, { ok: false, error: asToolError(e).toJSON() });
      }
    });
  }

  async start(): Promise<void> {
    for (const config of parseStores(JSON.parse(readFileSync(this.o.storesPath, 'utf8')))) {
      for (const [cap, c] of Object.entries(config.capabilities)) {
        const tooLow = cap === 'checkout' ? c.kind !== 'irreversible' : /_cart$/.test(cap) && cap !== 'get_cart' && c.kind === 'read';
        if (tooLow) throw new ToolError('INVALID_ARGS', `${config.id}.${cap} may not be declared ${c.kind}`);
      }
      const upstream: Upstream = { config };
      this.upstreams.set(config.id, upstream);
      if (config.mock) {
        const name = config.mockModule ?? '';
        const start = this.o.startMock ?? (Object.hasOwn(MOCK_STORES, name) ? MOCK_STORES[name] : undefined);
        if (!start) throw new ToolError('INVALID_ARGS', `mock store ${config.id} names no built-in mock store: ${name}`);
        upstream.token = process.env[config.tokenEnv] || MOCK_DEV_TOKEN;
        const mock = await start({ port: 0, token: upstream.token, dbPath: join(this.o.varDir, `mock-${config.id}.db`), now: followClock(() => this.db.getControl(CLOCK_MARK)).now });
        this.mocks.push(mock);
        upstream.url = config.url.replace('{port}', String(mock.port));
      } else if (this.o.live) {
        upstream.token = process.env[config.tokenEnv];
        if (!upstream.token) throw new ToolError('INVALID_ARGS', `${config.tokenEnv} is not set`);
        upstream.url = config.url;
      }
    }
    await new Promise<void>((done) => this.server.listen(0, '127.0.0.1', done));
    this.port = (this.server.address() as AddressInfo).port;
  }

  /**
   * Grants or renews a run's lease. A revoked run never gets one again, and after a revoke of
   * 'all' no run does until a person turns `kill_all` off. `tokens` is the run's model token budget.
   */
  grant(runId: string, capability: string, tokens?: number): void {
    if (this.allRevoked && this.db.getControl('kill_all') !== 'off') return;
    this.allRevoked = false;
    const lease = this.leases.get(runId) ?? newLease(capability, tokens);
    if (lease.abort.signal.aborted) return;
    lease.expiresAt = (this.o.now ?? Date.now)() + LEASE_MS;
    this.leases.set(runId, lease);
  }

  /** Ends a run's lease (or every lease) and aborts its in-flight store requests at once. */
  revoke(target: string): void {
    if (target === 'all') this.allRevoked = true;
    else if (!this.leases.has(target)) this.leases.set(target, newLease(''));
    for (const [runId, lease] of this.leases) {
      if (target === 'all' || runId === target) lease.abort.abort();
    }
  }

  async close(): Promise<void> {
    this.revoke('all');
    this.server.closeAllConnections();
    await new Promise((done) => this.server.close(done));
    await Promise.all(this.mocks.map((m) => m.close()));
    this.db.close();
  }

  private async handle(req: IncomingMessage): Promise<unknown> {
    const json = await readJson(req, MAX_BODY_BYTES, 'INVALID_ARGS', 'request body');
    const [runId, capability] = [String(req.headers['x-alfred-run']), String(req.headers['x-alfred-capability'])];
    if (req.url !== '/call') {
      // A model call spends money and a page fetch reaches the web, so each faces the same checks as a write, again just before it is sent.
      const lease = this.leaseFor(runId, capability), admit = () => { this.leaseFor(runId, capability); this.assertRunning(runId); };
      if (req.url === '/occasion-plan') return planOccasion(this.o.planWriter, (id, usd) => this.db.addCost(id, usd), runId, lease.tokens, json, lease.abort.signal, admit);
      return req.url === '/model' ? this.models.ask(runId, lease.tokens, json, lease.abort.signal, admit) : recipePort(this.o, this.db).read(runId, json, lease.abort.signal, admit);
    }
    const body = CallBody.safeParse(json);
    if (!body.success) throw new ToolError('INVALID_ARGS', 'expected { tool, args }');
    return this.call(runId, capability, body.data);
  }

  private assertRunning(runId: string): void {
    const state = this.db.getRun(runId)?.state;
    if (state !== 'running' || this.db.getControl('kill_all') === 'on') {
      throw new ToolError('POLICY_DENIED', `refused: run is ${state ?? 'unknown'}, kill_all is ${this.db.getControl('kill_all') ?? 'off'}`);
    }
  }

  private leaseFor(runId: string, capability: string): Lease {
    const lease = this.leases.get(runId);
    const live = lease && !lease.abort.signal.aborted && (this.o.now ?? Date.now)() < lease.expiresAt;
    if (!live || sha256(lease.capability) !== sha256(capability)) throw new ToolError('NO_LEASE', 'no valid lease for this run: call refused');
    return lease;
  }

  private async call(runId: string, capability: string, { tool, args, approvalToken }: z.infer<typeof CallBody>): Promise<unknown> {
    const lease = this.leaseFor(runId, capability);
    if (tool === 'research.search') return (await import('./researchport.ts')).researchPort(this.o.live).search({ db: this.db, runId, signal: lease.abort.signal, admit: () => { this.leaseFor(runId, capability); this.assertRunning(runId); } }, args);
    if (tool.startsWith('treg.')) return (this.o.treg ?? NO_TREG).call({ db: this.db, runId, signal: lease.abort.signal, admit: () => { this.leaseFor(runId, capability); this.assertRunning(runId); } }, tool.slice(5), args);
    const [storeId, cap] = tool.split('.');
    const upstream = this.upstreams.get(storeId);
    const spec = upstream && Object.hasOwn(upstream.config.capabilities, cap) ? upstream.config.capabilities[cap as Capability] : undefined;
    if (!upstream || !spec) throw new ToolError('NOT_FOUND', `no such store tool: ${tool}`);
    if (!upstream.url) throw new ToolError('POLICY_DENIED', `${storeId} is a real store: it needs --live`);
    const client = await this.connect(lease, upstream);
    const send = (name: string, a: Record<string, unknown>) => callStore(client, name, a, lease.abort.signal, UPSTREAM_TIMEOUT_MS);
    const readCart = upstream.config.capabilities.get_cart;
    let cart: StoreCart | undefined;
    if (spec.kind === 'irreversible') {
      if (!readCart) throw new ToolError('POLICY_DENIED', `${storeId} has no get_cart to check an approval against`);
      cart = toStoreCart(storeId, await send(readCart.tool, { ...readCart.args }));
    }
    // No await between these checks and the send: a kill cannot slip in between.
    this.leaseFor(runId, capability);
    // Configured arguments win, so no caller can choose the delivery address or payment method.
    const sent = { ...args, ...spec.args };
    if (spec.kind === 'read') {
      const result = await send(spec.tool, sent);
      if (cap === 'order_status') return toOrderStatus(storeId, result);
      return cap === 'get_cart' ? toStoreCart(storeId, result) : result;
    }
    // Stamp before reading the kill state: a kill committed before this stamp is seen by the check,
    // so no accepted write carries a time after a kill took effect.
    const acceptedMs = (this.o.clock ?? monotonicMs)();
    this.assertRunning(runId);
    if (cart) {
      const check = this.tokens.verify(approvalToken, { cartHash: cart.hash, total: cart.total });
      // A mandate's token needs it active and the cart inside it; its spend is recorded with the burn.
      if (!check.ok || !consumeToken(this.db, check.id!, cart, () => this.tokens.consume(check.id!))) throw new ToolError('TOKEN_INVALID', check.ok ? 'token already used' : check.reason);
    }
    const record: WriteRecord = { id: this.writes.length + 1, runId, tool, acceptedMs };
    this.writes.push(record);
    this.o.onWrite?.(record);
    try {
      const result = await send(spec.tool, sent);
      record.ok = true;
      return result;
    } catch (e) {
      record.ok = false;
      throw e;
    } finally {
      record.finishedMs = (this.o.clock ?? monotonicMs)();
      this.o.onWrite?.(record);
    }
  }

  /** One MCP client per run and store, so revoking a lease drops that run's connections. */
  private connect(lease: Lease, { config, url, token }: Upstream): Promise<Client> {
    let client = lease.clients.get(config.id);
    if (client) return client;
    const transport = new StreamableHTTPClientTransport(new URL(url!), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
      fetch: (u, init) => fetch(u, { ...init, signal: AbortSignal.any([lease.abort.signal, ...(init?.signal ? [init.signal] : [])]) }),
    });
    const fresh = new Client({ name: 'alfred-gateway', version: '0.1.0' });
    client = fresh.connect(transport, { signal: lease.abort.signal, timeout: UPSTREAM_TIMEOUT_MS }).then(
      () => fresh,
      (e: unknown) => {
        lease.clients.delete(config.id);
        throw upstreamError(e, lease.abort.signal);
      },
    );
    lease.clients.set(config.id, client);
    return client;
  }
}

/** Process entrypoint: the supervisor drives the gateway over IPC. */
function serve(): void {
  const send = (event: GatewayEvent) => { if (process.connected) process.send?.(event, () => { /* a closed channel at shutdown is not an error */ }); };
  let gateway: Gateway | undefined;
  process.on('SIGINT', () => { /* the supervisor decides when to stop, and needs the gateway to revoke leases */ });
  process.on('disconnect', () => {
    // Close and let the process drain, as the worker does; the timer is the fallback.
    setTimeout(() => process.exit(0), DRAIN_MS).unref();
    void gateway?.close();
  });
  process.on('message', async (m: GatewayCommand) => {
    if (m.type === 'init') {
      try {
        gateway = new Gateway({ ...m.options, modelProvider: createProvider(m.llm), planWriter: createPlanWriter(m.llm), treg: tregPort(m.llm, m.options.storesPath), approvalSecret: Buffer.from(m.approvalSecret, 'hex'), onWrite: (record) => send({ kind: 'write', record }) });
        await gateway.start();
        send({ kind: 'ready', port: gateway.port });
      } catch (e) {
        send({ kind: 'failed', message: asToolError(e).message });
      }
      return;
    }
    if (m.type === 'grant') gateway?.grant(m.runId, m.capability, m.tokens);
    else gateway?.revoke(m.target);
    send({ kind: 'ack', reqId: m.reqId });
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) serve();
