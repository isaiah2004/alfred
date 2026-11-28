// The phone app: loads the sessions, routes by the URL hash, and redraws only on a change.
import { api, el } from './api.js';
import { todayView } from './mobile-today.js';
import { sessionView } from './mobile-session.js';

const root = document.querySelector('#app');
const VIEWS = { today: todayView, session: sessionView };
const state = { data: null, busy: false, offline: false, error: '' };
const open = new Set();
let shown = '';
let version = 0;

const route = () => (VIEWS[location.hash.slice(1)] ? location.hash.slice(1) : 'today');

function draw(focus = document.activeElement?.dataset?.key) {
  const next = JSON.stringify([route(), state]);
  if (next === shown) return;
  shown = next;
  const ctx = { ...state, open, pick, approve };
  const alert = (text) => { const node = el('p', { className: 'card alert' }, text); node.setAttribute('role', 'alert'); return node; };
  const view = state.data ? VIEWS[route()](ctx) : [el('p', { className: 'sub' }, 'Loading…')];
  root.replaceChildren(...[state.offline && alert('Can’t reach Alfred. This may be out of date.'), state.error && alert(state.error), ...view].filter(Boolean));
  if (focus) root.querySelector(`[data-key="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
}

async function load() {
  const mine = ++version;
  try {
    const data = await api.sessions();
    // A reply that started before a newer action must not overwrite its result.
    if (mine !== version) return;
    if (data.week?.id !== state.data?.week?.id) state.error = '';
    Object.assign(state, { data, offline: false });
  } catch {
    state.offline = true;
  }
  draw();
}

/** Sends one change, then shows what the server actually stored, whether or not it worked. */
async function change(what, send) {
  if (state.busy) return;
  const focus = document.activeElement?.dataset?.key;
  Object.assign(state, { busy: true, error: '' });
  draw();
  try {
    const res = await send();
    if (!res.ok) state.error = `${what}: ${res.body.error ?? res.status}`;
  } catch {
    state.error = `${what}: Alfred did not answer`;
  }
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

addEventListener('hashchange', () => { state.error = ''; draw(); scrollTo(0, 0); });
(async function poll() {
  setTimeout(poll, 3000); // first, so one bad payload cannot stop the polling
  if (!state.busy) await load();
}());
