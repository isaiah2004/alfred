// The demo week's end-of-week check (orders from the saved sessions, and which unmet steps a kill explains),
// when its clock may move, and what it prints and returns at the end.
import type { Session } from '../domain/schemas.ts';
import type { TimeSaved } from '../domain/timesaved.ts';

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
  /** The newest Sunday session's choices left to the user, against last week's. */
  choices?: Session['choices'];
  /** Counted from the week's traces; its minutes are an estimate (domain/timesaved.ts). */
  timeSaved?: TimeSaved;
  /** The occasion nudge's text, and the plans proposed for it. */
  occasion?: { nudge?: string; source?: string; plans?: number };
}

/** What the end-of-week check reads. `kills` are the simulated times Alfred was found switched off. */
export interface WeekFacts extends Pick<DemoReport, 'orders' | 'midweek' | 'queued' | 'folded' | 'traces'> {
  sundayStores: string[];
  deal?: { productId: string; midweek: boolean; from: number; to: number };
  queuedLeft: string[];
  /** `at` is when the approval was tried; `byKill` that `kill_all` was on when it failed. */
  failedApprovals: Array<{ id: string; error: string; at: number; byKill: boolean }>;
  kills: number[];
  /** When the first-Sunday orders went in (the approval); unset if they never got that far. */
  sundayBy?: number;
  /** The next Sunday's weekly run ended `killed`, so by design it saved no session. */
  finalKilled: boolean;
  /** The demo stand-in signed Sunday; it never approves mid-week, so the deal must ask and stay unbought. */
  auto?: boolean;
}

export const bump = (m: Record<string, number>, k: string, by = 1) => { m[k] = (m[k] ?? 0) + by; };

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

/** True if Alfred was found switched off at some simulated time in [from, to]. */
export const offIn = (kills: number[], from: number, to: number) => kills.some((t) => t >= from && t <= to);

/**
 * The story's checks. A check the kill switch made impossible is explained, not failed, but only
 * when Alfred was off in that check's own window; anything a kill does not explain stays a problem.
 */
export function checkWeek(f: WeekFacts): Pick<DemoReport, 'problems' | 'explained'> {
  const problems: string[] = [];
  const explained: string[] = [];
  for (const a of f.failedApprovals) if (!a.byKill || !offIn(f.kills, a.at, a.at)) problems.push(`approving ${a.id} failed: ${a.error}`);
  // A kill can stop an order, never double one, so only stores with no order can be explained.
  const none = f.sundayStores.filter((id) => !f.orders.sunday[id]);
  const excused = none.length > 0 && offIn(f.kills, -Infinity, f.sundayBy ?? -Infinity);
  if (excused) explained.push(`Alfred was switched off during the first Sunday's run. No order went to ${none.join(' or ')}, as designed.`);
  for (const id of f.sundayStores) if (f.orders.sunday[id] !== 1 && !(excused && none.includes(id))) problems.push(`expected 1 first-Sunday order at ${id}, got ${f.orders.sunday[id] ?? 0}`);
  const bought = f.deal?.midweek ? f.midweek.filter((m) => m.productIds.includes(f.deal!.productId)) : [];
  // The deal is outside the mandate, so it asks. Only the user can buy it: the stand-in never approves mid-week.
  if (f.deal?.midweek && (bought.length !== 1 || (f.auto === true && bought[0]!.ordered))) {
    if (offIn(f.kills, f.deal.from, f.deal.to)) explained.push(`Alfred was switched off while the ${f.deal.productId} deal was on. That top-up was stopped, as designed.`);
    else problems.push(`expected one mid-week request for ${f.deal.productId} that asks${f.auto ? ' and stays unbought' : ''}, got ${bought.length} staged, ${bought.filter((m) => m.ordered).length} ordered`);
  }
  if (!f.queued.calendar_changed) problems.push('the calendar change was never queued');
  // A killed final weekly run saves no session, so it cannot fold; the finalKilled line below says so.
  else if ((!f.folded || f.queuedLeft.includes('calendar_changed')) && !f.finalKilled) problems.push('the calendar change was queued but not folded into the next Sunday');
  if (f.finalKilled) {
    const n = [f.orders.sunday, f.orders.midweek].flatMap(Object.values).reduce((a, b) => a + b, 0);
    explained.push(`Alfred was switched off during Sunday's run. Nothing was saved, as designed. ${n} ${n === 1 ? 'order' : 'orders'} from earlier in the week ${n === 1 ? 'stands' : 'stand'}.`);
  }
  if (f.traces.broken || !f.traces.total) problems.push(`${f.traces.broken} of ${f.traces.total} traces failed to verify`);
  return { problems, explained };
}

