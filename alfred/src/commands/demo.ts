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
import { listTraces, readTrace, verifyTrace } from '../core/trace.ts';
import { sleep } from '../core/util.ts';
import { Session } from '../domain/schemas.ts';
import { timeSaved } from '../domain/timesaved.ts';
import { loadCatalog } from '../stores/dealsmart/catalog.ts';
import { DealsMartState } from '../stores/dealsmart/state.ts';
import { mandateLine } from './demomandate.ts';
import { bump, checkWeek, type DemoReport, exitCode, occasionBeat, stepAllowed, summaryLines, tallyOrders, type WeekFacts } from './demoweek.ts';
import { dashboardUrl, interruptible, parsePort, startAlfred } from './start.ts';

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
const whenAborted = (signal?: AbortSignal) => new Promise<void>((resolve) => { if (signal?.aborted) resolve(); signal?.addEventListener('abort', () => resolve(), { once: true }); });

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
  private ending = false; // end() was called
  private stopped = false; // and time has stopped
  private onHeld!: () => void;
  /** Resolves once time has stopped for good after `end()`. */
  readonly held = new Promise<void>((resolve) => { this.onHeld = resolve; });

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

  /** Stops time for good once the current step's gate lets go: no later minute starts, so nothing more is scheduled. */
  end(): void { this.ending = true; }
  done(): boolean { return this.stopped; }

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
    if (this.ending) {
      this.stopped = true;
      this.onHeld();
      // Only stop() ends this wait, and it fails like any aborted sleep.
      await whenAborted(signal);
      throw signal?.reason;
    }
    this.mark = paused ? Date.now() : this.mark + ms / this.speed;
    this.simMs += ms;
    this.steps.push([Date.now(), this.simMs]);
  }
}

const ist = (ms: number) => new Date(ms + 330 * 60_000).toUTCString().slice(0, 22).replace(' 2026', '');
/** Answers each pending taste decision with its first option, then approves and submits. */
async function approve(actions: SessionActions, db: Db, id: string): Promise<Session> {
  for (const d of Session.parse(db.getSession(id)).decisions) {
    if (d.kind === 'taste' && d.status === 'pending' && d.chosenId === undefined && d.options[0]) await actions.pick(id, d.id, d.options[0].id);
  }
  actions.approveAll(id);
  return actions.submit(id);
}

/**
 * Runs the week and reports what happened. `problems` is empty only if the whole story happened.
 * With `hold` (the CLI only), time stops at the end and `hold(r)` runs with the dashboard still up.
 */
