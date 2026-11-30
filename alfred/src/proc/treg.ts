// The gateway's Treg port, the only way to Treg's paid data tools: it holds the token, sends only allowlisted
// read-only tools for their jobs, caps every price and spend, and falls back so Treg never holds up the week.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { ROOT, tregToken, type Config } from '../config.ts';
import { CLOCK_MARK, followClock } from '../core/clock.ts';
import type { Db } from '../core/db.ts';
import { ToolError } from '../core/errors.ts';
import { withTimeout } from '../core/reliability.ts';
import { canonicalJson, sha256 } from '../core/util.ts';

export const TREG_URL = 'https://treg.to/call/';
export const TREG_TIMEOUT_MS = 8000;
/** How a hand-written snapshot is always labelled: its prices were typed in, never checked. */
export const SAMPLE_LABEL = 'sample data, not a live check';
const MAX_REPLY_BYTES = 1_000_000;
const WEEK_SPEND_KEY = 'treg_week_spend';
const DAY_MS = 86_400_000;

const Shopping = z.object({ q: z.string().trim().min(1).max(120), gl: z.literal('in'), hl: z.literal('en'), num: z.literal(40) }).strict();

/** Read-only data tools Alfred may call, the jobs allowed each, and the most one call may cost. No other id is sent. */
export const TREG_TOOLS: Record<string, { args: z.ZodType<Record<string, unknown>>; jobs: string[]; maxCostUsd: number; snapshot: string; key: string }> = {
  'serper.google.serp.shopping': { args: Shopping, jobs: ['checkin', 'treg_snapshot'], maxCostUsd: 0.01, snapshot: 'shopping.json', key: 'q' },
};

export type TregCaps = Pick<Config, 'tregCapRunUsd' | 'tregCapWeekUsd'>;
/** `costClamped`: Treg reported over the price cap, so the cap was counted. `sample`: hand-written prices. `fallback`: why not live. */
export interface TregReply {
  source: 'live' | 'snapshot' | 'none'; toolId: string; costUsd: number; costClamped?: true; sample?: true;
  recordedAt?: string; label?: string; fallback?: string; callId?: string; body?: unknown;
}
export interface TregCtx { db: Db; runId: string; signal: AbortSignal; admit: () => void }
type Attempt = { ok: boolean; reason: string; costUsd: number; clamped: boolean; retry: boolean; body?: unknown; callId?: string };

const Snapshot = z.object({ label: z.string(), recordedAt: z.string(), handWritten: z.boolean().default(true), replies: z.record(z.string(), z.unknown()) });
const WeekSpend = z.object({ week: z.string(), usd: z.number().nonnegative() });

// The weekly cap counts against the Monday (UTC) of the week.
const weekOf = (ms: number) => new Date(ms - ((new Date(ms).getUTCDay() + 6) % 7) * DAY_MS).toISOString().slice(0, 10);

/** Reads a reply up to MAX_REPLY_BYTES, stopping the download past it; undefined if too big or not JSON. */
async function readCapped(res: Response): Promise<unknown> {
  const reader = res.body?.getReader();
  const chunks: Uint8Array[] = [];
  for (let part = await reader?.read(), size = 0; part && !part.done; part = await reader!.read()) {
    if ((size += part.value.byteLength) > MAX_REPLY_BYTES) { await reader!.cancel(); return undefined; }
    chunks.push(part.value);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return undefined; /* unreadable: the caller falls back */ }
}

/** Calls Treg for a leased run; the gateway checks the lease first. */
export class TregPort {
  private spent = new Map<string, number>();
  private o: { token?: string; caps: TregCaps; snapshotDir: string; fetch?: typeof fetch; now?: () => number; timeoutMs?: number };

  constructor(o: TregPort['o']) { this.o = o; }

