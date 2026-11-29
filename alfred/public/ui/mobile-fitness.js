// Fitness: the synced training days, races and workouts ahead, and how training changed the cart, in plain sentences.
import { el } from './api.js';
import { plural } from './format.js';
import { checklist, dateTile, div, hero, pill, section, span, stats } from './kit.js';
import { lineFor } from './mobile-model.js';
import { empty, header, homeLink, withHousehold } from './mobile-pantry.js';

const BIG_WEEK_MINUTES = 240;
const kcal = (n) => `${Math.round(n).toLocaleString('en-IN')} kcal`;
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / (xs.length || 1);
const list = (names) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0] ?? '');

/** One sentence per way training changed this week's cart. */
function changes(s) {
  const protein = s.needs.filter((n) => n.source === 'diet').flatMap((n) => lineFor(s, n.id)?.name ?? []);
  const added = protein.length ? ` and added ${list(protein)}` : '';
  const said = s.adjustments.flatMap((a) => {
    if (a.rule === 'training_load_protein') return `Your training load jumped, so I raised your protein from ${a.before} g to ${a.after} g a day${added}.`;
    if (a.rule === 'active_kcal_topup' && a.after > a.before) return `You’ve been burning more in workouts, so I planned meals for ${kcal(a.after)} a day instead of ${kcal(a.before)}.`;
    if (a.rule === 'short_sleep_less_caffeine') return 'You haven’t been sleeping much, so I kept coffee and tea out of your cart.';
    if (a.rule === 'fitness_data_insufficient') return 'I only had a few days from your watch, so I kept your goals as they were.';
    return [];
  });
  if (protein.length && !s.adjustments.some((a) => a.rule === 'training_load_protein')) said.push(`To reach your protein goal, I added ${list(protein)}.`);
  return said;
}

function load(days) {
  const top = Math.max(...days.map((d) => d.exerciseMinutes), 1);
  return div('card load', div('between', span('eyebrow', 'Recent load'), span('sub', 'Active minutes a day')),
    div('bars', ...days.map((d) => {
      const bar = span(d.exerciseMinutes === top ? 'grain top' : '');
      bar.style.setProperty('--h', `${Math.max(4, (d.exerciseMinutes / top) * 100)}%`);
      return div('', el('b', { className: 'num' }, String(d.exerciseMinutes)), bar,
        el('small', {}, new Date(`${d.date}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' })));
    })));
}

function ahead(workouts) {
  if (!workouts.length) return [empty('No races or workouts on your calendar in the next 30 days. Add one and it shows up here.')];
  return [div('soon', ...workouts.map((w) => div('card upcoming', div('upcoming-top', dateTile(w.start, w.daysLeft <= 7 ? 'warn' : ''),
    pill(w.daysLeft <= 7 ? 'warn' : '', w.daysLeft === 0 ? 'Today' : w.daysLeft === 1 ? 'Tomorrow' : `${w.daysLeft} days`)), el('h3', {}, w.title), span('sub', 'On your calendar'))))];
}

function body(ctx, h, failed) {
  if (!h) return [empty(failed ? 'I can’t reach your training data right now. I’ll try again in a minute.' : 'Checking your watch…')];
  const days = h.fitness;
  const s = ctx.data.week;
  const said = s ? changes(s) : [];
  const minutes = days.reduce((a, d) => a + d.exerciseMinutes, 0);
  return [
    days.length ? hero(div('eyebrow', `Synced from your watch · last ${plural(days.length, 'day')}`),
      el('h2', {}, minutes >= BIG_WEEK_MINUTES ? 'Your training load jumped' : 'A steady week of training'),
      el('p', {}, `${plural(days.filter((d) => d.exerciseMinutes >= 30).length, 'workout')} and ${minutes} active minutes. I use this to plan your food.`),
      stats([['pulse', 'Active', `${minutes} min`], ['spark', 'Burned a day', kcal(mean(days.map((d) => d.activeKcal)))], ['clock', 'Sleep', `${(mean(days.map((d) => d.sleepMinutes)) / 60).toFixed(1)} h`]])) : null,
    days.length ? load(days) : empty('No training data yet. Once your watch syncs, I’ll show your week here.'),
    section('How it changed your cart', s && '#session', 'Review'),
    !s ? empty('Your Sunday session isn’t ready yet. I’ll show how your training shaped it here.')
      : said.length ? checklist(`What changed · ${said.length}`, said.map((text) => ({ text, state: 'done' })), 6)
        : empty('Your training didn’t change the cart this week.'),
    section('Races and workouts'),
    ...ahead(h.workouts),
  ].filter(Boolean);
}

export const fitnessView = (ctx) => [homeLink(), header('Your training', 'Fitness', 'What your watch synced, and how it shaped your cart.'), withHousehold((h, failed) => body(ctx, h, failed))];
