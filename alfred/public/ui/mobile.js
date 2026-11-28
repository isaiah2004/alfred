// The phone app: loads the sessions and redraws only when something changed.
import { api, el } from './api.js';
import { todayView } from './mobile-today.js';

const root = document.querySelector('#app');
const state = { data: null, offline: false };
const open = new Set();
let shown = '';

function draw() {
  const next = JSON.stringify(state);
  if (next === shown) return;
  shown = next;
  const focus = document.activeElement?.dataset?.key;
  const alert = state.offline && el('p', { className: 'card alert' }, 'Can’t reach Alfred. This may be out of date.');
  if (alert) alert.setAttribute('role', 'alert');
  const view = state.data ? todayView({ ...state, open }) : [el('p', { className: 'sub' }, 'Loading…')];
  root.replaceChildren(...[alert, ...view].filter(Boolean));
  if (focus) root.querySelector(`[data-key="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
}

(async function poll() {
  try {
    Object.assign(state, { data: await api.sessions(), offline: false });
  } catch {
    state.offline = true;
  }
  setTimeout(poll, 3000); // first, so one bad payload cannot stop the polling
  draw();
}());
