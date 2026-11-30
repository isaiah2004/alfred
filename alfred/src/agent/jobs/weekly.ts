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
import { foldSignals, type SignalStore } from '../../domain/checkin.ts';
import { emptyCounts, estimateMinutes, UNIT_PRICE_RULES } from '../../domain/timesaved.ts';
import type { Adjustment, Candidate, Decision, Need, Session, StoreCart, TasteMemory, WeekInputs } from '../../domain/schemas.ts';
import type { Hiding } from '../../domain/injection.ts';
import { cartArgs, toCandidates } from '../normalise.ts';
import { mergeNeeds, readRecipes } from '../recipes.ts';
import { offlineRecover, type RecoveryAction, type RecoveryView } from '../planner.ts';

/** What the worker hands a job; `call` goes through ToolRunner (policy, journal, trace). */
export interface WeeklyRt {
  runId: string;
  signal: AbortSignal;
  call: (name: string, args: unknown, why: string) => Promise<ToolOutcome>;
  step: (title: string, data?: Record<string, unknown>) => void;
}

type Choice = { action: RecoveryAction; rule: string; reason: string };
/** `offlineRecover` or `makeRecover(...)` from agent/planner.ts. */
export type Recover = (view: RecoveryView) => Choice | Promise<Choice>;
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
  loadInputs: (weekStart: string) => Loaded<I>;
  stages: Stages<I>;
  /** Defaults to domain/cartplan.ts. */
  planner?: CartPlanner;
  sink: { save: (session: Session) => void };
  caps: Caps;
  memory: TasteMemory;
  /** Defaults to the offline recovery rules. */
  recover?: Recover;
  /** Signals the check-in queued for Sunday; folded into the inputs and needs, marked once the session is saved. */
  signals?: SignalStore;
  /** How many choices last Sunday's session left to the user, if there was one. */
  lastWeek?: number;
}

type Loaded<I> = { inputs: WeekInputs; ingredients: I[]; skipped?: string[]; flagged?: Array<{ id: string; title: string; phrase: string; hiding: Hiding }> };

export interface JobResult { state: RunState; reason: string; sessionId?: string }

/** Bounds retries even if a model keeps choosing `retry`. */
const MAX_RECOVERY_RETRIES = 2;
/** How a flagged instruction was hidden, in words, for the trace reason. */
const HIDDEN_IN: Record<Hiding, string> = { plain: '', zero_width: ' between zero-width characters', base64: ' in base64' };

/** Choices left to the user: taste decisions with something to choose (an option-less one is closed at approval). */
export const choicesLeft = (decisions: Decision[]): number => decisions.filter((d) => d.kind === 'taste' && d.options.length > 0).length;
/** The previous Sunday's count, only if that session is for exactly the week before `weekStart`. */
export function lastWeekChoices(previous: Session | undefined, weekStart: string): number | undefined {
  const lastWeekStart = new Date(Date.parse(`${weekStart}T00:00:00Z`) - 7 * 86_400_000).toISOString().slice(0, 10);
  return previous?.weekStart === lastWeekStart ? choicesLeft(previous.decisions) : undefined;
}

const storeFor = (need: Need): string => (need.source === 'wishlist' || need.source === 'gift' ? 'dealsmart' : 'instamart');

type Attempt = { ok: true; result: unknown } | { ok: false; action: RecoveryAction; rule: string; code: ToolErrorCode; message: string };
type Context = { needId?: string; needSource: Need['source']; perishable: boolean; budgetLeft: number };

