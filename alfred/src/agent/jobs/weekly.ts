// The weekly job: one unattended run from trigger to a ready Sunday session. It plans, searches,
// stages carts and stops for approval; it never checks out.
import { asToolError } from '../../core/errors.ts';
import type { ToolErrorCode } from '../../core/errors.ts';
import type { RunState } from '../../core/db.ts';
import type { ToolOutcome } from '../../core/runner.ts';
import { newId } from '../../core/util.ts';
import { comboHash } from '../../domain/cart.ts';
import * as cartplan from '../../domain/cartplan.ts';
import { buildNeeds, type Stages } from '../../domain/week.ts';
import type { Adjustment, Candidate, Decision, Need, Session, StoreCart, TasteMemory, WeekInputs } from '../../domain/schemas.ts';
import { cartArgs, toCandidates } from '../normalise.ts';

/** What the worker hands a job; `call` goes through ToolRunner (policy, journal, trace). */
export interface WeeklyRt {
  runId: string;
  signal: AbortSignal;
  call: (name: string, args: unknown, why: string) => Promise<ToolOutcome>;
  step: (title: string, data?: Record<string, unknown>) => void;
}

export type Recovery = 'retry' | 'substitute' | 'skip_item' | 'ask_user' | 'stop_run';
export interface FailureView { tool: string; needId?: string; code: ToolErrorCode; message: string; attempts: number }
export interface Caps { perStore: number; combo: number; budget: number }

/** The exports of domain/cartplan.ts; tests pass a fake. */
export interface CartPlanner {
  planCarts: (input: { needs: Need[]; candidates: Record<string, Candidate[]>; memory: TasteMemory; caps: Caps }) =>
    { carts: StoreCart[]; decisions: Decision[]; adjustments: Adjustment[] };
  searchQuery: (need: Need) => string;
  summary: (decisions: Decision[]) => { auto: number; taste: number; total: number };
}

export interface WeeklyDeps<I> {
  weekStart: string;
  loadInputs: (weekStart: string) => { inputs: WeekInputs; ingredients: I[] };
  stages: Stages<I>;
  /** Defaults to domain/cartplan.ts. */
  planner?: CartPlanner;
  sink: { save: (session: Session) => void };
  caps: Caps;
  memory: TasteMemory;
  recover?: (view: FailureView) => Recovery;
}

export interface JobResult { state: RunState; reason: string; sessionId?: string }

/** Rough estimate of hand-shopping time saved: a settled choice saves more than a question asked. */
const AUTO_DECISION_MINUTES = 3;
const TASTE_DECISION_MINUTES = 1;
const MAX_RECOVERY_RETRIES = 1;

/** Offline recovery: a denial or abort ends the run; anything else skips the item. */
function offlineRecover(view: FailureView): Recovery {
  return view.code === 'POLICY_DENIED' || view.code === 'ABORTED' ? 'stop_run' : 'skip_item';
}

const storeFor = (need: Need): string => (need.source === 'wishlist' || need.source === 'gift' ? 'dealsmart' : 'instamart');

type Attempt = { ok: true; result: unknown } | { ok: false; recovery: Recovery; code: ToolErrorCode; message: string };

/** One tool call plus recovery. The runner already retried retryable errors before this sees them. */
async function attempt(rt: WeeklyRt, recover: (view: FailureView) => Recovery, tool: string, args: unknown, why: string, needId?: string): Promise<Attempt> {
  for (let attempts = 1; ; attempts++) {
    const r = await rt.call(tool, args, why);
    if (r.ok) return { ok: true, result: r.result };
    const recovery = recover({ tool, needId, code: r.error.code, message: r.error.message, attempts });
    if (recovery !== 'retry' || attempts > MAX_RECOVERY_RETRIES || rt.signal.aborted) {
      return { ok: false, recovery: recovery === 'retry' ? 'skip_item' : recovery, code: r.error.code, message: r.error.message };
    }
  }
}

function stopped(rt: WeeklyRt, code: ToolErrorCode, reason: string): JobResult {
  const state: RunState = rt.signal.aborted ? 'killed' : code === 'POLICY_DENIED' ? 'blocked_by_policy' : 'failed_safe';
  rt.step('run_stopped', { state, code, reason });
  return { state, reason };
}

