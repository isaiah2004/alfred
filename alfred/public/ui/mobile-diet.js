// Meal plan & diet: the diet goals Alfred plans your groceries around. Read-only.
import { el } from './api.js';
import { money, words } from './format.js';
import { div, icon, pill, span } from './kit.js';
import { keepFresh, top, waiting } from './mobile-you.js';

const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const line = (name, label, value) => div('you-line', icon(name), span('grow', label), el('b', { className: 'num' }, value));

function goals(d) {
  return div('card you-card',
    top('pulse', 'blue', 'Daily goals', `${capital(d.diet)} · cooking for ${d.householdSize}`),
    el('p', { className: 'figure num' }, d.kcalPerDay.toLocaleString('en-IN'), span('', ' kcal a day')),
    line('spark', 'Protein', `${d.proteinGPerDay} g a day`),
    line('wallet', 'Groceries', `about ${money(d.weeklyBudget)} a week`));
}

function leftOut(d) {
  const tags = [...d.allergens.map((a) => pill('warn', `${capital(words(a))} · allergy`)), ...d.avoid.map((a) => pill('info', capital(words(a))))];
  return div('card you-card',
    top('shield', '', 'What I leave out', 'I never put these in your cart'),
    tags.length ? div('tags', ...tags) : el('p', { className: 'you-quote' }, 'Nothing besides your diet.'));
}

const adapts = () => div('card you-card',
  top('calendar', 'green', 'Your week changes your plan', 'From your workouts and sleep'),
  el('p', { className: 'you-quote' }, '“When you train more, I raise your protein and calories for the week. Short on sleep? I cut the caffeine.”'));

function body(c) {
  const d = c.goals?.diet;
  if (!c.goals && !c.status) return [waiting(c)];
  if (!d) return [div('card empty', 'I can’t see your diet goals right now.')];
  return [goals(d), leftOut(d), adapts()];
}

export function dietView() {
  const node = div('stack you');
  keepFresh(node, body);
  return [el('header', { className: 'page' }, span('sub', 'Meal plan & diet'), el('h1', {}, 'Diet'),
    el('p', { className: 'lede' }, 'The goals I plan your groceries around.')), node];
}
