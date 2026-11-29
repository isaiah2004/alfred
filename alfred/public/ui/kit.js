// Shared customer components, styled by kit.css. Every function returns DOM; text only ever becomes text nodes.
import { el } from './api.js';

/** Outline icons on a 24 grid, stroke 2, round ends. */
const PATHS = {
  home: 'M3.5 10.5 12 3.5l8.5 7V19a1.5 1.5 0 0 1-1.5 1.5h-4.5V15h-5v5.5H5A1.5 1.5 0 0 1 3.5 19z',
  radar: 'M20.5 12A8.5 8.5 0 1 1 12 3.5M16.5 12A4.5 4.5 0 1 1 12 7.5M12 12l6-6M12 12h.01',
  calendar: 'M6 4.5h12a2 2 0 0 1 2 2V19a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6.5a2 2 0 0 1 2-2zM4 9.5h16M8.5 2.5v4M15.5 2.5v4M8 13.5h.01M12 13.5h.01M16 13.5h.01M8 17h.01M12 17h.01',
  you: 'M12 11.5a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.5 20.5a7.5 7.5 0 0 1 15 0',
  power: 'M12 3v8.5M6.4 6.6a8 8 0 1 0 11.2 0',
  wallet: 'M18 7.5V5.5A1.5 1.5 0 0 0 16.5 4H5.5a2 2 0 0 0 0 4H19a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 19 20H5.5a2 2 0 0 1-2-2V6M16.5 14h.01',
  store: 'M4 9.5 5.5 4h13L20 9.5M4 9.5V19a1.5 1.5 0 0 0 1.5 1.5h13A1.5 1.5 0 0 0 20 19V9.5M4 9.5h16M9.5 20.5V15h5v5.5',
  clock: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 7.5V12l3 2',
  check: 'M5 12.5 9.5 17 19 7.5',
  list: 'M11 6h9M11 12h9M11 18h9M4 6l1.5 1.5L8 5M4 12l1.5 1.5L8 11M4 18l1.5 1.5L8 17',
  gift: 'M4.5 11h15v8.5a1 1 0 0 1-1 1h-13a1 1 0 0 1-1-1zM3.5 7.5h17V11h-17zM12 7.5v13M12 7.5C10.5 4 7 3.5 7 5.5S10 7.5 12 7.5zM12 7.5C13.5 4 17 3.5 17 5.5S14 7.5 12 7.5',
  tag: 'M3.5 12.5v-8a1 1 0 0 1 1-1h8l8.5 8.5-9 9zM8 8h.01',
  bag: 'M5 8.5h14a1 1 0 0 1 1 1V19a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 19V9.5a1 1 0 0 1 1-1zM9 8.5V6a3 3 0 0 1 6 0v2.5',
  guests: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20.5a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 6.5M18.5 14.5a6.5 6.5 0 0 1 3 6',
  cake: 'M4 20.5V13a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v7.5M2.5 20.5h19M4 15.5c2.5 1.5 4.5 1.5 5.5 0 1.5 1.5 3.5 1.5 5 0 1 1.5 3 1.5 5.5 0M12 11V8M12 4.5h.01',
  sliders: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 4.5v5M9 14.5v5',
  spark: 'M12 3.5 13.8 10 20.5 12l-6.7 2L12 20.5 10.2 14 3.5 12l6.7-2z',
  arrow: 'M5 12h14M13 6l6 6-6 6',
  back: 'M15 5l-7 7 7 7',
  pulse: 'M3 12h4l3-7 4 14 3-7h4',
  shield: 'M12 3.5l7.5 3v5c0 4.5-3.2 8-7.5 9.5-4.3-1.5-7.5-5-7.5-9.5v-5z',
  x: 'M6.5 6.5l11 11M17.5 6.5l-11 11',
};

export function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', PATHS[name] ?? '');
  svg.append(path);
  return svg;
}

