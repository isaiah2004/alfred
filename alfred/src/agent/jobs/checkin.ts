// The twice-daily check-in: settles each unhandled signal with an action the rules allow. Mid-week it
// may stage one small cart for approval; it never checks out.
import { z } from 'zod';
import { withTimeout } from '../../core/reliability.ts';
import { comboHash } from '../../domain/cart.ts';
import * as cartplan from '../../domain/cartplan.ts';
import { CheckinAction, allowedActions, daysToSunday, fallbackAction, signalNeed, type SignalStore } from '../../domain/checkin.ts';
import type { Session, TasteMemory } from '../../domain/schemas.ts';
import { SignalKind, type Signal } from '../../domain/signals.ts';
import { cartArgs, toCandidates } from '../normalise.ts';
import type { MarketCheck } from '../tregtools.ts';
import type { ToolOutcome } from '../../core/runner.ts';
import type { Caps, CartPlanner, JobResult, WeeklyRt } from './weekly.ts';

/** All the model sees of a signal: ids, enums and numbers. */
export const ChoiceView = z.object({
  signalId: z.string(), kind: SignalKind, urgent: z.boolean(),
  allowed: z.array(CheckinAction).min(1), daysToSunday: z.number().nonnegative(),
}).strict();
export type ChoiceView = z.infer<typeof ChoiceView>;

export interface CheckinDeps {
  now: string;
  signals: SignalStore;
  sink: { save: (session: Session) => void };
  caps: Caps;
  memory: TasteMemory;
  /** Optional model; its answer is used only if it is one of `view.allowed`. */
  choose?: (view: ChoiceView) => Promise<unknown>;
  /** Defaults to domain/cartplan.ts. */
  planner?: CartPlanner;
  deadlineMs?: number;
  maxToolCalls?: number;
  /** Real elapsed time for the deadline; defaults to Date.now. */
  clock?: () => number;
  /** The trip the user is on now, if any (rule away_no_midweek). */
  away?: string;
  /** The calendar could not be read: treated like a trip, with its own reason (fails closed). */
  calendarUnreadable?: boolean;
  /** Rule deal_vs_market: a deal's online price check before a mid-week order (agent/tregtools.ts). */
  market?: (call: (name: string, args: unknown, why: string) => Promise<ToolOutcome>, signal: Signal) => Promise<MarketCheck | undefined>;
}

const DEADLINE_MS = 120_000;
const MAX_TOOL_CALLS = 30;
const CHOOSE_TIMEOUT_MS = 5000;
const IST_OFFSET_MS = 330 * 60_000;
const HANDLED_BY = { midweek: 'midweek', queue: 'queued', note: 'noted' } as const;

class OverBudget extends Error {}