/** Runs the week end to end. Saves a session only if every step finished and the run was not aborted. */
export async function weeklyJob<I>(rt: WeeklyRt, deps: WeeklyDeps<I>): Promise<JobResult> {
  const recover = deps.recover ?? offlineRecover;
  const planner: CartPlanner = deps.planner ?? cartplan;
  let loaded: { inputs: WeekInputs; ingredients: I[] };
  try {
    loaded = deps.loadInputs(deps.weekStart);
  } catch (e) {
    const err = asToolError(e);
    return stopped(rt, err.code, err.message);
  }
  const { inputs, ingredients } = loaded;
  rt.step('week_loaded', { weekStart: deps.weekStart, events: inputs.calendar.length, fitnessDays: inputs.fitness.length,
    pantry: inputs.pantry.length, wishlist: inputs.wishlist.length, people: inputs.people.length, ingredients: ingredients.length });

  const built = buildNeeds(inputs, ingredients, deps.stages);
  for (const a of built.adjustments) rt.step('adjustment', a);
  rt.step('needs_built', { count: built.needs.length, needs: built.needs.map((n) => ({ id: n.id, source: n.source, qty: n.qty, unit: n.unit, reason: n.reason })) });

  const needs: Need[] = [];
  const candidates: Record<string, Candidate[]> = {};
  const skus: Record<string, string> = {};
  for (const need of built.needs) {
    if (rt.signal.aborted) return stopped(rt, 'ABORTED', 'run aborted');
    const store = storeFor(need);
    const r = await attempt(rt, recover, `${store}.search`, { query: planner.searchQuery(need) }, `find ${need.item}: ${need.reason}`, need.id);
    if (!r.ok && r.recovery === 'stop_run') return stopped(rt, r.code, r.message);
    const skip = (why: string) => rt.step('need_skipped', { needId: need.id, store, reason: `search failed, skipped: ${why}` });
    if (!r.ok) {
      skip(`${r.code}: ${r.message} (${r.recovery})`);
      continue;
    }
    let found: ReturnType<typeof toCandidates>;
    try {
      found = toCandidates(store, r.result);
    } catch (e) {
      skip(`unreadable search result: ${asToolError(e).message}`);
      continue;
    }
    if (found.dropped) rt.step('listings_dropped', { needId: need.id, store, count: found.dropped, reason: 'unmeasurable pack, non-positive price or bad max quantity' });
    needs.push(need);
    candidates[need.id] = found.candidates;
    Object.assign(skus, found.skus);
  }

  const plan = planner.planCarts({ needs, candidates, memory: deps.memory, caps: deps.caps });
  for (const a of plan.adjustments) rt.step('adjustment', a);
  for (const d of plan.decisions) {
    rt.step('decision', { id: d.id, kind: d.kind, status: d.status, rule: d.rule, needId: d.needId, chosenId: d.chosenId, reason: d.reason });
  }

  const carts: StoreCart[] = [];
  for (const cart of plan.carts) {
    if (rt.signal.aborted) return stopped(rt, 'ABORTED', 'run aborted');
    const r = await attempt(rt, recover, `${cart.storeId}.update_cart`, cartArgs(cart, skus), `stage ${cart.lines.length} lines for the Sunday session`);
    if (!r.ok && r.recovery === 'stop_run') return stopped(rt, r.code, r.message);
    if (!r.ok) {
      rt.step('cart_skipped', { storeId: cart.storeId, reason: `cart write failed, store left out: ${r.code}: ${r.message}` });
      continue;
    }
    carts.push(cart);
    rt.step('cart_written', { storeId: cart.storeId, lines: cart.lines.length, total: cart.total, hash: cart.hash });
  }
  if (rt.signal.aborted) return stopped(rt, 'ABORTED', 'run aborted');

  const counts = planner.summary(plan.decisions);
  const session: Session = {
    id: newId('ses'), runId: rt.runId, weekStart: deps.weekStart, status: 'ready', needs,
    adjustments: [...built.adjustments, ...plan.adjustments], carts, decisions: plan.decisions,
    comboHash: comboHash(carts), results: [],
    minutesSaved: counts.auto * AUTO_DECISION_MINUTES + counts.taste * TASTE_DECISION_MINUTES,
  };
  deps.sink.save(session);
  const summary = { sessionId: session.id, needs: needs.length, auto: counts.auto, taste: counts.taste,
    carts: carts.map((c) => ({ storeId: c.storeId, total: c.total })), comboHash: session.comboHash, minutesSaved: session.minutesSaved };
  rt.step('session_ready', summary);
  return { state: 'awaiting_approval', reason: `session ready: ${needs.length} needs, ${counts.taste} for you to decide`, sessionId: session.id };
}
