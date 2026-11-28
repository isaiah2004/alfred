// alfred demo: one simulated week through the real supervisor, stores, scheduler and checkout.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import type { SessionActions } from '../agent/checkout.ts';
import { JOB_DEFS } from '../agent/registry.ts';
import { loadConfig } from '../config.ts';
import type { BusEvent } from '../core/bus.ts';
import type { Clock } from '../core/clock.ts';
import type { Db } from '../core/db.ts';
import { asToolError } from '../core/errors.ts';
import { listTraces, verifyTrace } from '../core/trace.ts';
import { sleep } from '../core/util.ts';
import { Session } from '../domain/schemas.ts';
import { loadCatalog } from '../stores/dealsmart/catalog.ts';
import { DealsMartState } from '../stores/dealsmart/state.ts';
import { startAlfred } from './start.ts';

const HOUR_MS = 3_600_000;
const START = '2026-11-29T03:30:00.000Z'; // Sunday 09:00 IST
const PRICE_DROP_MS = Date.parse('2026-11-29T18:30:00.000Z'); // Monday 00:00 IST
const PRICE_BACK_MS = Date.parse('2026-12-02T18:30:00.000Z'); // Thursday 00:00 IST, after the deal ends
const NEXT_SUNDAY_MS = Date.parse('2026-12-06T03:30:00.000Z');
const DEFAULT_SPEED = (7 * 24 * HOUR_MS) / 90_000;
const DEAL = { productId: 'D2015', price: 2799, dropped: 2299 };
const SCHEDULED = new Set(JOB_DEFS.filter((d) => d.cadence).map((d) => d.name));
const POLL_MS = 5;

/**
 * Simulated time that never runs ahead of the week: a minute ends only once `gate` lets it and
 * `ms / speed` real ms have passed since the last one. Time lost to slow runs is made up later.
 */
export class PacedClock implements Clock {
  private simMs: number;
  private speed: number;
  private mark = Date.now();
  /** [wall ms, simulated ms] at the start and after every step, so a wall-clock stamp maps back. */
  private steps: Array<[number, number]>;
  private gate: (nextMs: number, signal?: AbortSignal) => Promise<boolean>;

  /** `gate` resolves true if it held time still (a pause), so pacing restarts from then. */
  constructor(startIso: string, speed: number, gate: (nextMs: number, signal?: AbortSignal) => Promise<boolean>) {
    this.simMs = Date.parse(startIso);
    this.speed = speed;
    this.gate = gate;
    this.steps = [[this.mark, this.simMs]];
  }

  now(): number {
    return this.simMs;
  }

  at(wallMs: number): number {
    let low = 0;
    for (let high = this.steps.length - 1; low < high;) {
      const mid = Math.ceil((low + high) / 2);
      if (this.steps[mid]![0] <= wallMs) low = mid;
      else high = mid - 1;
    }
    return this.steps[low]![1];
  }

  async sleep(ms: number, signal?: AbortSignal): Promise<void> {
    const wait = this.mark + ms / this.speed - Date.now();
    // Behind schedule, only yield: a timer costs ~15 ms on Windows, which over 10 080 minutes is minutes.
    if (wait >= 1) await sleep(wait, signal);
    else await new Promise((resolve) => setImmediate(resolve));
    const paused = await this.gate(this.simMs + ms, signal);
    this.mark = paused ? Date.now() : this.mark + ms / this.speed;
    this.simMs += ms;
    this.steps.push([Date.now(), this.simMs]);
  }
}

export interface DemoReport {
  url: string;
  runs: Record<string, number>;
  nothingNew: number;
  modelCalls: number;
  orders: { sunday: Record<string, number>; midweek: Record<string, number> };
  midweek: Array<{ sessionId: string; productIds: string[]; ordered: boolean }>;
  queued: Record<string, number>;
  folded: number;
  traces: { total: number; broken: number };
  ms: number;
  problems: string[];
}

const ist = (ms: number) => new Date(ms + 330 * 60_000).toUTCString().slice(0, 22).replace(' 2026', '');
const bump = (m: Record<string, number>, k: string, by = 1) => { m[k] = (m[k] ?? 0) + by; };

/** Answers each pending taste decision with its first option, then approves and submits. */
async function approve(actions: SessionActions, db: Db, id: string): Promise<Session> {
  for (const d of Session.parse(db.getSession(id)).decisions) {
    if (d.kind === 'taste' && d.status === 'pending' && d.chosenId === undefined && d.options[0]) await actions.pick(id, d.id, d.options[0].id);
  }
  actions.approveAll(id);
  return actions.submit(id);
}

