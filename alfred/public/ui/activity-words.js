// The trace in the customer's words: bus events and run summaries become short first-person sentences.
// Pure, no DOM. Job names, tool names, seq numbers, hashes and rule ids never reach the text.
import { money, plural, storeName, weekday, words } from './format.js';
import { isPaid, paidSentence } from './paidcalls.js';

/** A need or wish id as a thing: need_pantry_rolled_oats → rolled oats, need_gift_p_meera_… → Meera's gift. */
export function thing(id) {
  if (!id) return 'something';
  const gift = /gift_p_([a-z]+)/.exec(String(id));
  if (gift) return `${gift[1].charAt(0).toUpperCase()}${gift[1].slice(1)}’s gift`;
  return words(String(id).replace(/^need_/, '').replace(/^(pantry|diet|wish|calendar|fitness|wishlist|race)_/, ''));
}

/** "today", "tomorrow" or "on Thursday": `days` after `ts`, in India time. */
export function when(ts, days) {
  if (days < 1) return 'today';
  if (days < 2) return 'tomorrow';
  const at = new Date(Date.parse(ts) + days * 86_400_000);
  if (Number.isNaN(at.getTime())) return 'soon';
  return `on ${at.toLocaleDateString('en-IN', { weekday: 'long', timeZone: 'Asia/Kolkata' })}`;
}

const shop = (id) => (id ? storeName(String(id).split('.')[0]) : 'store');
const stores = (ids) => [...new Set(ids)].map(shop).join(' and ');
const cash = (n) => (Number.isFinite(n) ? money(n) : '');
const sum = (sep, n) => (cash(n) && `${sep}${cash(n)}`);
/** A row of a lookup table, never a key the table merely inherits. */
const from = (table, key) => (typeof key === 'string' && Object.hasOwn(table, key) ? table[key] : undefined);
const cap = (text) => text.charAt(0).toUpperCase() + text.slice(1);
const done = (text) => ({ text: cap(text), state: 'done' });
const bad = (text) => ({ text: cap(text), state: 'bad' });

const INJECTION = 'I left a product out: its listing had a hidden instruction.';
const TRIPWIRES = { injection: INJECTION, tool_loop: 'I stopped a check that kept repeating itself.', spending_anomaly: 'I stopped an unusual spend.', cost_budget: 'I stopped because I reached my AI spending limit.' };

const ADJUSTED = {
  budget_trim: 'I took %s out to stay within your budget.', away_pause_perishables: 'You’re away, so I bought less %s.',
  guests_scale_up: 'You have guests, so I added more %s.', diet_filter: 'I left out %s: it doesn’t fit your diet.',
  protein_gap_fill: 'I added protein to reach your daily goal.', kcal_check: 'I added food so you eat enough this week.',
  training_load_protein: 'You trained a lot, so I raised your protein.', race_carb_load: 'You have a long race coming up, so I added %s to carb-load.', active_kcal_topup: 'You were active, so I raised your calories.',
  short_sleep_less_caffeine: 'You slept little, so I went easy on caffeine.', gift_person_unknown: 'I couldn’t tell who a birthday was for, so I skipped that gift.',
  stock_substitute: '%s was sold out, so I picked a close swap.', stock_skip: '%s was sold out, so I left it out.',
  workload_spike_protein: 'Your week looks heavy, so I added %s for the extra protein.', bought_midweek: 'I skipped %s: you bought it mid-week.', workload_spike_no_food: 'Your week looks heavy, but no extra protein food fits your diet.',
};

const SIGNALS = { runs_out_before_sunday: 'something running low', deal_hit: 'a good deal', workload_spike: 'your busier training', calendar_changed: 'a change in your calendar' };
const SCRIPTS = { 'pantry.tick': (n) => `${plural(n, 'thing')} will run out before Sunday.`, 'calendar.sync': (n) => `I noticed ${plural(n, 'change')} in your calendar.`, 'fitness.sync': () => 'Your workouts picked up this week.' };
const STORE_RESULT = { submitted: 'I placed your %s order.', handed_off: 'Your %s cart is ready for you to pay.', needs_reapproval: 'Your %s cart changed, so it needs your OK again.' };
const signal = (kind) => from(SIGNALS, kind) ?? 'something new';