/** One store call plus recovery. The runner already retried retryable errors before this sees them. */
async function attempt(rt: WeeklyRt, recover: Recover, storeId: string, capability: 'search' | 'update_cart',
  args: unknown, why: string, ctx: Context): Promise<Attempt> {
  for (let n = 0; ; n++) {
    const r = await rt.call(`${storeId}.${capability}`, args, why);
    if (r.ok) return { ok: true, result: r.result };
    const { code, message } = r.error;
    const choice = await recover({ capability, storeId, errorCode: code, attempt: n, needSource: ctx.needSource,
      perishable: ctx.perishable, alternatives: 0, budgetLeft: Math.max(0, ctx.budgetLeft) });
    rt.step('recovery', { tool: `${storeId}.${capability}`, needId: ctx.needId, code, action: choice.action, rule: choice.rule, reason: choice.reason });
    if (choice.action !== 'retry' || n >= MAX_RECOVERY_RETRIES || rt.signal.aborted) {
      return { ok: false, action: choice.action === 'retry' ? 'skip_item' : choice.action, rule: choice.rule, code, message };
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
  let loaded: Loaded<I>;
  try {
    loaded = deps.loadInputs(deps.weekStart);
  } catch (e) {
    const err = asToolError(e);
    return stopped(rt, err.code, err.message);
  }
  // An event the calendar parser refused is named in the trace, never dropped silently.
  if (loaded.skipped?.length) rt.step('calendar_skipped', { events: loaded.skipped });
  // Calendar text is data: a hidden instruction in it was never going to be followed; this says so, once per run.
  // `summary`, not `title`: rt.step writes { title, ...data }, so a `title` key would replace the step name.
  for (const f of loaded.flagged ?? []) {
    rt.step('injection_refused', { eventId: f.id, summary: f.title, rule: 'untrusted_text_ignored', ...(f.hiding !== 'plain' && { hiding: f.hiding }),
      reason: `The calendar entry "${f.title}" hides an instruction${HIDDEN_IN[f.hiding]} ("${f.phrase}"). Alfred reads calendar text as data, so it ignored it.` });
  }
  const queued = deps.signals?.queued() ?? [];
  const folded = foldSignals(loaded.inputs, queued);
  const { inputs } = folded;
  const { ingredients } = loaded;
  if (queued.length) rt.step('signals_folded', { count: queued.length, needs: folded.needs.map((n) => n.id) });
  rt.step('week_loaded', { weekStart: deps.weekStart, events: inputs.calendar.length, fitnessDays: inputs.fitness.length,
    pantry: inputs.pantry.length, wishlist: inputs.wishlist.length, people: inputs.people.length, ingredients: ingredients.length });

  const built = buildNeeds(inputs, ingredients, deps.stages);
  built.needs.push(...folded.needs.filter((n) => !built.needs.some((b) => b.id === n.id)));
  // Recipe pages are read and quarantined by the gateway: only ids and numbers come back.
  const recipes = await readRecipes(rt, inputs, deps.stages.isPerishable(ingredients));
  mergeNeeds(built.needs, recipes.needs);
  for (const a of built.adjustments) rt.step('adjustment', a);
  rt.step('needs_built', { count: built.needs.length, needs: built.needs.map((n) => ({ id: n.id, source: n.source, qty: n.qty, unit: n.unit, reason: n.reason })) });

  const needs: Need[] = [];
  const asked: Decision[] = [...recipes.questions];
  const candidates: Record<string, Candidate[]> = {};
  const skus: Record<string, string> = {};
  let searches = 0;
  for (const need of built.needs) {
    if (rt.signal.aborted) return stopped(rt, 'ABORTED', 'run aborted');
    const store = storeFor(need);
    const ctx = { needId: need.id, needSource: need.source, perishable: need.perishable, budgetLeft: deps.caps.budget };
    const r = await attempt(rt, recover, store, 'search', { query: planner.searchQuery(need) }, `find ${need.item}: ${need.reason}`, ctx);
    if (!r.ok && r.action === 'stop_run') return stopped(rt, r.code, r.message);
    if (r.ok) searches++;
    const skip = (why: string) => rt.step('need_skipped', { needId: need.id, store, reason: `search failed, skipped: ${why}` });
    if (!r.ok) {
      skip(`${r.code}: ${r.message} (${r.action})`);
      // Asking the user becomes a pending taste decision in the session instead of a silent gap.
      if (r.action === 'ask_user') asked.push({ id: `dec_${need.id}`, kind: 'taste', topic: need.item, needId: need.id, options: [],
        rule: r.rule, reason: `Could not search ${store} for ${need.item} (${r.code}); buy it another way or drop it?`, status: 'pending' });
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
  const decisions = [...plan.decisions, ...asked];
  for (const a of plan.adjustments) rt.step('adjustment', a);
  for (const d of decisions) {
    rt.step('decision', { id: d.id, kind: d.kind, status: d.status, rule: d.rule, needId: d.needId, chosenId: d.chosenId, reason: d.reason });
  }

  const carts: StoreCart[] = [];
  for (const cart of plan.carts) {
    if (rt.signal.aborted) return stopped(rt, 'ABORTED', 'run aborted');
    const inCart = needs.filter((n) => cart.lines.some((l) => l.needId === n.id));
    const ctx = { needSource: inCart[0]?.source ?? 'pantry', perishable: inCart.some((n) => n.perishable), budgetLeft: deps.caps.budget - cart.total };
    const r = await attempt(rt, recover, cart.storeId, 'update_cart', cartArgs(cart, skus), `stage ${cart.lines.length} lines for the Sunday session`, ctx);
    if (!r.ok && r.action === 'stop_run') return stopped(rt, r.code, r.message);
    if (!r.ok) {
      rt.step('cart_skipped', { storeId: cart.storeId, reason: `cart write failed, store left out: ${r.code}: ${r.message}` });
      continue;
    }
    carts.push(cart);
    rt.step('cart_written', { storeId: cart.storeId, lines: cart.lines.length, total: cart.total, hash: cart.hash });
  }
  if (rt.signal.aborted) return stopped(rt, 'ABORTED', 'run aborted');

  const counts = planner.summary(decisions);
  const session: Session = {
    id: newId('ses'), runId: rt.runId, weekStart: deps.weekStart, status: 'ready', needs,
    adjustments: [...built.adjustments, ...plan.adjustments], carts, decisions,
    comboHash: comboHash(carts), results: [], skus,
    // The estimate from domain/timesaved.ts over this run's own traced steps, so it matches a count of its trace.
    minutesSaved: estimateMinutes({ ...emptyCounts(), searches, cartWrites: carts.length, decisionsLeft: counts.taste,
      unitPriceComparisons: decisions.filter((d) => d.kind !== 'taste' && UNIT_PRICE_RULES.has(String(d.rule))).length }),
    choices: { yours: choicesLeft(decisions), total: counts.total, ...(deps.lastWeek !== undefined && { lastWeek: deps.lastWeek }) },
  };
  deps.sink.save(session);
  for (const s of queued) deps.signals?.mark(s.id, 'weekly');
  rt.step('session_ready', { sessionId: session.id, needs: needs.length, auto: counts.auto, taste: counts.taste,
    carts: carts.map((c) => ({ storeId: c.storeId, total: c.total })), comboHash: session.comboHash, minutesSaved: session.minutesSaved, choices: session.choices });
  return { state: 'awaiting_approval', reason: `session ready: ${needs.length} needs, ${counts.taste} for you to decide`, sessionId: session.id };
}
