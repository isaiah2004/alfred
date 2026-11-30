// The phone app: routes by the URL hash and redraws on change. Loading and changes live in app-state.js.
import { el } from './api.js';
import { context, latest, start, state, toggle } from './app-state.js';
import { capture, simBadge } from './format.js';
import { navBar } from './mobile-nav.js';
import { VIEWS, has } from './views.js';

const root = document.querySelector('#app');
const nav = document.querySelector('#nav');
let shown = '';

const route = () => (has(location.hash.slice(1)) ? location.hash.slice(1) : 'today');

function banner(role, text) {
  const node = el('p', { className: 'card alert' }, text);
  node.setAttribute('role', role);
  return node;
}

function draw(focus = document.activeElement?.dataset?.key) {
  const page = route();
  const next = JSON.stringify([page, state, page === 'activity' && latest()]);
  if (next === shown) return;
  shown = next;
  const view = state.data ? VIEWS[page]({ ...context(), has }) : [el('p', { className: 'sub' }, 'Loading…')];
  root.replaceChildren(...[
    state.sim && !capture && el('p', { className: 'chip pick simclock' }, simBadge(state.sim, state.simDone)),
    state.offline && banner('alert', 'Can’t reach Alfred. This may be out of date.'),
    state.error && banner('alert', state.error),
    ...view,
  ].filter(Boolean));
  nav.replaceChildren(...navBar(page, state.killed, toggle));
  if (focus) document.querySelector(`[data-key="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
}

start(draw);
