// Week: a page header and a plain placeholder until the screen is built.
import { el } from './api.js';
import { div, span } from './kit.js';

/** A tab's header: a small kicker, the title and one plain line, then the rest of the page. */
export const page = (kicker, title, line, ...rest) => [
  el('header', { className: 'page' }, span('sub', kicker), el('h1', {}, title), el('p', { className: 'lede' }, line)), ...rest];

const soon = (text) => div('card empty', text);


export const weekView = () => page('Plan ahead', 'Week', 'Trips, guests and birthdays, and how each one changes your cart.',
  soon('Your week lands here next. For now, what’s coming up is on Today.'));
