// The desktop page: the phone's screens in a wide layout. A sidebar with the on/off switch on top,
// the screen in the middle and What Alfred did on the right. Screens come from the phone modules unchanged.
import { el } from './api.js';
import { context, latest, start, state, toggle } from './app-state.js';
import { capture, simBadge } from './format.js';
import { alfredMark, div, icon, raised, settle, span } from './kit.js';
import { FEATURES } from './mobile-home.js';
import { VIEWS, has } from './views.js';

/** Home and This week, the phone's home tiles (Budget is You, listed below), then Activity and You. */
const GROUPS = [[['today', 'Home', 'home'], ['session', 'This week', 'list']], FEATURES.filter(([id]) => id !== 'you'),
  [['activity', 'Activity', 'pulse'], ['you', 'You', 'you']]];
/** Pages reached from another page light that one. */
const UNDER = { rules: 'you' };
const $ = (id) => document.getElementById(id);
let shown = '';
let page = '';

const route = () => (has(location.hash.slice(1)) ? location.hash.slice(1) : 'today');

function banner(text) {
  const node = el('p', { className: 'card alert' }, text);
  node.setAttribute('role', 'alert');
  return node;
}

function sidebar(current) {
  // Like the home grid, a page not built yet shows dimmed and goes nowhere.
  const link = ([id, label, name]) => {
    const node = has(id) ? el('a', { href: `#${id}`, className: 'side-link' }, icon(name), label) : span('side-link off', icon(name), label);
    node.dataset.key = `side ${id}`;
    if (id === (UNDER[current] ?? current)) node.setAttribute('aria-current', 'page');
    return node;
  };
  return [el('a', { href: '#today', className: 'brand' }, span('tile alfred-tile', alfredMark()), 'Alfred'),
    ...power(), ...GROUPS.map((group) => div('side-links', ...group.map(link))),
    el('a', { href: '/classic', className: 'side-nerds' }, 'Details for nerds')];
}

/** The same switch as the phone's, at the top of the sidebar: green when Alfred is on, calm grey when he is off. */
function power() {
  const on = !state.killed;
  const node = raised('power', on ? 'green' : 'off', toggle, alfredMark(), on ? 'Alfred is on' : 'Alfred is off');
  settle(node, 'power-side', on);
  node.setAttribute('aria-pressed', String(on));
  node.title = on ? 'Alfred is on' : 'Alfred is off';
  node.setAttribute('aria-label', on ? 'Alfred is on. Turn him off' : 'Alfred is off. Turn him on');
  // The simulated clock shows here off camera; `?capture=1` hides it.
  return [div('side-power', node), state.sim && !capture && span('chip pick side-sim', simBadge(state.sim, state.simDone))].filter(Boolean);
}

function draw(focus = document.activeElement?.dataset?.key) {
  const now = route();
  const next = JSON.stringify([now, state, latest()]);
  if (next === shown) return;
  shown = next;
  if (now !== page) { page = now; $('main').scrollTop = 0; }
  const ctx = { ...context(), has, wide: true };
  $('side').replaceChildren(...sidebar(now));
  $('app').replaceChildren(...[
    state.offline && banner('Can’t reach Alfred. This may be out of date.'),
    state.error && banner(state.error),
    ...(state.data ? VIEWS[now](ctx) : [el('p', { className: 'sub' }, 'Loading…')]),
  ].filter(Boolean));
  // What Alfred did stays beside every other screen.
  $('rail').replaceChildren(...(state.data && now !== 'activity' ? VIEWS.activity(ctx) : []));
  $('rail').hidden = now === 'activity';
  if (focus) document.querySelector(`[data-key="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
}

// Each screen adds its own stylesheet to the phone page; take the same ones so it looks the same here.
fetch('/m').then((res) => res.text()).then((html) => {
  const mine = document.querySelector('link[href="/ui/desktop.css"]');
  const have = new Set([...document.querySelectorAll('link[rel="stylesheet"]')].map((l) => l.getAttribute('href')));
  for (const link of new DOMParser().parseFromString(html, 'text/html').querySelectorAll('link[rel="stylesheet"][href^="/ui/mobile-"]')) {
    if (!have.has(link.getAttribute('href'))) mine.before(el('link', { rel: 'stylesheet', href: link.getAttribute('href') }));
  }
}).catch(() => { /* the screens still work with the shared styles */ });

start(draw);
