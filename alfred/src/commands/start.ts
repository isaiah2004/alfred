import { join } from 'node:path';
import { parseArgs } from 'node:util';
import type { SessionActions } from '../agent/checkout.ts';
import { createCheckout } from '../agent/checkoutrun.ts';
import { createMandates, type Mandates } from '../agent/mandaterun.ts';
import { JOB_DEFS } from '../agent/registry.ts';
import { forwardedHost, loadConfig, type Config } from '../config.ts';
import { CLOCK_MARK, nextMark, realClock, type Clock } from '../core/clock.ts';
import { escalateUrgent } from '../proc/escalate.ts';
import { Scheduler } from '../proc/scheduler.ts';
import { Supervisor } from '../proc/supervisor.ts';
import { startDashboard } from '../server/http.ts';

/** How often the clock is published for the gateway's mock stores and the jobs, in real ms. */
const MARK_EVERY_MS = 250;

/** How often the scheduler checks prices, from its config: the minutes between `sync` runs (they include the deal watch). */
export function priceCheckEvery(): number | undefined {
  const cadence = JOB_DEFS.find((d) => d.name === 'sync')?.cadence;
  return cadence && 'every' in cadence ? cadence.every : undefined;
}

/**
 * The supervisor (gateway and mock stores), the dashboard and the scheduler, wired together.
 * `actions` is the Session page's checkout: Approve all through the supervisor's tokens unless a test injects one.
 */
export async function startAlfred(cfg: Config, o: { clock: Clock; actions?: SessionActions }) {
  const supervisor = new Supervisor(cfg);
  const scheduler = new Scheduler({
    startRun: supervisor.startRun.bind(supervisor), db: supervisor.db, clock: o.clock, defs: JOB_DEFS, publish: supervisor.bus.publish.bind(supervisor.bus),
  });
  let dashboard: Awaited<ReturnType<typeof startDashboard>>;
  let actions: SessionActions;
  let mandates: Mandates | undefined;
  // One clock for every process: the gateway and the workers follow these marks, in real or simulated time.
  let mark = nextMark(o.clock);
  const publish = () => {
    try { supervisor.db.setControl(CLOCK_MARK, JSON.stringify(mark = nextMark(o.clock, mark))); } catch { /* the next tick tries again; a stale mark reads as real time */ }
  };
  publish();
  const marks = setInterval(publish, MARK_EVERY_MS);
  try {
    await supervisor.start();
    const checkout = o.actions ? undefined : createCheckout({ supervisor, db: supervisor.db, cfg });
    actions = o.actions ?? checkout!;
    mandates = createMandates({ db: supervisor.db, bus: supervisor.bus, tracesDir: cfg.tracesDir, caps: cfg, now: () => o.clock.now(), checkout });
    dashboard = await startDashboard({ mandates, db: supervisor.db, bus: supervisor.bus, port: cfg.port, publicDir: join(cfg.root, 'public'), costBudgetUsd: cfg.costBudgetUsd, caps: cfg, dataDir: cfg.dataDir, clock: o.clock, checkEveryMinutes: priceCheckEvery(), actions, forwardedHost, tracesDir: cfg.tracesDir,
      // Occasions always ask: the dashboard starts the plan and cart runs, and approval goes through the top-up page.
      occasionRun: (p) => supervisor.startRun('occasion', { ...p, budget: JOB_DEFS.find((d) => d.name === 'occasion')?.budget, now: new Date(o.clock.now()).toISOString() }, 'dashboard') });
  } catch (e) {
    clearInterval(marks);
    mandates?.stop();
    await supervisor.stop();
    throw e;
  }
  const escalations = escalateUrgent({ bus: supervisor.bus, db: supervisor.db, requestCheckin: (reason) => scheduler.requestCheckin(reason) });
  scheduler.start();
  return {
    supervisor, scheduler, escalations, actions, mandates: mandates!, port: dashboard.port,
    /** Stops starting jobs first, then the dashboard, then kills any live run and the gateway. */
    async stop(): Promise<void> {
      clearInterval(marks);
      escalations.stop();
      mandates?.stop();
      await scheduler.stop();
      await dashboard.close();
      await supervisor.stop();
    },
  };
}

/** A SIGINT listener: the first Ctrl-C runs `first`, the clean stop; another, while that hangs, exits 130 at once. */
export function interruptible(first: () => void, exit: (code: number) => void = (code) => process.exit(code)): () => void {
  let pressed = false;
  return () => {
    if (pressed) return exit(130);
    pressed = true;
    first();
  };
}

/** `--port N`: a whole number from 0 to 65535 (0 picks a free port), undefined when absent, NaN when invalid. */
export function parsePort(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  return /^\d{1,5}$/.test(value) && Number(value) <= 65535 ? Number(value) : NaN;
}

/** Where to open the dashboard: the forwarded https address inside a codespace, else loopback. */
export function dashboardUrl(port: number): string {
  const fwd = forwardedHost(port);
  return fwd ? `https://${fwd}` : `http://127.0.0.1:${port}`;
}

/** alfred start [--port N] : runs Alfred until Ctrl-C, then stops everything cleanly. */
export async function start(args: string[]): Promise<number> {
  let raw: string | undefined;
  try { raw = parseArgs({ args, options: { port: { type: 'string' } } }).values.port; } catch { console.error('usage: alfred start [--port N]'); return 2; }
  const port = parsePort(raw);
  if (Number.isNaN(port)) { console.error('--port must be a whole number from 0 to 65535'); return 2; }
  // Held for the whole run, so the first Ctrl-C shuts down cleanly; a second exits at once if that hangs.
  let interrupted!: () => void;
  const stopping = new Promise<void>((resolve) => { interrupted = resolve; });
  const onSigint = interruptible(() => interrupted());
  process.on('SIGINT', onSigint);
  try {
    const alfred = await startAlfred(loadConfig(port === undefined ? {} : { port }), { clock: realClock });
    console.log(`Alfred is running. Dashboard: ${dashboardUrl(alfred.port)}  (Ctrl-C stops everything)`);
    await stopping;
    console.log('stopping...');
    await alfred.stop();
    return 0;
  } finally {
    process.off('SIGINT', onSigint);
  }
}
