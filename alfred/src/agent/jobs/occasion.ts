// The occasion job: `notice` raises the nudge, `plan` asks the gateway, `cart` stages a top-up that always asks (never a mandate, never a token).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { ToolError } from '../../core/errors.ts';
import { comboHash } from '../../domain/cart.ts';
import { planCarts } from '../../domain/cartplan.ts';
import { giftShortlist } from '../../domain/gifting.ts';
import { OCCASION_KEY, OccasionState, Plan, daysUntil, keylessPlan, nextOccasion, nudgeText, type OccasionState as State } from '../../domain/occasion.ts';
import { Person, type Candidate, type Need, type Session } from '../../domain/schemas.ts';
import { istDate } from '../../domain/signals.ts';
import { parseIcs } from '../../domain/calendar.ts';
import { PlanReplySchema } from '../../proc/occasionport.ts';
import { loadCalendar } from '../inputs.ts';
import { cartArgs, toCandidates } from '../normalise.ts';
import { runNow } from './sync.ts';
import type { AgentRuntime, JobEnv, JobResult } from '../runtime.ts';

const DealRow = z.object({ productId: z.string(), price: z.number(), deliveryDays: z.number().int(), stock: z.number().int(), rating: z.number().optional() });

const peopleRows = (dataDir: string): unknown[] => z.array(z.unknown()).parse(JSON.parse(readFileSync(join(dataDir, 'week', 'people.json'), 'utf8')));
const readState = (env: JobEnv): State | undefined => { try { return OccasionState.parse(JSON.parse(env.db.getControl(OCCASION_KEY) ?? 'null')); } catch { return undefined; } };
/** Writes `s` unless the stored occasion was dismissed or replaced while this run worked (`fresh` for a new nudge); false if not written. */
const save = (env: JobEnv, s: State, fresh = false) => {
  const now = readState(env);
  if (!fresh && (!now || now.status === 'dismissed' || now.id !== s.id)) return false;
  env.db.setControl(OCCASION_KEY, JSON.stringify(s));
  return true;
};
const DISMISSED: JobResult = { state: 'completed', reason: 'dismissed' };

function notice(rt: AgentRuntime, env: JobEnv, today: string): JobResult {
  const cal = loadCalendar(env.dataDir, parseIcs, runNow(rt));
  const flagged = new Set(cal.flagged.map((f) => f.id));
  const people = peopleRows(env.dataDir).flatMap((r) => Person.safeParse(r).data ?? []);
  const next = nextOccasion(cal.events.filter((e) => !flagged.has(e.id)), people, today);
  if (!next || readState(env)?.id === next.event.id) return { state: 'completed', reason: 'no new occasion within 14 days', outcome: 'nothing_new' };
  const s: State = { id: next.event.id, kind: next.kind, date: next.event.start, name: next.person.name, budget: next.person.giftBudget, status: 'noticed' };
  save(env, s, true);
  rt.step('occasion_noticed', { occasionId: s.id, kind: s.kind, date: s.date, daysUntil: daysUntil(s.date, today), partner: s.name, budget: s.budget, nudge: nudgeText(s) });
  return { state: 'completed', reason: `noticed ${s.kind} on ${s.date}` };
}

async function plan(rt: AgentRuntime, env: JobEnv, s: State, today: string): Promise<JobResult> {
  const raw = peopleRows(env.dataDir).find((r) => (r as { name?: unknown }).name === s.name) as { profile?: unknown } & Record<string, unknown>;
  const person = Person.parse(raw);
  const args = { kind: s.kind, daysUntil: Math.max(1, daysUntil(s.date, today)), budget: s.budget, profile: { ...(raw.profile as object), name: s.name } };
  const r = await rt.call('occasion.plan', args, `plan the ${s.kind}`);
  const reply = r.ok ? PlanReplySchema.safeParse(r.result).data : undefined;
  const modelPlans = reply?.source === 'model' ? reply.plans?.flatMap((p) => Plan.safeParse(p).data ?? []) : undefined;
  const source = modelPlans && modelPlans.length >= 2 ? 'model' : 'keyless';
  const plans = source === 'model' ? modelPlans! : [keylessPlan(person, s.budget)];
  const why = source === 'keyless' ? (reply?.why ?? (r.ok ? 'unreadable_reply' : 'gateway_refused')).slice(0, 60) : undefined;
  const kept = save(env, { ...s, status: 'planned', source, plans, ...(why && { why }) });
  rt.step('plan_proposed', { occasionId: s.id, source, model: reply?.model ?? 'none', costUsd: reply?.costUsd ?? 0, ...(source === 'keyless' && { why: reply?.why ?? (r.ok ? 'unreadable_reply' : 'gateway_refused') }),
    plans: plans.map((p) => ({ theme: p.theme, items: p.items.map((i) => `${i.category}:${i.term}`), split: p.split })) });
  return kept ? { state: 'completed', reason: `${plans.length} ${source} plan${plans.length === 1 ? '' : 's'}`, usedModel: source === 'model' } : { ...DISMISSED, usedModel: source === 'model' };
}