/** Builds the check-in job. The model only picks among the actions the rules allow, and nothing checks out. */
export function checkinJob(deps: CheckinDeps) {
  return async (rt: WeeklyRt): Promise<JobResult> => {
    const pending = deps.signals.unhandled();
    if (!pending.length) {
      rt.step('nothing_new', { now: deps.now });
      return { state: 'completed', reason: 'no new signals' };
    }
    const planner = deps.planner ?? cartplan;
    const clock = deps.clock ?? Date.now;
    const started = clock();
    const deadlineMs = deps.deadlineMs ?? DEADLINE_MS;
    const maxCalls = deps.maxToolCalls ?? MAX_TOOL_CALLS;
    const handled = { midweek: 0, queue: 0, note: 0 };
    let calls = 0;
    let done = 0;
    let usedModel = false;
    const overBudget = () => calls >= maxCalls || clock() - started >= deadlineMs;
    const call = (name: string, args: unknown, why: string) => {
      if (overBudget()) throw new OverBudget();
      calls++;
      return rt.call(name, args, why);
    };

    const pick = async (signal: Signal): Promise<{ action: CheckinAction; by: 'model' | 'rules' }> => {
      // Nobody is home to take a delivery, so a trip takes a mid-week order off the table.
      const held = deps.away !== undefined || deps.calendarUnreadable === true;
      const allowed = allowedActions(signal, deps.now).filter((a) => !held || a !== 'midweek');
      if (held && allowed.length < allowedActions(signal, deps.now).length) {
        rt.step('away_no_midweek', { signalId: signal.id, rule: 'away_no_midweek', reason: deps.away !== undefined
          ? `You are away (${deps.away}), so nothing is ordered until you are back.`
          : 'Your calendar could not be read, so nothing is ordered mid-week until it can.' });
      }
      const fallback = { action: fallbackAction(signal, allowed), by: 'rules' as const };
      const choose = deps.choose;
      if (!choose) return fallback;
      const view = ChoiceView.parse({ signalId: signal.id, kind: signal.kind, urgent: signal.urgent, allowed, daysToSunday: daysToSunday(deps.now) });
      const ms = Math.max(1, Math.min(CHOOSE_TIMEOUT_MS, deadlineMs - (clock() - started)));
      try {
        const answer = CheckinAction.safeParse(await withTimeout(ms, rt.signal, () => choose(view)));
        usedModel = true;
        return answer.success && allowed.includes(answer.data) ? { action: answer.data, by: 'model' } : fallback;
      } catch {
        // A slow or failing model cannot stop the check-in: the rules decide instead.
        return fallback;
      }
    };

    /** Stages one need's cart and saves a ready session; false if nothing could be staged. */
    const midweek = async (signal: Signal, market?: MarketCheck): Promise<boolean> => {
      const target = signalNeed(signal);
      if (!target) return false;
      const said = market && `${market.reason}${market.label ? ` (${market.label})` : ''}`;
      const { storeId } = target, need = said ? { ...target.need, reason: `${target.need.reason}; ${said}` } : target.need;
      const found = await call(`${storeId}.search`, { query: planner.searchQuery(need) }, `mid-week: ${need.reason}`);
      if (!found.ok || rt.signal.aborted) return false;
      let staged;
      try {
        const { candidates, skus } = toCandidates(storeId, found.result);
        const plan = planner.planCarts({ needs: [need], candidates: { [need.id]: candidates }, memory: deps.memory, caps: deps.caps });
        const cart = plan.carts[0];
        staged = cart && { plan, cart, skus, args: cartArgs(cart, skus) };
      } catch {
        // An unreadable listing is a failed mid-week attempt; the caller queues the signal for Sunday.
        return false;
      }
      if (!staged) return false;
      const { plan, cart, skus } = staged;
      // update_cart replaces the whole store cart: never overwrite one already staged (e.g. for Sunday).
      const held = await call(`${cart.storeId}.get_cart`, {}, 'check the store cart is free before a mid-week cart');
      const lines = held.ok ? z.object({ lines: z.array(z.unknown()).default([]) }).safeParse(held.result).data?.lines : undefined;
      if (!lines || lines.length > 0) {
        rt.step('store_cart_busy', { signalId: signal.id, storeId: cart.storeId, rule: 'store_cart_busy' });
        return false;
      }
      const written = await call(`${cart.storeId}.update_cart`, staged.args, `stage a mid-week cart: ${need.reason}`);
      if (!written.ok) return false;
      const date = new Date(Date.parse(deps.now) + IST_OFFSET_MS).toISOString().slice(0, 10);
      const session: Session = { id: `mid_${date}_${signal.id}`, runId: rt.runId, weekStart: date, status: 'ready', needs: [need],
        adjustments: [...plan.adjustments, ...(said ? [{ rule: 'deal_vs_market', needId: need.id, reason: said }] : [])], carts: [cart], decisions: plan.decisions, comboHash: comboHash([cart]), results: [], skus, minutesSaved: 0 };
      deps.sink.save(session);
      rt.step('midweek_ready', { sessionId: session.id, signalId: signal.id, storeId: cart.storeId, total: cart.total, hash: cart.hash });
      return true;
    };

    for (const signal of pending) {
      if (rt.signal.aborted) break;
      try {
        if (overBudget()) throw new OverBudget();
        const choice = await pick(signal);
        const market = choice.action === 'midweek' && deps.market && !rt.signal.aborted ? await deps.market(call, signal) : undefined;
        const wait = market?.stage === false;
        const staged = choice.action === 'midweek' && !wait && !rt.signal.aborted && await midweek(signal, market);
        if (rt.signal.aborted) break;
        const action = choice.action === 'midweek' && !staged ? 'queue' : choice.action;
        if (action !== choice.action && !wait) rt.step('midweek_failed', { signalId: signal.id, reason: 'nothing could be staged mid-week; queued for Sunday' });
        deps.signals.mark(signal.id, HANDLED_BY[action]);
        handled[action]++;
        done++;
        rt.step(action === 'note' ? 'signal_noted' : 'signal_handled', { signalId: signal.id, kind: signal.kind, action, by: choice.by,
          rule: action === 'midweek' ? 'wait_loses_value' : wait ? 'deal_vs_market' : choice.by === 'rules' ? 'checkin_fallback' : 'model_choice', ...(wait && { reason: market.reason }) });
      } catch (e) {
        if (rt.signal.aborted) break;
        if (!(e instanceof OverBudget)) throw e;
        rt.step('budget_exhausted', { calls, maxCalls, ms: clock() - started, deadlineMs, left: pending.length - done });
        break;
      }
    }
    if (rt.signal.aborted) {
      rt.step('run_stopped', { state: 'killed', reason: 'run aborted', left: pending.length - done });
      return { state: 'killed', reason: 'run aborted' };
    }
    rt.step('checkin_done', { usedModel, handled });
    return { state: 'completed', reason: `handled ${handled.midweek} mid-week, ${handled.queue} queued, ${handled.note} noted` };
  };
}
