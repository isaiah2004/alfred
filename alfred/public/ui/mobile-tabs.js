// Radar, Week and You: page headers and plain placeholders until each screen is built.
import { el } from './api.js';
import { div, icon, span, tile } from './kit.js';

const page = (kicker, title, line, ...rest) => [
  el('header', { className: 'page' }, span('sub', kicker), el('h1', {}, title), el('p', { className: 'lede' }, line)), ...rest];

const soon = (text) => div('card empty', text);

const link = (href, name, title, sub) => el('a', { href, className: 'card find' }, tile(name), div('grow', el('strong', {}, title), span('sub', sub)), icon('arrow'));

export const radarView = () => page('Always on', 'Radar', 'What I’m watching for you around the clock. I only ping you when a price is worth it.',
  soon('Your watch list lands here next. For now, fresh finds are on Today.'));

export const weekView = () => page('Plan ahead', 'Week', 'Trips, guests and birthdays, and how each one changes your cart.',
  soon('Your week lands here next. For now, what’s coming up is on Today.'));

export const youView = () => page('Just you', 'You', 'Your goals, your budgets and everything I did for you.',
  div('stack', link('#activity', 'list', 'What Alfred did', 'Every step, as it happened'),
    link('#rules', 'spark', 'How I decide', 'The rules I follow for you')),
  el('p', { className: 'nerds' }, el('a', { href: '/classic' }, 'Details for nerds')));
