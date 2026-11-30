// The job registry: every job the worker can run, by name, with the local dependencies it needs
// built from the run's params and the worker's JobEnv. Stores are reached only through `rt.call`.
import { z } from 'zod';
import { CLOCK_MARK, followClock } from '../core/clock.ts';
import type { Db } from '../core/db.ts';
import { ToolError } from '../core/errors.ts';
import { DELIVERIES_KEY, carryStages, deliveredItems, parseDeliveries, restock, type Delivery } from '../domain/carryover.ts';
import type { SignalStore } from '../domain/checkin.ts';
import { weekStartAfter } from '../domain/schedule.ts';
import { parseMemory } from '../domain/memory.ts';
import { Session, WishItem, type TasteMemory } from '../domain/schemas.ts';
import { rememberedPicks } from '../core/tastedb.ts';
import { Signal } from '../domain/signals.ts';
import { WEEK_STAGES } from '../domain/week.ts';
import { WEEK_PARSERS, loadWeekInputs, midweekCalendar } from './inputs.ts';
import { RecoveryAction, makeRecover } from './planner.ts';
import { cartchurn } from './jobs/cartchurn.ts';
import { checkinJob } from './jobs/checkin.ts';
import { dealWatch } from './jobs/dealwatch.ts';
import { followUp } from './jobs/followup.ts';
import { occasion } from './jobs/occasion.ts';
import { pantryTick } from './jobs/pantrytick.ts';
import { readRows, runNow, sync, type ScriptDeps } from './jobs/sync.ts';
import { lastWeekChoices, weeklyJob } from './jobs/weekly.ts';
import { marketCheck } from './tregtools.ts';
import type { AgentRuntime, Job, JobEnv, JobResult } from './runtime.ts';

/** Per order, at most. With the stores' ETAs a delivery takes two or three; more orders share the run's call budget. */
const FOLLOWUP_POLLS = 25;
const FOLLOWUP_INTERVAL_MS = 30_000;
/** The follow-up stops this long before the run's deadline, so an order still on its way ends still_open. */
const FOLLOWUP_MARGIN_MS = 10_000;

/** Signal rows as the jobs see them. A row that no longer parses is left out, never guessed at. */
export function signalStore(db: Db): SignalStore {
  const parse = (rows: unknown[]) => rows.flatMap((row) => Signal.safeParse(row).data ?? []);
  return { unhandled: () => parse(db.unhandledSignals()), queued: () => parse(db.queuedSignals()), mark: (id, by) => db.markSignal(id, by) };
}

/** Records a delivered order once: a second delivered poll or a re-run follow-up adds nothing. An unreadable log is never overwritten. */
export function recordDelivery(db: Db, delivery: Delivery): 'recorded' | 'already' | 'log_unreadable' {
  return db.tx(() => {
    const log = parseDeliveries(db.getControl(DELIVERIES_KEY));
    if (!log) return 'log_unreadable';
    if (log.some((d) => d.storeId === delivery.storeId && d.orderId === delivery.orderId)) return 'already';
    db.setControl(DELIVERIES_KEY, JSON.stringify([...log, delivery]));
    return 'recorded';
  });
}

/** A script job, counting the new signals it writes. */
function script(run: (rt: AgentRuntime, deps: ScriptDeps) => Promise<JobResult>): Job {
  return async (rt, { db, dataDir }) => {
    let signalsOut = 0;
    const sink: ScriptDeps['sink'] = {
      addSignal: (s) => { const added = db.addSignal(s); if (added) signalsOut++; return added; },
      getControl: (key) => db.getControl(key),
      setControl: (key, value) => db.setControl(key, value),
    };
    return { ...(await run(rt, { sink, dataDir })), signalsOut };
  };
}

/** The remembered picks, by need item. */
export const tasteMemory = (db: Db): TasteMemory => parseMemory(rememberedPicks(db));

const sessions = (env: JobEnv) => ({ save: (session: Session) => env.db.saveSession(session) });

/** The run's model through the gateway, if one is configured; `used` turns true only once an answer comes back. */
function modelOf(rt: AgentRuntime) {
  const choose = rt.choose;
  const model = { used: false, ask: choose && (async (...a: Parameters<typeof choose>) => {
    const answer = await choose(...a);
    model.used = true;
    return answer;
  }) };
  return model;
}

