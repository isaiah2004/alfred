// The page header shared by the phone tabs.
import { el } from './api.js';
import { span } from './kit.js';

/** A tab's header: a small kicker, the title and one plain line, then the rest of the page. */
export const page = (kicker, title, line, ...rest) => [
  el('header', { className: 'page' }, span('sub', kicker), el('h1', {}, title), el('p', { className: 'lede' }, line)), ...rest];

