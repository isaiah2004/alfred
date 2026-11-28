// The desktop page: a header with Kill, then three columns that scroll on their own.
import { api, live, el } from './api.js';
import { day, simBadge } from './format.js';
import { renderCost, renderTrace, pushTrace } from './desktop-rail.js';
import { renderCentre } from './desktop-session.js';
import { renderLeft } from './desktop-left.js';

const $ = (id) => document.getElementById(id);
const MAX_EVENTS = 300;
const state = { status: null, sessions: null, timeline: null, events: [], armed: false, busy: false };

function statusPill(status) {
  if (!status) return el('span', { className: 'chip' }, 'Connecting…');
  if (status.killAll) return el('span', { className: 'chip bad' }, '● Killed · nothing runs');
  const running = status.runs.find((r) => r.state === 'running');
  if (running) return el('span', { className: 'chip pick' }, `● Running · ${running.kind}`);
  return el('span', { className: 'chip ok' }, '● Idle · watching');
}

async function act(call) {
  state.busy = true; state.error = ''; renderHeader();
  try {
    const res = await call();
    if (!res.ok) state.error = res.body?.error ?? `refused (${res.status})`;
  } catch {
    state.error = 'Could not reach Alfred. Is it still running?';
  } finally {
    state.armed = false; state.busy = false;
  }
  await refresh().catch(() => renderHeader());
}

function killControls(status) {
  const disabled = state.busy || !status;
  const error = state.error ? el('span', { className: 'confirm', role: 'alert' }, state.error) : null;
  return [error, ...killButtons(status, disabled)];
}

function killButtons(status, disabled) {
  if (status?.killAll) return [el('span', { className: 'muted' }, 'Everything is stopped.'), el('button', { className: 'btn btn-secondary', disabled, onclick: () => act(api.resume) }, 'Resume')];
  if (state.armed) {
    return [
      el('span', { className: 'confirm' }, 'Stop every run now?'),
      el('button', { className: 'btn btn-kill', disabled, onclick: () => act(api.kill) }, 'Yes, kill all'),
      el('button', { className: 'btn btn-secondary', onclick: () => { state.armed = false; renderHeader(); } }, 'Cancel'),
    ];
  }
  return [el('button', { className: 'btn btn-kill', disabled, onclick: () => { state.armed = true; renderHeader(); } }, '■ Kill')];
}

function renderHeader() {
  const week = state.sessions?.week?.weekStart;
  const sim = state.status?.clock;
  $('top').replaceChildren(...[
    el('div', { className: 'brand' }, el('span', { className: 'mark' }, 'A'), el('div', {},
      el('p', { className: 'eyebrow muted' }, 'Alfred · live'),
      el('h3', {}, week ? `Week of ${day(week)}` : 'This week'))),
    sim?.simulated && el('span', { className: 'chip pick' }, simBadge(sim.now)),
    statusPill(state.status),
    el('div', { className: 'kill' }, killControls(state.status)),
  ].filter(Boolean));
}

function render() {
  renderHeader();
  renderCost(state.status);
  renderCentre($('centre'), state.sessions, refresh);
  renderLeft($('left'), state);
}

async function refresh() {
  const [status, sessions, timeline] = await Promise.allSettled([api.status(), api.sessions(), api.timeline()]);
  if (status.status === 'fulfilled') state.status = status.value;
  if (sessions.status === 'fulfilled') state.sessions = sessions.value;
  if (timeline.status === 'fulfilled') state.timeline = timeline.value;
  render();
}

// Live events land in the trace at once; the rest of the page refreshes at most twice a second.
let pending = null;
function onEvent(ev) {
  pushTrace(ev);
  state.events = [...state.events, ev].slice(-MAX_EVENTS);
  if (!pending) pending = setTimeout(() => { pending = null; refresh(); }, 500);
}

renderTrace($('right'));
const recent = await api.events().catch(() => []);
recent.slice(-120).forEach(pushTrace);
state.events = recent.slice(-MAX_EVENTS);
await refresh();
live(onEvent);
setInterval(refresh, 10_000);