/** The sentences for one step of a job, or none for bookkeeping. */
function step(d, ts) {
  switch (d.title) {
    case 'deal_checked': return d.targetMet && cash(d.price) ? [done(`I found ${thing(d.wishId)} at ${cash(d.price)}${sum(', under your target of ', d.targetPrice)}.`)] : [];
    case 'deal_check_failed': return [bad(`I couldn’t check the price of ${thing(d.wishId)}.`)];
    case 'deal_vs_market': return [done(`${d.reason}${d.label ? ` (${d.label})` : ''}${d.stage ? '.' : ', so it can wait for Sunday.'}`)];
    case 'market_unchecked': return [done('I couldn’t check prices online this time, so I went by the deal alone.')];
    case 'fake_discount_guard': return [done(`${thing(d.needId)} looks like a sale but costs more than usual, so I passed.`)];
    case 'script': return d.error ? [bad('I couldn’t read part of your week. I’ll try again soon.')] : d.signals > 0 && from(SCRIPTS, d.name) ? [done(SCRIPTS[d.name](d.signals))] : [];
    case 'calendar_skipped': {
      const aside = Array.isArray(d.events) && d.events.length > 0 && d.events.every((e) => /: set aside, not used: /.test(String(e)));
      const why = aside && d.events.length === 1 ? /: set aside, not used: (.+)$/.exec(String(d.events[0]))?.[1] : undefined;
      if (why) return [bad(`I set aside a calendar entry and didn’t use it: ${why}.`)];
      if (aside) return [bad(`I set aside ${d.events.length} calendar entries with broken data and didn’t use them.`)];
      return [bad(`I couldn’t read ${plural(d.events?.length ?? 1, 'calendar event')}.`)];
    }
    case 'needs_built': return (Array.isArray(d.needs) ? d.needs : []).flatMap((n) => {
      const out = /runs out in ([\d.]+) days/.exec(n?.reason ?? '');
      if (n?.source === 'pantry' && out) return [done(`You’ll run out of ${thing(n.id)} ${when(ts, Number(out[1]))}, so I added more.`)];
      if (n?.source === 'gift' && n.reason) return [done(`I looked for a gift for ${String(n.reason).split(' on ')[0]}.`)];
      return [];
    });
    case 'adjustment': return from(ADJUSTED, d.rule) ? [done(ADJUSTED[d.rule].replace('%s', thing(d.needId)))] : [];
    case 'signals_folded': return Number.isFinite(d.count) ? [done(`I brought in ${plural(d.count, 'thing')} I noticed during the week.`)] : [];
    case 'need_skipped': return [bad(`I couldn’t find ${thing(d.needId)}, so I skipped it.`)];
    case 'cart_written': return [done(`I filled your ${shop(d.storeId)} cart${Number.isFinite(d.lines) ? `: ${plural(d.lines, 'item')}` : ''}${sum(', ', d.total)}.`)];
    case 'cart_skipped': return [bad(`I couldn’t fill your ${shop(d.storeId)} cart, so I left it out.`)];
    case 'session_ready': return [done(`Your week is ready to review.${Number.isFinite(d.minutesSaved) ? ` That saved you about ${d.minutesSaved} min.` : ''}`)];
    case 'recovery': return [done('A store hiccuped, so I worked around it.')];
    case 'run_stopped': case 'midweek_failed': return [bad(d.title === 'run_stopped' ? 'I stopped before finishing.' : 'Nothing could go out mid-week, so I saved it for Sunday.')];
    case 'away_no_midweek': return [done('You’re away or I couldn’t read your calendar, so I’m not ordering anything mid-week.')];
    case 'midweek_ready': return [done(`I lined up a mid-week ${shop(d.storeId)} order${sum(', ', d.total)}. It needs your OK.`)];
    case 'signal_handled': return d.action === 'queue' ? [done(`I saved ${signal(d.kind)} for Sunday’s plan.`)] : [];
    case 'signal_noted': return [done(`I made a note of ${signal(d.kind)}.`)];
    case 'store_cart_busy': return [done(`Your ${shop(d.storeId)} cart was busy, so I waited.`)];
    case 'budget_exhausted': return [done('I ran out of time and saved the rest for later.')];
    case 'pantry_restocked': return [done(`Your ${shop(d.storeId)} order arrived, so I’m counting it in your pantry.`)];
    case 'order_status': return d.status ? [done(`Order update from ${shop(d.storeId)}: ${words(d.status)}.`)] : [];
    // The order is on its way, not lost: an expected end, said as one.
    case 'followup_poll_limit': return [done(`I’ll keep an eye on your ${shop(d.storeId)} order${weekday(d.dueAt) ? `; it’s due by ${weekday(d.dueAt)}` : ' until it arrives'}.`)];
    case 'decision': return d.kind === 'rule' && /^need_wish_/.test(d.needId ?? '')
      ? [done(d.chosenId ? `${thing(d.needId)} hit your target price.` : `The price of ${thing(d.needId)} is still above your target, so I waited.`)] : [];
    case 'injection_refused': return [done(`I ignored an instruction hidden in your calendar entry ‘${d.summary || 'an event'}’.`)];
    default: return /injection/.test(`${d.title} ${d.rule}`) ? [bad(INJECTION)] : [];
  }
}