  /**
   * Refuses a tool off the allowlist or its jobs, and admits the run (lease, kill) before any write. A live call
   * reserves its top price against the run's and week's caps and settles in `finally`, an unknown charge at that price.
   */
  async call(ctx: TregCtx, toolId: string, args: Record<string, unknown>): Promise<TregReply> {
    const tool = Object.hasOwn(TREG_TOOLS, toolId) ? TREG_TOOLS[toolId] : undefined;
    if (!tool) throw new ToolError('POLICY_DENIED', `treg_allowlist: ${toolId} is not an allowed Treg tool`, { rule: 'treg_allowlist' });
    if (!tool.jobs.includes(ctx.db.getRun(ctx.runId)?.kind ?? '')) throw new ToolError('POLICY_DENIED', `treg_job_scope: ${toolId} is only for ${tool.jobs.join(', ')}`, { rule: 'treg_job_scope' });
    const parsed = tool.args.safeParse(args);
    if (!parsed.success) throw new ToolError('INVALID_ARGS', `invalid arguments for ${toolId}`);
    const [body, token, max] = [parsed.data, this.o.token, tool.maxCostUsd];
    ctx.admit();
    if (!token) return this.snapshot(toolId, String(body[tool.key]), 'no_token', true);
    const week = weekOf((this.o.now ?? followClock(() => ctx.db.getControl(CLOCK_MARK)).now)());
    this.reserve(ctx, week, max);
    const idem = sha256(`${ctx.runId}:${toolId}:${canonicalJson(body)}`).slice(0, 32);
    let [result, charged, clamped]: [Attempt | undefined, number, boolean] = [undefined, 0, false];
    try {
      for (let attempt = 0; attempt < 2 && (!result || result.retry); attempt++) {
        if (attempt > 0) ctx.admit(); // a kill during attempt 1 stops the retry from being sent
        result = undefined;
        result = await this.send(toolId, max, token, idem, body, ctx.signal);
        [charged, clamped] = [charged + result.costUsd, clamped || result.clamped];
      }
    } finally {
      // The retry reuses the idempotency key, so a call costs at most `max`; one cut short by an abort counts at it.
      charged = result ? Math.min(charged, max) : max;
      this.settle(ctx, week, max, charged);
      if (charged > 0) ctx.db.addCost(ctx.runId, charged);
    }
    const done = { ...result!, costUsd: charged, ...(clamped && { costClamped: true as const }) };
    if (done.ok) return { source: 'live', toolId, costUsd: done.costUsd, costClamped: done.costClamped, callId: done.callId, body: done.body };
    // With a token, a failed call never falls back to hand-written prices: only to a recorded snapshot.
    return { ...this.snapshot(toolId, String(body[tool.key]), done.reason, false), costUsd: done.costUsd, costClamped: done.costClamped };
  }

  private async send(toolId: string, max: number, token: string, idem: string, body: unknown, signal: AbortSignal): Promise<Attempt> {
    const headers = { 'content-type': 'application/json', 'x-treg-token': token, 'x-treg-route-max-cost': String(max), 'idempotency-key': idem };
    try {
      return await withTimeout(this.o.timeoutMs ?? TREG_TIMEOUT_MS, signal, async (s) => {
        // No redirects: the token header must never follow one to another host.
        const res = await (this.o.fetch ?? fetch)(TREG_URL + toolId, { method: 'POST', headers, body: JSON.stringify(body), signal: s, redirect: 'error' });
        const raw = res.headers.get('x-treg-cost-micro')?.trim() ?? '';
        const reported = /^\d{1,12}$/.test(raw) ? Number(raw) / 1e6 : undefined;
        // A missing or unreadable cost counts as the most the call could cost.
        const cost = { costUsd: reported === undefined ? max : Math.min(reported, max), clamped: reported !== undefined && reported > max };
        if (!res.ok) await res.body?.cancel();
        if (!res.ok) return { ok: false, reason: res.status >= 500 ? 'http_5xx' : `http_${res.status}`, retry: res.status >= 500, ...cost };
        const json = await readCapped(res);
        if (json === undefined) return { ok: false, reason: 'bad_reply', retry: false, ...cost };
        return { ok: true, reason: 'ok', retry: false, body: json, callId: res.headers.get('x-treg-call-id') ?? undefined, ...cost };
      });
    } catch (e) {
      // An abort is the kill switch: it stops the run, never papered over with a snapshot.
      if (signal.aborted) throw e;
      // The request may have reached Treg and been charged, so it counts at the cap.
      const timeout = e instanceof ToolError && e.code === 'TIMEOUT';
      return { ok: false, reason: timeout ? 'timeout' : 'network', retry: timeout, costUsd: max, clamped: false };
    }
  }

