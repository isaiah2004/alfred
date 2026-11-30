// The gateway's Treg port: the only way Alfred reaches Treg's paid data tools. It alone holds the
// token, sends only allowlisted read-only tools, caps each call's price and each run's and week's
// spend, and falls back to a committed snapshot, so a slow or failing Treg never holds up the week.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { tregToken, type Config } from '../config.ts';
import { CLOCK_MARK, followClock } from '../core/clock.ts';
import type { Db } from '../core/db.ts';
import { ToolError } from '../core/errors.ts';
import { withTimeout } from '../core/reliability.ts';
import { canonicalJson, sha256 } from '../core/util.ts';

export const TREG_URL = 'https://treg.to/call/';
export const TREG_TIMEOUT_MS = 8000;
const MAX_REPLY_BYTES = 1_000_000;
const WEEK_SPEND_KEY = 'treg_week_spend';
const DAY_MS = 86_400_000;

const Shopping = z.object({ q: z.string().trim().min(1).max(120), gl: z.literal('in'), hl: z.literal('en'), num: z.literal(40) }).strict();

/** Read-only data tools Alfred may call, with the most one call may cost. No other id is ever sent. */
export const TREG_TOOLS: Record<string, { args: z.ZodType<Record<string, unknown>>; maxCostUsd: number; snapshot: string; key: string }> = {
  'serper.google.serp.shopping': { args: Shopping, maxCostUsd: 0.01, snapshot: 'shopping.json', key: 'q' },
};

export type TregCaps = Pick<Config, 'tregCapRunUsd' | 'tregCapWeekUsd'>;
export interface TregReply {
  source: 'live' | 'snapshot' | 'none';
  toolId: string;
  costUsd: number;
  recordedAt?: string;
  label?: string;
  /** Why the live call was not used: `no_token`, `http_402`, `http_429`, `http_5xx`, `timeout`, `bad_reply`. */
  fallback?: string;
  callId?: string;
  body?: unknown;
}
/** Per call: the database for spend and cost, the run, and the lease and kill re-check before sending. */
export interface TregCtx { db: Db; runId: string; signal: AbortSignal; admit: () => void }
type Attempt = { ok: true; body: unknown; costUsd: number; callId?: string } | { ok: false; reason: string; costUsd: number; retry: boolean };

const Snapshot = z.object({ label: z.string(), recordedAt: z.string(), replies: z.record(z.string(), z.unknown()) });
const WeekSpend = z.object({ week: z.string(), usd: z.number() });

/** Monday (UTC) of the week `ms` falls in: the key the weekly Treg cap counts against. */
const weekOf = (ms: number) => new Date(ms - ((new Date(ms).getUTCDay() + 6) % 7) * DAY_MS).toISOString().slice(0, 10);

/** Calls Treg for a leased run; the gateway checks the lease first. */
export class TregPort {
  private spent = new Map<string, number>();
  private o: { token?: string; caps: TregCaps; snapshotDir: string; fetch?: typeof fetch; now?: () => number; timeoutMs?: number };

  constructor(o: TregPort['o']) {
    this.o = o;
  }

  /**
   * Refuses any tool off the allowlist, and any call whose most possible price would pass the run's
   * or the week's cap, reserving that price before the request. Every failure but an abort falls back.
   */
  async call(ctx: TregCtx, toolId: string, args: Record<string, unknown>): Promise<TregReply> {
    const tool = Object.hasOwn(TREG_TOOLS, toolId) ? TREG_TOOLS[toolId] : undefined;
    if (!tool) throw new ToolError('POLICY_DENIED', `treg_allowlist: ${toolId} is not an allowed Treg tool`, { rule: 'treg_allowlist' });
    const parsed = tool.args.safeParse(args);
    if (!parsed.success) throw new ToolError('INVALID_ARGS', `invalid arguments for ${toolId}`);
    const body = parsed.data;
    const token = this.o.token;
    if (!token) return this.snapshot(toolId, String(body[tool.key]), 'no_token');
    const week = weekOf((this.o.now ?? followClock(() => ctx.db.getControl(CLOCK_MARK)).now)());
    const max = tool.maxCostUsd;
    this.reserve(ctx, week, max);
    ctx.admit();
    const idem = sha256(`${ctx.runId}:${toolId}:${canonicalJson(body)}`).slice(0, 32);
    let result: Attempt = { ok: false, reason: 'timeout', costUsd: 0, retry: true };
    let charged = 0;
    for (let attempt = 0; attempt < 2 && !result.ok && result.retry; attempt++) {
      result = await this.send(toolId, max, token, idem, body, ctx.signal);
      charged += result.costUsd;
    }
    // A timeout may still have been charged upstream, so it keeps its reservation.
    this.settle(ctx, week, max, result.ok || result.reason !== 'timeout' ? charged : Math.max(charged, max));
    if (charged > 0) ctx.db.addCost(ctx.runId, charged);
    if (result.ok) return { source: 'live', toolId, costUsd: charged, callId: result.callId, body: result.body };
    return { ...this.snapshot(toolId, String(body[tool.key]), result.reason), costUsd: charged };
  }