async function checkin(rt: AgentRuntime, env: JobEnv): Promise<JobResult> {
  const signals = signalStore(env.db);
  const signalsIn = signals.unhandled().length;
  const model = modelOf(rt);
  const ask = model.ask;
  const now = runNow(rt);
  // Fails closed: an unreadable file or any set-aside entry never allows a mid-week order.
  const { away, unreadable: calendarUnreadable, skipped } = midweekCalendar(env.dataDir, now);
  if (skipped.length) rt.step('calendar_skipped', { events: skipped });
  // The job's own budget stops it cleanly, with a trace step, before the runtime's hard stop.
  const result = await checkinJob({ now, away, calendarUnreadable, signals, sink: sessions(env), caps: env.caps, memory: tasteMemory(env.db),
    choose: ask && (async (v) => (await ask('checkin', v, v.allowed)).choice), market: (call, signal) => marketCheck(rt, call, signal),
    deadlineMs: rt.budget?.deadlineMs, maxToolCalls: rt.budget?.toolCalls })(rt);
  return { ...result, signalsIn, usedModel: model.used, ...(signalsIn ? {} : { outcome: 'nothing_new' as const }) };
}

async function weekly(rt: AgentRuntime, env: JobEnv): Promise<JobResult> {
  const signals = signalStore(env.db);
  const signalsIn = signals.queued().length;
  const model = modelOf(rt);
  const ask = model.ask;
  const recover = ask && makeRecover({ costLeft: () => rt.costLeft(), generate: async (view) => {
    const { choice, costUsd } = await ask('recovery', view, RecoveryAction.options);
    return { action: choice, costUsd };
  } });
  const weekStart = weekStartAfter(runNow(rt));
  // Last Sunday's count, so the new session can say how many choices memory took off the user.
  const lastWeek = lastWeekChoices(Session.safeParse(env.db.latestWeekSession()).data, weekStart);
  // What the week left: delivered orders count in the pantry, and queued signals shape the stages.
  const deliveries = parseDeliveries(env.db.getControl(DELIVERIES_KEY)) ?? [];
  const loadInputs = (ws: string, l = loadWeekInputs(env.dataDir, ws, WEEK_PARSERS, runNow(rt))) => ({ ...l, inputs: { ...l.inputs, pantry: restock(l.inputs.pantry, deliveries, runNow(rt)) } });
  const result = await weeklyJob(rt, { weekStart, loadInputs, stages: carryStages(WEEK_STAGES, { signals: signals.queued(), deliveries, now: runNow(rt) }),
    sink: sessions(env), caps: env.caps, memory: tasteMemory(env.db), signals, recover, lastWeek });
  return { ...result, signalsIn, usedModel: model.used };
}

async function followup(rt: AgentRuntime, env: JobEnv): Promise<JobResult> {
  const id = z.string().min(1).safeParse(rt.params.sessionId);
  if (!id.success) throw new ToolError('INVALID_ARGS', 'params.sessionId is required');
  const stored = env.db.getSession(id.data);
  if (!stored) throw new ToolError('NOT_FOUND', `no session ${id.data}`);
  // The week's clock as startAlfred publishes it: simulated in the demo, real time otherwise.
  const clock = followClock(() => env.db.getControl(CLOCK_MARK));
  const deadlineMs = rt.budget?.deadlineMs;
  const stop = deadlineMs === undefined ? undefined : AbortSignal.timeout(Math.max(0, deadlineMs - FOLLOWUP_MARGIN_MS));
  const session = Session.parse(stored);
  // Rule delivery_restocks: what a delivered order brought counts in the pantry the pantry tick and the weekly job read.
  const onDelivered = async (storeId: string, orderId: string) => {
    const items = deliveredItems(session, storeId);
    const recorded = items.length ? recordDelivery(env.db, { storeId, orderId, sessionId: session.id, at: new Date(clock.now()).toISOString(), items }) : 'already';
    const store = rt.stores.find((s) => s.id === storeId)?.name ?? storeId;
    if (recorded === 'log_unreadable') await rt.step('pantry_not_counted', { storeId, orderId, reason: 'The delivery log could not be read, so this order is not counted in your pantry.' });
    if (recorded === 'recorded') await rt.step('pantry_restocked', { storeId, orderId, items: items.map((i) => i.ingredientId), reason: `Your ${store} order arrived, so I'm counting it in your pantry.` });
  };
  const orders = await followUp(rt, session.results, { maxPolls: FOLLOWUP_POLLS, calls: rt.budget?.toolCalls, intervalMs: FOLLOWUP_INTERVAL_MS, sleep: clock.sleep, now: clock.now, stop, onDelivered });
  return { state: 'completed', reason: orders.map((o) => `${o.storeId} ${o.orderId}: ${o.final}`).join('; ') || 'no submitted orders' };
}

async function dealwatch(rt: AgentRuntime, env: JobEnv): Promise<JobResult> {
  const { hits } = await dealWatch(rt, readRows(env.dataDir, 'week/wishlist.json', WishItem));
  return { state: 'completed', reason: `${hits.filter((h) => h.targetMet).length} of ${hits.length} wishlist deals at target` };
}

export const jobs: Record<string, Job> = {
  sync: script(sync),
  'pantry.tick': script(pantryTick),
  checkin,
  weekly,
  followup,
  dealwatch,
  cartchurn,
  occasion,
};