/** The sentences for one bus event. */
function sentences(e, searches, asked) {
  const d = e.data ?? {};
  if (e.type === 'trace.step') return step(d, e.ts);
  // A Treg or Keenable call is told once, by its result: what came back and what it cost.
  if (e.type === 'trace.tool_call' && isPaid(d.tool)) { asked.set(d.tool, d); return []; }
  if (e.type === 'trace.tool_result' && isPaid(d.tool)) return [paidSentence(d, asked.get(d.tool))];
  if (e.type === 'trace.tool_call' && /^check the price/.test(d.why ?? '')) { searches.push(d.tool); return []; }
  // A refusal or a stop is told once, by its policy line or the kill, not again as a store that didn't answer.
  if (e.type === 'trace.tool_result' && d.ok === false) return /^(POLICY_DENIED|NEEDS_APPROVAL|ABORTED)$/.test(d.error?.code ?? '') ? [] : [bad(`${shop(d.tool)} didn’t answer.`)];
  if (e.type === 'trace.policy' && d.verdict === 'needs_approval') return [done('I held a step back until you approve it.')];
  if (e.type === 'trace.policy' && d.verdict === 'deny') return [bad(d.rule === 'injection_quarantine' ? INJECTION : from(TRIPWIRES, d.tripwire) ?? 'I stopped a step that broke your safety rules.')];
  if (e.type === 'trace.taste_pick') return [done(`I put your pick in your ${stores(Array.isArray(d.written) ? d.written : []) || 'store'} cart.`)];
  if (e.type === 'trace.approval') return [done(d.mode === 'handoff' ? 'You approved. Your carts are ready for you to pay.' : `You approved the week${sum(': ', (Array.isArray(d.stores) ? d.stores : []).reduce((s, c) => s + c?.total, 0))}.`)];
  if (e.type === 'trace.approval_refused') return [bad('I didn’t place the order. The carts changed or went over budget.')];
  if (e.type === 'trace.store_result') return [from(STORE_RESULT, d.status) ? done(STORE_RESULT[d.status].replace('%s', shop(d.storeId))) : bad(`Your ${shop(d.storeId)} order didn’t go through.`)];
  // Only a request here: each run that really stopped says so when it finishes as killed.
  if (e.type === 'kill_requested') return [done('You turned Alfred off.')];
  if (e.type === 'kill_failed') return [bad('Turning Alfred off didn’t fully go through.')];
  if (e.type === 'request_refused') return [bad('I refused a request that broke a rule.')];
  if (e.type === 'scheduler_resumed') return [done('Alfred is back on.')];
  if (e.type === 'run_start_failed' || e.type === 'scheduler_error') return [bad('A check couldn’t start. I’ll try again.')];
  // Worded like its policy line, so the pair shows once.
  if (e.type === 'tripwire') return [bad(from(TRIPWIRES, d.kind) ?? 'I stopped something that looked unsafe.')];
  return [];
}