  /** This week's Treg spend; undefined when the stored state is unreadable, which counts as the cap reached. */
  private weekSpend(db: Db, week: string): number | undefined {
    const raw = db.getControl(WEEK_SPEND_KEY);
    let stored: z.infer<typeof WeekSpend> | undefined;
    try { stored = raw === undefined ? { week, usd: 0 } : WeekSpend.safeParse(JSON.parse(raw)).data; } catch { return undefined; /* fails closed */ }
    return stored && (stored.week === week ? stored.usd : 0);
  }

  private reserve({ db, runId }: TregCtx, week: string, max: number): void {
    const [run, used, { tregCapRunUsd, tregCapWeekUsd }] = [this.spent.get(runId) ?? 0, this.weekSpend(db, week), this.o.caps];
    if (run + max > tregCapRunUsd) throw new ToolError('CAP_EXCEEDED', `treg_cap_run: $${run.toFixed(4)} + $${max} would pass the run's Treg cap of $${tregCapRunUsd}`, { rule: 'treg_cap_run' });
    if (used === undefined || used + max > tregCapWeekUsd) {
      throw new ToolError('CAP_EXCEEDED', `treg_cap_week: ${used === undefined ? 'unreadable spend' : `$${used.toFixed(4)} + $${max}`} would pass the week's Treg cap of $${tregCapWeekUsd}`, { rule: 'treg_cap_week' });
    }
    this.spent.set(runId, run + max);
    db.setControl(WEEK_SPEND_KEY, JSON.stringify({ week, usd: used + max }));
  }

  private settle({ db, runId }: TregCtx, week: string, max: number, actual: number): void {
    this.spent.set(runId, (this.spent.get(runId) ?? 0) - max + actual);
    const used = this.weekSpend(db, week);
    if (used !== undefined) db.setControl(WEEK_SPEND_KEY, JSON.stringify({ week, usd: Math.max(0, used - max + actual) }));
  }

  private snapshot(toolId: string, key: string, fallback: string, allowSample: boolean): TregReply {
    const file = join(this.o.snapshotDir, TREG_TOOLS[toolId].snapshot);
    let snap: z.infer<typeof Snapshot> | undefined;
    try { snap = existsSync(file) ? Snapshot.safeParse(JSON.parse(readFileSync(file, 'utf8'))).data : undefined; } catch { snap = undefined; /* unreadable: no market check */ }
    const body = snap && Object.hasOwn(snap.replies, key) ? snap.replies[key] : undefined;
    if (!snap || body === undefined || (snap.handWritten && !allowSample)) return { source: 'none', toolId, costUsd: 0, fallback };
    return { source: 'snapshot', toolId, costUsd: 0, recordedAt: snap.recordedAt, ...(snap.handWritten ? { sample: true, label: SAMPLE_LABEL } : { label: snap.label }), fallback, body };
  }
}

/** The gateway entrypoint's port: the token from config, the snapshots beside the store config. */
export function tregPort(caps: TregCaps, storesPath: string): TregPort {
  return new TregPort({ token: tregToken(), caps: { tregCapRunUsd: caps.tregCapRunUsd, tregCapWeekUsd: caps.tregCapWeekUsd }, snapshotDir: join(dirname(storesPath), 'treg') });
}

/** Used when a gateway was built without a port (tests): snapshots only, nothing to spend. */
export const NO_TREG = new TregPort({ caps: { tregCapRunUsd: 0, tregCapWeekUsd: 0 }, snapshotDir: join(ROOT, 'data', 'treg') });
