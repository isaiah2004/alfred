// What the customer pages share: the loaded week, the live trace and every change (picks, approvals, the on/off switch).
// A page calls `start(draw)` once; `draw` is called whenever there is something new to show.
import { api, live } from './api.js';
import { confirmSheet } from './kit.js';
import { standing } from './mobile-model.js';
import { keepsPaid } from './paidcalls.js';

const KEPT_EVENTS = 300;
export const OFF_SHEET = { title: 'Turn Alfred off?', body: 'He’ll stop right away and won’t order anything until you turn him back on.', yes: 'Turn off', no: 'Keep him on' };
/** How turning off is confirmed; tests swap in a stub. */
export const ask = { off: () => confirmSheet(OFF_SHEET) };

export const state = { data: null, upcoming: null, budget: null, waiting: 0, killed: false, busy: false, offline: false, error: '' };
const open = new Set(); // disclosures left open, kept across redraws
const events = new Map(); // recent bus events by id, for What Alfred did
const pinned = new Map(); // every Treg and Keenable call and its verdict, kept after it leaves `events`
const KEPT_PAID = 180; // entries: a call, its result and its verdict are three
let latestId = 0;
let polled = 0;
let version = 0;
let applied = 0;
let draw = () => {};

/** The newest event id seen, so a page can tell when the trace moved. */
export const latest = () => latestId;

function keep(e) {
  if (!e.id) return;
  events.set(e.id, e);
  latestId = Math.max(latestId, e.id);
  if (events.size > KEPT_EVENTS) events.delete(Math.min(...events.keys()));
  if (keepsPaid(e)) pinned.set(e.id, e);
  // Over the cap, the oldest run's paid events go together, so a call never outlives its result.
  if (pinned.size > KEPT_PAID) {
    const oldest = pinned.get(Math.min(...pinned.keys())).runId;
    for (const [id, p] of pinned) if (p.runId === oldest) pinned.delete(id);
  }
}

// What is coming up changes slowly, so it is fetched once a minute, not on every poll.
let upcomingAt = 0;
function fresh() {
  if (Date.now() - upcomingAt < 60_000) return Promise.resolve(state.upcoming);
  upcomingAt = Date.now();
  return api.upcoming().catch(() => { upcomingAt = 0; return state.upcoming; });
}

async function load() {
  const mine = ++version;
  try {
    const [sessions, status, newer, upcoming, mandate] = await Promise.all([api.sessions(), api.status(), api.events(polled), fresh(), api.mandate().catch(() => null)]);
    newer.forEach(keep);
    // Only polled ids move the cursor, so a gap in the live stream is filled by the next poll.
    polled = newer.at(-1)?.id ?? polled;
    // An older reply never overwrites a newer one, or the result of a change made since it started.
    if (mine < applied) return;
    applied = mine;
    if (sessions.week?.id !== state.data?.week?.id) state.error = '';
    const running = status.runs.filter((r) => r.state === 'running').map((r) => r.id);
    const sim = status.clock?.simulated ? status.clock.now : null;
    // One budget for every page, read at one moment: what is left, and what waits for your approval on top of it.
    const budget = typeof status.capPerWeek !== 'number' ? null
      : { cap: status.capPerWeek, spent: status.weekSpend, perOrder: status.capPerOrder, left: Math.max(0, status.capPerWeek - status.weekSpend) };
    const pending = [sessions.week, ...(sessions.midweek ?? [])].filter(Boolean).map(standing).filter((n) => n.open);
    const waiting = pending.flatMap((n) => n.left).reduce((t, c) => t + c.total, 0);
    Object.assign(state, { data: { ...sessions, mandate, running, runs: status.runs }, upcoming, killed: status.killAll, offline: false, sim, simDone: status.clock?.done === true, budget, weekLeft: budget?.left ?? null, waiting });
  } catch {
    state.offline = true;
  }
  draw();
}

/** Sends one change and records a refusal. The caller reloads to show what was actually stored. */
async function send(what, request) {
  try {
    const res = await request();
    if (!res.ok) state.error = `${what}: ${res.body.error ?? res.status}`;
  } catch {
    state.error = `${what}: Alfred did not answer`;
  }
  // Loads that started before this answer are now out of date.
  applied = ++version;
}

/** One pick or approval at a time. */
async function change(what, request) {
  if (state.busy) return;
  const focus = document.activeElement?.dataset?.key;
  Object.assign(state, { busy: true, error: '' });
  draw();
  await send(what, request);
  try {
    await load();
  } finally {
    state.busy = false; // always, or the poll would skip every load from now on
    draw(focus);
  }
}

const pick = (s, d, o) => change('Your pick was not saved', () => api.pick(s.id, d.id, o.id));
// The hash of what is on screen: the server refuses if the carts changed since.
const approve = (s) => change('Approval did not finish', () => api.approve(s.id, s.comboHash));
const signMandate = () => change('The mandate was not signed', api.signMandate);
const revokeMandate = () => change('The mandate was not revoked', api.revokeMandate);

// Turning Alfred off or on never waits behind another change. Off is the kill switch, unchanged.
let switching = false;
async function stopOrStart(what, request) {
  if (switching) return; // a double tap sends one request, not two
  switching = true;
  state.error = '';
  try {
    await send(what, request);
    await load();
  } finally {
    switching = false;
  }
}
let asking = false;
// After "Turn off" the sheet is gone and the switch sits under the finger: a second tap that lands just
// after must not turn him straight back on. The old native confirm() swallowed that tap.
const QUIET_MS = 600;
let quietUntil = 0;
async function turnOff() {
  if (switching || asking) return; // a second tap while the sheet is up does nothing
  asking = true;
  try {
    if (!(await ask.off())) return;
    quietUntil = Date.now() + QUIET_MS;
  } finally {
    asking = false;
  }
  return stopOrStart('Alfred didn’t turn off. Try again', api.kill);
}
const resume = () => stopOrStart('Alfred didn’t turn back on. Try again', api.resume);
/** The switch: off asks first, on does not. */
export const toggle = () => (Date.now() < quietUntil ? undefined : state.killed ? resume() : turnOff());

/** What every screen gets: the state plus the changes it may make. */
export const context = () => ({ ...state, open, events, pinned, pick, approve, resume, signMandate, revokeMandate });

export function start(onDraw) {
  draw = onDraw;
  addEventListener('hashchange', () => { state.error = ''; draw(); scrollTo(0, 0); });
  let soon;
  live((e) => {
    keep(e);
    // A burst of events becomes one reload.
    soon ??= setTimeout(() => { soon = undefined; if (state.busy) draw(); else load(); }, 600);
  });
  (async function poll() {
    setTimeout(poll, 3000); // first, so one bad payload cannot stop the polling
    if (!state.busy) await load();
  }());
}