const WORKING = { sync: 'Checking prices, your calendar and your workouts', 'pantry.tick': 'Checking your pantry', checkin: 'Looking at what changed',
  weekly: 'Planning your week and filling the carts', followup: 'Following your orders', checkout: 'Placing your order' };
/** What a job is doing while it runs, in words. */
export const workingOn = (job) => from(WORKING, job) ?? 'Working on it';
const RAN = { weekly: 'I planned your week and filled the carts.', followup: 'I followed up on your orders.', checkin: 'I went through what changed.' };

/** One finished run (a timeline run or `run_finished` data) as a sentence, or null when it found nothing worth telling. */
export function runSentence(run) {
  if (!run) return null;
  if (run.outcome === 'killed') return bad('I stopped when you turned me off.');
  if (run.outcome === 'failed') return bad('A check didn’t finish. I’ll try again.');
  if (run.signalsOut > 0 && (run.job === 'sync' || run.job === 'pantry.tick')) return done(`I noticed ${plural(run.signalsOut, 'new thing')} to plan for.`);
  return run.outcome === 'done' && from(RAN, run.job) ? done(RAN[run.job]) : null;
}

/** A sentence said again (every half-hour price check) is kept once, where it was last said. */
const fresh = (rows) => rows.filter((r, i) => !rows.slice(i + 1).some((later) => later.text === r.text));

/**
 * The checklist, oldest first: `{ text, state }` with state 'done', 'bad', 'ask' (waiting for you) or 'wait' (in progress).
 * `runs` are timeline runs from before the oldest event; `asks` are picks still open; `running` are live run ids.
 */
export function activitySteps(events, { runs = [], asks = [], running = [], pinned = [] } = {}) {
  const recent = (events ?? []).filter(Boolean);
  const first = recent.reduce((min, e) => (e.ts < min ? e.ts : min), '9999');
  // Paid calls kept past the window are told too; the older run summaries still start where the window does.
  const ids = new Set(recent.map((e) => e.id));
  const sorted = [...recent, ...pinned.filter((e) => e && !ids.has(e.id))].sort((a, b) => a.id - b.id);
  const rows = runs.filter((r) => r?.startedAt < first).map(runSentence).filter(Boolean);
  const byRun = new Map();
  for (const e of sorted) byRun.set(e.runId ?? e.id, [...(byRun.get(e.runId ?? e.id) ?? []), e]);
  for (const group of byRun.values()) {
    const searches = [];
    const asked = new Map();
    const said = group.flatMap((e) => sentences(e, searches, asked));
    if (searches.length) rows.push(done(`I checked prices for ${plural(searches.length, 'wishlist item')} at ${stores(searches)}.`));
    // A finished run is summed up when it failed, or when nothing else it did was worth a line.
    const end = runSentence(group.find((e) => e.type === 'run_finished')?.data);
    rows.push(...said, ...(end && (end.state === 'bad' || !said.length) ? [end] : []));
  }
  const live = sorted.filter((e) => e.type === 'run_started' && running.includes(e.runId)).map((e) => ({ text: `${workingOn(e.data?.job)}…`, state: 'wait' }));
  return [...fresh(rows), ...asks.map((a) => ({ text: `I’m waiting for your pick on ${a}.`, state: 'ask' })), ...live];
}

/** What the current week still needs from you: picks with nothing chosen, while the week waits for approval. */
export const openPicks = (week) => (week?.status === 'ready' && Array.isArray(week.decisions)
  ? week.decisions.filter((d) => d.kind === 'taste' && d.status === 'pending' && !d.chosenId).map((d) => thing(d.needId ?? d.topic)) : []);
