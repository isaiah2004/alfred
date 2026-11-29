// alfred demo: one simulated week through the real supervisor, stores, scheduler and checkout.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import type { SessionActions } from '../agent/checkout.ts';
import { layerPersona, personaCaps } from '../agent/persona.ts';
import { JOB_DEFS } from '../agent/registry.ts';
import { loadConfig, ROOT } from '../config.ts';
import type { BusEvent } from '../core/bus.ts';
import type { Clock } from '../core/clock.ts';
import type { Db } from '../core/db.ts';
import { asToolError } from '../core/errors.ts';
import { SPEND_WINDOW_MS } from '../core/policy.ts';
import { listTraces, verifyTrace } from '../core/trace.ts';
import { sleep } from '../core/util.ts';
import { Session } from '../domain/schemas.ts';
import { loadCatalog } from '../stores/dealsmart/catalog.ts';
import { DealsMartState } from '../stores/dealsmart/state.ts';
import { startAlfred } from './start.ts';

const HOUR_MS = 3_600_000;
const START = '2026-11-29T03:30:00.000Z'; // Sunday 09:00 IST
/** The first Sunday session is approved before Monday 00:00 IST, when the week's story starts. */
const APPROVE_BY_MS = Date.parse('2026-11-29T18:30:00.000Z');
const NEXT_SUNDAY_MS = Date.parse('2026-12-06T03:30:00.000Z');
const WEEK_MS = 7 * 24 * HOUR_MS;
/** `--pace fast` (the default) shows the week in 90 s; `--pace slow` in 5 minutes, for a camera. */
export const PACE_SPEED: Record<string, number> = { fast: WEEK_MS / 90_000, slow: WEEK_MS / 300_000 };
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
  /** Checks the kill switch made impossible, said plainly. They do not fail the demo. */
  explained: string[];
}

/** What the end-of-week check reads. `kills` are the simulated times Alfred was found switched off. */
export interface WeekFacts extends Pick<DemoReport, 'orders' | 'midweek' | 'queued' | 'folded' | 'traces'> {
  sundayStores: string[];
  deal?: { productId: string; midweek: boolean; from: number; to: number };
  queuedLeft: string[];
  failedApprovals: Array<{ id: string; error: string; byKill: boolean }>;
  kills: number[];
  /** The next Sunday's weekly run ended `killed`, so by design it saved no session. */
  finalKilled: boolean;
}

const ist = (ms: number) => new Date(ms + 330 * 60_000).toUTCString().slice(0, 22).replace(' 2026', '');
const bump = (m: Record<string, number>, k: string, by = 1) => { m[k] = (m[k] ?? 0) + by; };

/**
 * Orders placed, read from the saved sessions: whoever approved them (this script, the phone or the
 * dashboard), a submitted store result is an order.
 */
export function tallyOrders(sunday: Session | undefined, midweek: Session[]): Pick<DemoReport, 'orders' | 'midweek'> {
  const orders: DemoReport['orders'] = { sunday: {}, midweek: {} };
  const placed = (s: Session) => s.results.filter((x) => x.status === 'submitted').map((x) => x.storeId);
  for (const store of sunday ? placed(sunday) : []) bump(orders.sunday, store);
  for (const s of midweek) for (const store of placed(s)) bump(orders.midweek, store);
  return { orders, midweek: midweek.map((s) => ({ sessionId: s.id, productIds: s.carts.flatMap((c) => c.lines.map((l) => l.productId)), ordered: placed(s).length > 0 })) };
}

/**
 * The story's checks. A check the kill switch made impossible is explained, not failed, but only
 * when Alfred was off in that check's own window; anything a kill does not explain stays a problem.
 */
