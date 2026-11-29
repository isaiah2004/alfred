// The phone app: loads the sessions, follows the live trace, routes by the URL hash and redraws on change.
import { api, el, live } from './api.js';
import { simBadge } from './format.js';
import { activityView, rulesView } from './mobile-activity.js';
import { dietView } from './mobile-diet.js';
import { fitnessView } from './mobile-fitness.js';
import { giftsView } from './mobile-gifts.js';
import { navBar } from './mobile-nav.js';
import { ordersView } from './mobile-orders.js';
import { pantryView } from './mobile-pantry.js';
import { sessionView } from './mobile-session.js';
import { radarView } from './mobile-radar.js';
import { weekView } from './mobile-week.js';
import { youView } from './mobile-you.js';
import { todayView } from './mobile-today.js';

const KEPT_EVENTS = 300;
const root = document.querySelector('#app');
const nav = document.querySelector('#nav');
const VIEWS = { today: todayView, radar: radarView, week: weekView, you: youView, session: sessionView, activity: activityView, rules: rulesView, diet: dietView, pantry: pantryView, fitness: fitnessView,
  gifts: giftsView, orders: ordersView };
const state = { data: null, upcoming: null, killed: false, busy: false, offline: false, error: '' };
const open = new Set();
const events = new Map();
let polled = 0;
let latest = 0;
let shown = '';
let version = 0;
let applied = 0;
let soon;

const route = () => (Object.hasOwn(VIEWS, location.hash.slice(1)) ? location.hash.slice(1) : 'today');

function keep(e) {
  if (!e.id) return;
  events.set(e.id, e);
  latest = Math.max(latest, e.id);
  if (events.size > KEPT_EVENTS) events.delete(Math.min(...events.keys()));
}

function banner(role, text) {
  const node = el('p', { className: 'card alert' }, text);
  node.setAttribute('role', role);
  return node;
}

function draw(focus = document.activeElement?.dataset?.key) {
  const page = route();
  const next = JSON.stringify([page, state, page === 'activity' && latest]);
  if (next === shown) return;
  shown = next;
  const view = state.data ? VIEWS[page]({ ...state, open, events, pick, approve, resume, has: (r) => Object.hasOwn(VIEWS, r) }) : [el('p', { className: 'sub' }, 'Loading…')];
  root.replaceChildren(...[
    state.sim && el('p', { className: 'chip pick simclock' }, simBadge(state.sim)),
    state.offline && banner('alert', 'Can’t reach Alfred. This may be out of date.'),
    state.error && banner('alert', state.error),
    ...view,
  ].filter(Boolean));
  nav.replaceChildren(...navBar(page, state.killed, () => (state.killed ? resume() : turnOff())));
  if (focus) document.querySelector(`[data-key="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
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
    // What is coming up is extra: without it Today still shows the week.
    const [sessions, status, newer, upcoming] = await Promise.all([api.sessions(), api.status(), api.events(polled), fresh()]);
    newer.forEach(keep);
    // Only polled ids move the cursor, so a gap in the live stream is filled by the next poll (up to the 300 the server keeps).
    polled = newer.at(-1)?.id ?? polled;
    // An older reply never overwrites a newer one, or the result of a change made since it started.
    if (mine < applied) return;
    applied = mine;
    if (sessions.week?.id !== state.data?.week?.id) state.error = '';
    const running = status.runs.filter((r) => r.state === 'running').map((r) => r.id);
    const sim = status.clock?.simulated ? status.clock.now : null;
    const weekLeft = status.capPerWeek === null ? null : Math.max(0, status.capPerWeek - status.weekSpend);
    Object.assign(state, { data: { ...sessions, running }, upcoming, killed: status.killAll, offline: false, sim, weekLeft });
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
    state.busy = false; // always, or the poll below would skip every load from now on
    draw(focus);
  }
}

const pick = (s, d, o) => change('Your pick was not saved', () => api.pick(s.id, d.id, o.id));
// The hash of what is on screen: the server refuses if the carts changed since.
const approve = (s) => change('Approval did not finish', () => api.approve(s.id, s.comboHash));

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
const OFF = 'Turn Alfred off? He’ll stop right away and won’t order anything until you turn him back on.';
const turnOff = () => confirm(OFF) && stopOrStart('Alfred didn’t turn off. Try again', api.kill);
const resume = () => stopOrStart('Alfred didn’t turn back on. Try again', api.resume);

addEventListener('hashchange', () => { state.error = ''; draw(); scrollTo(0, 0); });
live((e) => {
  keep(e);
  // A burst of events becomes one reload.
  soon ??= setTimeout(() => { soon = undefined; if (state.busy) draw(); else load(); }, 600);
});
(async function poll() {
  setTimeout(poll, 3000); // first, so one bad payload cannot stop the polling
  if (!state.busy) await load();
}());
