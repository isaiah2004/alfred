// The page header shared by the screens the home grid opens.
import { el } from './api.js';
import { span } from './kit.js';
import { homeLink } from './mobile-pantry.js';

/** A grid screen's header: the "‹ Home" pill, a small kicker, the title and one plain line, then the rest of the page. */
export const page = (kicker, title, line, ...rest) => [homeLink(),
  el('header', { className: 'page' }, span('sub', kicker), el('h1', {}, title), el('p', { className: 'lede' }, line)), ...rest];