async function cart(rt: AgentRuntime, env: JobEnv, s: State, index: number, today: string): Promise<JobResult> {
  const chosen = s.plans?.[index];
  if (!chosen) throw new ToolError('INVALID_ARGS', 'params.plan names no proposed plan');
  if (!save(env, { ...s, status: 'chosen', chosen: index })) return DISMISSED;
  rt.step('plan_chosen', { occasionId: s.id, plan: index, theme: chosen.theme });
  const [needs, candidates, skus]: [Need[], Record<string, Candidate[]>, Record<string, string>] = [[], {}, {}];
  for (const [n, item] of chosen.items.entries()) {
    const need: Need = { id: `need_occ_${n}_${item.category}`, source: 'calendar', item: item.term, qty: 1, unit: 'pc', perishable: false,
      maxPrice: chosen.split[item.category] || s.budget, byDate: s.date, reason: `${s.kind} on ${s.date}: ${item.category}` };
    needs.push(need);
    for (const store of rt.stores) {
      const found = await rt.call(`${store.id}.search`, { query: item.term }, `find ${item.category} for the ${s.kind}`);
      if (!found.ok) continue;
      const mapped = toCandidates(store.id, found.result);
      Object.assign(skus, mapped.skus);
      // Instamart delivers in minutes; DealsMart says its delivery days, and the gift shortlist keeps what lands a day early.
      const rows = store.id === 'dealsmart' ? z.object({ products: z.array(z.unknown()) }).parse(found.result).products.flatMap((p) => DealRow.safeParse(p).data ?? []) : undefined;
      const keep = rows && new Set(giftShortlist(need, rows.map((p) => ({ ...p, inStock: p.stock > 0 })), today).keep);
      candidates[need.id] = [...candidates[need.id] ?? [], ...mapped.candidates.filter((c) => c.unit === 'pc' && c.price <= (need.maxPrice ?? 0) && (!keep || keep.has(c.productId)))];
    }
  }
  const planned = planCarts({ needs, candidates, memory: {}, caps: env.caps });
  const staged = [];
  // While the week's session is open its picks rewrite the store carts (update_cart), which would silently drop this one.
  const weekOpen = ['ready', 'approved', 'partial', 'failed'].includes(String((env.db.latestWeekSession() as { status?: unknown } | undefined)?.status));
  for (const c of weekOpen ? [] : planned.carts) {
    const held = await rt.call(`${c.storeId}.get_cart`, {}, 'check the store cart is free before an occasion cart');
    const lines = held.ok ? z.object({ lines: z.array(z.unknown()).default([]) }).safeParse(held.result).data?.lines : undefined;
    if (!lines || lines.length > 0) { rt.step('store_cart_busy', { storeId: c.storeId, rule: 'store_cart_busy' }); continue; }
    if ((await rt.call(`${c.storeId}.update_cart`, cartArgs(c, skus), `stage the ${s.kind} cart`)).ok) staged.push(c);
  }
  if (!staged.length) { // back to the plans, to choose again once a busy store cart (an unapproved session) clears
    if (!save(env, { ...s, status: 'planned' })) return DISMISSED;
    rt.step('occasion_cart_empty', { occasionId: s.id, reason: weekOpen ? "your week's carts are still open; settle your week, then choose again" : planned.carts.length ? 'the store carts are busy with another session; approve it, then choose again' : 'nothing arrives a day early within the budget' });
    return { state: 'completed', reason: 'no occasion cart' };
  }
  // One session per cart run, so a choose-again never overwrites a row that may hold a placed order.
  const session: Session = { id: `mid_occ_${s.date}_${rt.runId}`, runId: rt.runId, weekStart: today, status: 'ready', needs, adjustments: planned.adjustments,
    carts: staged, decisions: planned.decisions, comboHash: comboHash(staged), results: [], skus, minutesSaved: 0 };
  env.db.saveSession(session);
  // A dismissed occasion still keeps its staged cart as a top-up, so the store cart is never left orphaned.
  if (!save(env, { ...s, status: 'cart_ready', chosen: index, sessionId: session.id })) return DISMISSED;
  rt.step('occasion_cart_ready', { occasionId: s.id, sessionId: session.id, total: staged.reduce((a, c) => a + c.total, 0), stores: staged.map((c) => c.storeId), mandate: 'outside' });
  return { state: 'completed', reason: `occasion cart ${session.id} waits for approval` };
}

/** params: { now, mode?: 'notice' | 'plan' | 'cart', plan?: number }. */
export async function occasion(rt: AgentRuntime, env: JobEnv): Promise<JobResult> {
  const today = istDate(runNow(rt));
  const mode = z.enum(['notice', 'plan', 'cart']).default('notice').parse(rt.params.mode);
  if (mode === 'notice') return notice(rt, env, today);
  const s = readState(env);
  if (!s) throw new ToolError('NOT_FOUND', 'no occasion noticed');
  try {
    return await (mode === 'plan' ? plan(rt, env, s, today) : cart(rt, env, s, z.number().int().min(0).parse(rt.params.plan), today));
  } catch (e) {
    // Never left mid-step: a failed plan goes back to the nudge, a failed cart back to the plans (the page also lets the user dismiss).
    save(env, { ...s, status: mode === 'plan' ? 'noticed' : 'planned' });
    throw e;
  }
}
