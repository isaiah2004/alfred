// The trace in the customer's words: bus events and run summaries become short first-person sentences.
// Pure, no DOM. Job names, tool names, seq numbers, hashes and rule ids never reach the text.
import { money, plural, storeName, words } from './format.js';

/** A need or wish id as a thing: need_pantry_rolled_oats → rolled oats, need_gift_p_meera_… → Meera's gift. */
export function thing(id) {
  const gift = /gift_p_([a-z]+)/.exec(String(id));
  if (gift) return `${gift[1].charAt(0).toUpperCase()}${gift[1].slice(1)}’s gift`;
  return words(String(id).replace(/^need_/, '').replace(/^(pantry|diet|wish|calendar|fitness|wishlist)_/, ''));
}

/** "today", "tomorrow" or "on Thursday": `days` after `ts`, in India time. */
export function when(ts, days) {
  if (days < 1) return 'today';
  if (days < 2) return 'tomorrow';
  const at = new Date(Date.parse(ts) + days * 86_400_000);
  return `on ${at.toLocaleDateString('en-IN', { weekday: 'long', timeZone: 'Asia/Kolkata' })}`;
}

const stores = (ids) => [...new Set(ids)].map(storeName).join(' and ');
const cap = (text) => text.charAt(0).toUpperCase() + text.slice(1);
const done = (text) => ({ text: cap(text), state: 'done' });
const bad = (text) => ({ text: cap(text), state: 'bad' });

const ADJUSTED = {
  budget_trim: (a) => `I took ${thing(a.needId)} out to stay within your budget.`,
  away_pause_perishables: (a) => `You’re away, so I bought less ${thing(a.needId)}.`,
  guests_scale_up: (a) => `You have guests, so I added more ${thing(a.needId)}.`,
  diet_filter: (a) => `I left out ${thing(a.needId)}: it doesn’t fit your diet.`,
  protein_gap_fill: () => 'I added protein to reach your daily goal.',
  kcal_check: () => 'I added food so you eat enough this week.',
  training_load_protein: () => 'You trained a lot, so I raised your protein.',
  active_kcal_topup: () => 'You were active, so I raised your calories.',
  short_sleep_less_caffeine: () => 'You slept little, so I went easy on caffeine.',
  gift_person_unknown: () => 'I couldn’t tell who a birthday was for, so I skipped that gift.',
  stock_substitute: (a) => `${thing(a.needId)} was sold out, so I picked a close swap.`,
  stock_skip: (a) => `${thing(a.needId)} was sold out, so I left it out.`,
};

const SIGNALS = { runs_out_before_sunday: 'something running low', deal_hit: 'a good deal', workload_spike: 'your busier training', calendar_changed: 'a change in your calendar' };
const SCRIPTS = { 'pantry.tick': (n) => `${plural(n, 'thing')} will run out before Sunday.`, 'calendar.sync': (n) => `I noticed ${plural(n, 'change')} in your calendar.`, 'fitness.sync': () => 'Your workouts picked up this week.' };
const STORE_RESULT = { submitted: 'I placed your %s order.', handed_off: 'Your %s cart is ready for you to pay.', needs_reapproval: 'Your %s cart changed, so it needs your OK again.' };

/** The sentences for one step of a job, or none for bookkeeping. */
function step(d, ts) {
  switch (d.title) {
    case 'deal_checked': return d.targetMet ? [done(`I found ${thing(d.wishId)} at ${money(d.price)}, under your ${money(d.targetPrice)} target.`)] : [];
    case 'deal_check_failed': return [bad(`I couldn’t check the price of ${thing(d.wishId)}.`)];
    case 'fake_discount_guard': return [done(`${thing(d.needId)} looks like a sale but costs more than usual, so I passed.`)];
    case 'script': return d.error ? [bad('I couldn’t read part of your week. I’ll try again soon.')] : d.signals > 0 && SCRIPTS[d.name] ? [done(SCRIPTS[d.name](d.signals))] : [];
    case 'calendar_skipped': return [bad(`I couldn’t read ${plural(d.events?.length ?? 1, 'calendar event')}.`)];
    case 'needs_built': return (d.needs ?? []).flatMap((n) => {
      const out = /runs out in ([\d.]+) days/.exec(n.reason ?? '');
      if (n.source === 'pantry' && out) return [done(`You’ll run out of ${thing(n.id)} ${when(ts, Number(out[1]))}, so I added more.`)];
      if (n.source === 'gift') return [done(`I looked for a gift for ${String(n.reason).split(' on ')[0]}.`)];
      return [];
    });
    case 'adjustment': return ADJUSTED[d.rule] ? [done(ADJUSTED[d.rule](d))] : [];
    case 'signals_folded': return [done(`I brought in ${plural(d.count, 'thing')} I noticed during the week.`)];
    case 'need_skipped': return [bad(`I couldn’t find ${thing(d.needId)}, so I skipped it.`)];
    case 'cart_written': return [done(`I filled your ${storeName(d.storeId)} cart: ${plural(d.lines, 'item')}, ${money(d.total)}.`)];
    case 'cart_skipped': return [bad(`I couldn’t fill your ${storeName(d.storeId)} cart, so I left it out.`)];
    case 'session_ready': return [done(`Your week is ready to review. That saved you about ${d.minutesSaved ?? 0} min.`)];
    case 'recovery': return [done('A store hiccuped, so I worked around it.')];
    case 'run_stopped': case 'midweek_failed': return [bad(d.title === 'run_stopped' ? 'I stopped before finishing.' : 'Nothing could go out mid-week, so I saved it for Sunday.')];
    case 'midweek_ready': return [done(`I lined up a mid-week ${storeName(d.storeId)} order, ${money(d.total)}. It needs your OK.`)];
    case 'signal_handled': return d.action === 'queue' ? [done(`I saved ${SIGNALS[d.kind] ?? 'something new'} for Sunday’s plan.`)] : [];
    case 'signal_noted': return [done(`I made a note of ${SIGNALS[d.kind] ?? 'something new'}.`)];
    case 'store_cart_busy': return [done(`Your ${storeName(d.storeId)} cart was busy, so I waited.`)];
    case 'budget_exhausted': return [done('I ran out of time and saved the rest for later.')];
    case 'order_status': return [done(`Order update from ${storeName(d.storeId)}: ${words(d.status)}.`)];
    case 'followup_poll_limit': return [done(`I stopped following your ${storeName(d.storeId)} order. The store app has the rest.`)];
    case 'decision': return d.kind === 'rule' && /^need_wish_/.test(d.needId ?? '')
      ? [done(d.chosenId ? `${thing(d.needId)} hit your target price.` : `The price of ${thing(d.needId)} is still above your target, so I waited.`)] : [];
    default: return [];
  }
}