  private async send(toolId: string, max: number, token: string, idem: string, body: unknown, signal: AbortSignal): Promise<Attempt> {
    const headers = { 'content-type': 'application/json', 'x-treg-token': token, 'x-treg-route-max-cost': String(max), 'idempotency-key': idem };
    let res: Response;
    try {
      res = await withTimeout(this.o.timeoutMs ?? TREG_TIMEOUT_MS, signal, (s) => (this.o.fetch ?? fetch)(TREG_URL + toolId, { method: 'POST', headers, body: JSON.stringify(body), signal: s }));
    } catch (e) {
      // An abort is the kill switch: it stops the run, it is never papered over with a snapshot.
      if (signal.aborted) throw e;
      return { ok: false, reason: 'timeout', costUsd: 0, retry: true };
    }
    const micro = Number(res.headers.get('x-treg-cost-micro') ?? 0);
    const costUsd = Number.isFinite(micro) && micro > 0 ? micro / 1e6 : 0;
    if (res.status >= 500) return { ok: false, reason: 'http_5xx', costUsd, retry: true };
    if (!res.ok) return { ok: false, reason: `http_${res.status}`, costUsd, retry: false };
    const text = await res.text();
    let json: unknown;
    try { json = text.length <= MAX_REPLY_BYTES ? JSON.parse(text) : undefined; } catch { json = undefined; /* unreadable: falls back below */ }
    if (json === undefined) return { ok: false, reason: 'bad_reply', costUsd, retry: false };
    return { ok: true, body: json, costUsd, callId: res.headers.get('x-treg-call-id') ?? undefined };
  }

  private weekSpend(db: Db, week: string): number {
    const raw = db.getControl(WEEK_SPEND_KEY);
    let stored: z.infer<typeof WeekSpend> | undefined;
    try { stored = raw === undefined ? undefined : WeekSpend.safeParse(JSON.parse(raw)).data; } catch { stored = undefined; /* unreadable counts as nothing spent yet */ }
    return stored?.week === week ? stored.usd : 0;
  }

  private reserve({ db, runId }: TregCtx, week: string, max: number): void {
    const run = this.spent.get(runId) ?? 0;
    const { tregCapRunUsd, tregCapWeekUsd } = this.o.caps;
    if (run + max > tregCapRunUsd) throw new ToolError('CAP_EXCEEDED', `treg_cap_run: $${run.toFixed(4)} + $${max} would pass the run's Treg cap of $${tregCapRunUsd}`, { rule: 'treg_cap_run' });
    const used = this.weekSpend(db, week);
    if (used + max > tregCapWeekUsd) throw new ToolError('CAP_EXCEEDED', `treg_cap_week: $${used.toFixed(4)} + $${max} would pass the week's Treg cap of $${tregCapWeekUsd}`, { rule: 'treg_cap_week' });
    this.spent.set(runId, run + max);
    db.setControl(WEEK_SPEND_KEY, JSON.stringify({ week, usd: used + max }));
  }

  private settle({ db, runId }: TregCtx, week: string, max: number, actual: number): void {
    this.spent.set(runId, (this.spent.get(runId) ?? 0) - max + actual);
    db.setControl(WEEK_SPEND_KEY, JSON.stringify({ week, usd: this.weekSpend(db, week) - max + actual }));
  }

  private snapshot(toolId: string, key: string, fallback: string): TregReply {
    const file = join(this.o.snapshotDir, TREG_TOOLS[toolId].snapshot);
    let snap: z.infer<typeof Snapshot> | undefined;
    try { snap = existsSync(file) ? Snapshot.safeParse(JSON.parse(readFileSync(file, 'utf8'))).data : undefined; } catch { snap = undefined; /* unreadable: no market check */ }
    const body = snap && Object.hasOwn(snap.replies, key) ? snap.replies[key] : undefined;
    if (!snap || body === undefined) return { source: 'none', toolId, costUsd: 0, fallback };
    return { source: 'snapshot', toolId, costUsd: 0, recordedAt: snap.recordedAt, label: snap.label, fallback, body };
  }
}

/** The gateway entrypoint's port: the token from config, the snapshots beside the store config. */
export function tregPort(caps: TregCaps, storesPath: string): TregPort {
  return new TregPort({ token: tregToken(), caps: { tregCapRunUsd: caps.tregCapRunUsd, tregCapWeekUsd: caps.tregCapWeekUsd }, snapshotDir: join(dirname(storesPath), 'treg') });
}

/** Used when a gateway was built without a port (tests): snapshots only, nothing to spend. */
export const NO_TREG = new TregPort({ caps: { tregCapRunUsd: 0, tregCapWeekUsd: 0 }, snapshotDir: '' });