export const div = (className, ...children) => el('div', { className }, ...children);
export const span = (className, ...children) => el('span', { className }, ...children);
export const pill = (tone, ...children) => span(`chip ${tone}`, ...children);

/** A raised button: kind is 'green', 'white', 'ghost' or 'glass'. `key` keeps focus across redraws. */
export function raised(key, kind, onclick, ...children) {
  const node = el('button', { type: 'button', className: `raise ${kind}${kind === 'green' ? ' grain' : ''}`, onclick }, ...children);
  node.dataset.key = key;
  return node;
}

/** The navy hero card with grain. */
export const hero = (...children) => el('section', { className: 'hero grain' }, ...children);

/** Three stat chips: [[icon, label, value], …]. */
export const stats = (rows) => div('stats', ...rows.map(([name, label, value]) => div('', span('', icon(name), label), el('b', { className: 'num' }, value))));

/** A progress ring, 0 to 1, with a figure and a caption, or an icon, in the middle. */
export function ring(value, figure, caption) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 64 64');
  const c = 2 * Math.PI * 29;
  for (const [cls, offset] of [['track', 0], ['fill', c * (1 - Math.max(0, Math.min(1, value)))]]) {
    const circle = document.createElementNS(svg.namespaceURI, 'circle');
    for (const [k, v] of Object.entries({ cx: 32, cy: 32, r: 29, class: cls, 'stroke-dasharray': c, 'stroke-dashoffset': offset })) circle.setAttribute(k, String(v));
    svg.append(circle);
  }
  const middle = typeof figure === 'string' ? span('', el('b', {}, figure), caption && el('small', {}, caption)) : figure;
  return div('ring', svg, middle);
}

/** An icon tile: navy, or 'green' / 'blue'. */
export const tile = (name, variant = '') => span(`tile grain ${variant}`, icon(name));

/** A date tile for an ISO date: the month over the day number. tone 'warn' tints it. */
export function dateTile(iso, tone = '') {
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  const month = d.toLocaleDateString('en-IN', { month: 'short', timeZone: 'UTC' });
  return div(`date ${tone}`, el('small', {}, month), el('b', {}, String(d.getUTCDate())));
}

/** A section title with an optional green link on the right. */
export const section = (title, href, action) => div('section', el('h2', {}, title), href && el('a', { href }, action));

/**
 * The floating bar: tabs [[id, label, icon], …] with the on/off switch in the middle.
 * `on` says whether Alfred is running; `toggle` is called on a tap.
 */
export function bottomBar(tabs, current, on, toggle) {
  const links = tabs.map(([id, label, name]) => {
    const link = el('a', { href: `#${id}`, className: 'tab' }, icon(name), label);
    link.dataset.key = `tab ${id}`;
    if (id === current) link.setAttribute('aria-current', 'page');
    return link;
  });
  const power = el('button', { type: 'button', className: `power${on ? '' : ' off'}`, onclick: toggle },
    span(on ? 'grain' : '', icon('power')), span('', on ? 'Alfred is on' : 'Alfred is off'));
  power.dataset.key = 'power';
  power.setAttribute('aria-pressed', String(on));
  power.setAttribute('aria-label', on ? 'Alfred is on. Turn him off' : 'Alfred is off. Turn him on');
  const middle = Math.ceil(links.length / 2);
  return [...links.slice(0, middle), div('', power), ...links.slice(middle)];
}

/**
 * The checklist card: rows of { text, state } where state is 'done', 'wait' or 'bad'.
 * Shows the last `max` rows and counts the rest as "+N earlier".
 */
export function checklist(title, rows, max = 5) {
  const hidden = Math.max(0, rows.length - max);
  const box = (state) => span(`box ${state === 'done' ? 'grain' : state}`, state === 'done' && icon('check'), state === 'bad' && icon('x'));
  return div('card did',
    div('', span('eyebrow', title), hidden > 0 && span('', `+${hidden} earlier`)),
    el('ul', {}, ...rows.slice(hidden).map((r) => el('li', {}, box(r.state), span('', r.text)))));
}