/** The sentences for one bus event. */
function sentences(e, searches) {
  const d = e.data ?? {};
  if (e.type === 'trace.step') return step(d, e.ts);
  if (e.type === 'trace.tool_call' && /^check the price/.test(d.why ?? '')) { searches.push(String(d.tool).split('.')[0]); return []; }
  if (e.type === 'trace.tool_result' && d.ok === false) return [bad(`${storeName(String(d.tool).split('.')[0])} didn’t answer.`)];
  if (e.type === 'trace.policy' && d.verdict !== 'allow') return [bad('I stopped a step that broke your safety rules.')];
  if (e.type === 'trace.taste_pick') return [done(`I put your pick in your ${stores(d.written ?? []) || 'store'} cart.`)];
  if (e.type === 'trace.approval') return [done(d.mode === 'handoff' ? 'You approved. Your carts are ready for you to pay.' : `You approved the week: ${money((d.stores ?? []).reduce((s, c) => s + c.total, 0))}.`)];
  if (e.type === 'trace.approval_refused') return [bad('I didn’t place the order. The carts changed or went over budget.')];
  if (e.type === 'trace.store_result') return [STORE_RESULT[d.status] ? done(STORE_RESULT[d.status].replace('%s', storeName(d.storeId))) : bad(`Your ${storeName(d.storeId)} order didn’t go through.`)];
  if (e.type === 'kill_requested' || e.type === 'run_killed') return [bad('Alfred turned off and stopped right away.')];
  if (e.type === 'scheduler_resumed') return [done('Alfred is back on.')];
  if (e.type === 'run_start_failed' || e.type === 'scheduler_error') return [bad('A check couldn’t start. I’ll try again.')];
  if (e.type === 'tripwire') return [bad('I stopped something that looked unsafe.')];
  return [];
}

const WORKING = { sync: 'Checking prices, your calendar and your workouts', 'pantry.tick': 'Checking your pantry', checkin: 'Looking at what changed',
  weekly: 'Planning your week and filling the carts', followup: 'Following your orders', checkout: 'Placing your order' };
const RAN = { weekly: 'I planned your week and filled the carts.', followup: 'I followed up on your orders.', checkin: 'I went through what changed.' };

/** One finished run from the timeline as a sentence, or null when it found nothing worth telling. */
export function runSentence(run) {
  if (run.outcome === 'killed') return bad('I stopped when you turned me off.');
  if (run.outcome === 'failed') return bad('A check didn’t finish. I’ll try again.');
  if (run.signalsOut > 0 && (run.job === 'sync' || run.job === 'pantry.tick')) return done(`I noticed ${plural(run.signalsOut, 'new thing')} to plan for.`);
  return RAN[run.job] && run.outcome === 'done' ? done(RAN[run.job]) : null;
}

/** A sentence said again (every half-hour price check) is kept once, where it was last said. */
const fresh = (rows) => rows.filter((r, i) => !rows.slice(i + 1).some((later) => later.text === r.text));

/**
 * The checklist, oldest first: `{ text, state }` with state 'done', 'bad', 'ask' (waiting for you) or 'wait' (in progress).
 * `runs` are timeline runs from before the oldest event; `asks` are picks still open; `running` are live run ids.
 */
export function activitySteps(events, { runs = [], asks = [], running = [] } = {}) {
  const sorted = [...events].sort((a, b) => a.id - b.id);
  const first = sorted[0]?.ts ?? '9999';
  const rows = runs.filter((r) => r.startedAt < first).map(runSentence).filter(Boolean);
  const byRun = Map.groupBy(sorted, (e) => e.runId ?? `bus ${e.id}`);
  for (const group of byRun.values()) {
    const searches = [];
    const said = group.flatMap((e) => sentences(e, searches));
    if (searches.length) rows.push(done(`I checked prices for ${plural(searches.length, 'wishlist item')} at ${stores(searches)}.`));
    rows.push(...said);
  }
  const live = sorted.filter((e) => e.type === 'run_started' && running.includes(e.runId)).map((e) => ({ text: `${WORKING[e.data?.job] ?? 'Working on it'}…`, state: 'wait' }));
  return [...fresh(rows), ...asks.map((a) => ({ text: `I’m waiting for your pick on ${a}.`, state: 'ask' })), ...live];
}

/** What the current week still needs from you: picks with nothing chosen, while the week waits for approval. */
export const openPicks = (week) => (week && week.status === 'ready' ? week.decisions.filter((d) => d.kind === 'taste' && d.status === 'pending' && !d.chosenId).map((d) => thing(d.needId ?? d.topic)) : []);
