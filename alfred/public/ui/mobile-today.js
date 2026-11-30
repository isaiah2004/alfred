// Today: the greeting, the navy hero with what Alfred needs, the feature grid and what is coming up.
import { el } from './api.js';
import { money, plural, words } from './format.js';
import { dateTile, div, hero, icon, pill, raised, ring, section, settle, span, stats } from './kit.js';
import { featureGrid, weekGlance } from './mobile-home.js';
import { sum } from './mobile-kit.js';
import { standing } from './mobile-model.js';
import { mandateCard } from './mandate.js';
import { midweekCards } from './mobile-midweek.js';

const go = (hash) => () => { location.hash = hash; };
const labelled = (node, text) => { node.setAttribute('aria-label', text); return node; };

/** What a pick is about, in words: "the gift for Meera's birthday", "rolled oats". */
function about(s, d) {
  const need = (s.needs ?? []).find((n) => n.id === d.needId);
  return need?.source === 'gift' ? `the gift for ${need.reason.split(' on ')[0]}` : words(d.topic);
}

function waiting(s, now) {
  if (now.blocked.length) {
    const named = now.blocked.slice(0, 2).map((d) => about(s, d)).join(' and ');
    return `I’m waiting for your pick on ${named}. Everything else is lined up, and nothing is ordered until you approve.`;
  }
  return `I’ve lined up ${plural(now.filled.flatMap((c) => c.lines).length, 'item')} for your week. Check my picks, then approve. Nothing is ordered until you do.`;
}

/** "≈ 111 min saved this week · from 1,062 steps Alfred took": the whole week, counted from the trace; the minutes are an estimate. */
const weekSaved = (t) => (Number.isFinite(t?.minutes) && t.steps > 0
  ? el('p', {}, `≈\u00a0${Math.round(t.minutes)}\u00a0min saved this week · from ${t.steps.toLocaleString('en-IN')} steps Alfred took`) : null);

function weekHero(ctx) {
  const s = ctx.data.week;
  const week = weekSaved(ctx.data.timeSaved);
  if (ctx.killed) {
    return hero(div('hero-top', div('', div('eyebrow', 'Alfred is off'), el('h2', {}, 'Alfred is resting')), ring(0, icon('power'))),
      el('p', {}, 'He won’t check prices or order anything until you turn him back on.'),
      div('actions', raised('resume', 'green', ctx.resume, icon('power'), 'Turn Alfred on')));
  }
  if (!s) {
    return hero(div('eyebrow', 'Alfred noticed · Sunday session'), el('h2', {}, 'Your week is on its way'),
      el('p', {}, 'I’m putting your Sunday session together. It shows up here when it’s ready.'), week);
  }
  const now = standing(s);
  // The tile and the copy are this session's estimate; the line under the tiles is the whole week's.
  const mins = Math.round(s.minutesSaved);
  const saved = `≈\u00a0${mins}\u00a0min`;
  if (now.finished) {
    const orders = s.results.filter((r) => r.status === 'submitted' || r.status === 'handed_off').length;
    return hero(
      div('hero-top', div('', div('eyebrow', 'Alfred finished · Sunday session'), el('h2', {}, now.title)), ring(1, icon('check'))),
      el('p', {}, `${plural(orders, 'order')} for ${money(sum(s.carts))}. That’s about ${mins}\u00a0min of shopping you didn’t have to do.`),
      stats([['bag', 'Orders', String(orders)], ['wallet', 'Spent', money(sum(s.carts))], ['clock', 'Saved', saved]]), week,
      div('actions', raised('did', 'white', go('activity'), icon('list'), 'See what Alfred did')));
  }
  const total = s.decisions.length || 1;
  const ready = (total - now.blocked.length) / total;
  return hero(
    div('hero-top', div('', div('eyebrow', 'Alfred noticed · Sunday session'), el('h2', {}, now.title)), ring(ready, `${Math.round(ready * 100)}%`, 'READY')),
    el('p', {}, waiting(s, now)),
    stats([['wallet', 'Total', money(sum(now.filled))], ['store', now.filled.length === 1 ? 'Store' : 'Stores', String(now.filled.length)], ['clock', 'Time saved', saved]]), week,
    div('actions', raised('review', 'green', go('session'), icon('list'), 'Review your week')));
}

/** Which hero shows, so a change (approved, turned off or on) eases in and a plain redraw does not. */
const phase = (ctx) => (ctx.killed ? 'off' : !ctx.data.week ? 'none' : standing(ctx.data.week).finished ? 'done' : 'open');

const when = (n) => (n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : `${n} days`);

/** "Carb loading from Fri", from the race rule's start day when the server sends one, else "Race day". */
export const raceDay = (e) => (e.carbLoadFrom
  ? `Carb loading from ${new Date(`${e.carbLoadFrom}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' })}` : 'Race day');

function detail(e) {
  if (e.kind === 'race') return raceDay(e);
  if (e.kind === 'occasion') return e.budget ? `Gift budget ${money(e.budget)}` : 'Gift to find';
  if (e.kind === 'guests') return e.guests ? `${plural(e.guests, 'guest')} coming` : 'Guests coming';
  const days = Math.round((Date.parse(e.end) - Date.parse(e.start)) / 86_400_000) + 1;
  return Number.isFinite(days) && days > 0 ? `Away ${plural(days, 'day')}` : 'Away';
}

// One bad entry is skipped, so it never leaves Today stuck on Loading.
const usable = (e) => typeof e?.start === 'string' && !Number.isNaN(Date.parse(e.start)) && Number.isFinite(e.daysLeft);

function comingUp(all) {
  const events = Array.isArray(all) ? all.filter(usable) : [];
  if (!events.length) return [];
  return [section('Coming up', '#week', 'Week'),
    div('soon', ...events.map((e) => {
      const tone = e.daysLeft <= 7 ? 'warn' : '';
      const card = el('a', { href: '#week', className: 'card upcoming' }, dateTile(e.start, tone),
        div('grow', pill(tone, e.kind === 'race' && icon('medal'), when(e.daysLeft)), el('h3', {}, String(e.title ?? '')), span('sub', detail(e))));
      card.dataset.key = `soon ${e.id}`;
      return card;
    }))];
}

export function todayView(ctx) {
  const now = new Date(ctx.sim ?? Date.now());
  const hour = now.getHours();
  const you = labelled(el('a', { href: '#you', className: 'tile green grain me' }, icon('sliders')), 'You');
  const top = el('header', { className: 'greet' },
    div('grow', span('sub', now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })),
      el('h1', {}, hour < 12 ? 'Morning' : hour < 17 ? 'Afternoon' : 'Evening')), you);
  // The grid sits right under the hero so all of it shows without scrolling; Coming up peeks below it.
  // Fresh finds moved to the Deals tile: its badge counts them and Radar lists them. The desktop's sidebar is its grid.
  return [top, settle(weekHero(ctx), 'hero', phase(ctx)), ctx.wide ? weekGlance(ctx) : featureGrid(ctx), ...mandateCard(ctx), ...midweekCards(ctx), ...comingUp(ctx.upcoming?.events)];
}