/**
 * Time moves on only once nothing is in flight, and not while Alfred is off or waiting for you.
 * A held week that is over stops time even while he is off, or the hold would never start.
 */
export const stepAllowed = (s: { killed: boolean; waitUser: boolean; busy: boolean; heldOver: boolean }) => !s.busy && (s.heldOver || (!s.killed && !s.waitUser));

/** The summary `alfred demo` prints once the week is over or cut short. */
export function summaryLines(r: DemoReport): string[] {
  const list = (m: Record<string, number>) => Object.entries(m).map(([k, v]) => `${k} ${v}`).join(', ') || 'none';
  return ['', 'Summary',
    `  runs        ${list(r.runs)}`,
    `  check-ins   ${r.runs.checkin ?? 0}, ${r.nothingNew} nothing_new; model calls ${r.modelCalls}`,
    `  orders      first Sunday: ${list(r.orders.sunday)}; mid-week: ${list(r.orders.midweek)} (${r.midweek.filter((m) => m.ordered).length} of ${r.midweek.length} top-ups ordered)`,
    `  signals     queued ${list(r.queued)}; folded into the next Sunday ${r.folded}`,
    ...(r.choices ? [`  choices     you decide ${r.choices.yours} of ${r.choices.total}${r.choices.lastWeek === undefined ? '' : `, last week ${r.choices.lastWeek}`}`] : []),
    `  traces      ${r.traces.total - r.traces.broken} of ${r.traces.total} intact`,
    ...(r.timeSaved ? [`  time saved  ~${r.timeSaved.minutes} min this week (an estimate), from ${r.timeSaved.steps} steps Alfred took`] : []),
    `  time        ${(r.ms / 1000).toFixed(1)} s`,
    ...r.explained.map((p) => `  kill switch ${p}`),
    ...r.problems.map((p) => `  PROBLEM     ${p}`),
    '', r.problems.length ? 'demo: the story did not happen' : r.explained.length ? 'demo: the week happened as planned, up to where Alfred was switched off' : 'demo: the week happened as planned'];
}

/** One log line per occasion beat, for the recorder; `plan` presses "Plan it" once the nudge is raised. */
export function occasionBeat(d: Record<string, unknown>, r: DemoReport, say: (text: string) => void, plan?: () => void): void {
  if (d.title === 'occasion_noticed') {
    r.occasion = { nudge: String(d.nudge) };
    say(`occasion  nudge for ${String(d.partner)}: ${String(d.nudge)}`);
    plan?.();
  } else if (d.title === 'plan_proposed') {
    const n = Array.isArray(d.plans) ? d.plans.length : 0;
    r.occasion = { ...r.occasion, source: String(d.source), plans: n };
    say(`occasion  ${n} ${String(d.source)} plan${n === 1 ? '' : 's'} proposed (model ${String(d.model)}, $${Number(d.costUsd).toFixed(4)})`);
  } else if (d.title === 'occasion_cart_empty') say(`occasion  no cart yet: ${String(d.reason)}`);
  else if (d.title === 'occasion_cart_ready') say(`occasion  cart ${String(d.sessionId)} ready: ₹${String(d.total)} at ${String(d.stores)}; waiting for your approval in Top-ups`);
  // The front page shares this hook: one line per card dropped, then one per card shown.
  else if (d.title === 'card_dropped') say(`front page  dropped ${String(d.card)}: ${String(d.why)}`);
  else if (d.title === 'front_page_built' && Array.isArray(d.cards)) for (const c of d.cards as Array<Record<string, unknown>>) say(`front page  shown ${String(c.title)} (${String(c.kind)}, ${String(c.interest)})`);
}

/** 130 only for a week cut short by Ctrl-C. A finished week, even one held open and then stopped, exits with its result. */
export const exitCode = (r: DemoReport): number => (r.problems.includes('interrupted') ? 130 : r.problems.length ? 1 : 0);
