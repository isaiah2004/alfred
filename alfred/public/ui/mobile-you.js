// You: what Alfred may spend, what he has spent on AI and the rules he follows. Read-only.
import { api, el } from './api.js';
import { money, usd, words } from './format.js';
import { div, icon, pill, span, tile } from './kit.js';

const FRESH_MS = 10_000;
const DIETS = { vegan: 'Only vegan food', vegetarian: 'Only vegetarian food', eggetarian: 'Vegetarian food, and eggs are fine' };
const HOW_I_CHOOSE = [
  'If only one brand is in stock, I take it',
  'If one brand is at least 15% cheaper, I take it. If it’s closer than that, I ask you',
  'Wishlist items go in only at or under your target price',
  'Gifts always wait for your pick',
  'Nothing is ordered until you approve',
];
const cache = { status: null, goals: null, failed: false, timer: null };

export const top = (name, variant, title, sub, aside) => div('you-top', tile(name, variant), div('grow', el('h3', {}, title), span('sub', sub)), aside);

/** The budget from the page's shared state (app-state.js), so it matches Home and the desktop glance at the same moment. */
function budgets({ budget: b, waiting: toApprove }) {
  if (!b) return div('card you-card', top('wallet', 'green', 'Budgets', 'No weekly budget is set'));
  const used = b.cap > 0 ? Math.min(1, b.spent / b.cap) : 1;
  const bar = div('bar', el('span', { style: `width:${Math.round(used * 100)}%` }));
  bar.setAttribute('role', 'progressbar');
  bar.setAttribute('aria-label', 'Spent this week');
  bar.setAttribute('aria-valuenow', String(Math.round(used * 100)));
  return div('card you-card',
    top('wallet', 'green', 'Budgets', 'What I may spend for you', pill(b.left > 0 ? 'ok' : 'warn', b.left > 0 ? 'On track' : 'Used up')),
    el('p', { className: 'figure num' }, money(b.left), span('', ' left this week')),
    bar, span('sub', `${money(b.spent)} spent of ${money(b.cap)} in the last 7 days`),
    toApprove > 0 && div('you-line', icon('clock'), span('grow', 'Waiting for your approval'), el('b', { className: 'num' }, money(toApprove))),
    b.perOrder !== null && div('you-line', icon('shield'), span('grow', 'Each order'), el('b', { className: 'num' }, `up to ${money(b.perOrder)}`)));
}

function aiSpend(s) {
  const runs = Array.isArray(s.runs) ? s.runs : [];
  const total = runs.reduce((t, r) => t + (Number(r?.cost_usd) || 0), 0);
  // Runs come newest first. Going by the latest one keeps this right after a model is set up or removed;
  // with no runs yet there is nothing to explain.
  const offline = runs[0]?.provider === 'offline';
  const note = !runs.length ? 'Nothing has run yet' : offline ? 'No AI model was used for the latest run' : 'Across your recent runs';
  return div('card you-card',
    top('spark', '', 'Spent on AI and web data so far', note),
    el('p', { className: 'figure num' }, total > 0 && total < 0.01 ? '< $0.01' : usd(total)),
    // Treg and Keenable calls are paid on the same run, so a run with no model can still cost something.
    offline && total === 0 ? span('sub', 'This run used Alfred’s built-in planner, so there was nothing to pay.')
      : s.costBudgetUsd !== null && span('sub', `Each run stops before it spends more than ${usd(s.costBudgetUsd)} on AI and web data.`));
}

function tasteRules(d) {
  const mine = d ? [DIETS[d.diet], ...d.allergens.map((a) => `Never anything with ${words(a)}`), ...d.avoid.map((a) => `I leave out ${words(a)}`)] : [];
  const rows = [...mine, ...HOW_I_CHOOSE].filter(Boolean);
  return div('card you-card',
    top('sliders', '', 'Taste rules', 'How I choose without asking you'),
    el('ul', { className: 'you-rules' }, ...rows.map((text) => el('li', {}, span('box grain', icon('check')), span('', text)))));
}

function link(href, name, title, sub) {
  return el('a', { href, className: 'card find' }, tile(name), div('grow', el('strong', {}, title), span('sub', sub)), icon('arrow'));
}

/** What shows before the first answer, or when Alfred cannot be reached. */
export const waiting = (c) => div('card empty', c.failed ? 'I can’t load this right now. I’ll keep trying.' : 'Loading…');

function body(c, ctx) {
  if (!c.status) return [waiting(c)];
  return [budgets(ctx), aiSpend(c.status), tasteRules(c.goals?.diet ?? null),
    div('stack you-links', link('#activity', 'list', 'What Alfred did', 'Every step, as it happened'),
      link('#rules', 'check', 'Settled this week', 'What I decided for you without asking'))];
}

/**
 * Fills `node` with `fill({ status, goals, failed })` now and every few seconds while it is on screen.
 * A redraw that replaces the node stops its loop.
 */
export async function keepFresh(node, fill) {
  node.replaceChildren(...fill(cache)); // what is cached shows at once
  // One loop for the whole page: every 3-second redraw would otherwise start another fetch and timer.
  if (cache.timer) return;
  try {
    const [status, goals] = await Promise.all([api.status(), api.goals().catch(() => cache.goals)]);
    Object.assign(cache, { status, goals, failed: false });
  } catch {
    cache.failed = true;
  }
  try {
    if (node.isConnected) node.replaceChildren(...fill(cache));
  } finally {
    cache.timer = setTimeout(() => { cache.timer = null; if (node.isConnected) keepFresh(node, fill); }, FRESH_MS);
  }
}

export function youView(ctx) {
  const node = div('stack you');
  keepFresh(node, (c) => body(c, ctx));
  return [el('header', { className: 'page' }, span('sub', 'Just you'), el('h1', {}, 'You'),
    el('p', { className: 'lede' }, 'Your budgets and the rules I follow for you.')),
  node, el('p', { className: 'nerds' }, el('a', { href: '/classic' }, 'Details for nerds'))];
}