export function checkWeek(f: WeekFacts): Pick<DemoReport, 'problems' | 'explained'> {
  const problems: string[] = [];
  const explained: string[] = [];
  const offIn = (from: number, to: number) => f.kills.some((t) => t >= from && t <= to);
  for (const a of f.failedApprovals) if (!a.byKill) problems.push(`approving ${a.id} failed: ${a.error}`);
  const missing = f.sundayStores.filter((id) => f.orders.sunday[id] !== 1);
  if (missing.length && offIn(-Infinity, APPROVE_BY_MS)) explained.push(`Alfred was switched off during the first Sunday. No order went to ${missing.join(' or ')}, as designed.`);
  else for (const id of missing) problems.push(`expected one first-Sunday order at ${id}, got ${f.orders.sunday[id] ?? 0}`);
  const bought = f.deal?.midweek ? f.midweek.filter((m) => m.productIds.includes(f.deal!.productId)) : [];
  if (f.deal?.midweek && (bought.length !== 1 || !bought[0]!.ordered)) {
    if (offIn(f.deal.from, f.deal.to)) explained.push(`Alfred was switched off while the ${f.deal.productId} deal was on. That top-up was stopped, as designed.`);
    else problems.push(`expected one ordered mid-week session for ${f.deal.productId}, got ${bought.length} staged, ${bought.filter((m) => m.ordered).length} ordered`);
  }
  if (!f.queued.calendar_changed) problems.push('the calendar change was never queued');
  else if ((!f.folded || f.queuedLeft.includes('calendar_changed')) && !f.finalKilled) problems.push('the calendar change was queued but not folded into the next Sunday');
  if (f.finalKilled) {
    const n = [f.orders.sunday, f.orders.midweek].flatMap(Object.values).reduce((a, b) => a + b, 0);
    explained.push(`Alfred was switched off during Sunday's run. Nothing was saved, as designed. ${n} ${n === 1 ? 'order' : 'orders'} from earlier in the week ${n === 1 ? 'stands' : 'stand'}.`);
  }
  if (f.traces.broken || !f.traces.total) problems.push(`${f.traces.broken} of ${f.traces.total} traces failed to verify`);
  return { problems, explained };
}

/** Answers each pending taste decision with its first option, then approves and submits. */
async function approve(actions: SessionActions, db: Db, id: string): Promise<Session> {
  for (const d of Session.parse(db.getSession(id)).decisions) {
    if (d.kind === 'taste' && d.status === 'pending' && d.chosenId === undefined && d.options[0]) await actions.pick(id, d.id, d.options[0].id);
  }
  actions.approveAll(id);
  return actions.submit(id);
}