/** Runs the week and reports what happened. `problems` is empty only if the whole story happened. */
export async function runDemo(o: { speed?: number; auto?: boolean; varDir?: string; print?: (line: string) => void; signal?: AbortSignal } = {}): Promise<DemoReport> {
  const started = Date.now();
  const print = o.print ?? (() => {});
  const auto = o.auto ?? true;
  const varDir = o.varDir ?? mkdtempSync(join(tmpdir(), 'alfred-demo-'));
  const cfg = loadConfig({ varDir, dbPath: join(varDir, 'alfred.db'), sentinelPath: join(varDir, 'KILL'), tracesDir: join(varDir, 'traces'), port: 0 });
  // Demo-only store admin: the deal opens and closes on the story's dates, never by a job.
  const deals = new DealsMartState(join(varDir, 'mock-dealsmart.db'), loadCatalog(join(cfg.dataDir, 'catalog', 'deals.json')));
  deals.setPrice(DEAL.productId, DEAL.price);
  const r: DemoReport = { url: '', runs: {}, nothingNew: 0, modelCalls: 0, orders: { sunday: {}, midweek: {} }, midweek: [], queued: {}, folded: 0, traces: { total: 0, broken: 0 }, ms: 0, problems: [] };
  const live = new Set<string>();
  let story = 0;
  let sunday: string | undefined;
  let syncDay = '';
  let syncs = 0;
  let finish!: () => void;
  const finished = new Promise<void>((resolve) => { finish = resolve; });
  const handled = new Map<string, string[]>();
  const flushSyncs = () => { if (syncs) print(`${syncDay.padEnd(17)}  sync        x${syncs}`); syncs = 0; };
  const say = (ms: number, text: string) => { flushSyncs(); print(`${ist(ms)}  ${text}`); };

  const clock = new PacedClock(START, o.speed ?? DEFAULT_SPEED, async (next, signal) => {
    let paused = false;
    let told = false;
    for (;;) {
      const killed = alfred.supervisor.db.getControl('kill_all') === 'on';
      const status = sunday && Session.parse(alfred.supervisor.db.getSession(sunday)).status;
      const waitUser = !auto && next >= PRICE_DROP_MS && (status === 'ready' || status === 'approved');
      if (waitUser && !told) { say(next, `waiting for you to approve the Sunday session at ${r.url}`); told = true; }
      if (!killed && !waitUser && !live.size && !story && !alfred.escalations.pending) break;
      paused ||= killed || waitUser;
      await sleep(POLL_MS, signal);
    }
    for (const [at, price] of [[PRICE_DROP_MS, DEAL.dropped], [PRICE_BACK_MS, DEAL.price]] as const) {
      if (next - 60_000 < at && next >= at) { deals.setPrice(DEAL.productId, price); say(at, `story     DealsMart ${DEAL.productId} whey now ₹${price}`); }
    }
    if (next >= NEXT_SUNDAY_MS + 2 * HOUR_MS) finish();
    return paused;
  });

  const act = (what: () => Promise<void>) => { story++; void what().finally(() => { story--; }); };
  const approveStory = (id: string, kind: 'sunday' | 'midweek', at: number) => act(async () => {
    try {
      const s = await approve(alfred.actions, alfred.supervisor.db, id);
      const placed = s.results.filter((x) => x.status === 'submitted');
      for (const x of placed) bump(r.orders[kind], x.storeId);
      if (kind === 'midweek') r.midweek.push({ sessionId: id, productIds: s.carts.flatMap((c) => c.lines.map((l) => l.productId)), ordered: placed.length > 0 });
      say(at, `approved  ${kind} ${id}: ${s.status}, ${placed.map((x) => `${x.storeId} ${x.orderId}`).join(', ') || 'no order'}`);
    } catch (e) {
      r.problems.push(`approving ${id} failed: ${asToolError(e).message}`);
      say(at, `approve   ${id} failed: ${asToolError(e).message}`);
    }
  });

  const onEvent = (e: BusEvent) => {
    const d = e.data;
    if (e.type === 'run_started' && SCHEDULED.has(String(d.job)) && e.runId) live.add(e.runId);
    if (e.type === 'run_start_failed' || e.type === 'scheduler_error') say(clock.now(), `${e.type} ${String(d.error ?? '')}`);
    if (e.type === 'trace.step' && d.title === 'signal_handled' && d.action === 'queue') bump(r.queued, String(d.kind));
    if (e.type === 'trace.step' && (d.title === 'signal_handled' || d.title === 'signal_noted') && e.runId) handled.set(e.runId, [...handled.get(e.runId) ?? [], `${String(d.action)} ${String(d.kind)}`]);
    if (e.type === 'trace.step' && d.title === 'signals_folded') r.folded += Number(d.count);
    if (e.type === 'trace.step' && d.title === 'session_ready' && !sunday) sunday = String(d.sessionId);
    const at = Date.parse(String(d.startedAt));
    if (e.type === 'trace.step' && d.title === 'midweek_ready' && auto) approveStory(String(d.sessionId), 'midweek', clock.now());
    if (e.type !== 'run_finished') return;
    if (e.runId) live.delete(e.runId);
    const job = String(d.job);
    bump(r.runs, job);
    if (d.usedModel) r.modelCalls++;
    if (d.outcome === 'nothing_new') r.nothingNew++;
    if (job === 'sync' && d.outcome === 'done') {
      if (ist(at).slice(0, 11) !== syncDay) { flushSyncs(); syncDay = ist(at).slice(0, 11); }
      syncs++;
      return;
    }
    say(at, `${job.padEnd(12)}${String(d.ms).padStart(6)} ms  model ${d.usedModel ? 'yes' : 'no '}  ${String(d.outcome)}${e.runId && handled.has(e.runId) ? `: ${handled.get(e.runId)!.join(', ')}` : ''}`);
    if (job === 'weekly' && at < PRICE_DROP_MS && sunday && auto) approveStory(sunday, 'sunday', at);
    if (job === 'weekly' && at >= NEXT_SUNDAY_MS) finish();
  };

  let alfred: Awaited<ReturnType<typeof startAlfred>>;
  try {
    alfred = await startAlfred(cfg, { clock });
  } catch (e) {
    deals.close();
    throw e;
  }
  alfred.supervisor.bus.on('event', onEvent);
  r.url = `http://127.0.0.1:${alfred.port}`;
  print(`Alfred demo: one simulated week from Sun 29 Nov 09:00 IST. Dashboard: ${r.url}`);
  const stop = new Promise<void>((resolve) => o.signal?.addEventListener('abort', () => resolve(), { once: true }));
  await Promise.race([finished, stop]);
  flushSyncs();
  if (o.signal?.aborted) r.problems.push('interrupted');
  const queuedLeft = alfred.supervisor.db.queuedSignals().map((s) => s.kind);
  alfred.supervisor.bus.off('event', onEvent);
  await alfred.stop();
  deals.close();

  const traces = listTraces(cfg.tracesDir);
  r.traces = { total: traces.length, broken: traces.filter((t) => !verifyTrace(t).ok).length };
  r.ms = Date.now() - started;
  const deal = r.midweek.filter((m) => m.productIds.includes(DEAL.productId));
  for (const store of alfred.supervisor.stores) if (r.orders.sunday[store.id] !== 1) r.problems.push(`expected one first-Sunday order at ${store.id}, got ${r.orders.sunday[store.id] ?? 0}`);
  if (deal.length !== 1 || !deal[0]!.ordered) r.problems.push(`expected one ordered mid-week session for ${DEAL.productId}, got ${deal.length}`);
  if (!r.queued.calendar_changed || !r.folded || queuedLeft.includes('calendar_changed')) r.problems.push('the calendar change was not queued and folded into the next Sunday');
  if (r.traces.broken || !r.traces.total) r.problems.push(`${r.traces.broken} of ${r.traces.total} traces failed to verify`);
  return r;
}

