// The floating bar: four pages around the raised Kill button, which turns into Resume while killed.
import { el } from './api.js';
import { button, div, icon, span } from './mobile-kit.js';

const PAGES = [['today', 'Today', 'home'], ['session', 'Session', 'list'], null, ['activity', 'Activity', 'pulse'], ['rules', 'Rules', 'shield']];

export function navBar(route, killed, { kill, resume }) {
  return PAGES.map((page) => {
    if (!page) {
      return div('slot', button('kill', `orb ${killed ? 'resume' : ''}`, killed ? resume : kill,
        icon(killed ? 'play' : 'power'), span('', killed ? 'Resume' : 'Kill')));
    }
    const [id, label, name] = page;
    const link = el('a', { href: `#${id}`, className: 'tab' }, icon(name), label);
    link.dataset.key = `tab ${id}`;
    if (id === route) link.setAttribute('aria-current', 'page');
    return link;
  });
}