export async function runDemo(o: { port?: number; speed?: number; auto?: boolean; persona?: string; traps?: string[]; varDir?: string; print?: (line: string) => void; signal?: AbortSignal; hold?: (r: DemoReport) => Promise<void> } = {}): Promise<DemoReport> {
  const started = Date.now();
  const print = o.print ?? (() => {});
  const auto = o.auto ?? true;
  const varDir = o.varDir ?? mkdtempSync(join(tmpdir(), 'alfred-demo-'));
  // The persona's seeds over the defaults, in a copy: data/ itself is never written.
  const dataDir = join(varDir, 'data');
  const persona = layerPersona(join(ROOT, 'data'), o.persona ?? 'default', dataDir, o.traps);
  const base = loadConfig({ varDir, dataDir, dbPath: join(varDir, 'alfred.db'), sentinelPath: join(varDir, 'KILL'), tracesDir: join(varDir, 'traces'), port: o.port ?? 0 });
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
  // When the first-Sunday orders went in: the auto approval, or with --no-auto any time before Monday.
  let sundayBy = auto ? undefined : APPROVE_BY_MS;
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

  let over = false;
  const clock = new PacedClock(START, o.speed ?? PACE_SPEED.fast!, async (next, signal) => {
    let paused = false;
    let told = false;
    for (;;) {
      const killed = alfred.supervisor.db.getControl('kill_all') === 'on';
      // Kills are stamped with clock.now(), the simulated minute in progress, which can lag the real
      // kill. The clock holds while runs, story steps or the kill itself are live, so the stamp is
      // the minute of whatever the kill interrupted, never later.
      if (killed && !off) kills.push(clock.now());
      off = killed;
      const status = sunday && Session.parse(alfred.supervisor.db.getSession(sunday)).status;
      const waitUser = !auto && next >= APPROVE_BY_MS && (status === 'ready' || status === 'approved');
      if (waitUser && !told) { say(next, `waiting for you to approve the Sunday session at ${r.url}`); told = true; }
      const busy = live.size > 0 || story > 0 || alfred.escalations.pending > 0 || alfred.mandates.pending > 0;
      if (stepAllowed({ killed, waitUser, busy, heldOver: o.hold !== undefined && over })) break;
      paused ||= killed || waitUser;
      await sleep(POLL_MS, signal);
    }
    for (const [at, price] of moves) {
      if (deal && next - 60_000 < at && next >= at) { deals.setPrice(deal.productId, price); say(at, `story     DealsMart ${deal.productId} now ₹${price}`); }
    }
    if (next >= NEXT_SUNDAY_MS + 2 * HOUR_MS) end();
    return paused;
  });

  const end = () => { over = true; if (o.hold) clock.end(); finish(); };
  const act = (what: () => Promise<void>) => { story++; void what().finally(() => { story--; }); };
  const approveStory = (id: string, kind: 'sunday', at: number) => act(async () => {
    const tried = clock.now();
    if (kind === 'sunday') sundayBy = tried;
    try {
      // The stand-in signs Sunday's session and the mandate, nothing else: it never approves mid-week.
      if (kind === 'sunday') alfred.mandates.sign('demo_standin');
      const s = await approve(alfred.actions, alfred.supervisor.db, id);
      const placed = s.results.filter((x) => x.status === 'submitted');
      const left = cfg.capPerWeek - alfred.supervisor.db.spendSince(new Date(Date.now() - SPEND_WINDOW_MS).toISOString());
      say(at, `approved  ${kind} ${id}: ${s.status}, ${placed.map((x) => `${x.storeId} ${x.orderId}`).join(', ') || 'no order'}; ₹${left} left this week`);
    } catch (e) {
      failedApprovals.push({ id, error: asToolError(e).message, at: tried, byKill: alfred.supervisor.db.getControl('kill_all') === 'on' });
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
    const said = mandateLine(e, ist);
    if (said) say(clock.now(), said);
    // Auto presses "Plan it" only; the occasion cart always waits for a person.
    if (e.type === 'trace.step') occasionBeat(d, r, (text) => say(clock.now(), text), auto ? () => act(async () => { await (await alfred.supervisor.startRun('occasion', { mode: 'plan', budget: JOB_DEFS.find((j) => j.name === 'occasion')?.budget, now: new Date(clock.now()).toISOString() }, 'demo')).done; }) : undefined);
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
    if (job === 'weekly' && at < APPROVE_BY_MS && auto) sundayBy = clock.now();
    if (job === 'weekly' && at < APPROVE_BY_MS && sunday && auto) approveStory(sunday, 'sunday', at);
    if (job === 'weekly' && at >= NEXT_SUNDAY_MS) end();
  };

  let alfred: Awaited<ReturnType<typeof startAlfred>>;
  try {
    alfred = await startAlfred(cfg, { clock });
  } catch (e) {
    deals.close();
    throw e;
  }
  alfred.supervisor.bus.on('event', onEvent);
  r.url = dashboardUrl(alfred.port);
  print(`Alfred demo: ${persona.title}. One simulated week from Sun 29 Nov 09:00 IST. Dashboard: ${r.url}`);
  const stop = whenAborted(o.signal);
  await Promise.race([finished, stop]);
  // The gate lets the last runs finish before time stops, so a held report is taken after them.
  if (o.hold) await Promise.race([clock.held, stop]);
  flushSyncs();
  if (o.signal?.aborted) r.problems.push('interrupted');
  const queuedLeft = alfred.supervisor.db.queuedSignals().map((s) => s.kind);
  const saved = (id: string) => Session.parse(alfred.supervisor.db.getSession(id));
  Object.assign(r, tallyOrders(sunday === undefined ? undefined : saved(sunday), midweekIds.map(saved)));
  r.choices = Session.safeParse(alfred.supervisor.db.latestWeekSession()).data?.choices;
  alfred.supervisor.bus.off('event', onEvent);
  const sundayStores = persona.sundayStores ?? alfred.supervisor.stores.map((s) => s.id);
  const dealWindow = deal && { productId: deal.productId, midweek: deal.midweek, from: Date.parse(deal.dropAt), to: deal.backAt ? Date.parse(deal.backAt) : NEXT_SUNDAY_MS };
  const check = () => {
    const traces = listTraces(cfg.tracesDir);
    r.traces = { total: traces.length, broken: traces.filter((t) => !verifyTrace(t).ok).length };
    r.timeSaved = timeSaved(traces.flatMap(readTrace));
    r.ms = Date.now() - started;
    const checked = checkWeek({ ...r, sundayStores, deal: dealWindow, queuedLeft, failedApprovals, kills, finalKilled, sundayBy, auto });
    r.problems.push(...checked.problems);
    r.explained = checked.explained;
  };
  // Held, the week is checked while Alfred is up: time has stopped and no scheduled run is live.
  const held = o.hold !== undefined && !o.signal?.aborted;
  try {
    if (held) { check(); await o.hold!(r); }
  } finally {
    await alfred.stop();
    deals.close();
  }
  if (!held) check();
  return r;
}

/** alfred demo [--persona NAME] [--trap NAME]... [--pace slow|fast] [--speed N] [--no-auto] [--port N] */
export async function demo(args: string[]): Promise<number> {
  const { values } = parseArgs({ args, options: { persona: { type: 'string' }, trap: { type: 'string', multiple: true }, pace: { type: 'string' }, speed: { type: 'string' }, 'no-auto': { type: 'boolean' }, port: { type: 'string' } } });
  if (values.pace !== undefined && !Object.hasOwn(PACE_SPEED, values.pace)) { console.error('--pace must be slow or fast'); return 2; }
  const speed = values.speed === undefined ? PACE_SPEED[values.pace ?? 'fast']! : Number(values.speed);
  if (!(speed > 0)) { console.error('--speed must be a positive number'); return 2; }
  const port = parsePort(values.port);
  if (Number.isNaN(port)) { console.error('--port must be a whole number from 0 to 65535'); return 2; }
  const ctrl = new AbortController();
  // Held for the whole run, so the first Ctrl-C shuts down cleanly; a second exits at once if that hangs.
  const onSigint = interruptible(() => ctrl.abort());
  process.on('SIGINT', onSigint);
  const summary = (r: DemoReport) => { for (const line of summaryLines(r)) console.log(line); };
  // After the week the dashboard stays up on the final state until Ctrl-C.
  const hold = async (r: DemoReport) => {
    summary(r);
    console.log(`\nThe week is done. The dashboard stays open at ${r.url}. Press Ctrl+C to stop.`);
    await whenAborted(ctrl.signal);
    console.log('stopping...');
  };
  try {
    const r = await runDemo({ port, speed, auto: !values['no-auto'], persona: values.persona, traps: values.trap, print: (line) => console.log(line), signal: ctrl.signal, hold });
    // Only a week cut short skips the hold, and with it the summary.
    if (r.problems.includes('interrupted')) summary(r);
    return exitCode(r);
  } finally {
    process.off('SIGINT', onSigint);
  }
}