/** alfred demo [--speed N] [--no-auto] */
export async function demo(args: string[]): Promise<number> {
  const { values } = parseArgs({ args, options: { speed: { type: 'string' }, 'no-auto': { type: 'boolean' } } });
  const speed = values.speed === undefined ? undefined : Number(values.speed);
  if (speed !== undefined && !(speed > 0)) { console.error('--speed must be a positive number'); return 2; }
  const ctrl = new AbortController();
  // Held for the whole run, so Ctrl-C (and the supervisor's own re-raise) shuts down instead of exiting.
  const onSigint = () => ctrl.abort();
  process.on('SIGINT', onSigint);
  try {
    const r = await runDemo({ speed, auto: !values['no-auto'], print: (line) => console.log(line), signal: ctrl.signal });
    const list = (m: Record<string, number>) => Object.entries(m).map(([k, v]) => `${k} ${v}`).join(', ') || 'none';
    console.log('\nSummary');
    console.log(`  runs        ${list(r.runs)}`);
    console.log(`  check-ins   ${r.runs.checkin ?? 0}, ${r.nothingNew} nothing_new; model calls ${r.modelCalls}`);
    console.log(`  orders      first Sunday: ${list(r.orders.sunday)}; mid-week: ${list(r.orders.midweek)} (${r.midweek.length} approvals)`);
    console.log(`  signals     queued ${list(r.queued)}; folded into the next Sunday ${r.folded}`);
    console.log(`  traces      ${r.traces.total - r.traces.broken} of ${r.traces.total} intact`);
    console.log(`  time        ${(r.ms / 1000).toFixed(1)} s`);
    for (const p of r.problems) console.log(`  PROBLEM     ${p}`);
    console.log(r.problems.length ? '\ndemo: the story did not happen' : '\ndemo: the week happened as planned');
    return ctrl.signal.aborted ? 130 : r.problems.length ? 1 : 0;
  } finally {
    process.off('SIGINT', onSigint);
  }
}