/** Runs the week and reports what happened. `problems` is empty only if the whole story happened. */
export async function runDemo(o: { speed?: number; auto?: boolean; persona?: string; varDir?: string; print?: (line: string) => void; signal?: AbortSignal } = {}): Promise<DemoReport> {
  const started = Date.now();
  const print = o.print ?? (() => {});
  const auto = o.auto ?? true;
  const varDir = o.varDir ?? mkdtempSync(join(tmpdir(), 'alfred-demo-'));
  // The persona's seeds over the defaults, in a copy: data/ itself is never written.
  const dataDir = join(varDir, 'data');
  const persona = layerPersona(join(ROOT, 'data'), o.persona ?? 'default', dataDir);
  const base = loadConfig({ varDir, dataDir, dbPath: join(varDir, 'alfred.db'), sentinelPath: join(varDir, 'KILL'), tracesDir: join(varDir, 'traces'), port: 0 });
  const cfg = { ...base, ...personaCaps(persona, base) };
  const deal = persona.deal;
  const moves: Array<[number, number]> = deal ? [[Date.parse(deal.dropAt), deal.dropped], ...(deal.backAt ? [[Date.parse(deal.backAt), deal.price] as [number, number]] : [])] : [];
  // Demo-only store admin: the deal opens and closes on the story's dates, never by a job.
  const deals = new DealsMartState(join(varDir, 'mock-dealsmart.db'), loadCatalog(join(cfg.dataDir, 'catalog', 'deals.json')));
  if (deal) deals.setPrice(deal.productId, deal.price);
  const r: DemoReport = { url: '', runs: {}, nothingNew: 0, modelCalls: 0, orders: { sunday: {}, midweek: {} }, midweek: [], queued: {}, folded: 0, traces: { total: 0, broken: 0 }, ms: 0, problems: [], explained: [] };
  const kills: number[] = [];
  const failedApprovals: WeekFacts['failedApprovals'] = [];
  let off = false;
  let finalKilled = false;
  const live = new Set<string>();
  let story = 0;
  let sunday: string | undefined;
  let syncDay = '';
  let syncs = 0;
  let finish!: () => void;
  const finished = new Promise<void>((resolve) => { finish = resolve; });
  const handled = new Map<string, string[]>();
  const foldedBy = new Map<string, number>();
  const midweekIds: string[] = [];
  const flushSyncs = () => { if (syncs) print(`${syncDay.padEnd(17)}  sync        x${syncs}`); syncs = 0; };
  const say = (ms: number, text: string) => { flushSyncs(); print(`${ist(ms)}  ${text}`); };

  const clock = new PacedClock(START, o.speed ?? PACE_SPEED.fast!, async (next, signal) => {
    let paused = false;
    let told = false;
    for (;;) {
      const killed = alfred.supervisor.db.getControl('kill_all') === 'on';
      if (killed && !off) kills.push(clock.now());
      off = killed;
      const status = sunday && Session.parse(alfred.supervisor.db.getSession(sunday)).status;
      const waitUser = !auto && next >= APPROVE_BY_MS && (status === 'ready' || status === 'approved');
      if (waitUser && !told) { say(next, `waiting for you to approve the Sunday session at ${r.url}`); told = true; }
      if (!killed && !waitUser && !live.size && !story && !alfred.escalations.pending) break;
      paused ||= killed || waitUser;
      await sleep(POLL_MS, signal);
    }
    for (const [at, price] of moves) {
      if (deal && next - 60_000 < at && next >= at) { deals.setPrice(deal.productId, price); say(at, `story     DealsMart ${deal.productId} now ₹${price}`); }
    }
    if (next >= NEXT_SUNDAY_MS + 2 * HOUR_MS) finish();
    return paused;
  });

  const act = (what: () => Promise<void>) => { story++; void what().finally(() => { story--; }); };
  const approveStory = (id: string, kind: 'sunday' | 'midweek', at: number) => act(async () => {
    try {
      const s = await approve(alfred.actions, alfred.supervisor.db, id);
      const placed = s.results.filter((x) => x.status === 'submitted');
      const left = cfg.capPerWeek - alfred.supervisor.db.spendSince(new Date(Date.now() - SPEND_WINDOW_MS).toISOString());
      say(at, `approved  ${kind} ${id}: ${s.status}, ${placed.map((x) => `${x.storeId} ${x.orderId}`).join(', ') || 'no order'}; ₹${left} left this week`);
    } catch (e) {
      failedApprovals.push({ id, error: asToolError(e).message, byKill: alfred.supervisor.db.getControl('kill_all') === 'on' });
      say(at, `approve   ${id} failed: ${asToolError(e).message}`);
    }
  });

  const onEvent = (e: BusEvent) => {
    const d = e.data;
    if (e.type === 'kill_requested') kills.push(clock.now());
    if (e.type === 'run_started' && SCHEDULED.has(String(d.job)) && e.runId) live.add(e.runId);
    if (e.type === 'run_start_failed' || e.type === 'scheduler_error') say(clock.now(), `${e.type} ${String(d.error ?? '')}`);
    if (e.type === 'trace.step' && d.title === 'signal_handled' && d.action === 'queue') bump(r.queued, String(d.kind));
    if (e.type === 'trace.step' && (d.title === 'signal_handled' || d.title === 'signal_noted') && e.runId) handled.set(e.runId, [...handled.get(e.runId) ?? [], `${String(d.action)} ${String(d.kind)}`]);
    if (e.type === 'trace.step' && d.title === 'signals_folded') { r.folded += Number(d.count); if (e.runId) foldedBy.set(e.runId, Number(d.count)); }
    if (e.type === 'trace.step' && d.title === 'session_ready' && !sunday) sunday = String(d.sessionId);
    const at = Date.parse(String(d.startedAt));
    if (e.type === 'trace.step' && d.title === 'midweek_ready') midweekIds.push(String(d.sessionId));
    if (e.type === 'trace.step' && d.title === 'midweek_ready' && auto) approveStory(String(d.sessionId), 'midweek', clock.now());
    if (e.type !== 'run_finished') return;
    if (e.runId) live.delete(e.runId);
    const job = String(d.job);
    bump(r.runs, job);
    if (d.usedModel) r.modelCalls++;
    if (d.outcome === 'nothing_new') r.nothingNew++;
    // A killed run saves nothing, so its folds do not count. Its kill time is now: the clock holds while killed.
    if (d.outcome === 'killed') { kills.push(clock.now()); r.folded -= (e.runId && foldedBy.get(e.runId)) || 0; }
    if (d.outcome === 'killed' && job === 'weekly' && at >= NEXT_SUNDAY_MS) finalKilled = true;
    if (job === 'sync' && d.outcome === 'done') {
      if (ist(at).slice(0, 11) !== syncDay) { flushSyncs(); syncDay = ist(at).slice(0, 11); }
      syncs++;
      return;
    }
    say(at, `${job.padEnd(12)}${String(d.ms).padStart(6)} ms  model ${d.usedModel ? 'yes' : 'no '}  ${String(d.outcome)}${e.runId && handled.has(e.runId) ? `: ${handled.get(e.runId)!.join(', ')}` : ''}`);
    if (job === 'weekly' && at < APPROVE_BY_MS && sunday && auto) approveStory(sunday, 'sunday', at);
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
  print(`Alfred demo: ${persona.title}. One simulated week from Sun 29 Nov 09:00 IST. Dashboard: ${r.url}`);
  const stop = new Promise<void>((resolve) => o.signal?.addEventListener('abort', () => resolve(), { once: true }));
  await Promise.race([finished, stop]);
  flushSyncs();
  if (o.signal?.aborted) r.problems.push('interrupted');
  const queuedLeft = alfred.supervisor.db.queuedSignals().map((s) => s.kind);
  const saved = (id: string) => Session.parse(alfred.supervisor.db.getSession(id));
  Object.assign(r, tallyOrders(sunday === undefined ? undefined : saved(sunday), midweekIds.map(saved)));
  alfred.supervisor.bus.off('event', onEvent);
  await alfred.stop();
  deals.close();

  const traces = listTraces(cfg.tracesDir);
  r.traces = { total: traces.length, broken: traces.filter((t) => !verifyTrace(t).ok).length };
  r.ms = Date.now() - started;
  const sundayStores = persona.sundayStores ?? alfred.supervisor.stores.map((s) => s.id);
  const dealWindow = deal && { productId: deal.productId, midweek: deal.midweek, from: Date.parse(deal.dropAt), to: deal.backAt ? Date.parse(deal.backAt) : NEXT_SUNDAY_MS };
  const checked = checkWeek({ ...r, sundayStores, deal: dealWindow, queuedLeft, failedApprovals, kills, finalKilled });
  r.problems.push(...checked.problems);
  r.explained = checked.explained;
  return r;
}

/** alfred demo [--persona NAME] [--pace slow|fast] [--speed N] [--no-auto] */
export async function demo(args: string[]): Promise<number> {
  const { values } = parseArgs({ args, options: { persona: { type: 'string' }, pace: { type: 'string' }, speed: { type: 'string' }, 'no-auto': { type: 'boolean' } } });
  if (values.pace !== undefined && !Object.hasOwn(PACE_SPEED, values.pace)) { console.error('--pace must be slow or fast'); return 2; }
  const speed = values.speed === undefined ? PACE_SPEED[values.pace ?? 'fast']! : Number(values.speed);
  if (!(speed > 0)) { console.error('--speed must be a positive number'); return 2; }
  const ctrl = new AbortController();
  // Held for the whole run, so Ctrl-C (and the supervisor's own re-raise) shuts down instead of exiting.
  const onSigint = () => ctrl.abort();
  process.on('SIGINT', onSigint);
  try {
    const r = await runDemo({ speed, auto: !values['no-auto'], persona: values.persona, print: (line) => console.log(line), signal: ctrl.signal });
    const list = (m: Record<string, number>) => Object.entries(m).map(([k, v]) => `${k} ${v}`).join(', ') || 'none';
    console.log('\nSummary');
    console.log(`  runs        ${list(r.runs)}`);
    console.log(`  check-ins   ${r.runs.checkin ?? 0}, ${r.nothingNew} nothing_new; model calls ${r.modelCalls}`);
    console.log(`  orders      first Sunday: ${list(r.orders.sunday)}; mid-week: ${list(r.orders.midweek)} (${r.midweek.filter((m) => m.ordered).length} of ${r.midweek.length} top-ups approved)`);
    console.log(`  signals     queued ${list(r.queued)}; folded into the next Sunday ${r.folded}`);
    console.log(`  traces      ${r.traces.total - r.traces.broken} of ${r.traces.total} intact`);
    console.log(`  time        ${(r.ms / 1000).toFixed(1)} s`);
    for (const p of r.explained) console.log(`  kill switch ${p}`);
    for (const p of r.problems) console.log(`  PROBLEM     ${p}`);
    console.log(r.problems.length ? '\ndemo: the story did not happen' : r.explained.length ? '\ndemo: the week happened as planned, up to where Alfred was switched off' : '\ndemo: the week happened as planned');
    return ctrl.signal.aborted ? 130 : r.problems.length ? 1 : 0;
  } finally {
    process.off('SIGINT', onSigint);
  }
}
