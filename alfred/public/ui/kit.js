// Shared customer components, styled by kit.css. Every function returns DOM; text only ever becomes text nodes.
import { el } from './api.js';

/**
 * Outline icons on a 24 grid, stroke 2, round ends: Lucide paths (ISC; a few from Feather, MIT), the set the earlier app used.
 * Licence: ICONS-LICENSE.txt. Each key keeps our own name; the Lucide name follows it.
 */
const PATHS = {
  home: 'M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8M3 10a2 2 0 0 1 .709-1.528l7-6a2 2 0 0 1 2.582 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z', // house
  radar: 'M19.07 4.93A10 10 0 0 0 6.99 3.34M4 6h.01M2.29 9.62A10 10 0 1 0 21.31 8.35M16.24 7.76A6 6 0 1 0 8.23 16.67M12 18h.01M17.99 11.66A6 6 0 0 1 15.77 16.67M10 12a2 2 0 1 0 4 0a2 2 0 1 0 -4 0M13.41 10.59l5.66-5.66', // radar
  calendar: 'M8 2v3M16 2v3M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-14a2 2 0 0 1 2 -2zM3 9h18M8 13h.01M12 13h.01M16 13h.01M8 17h.01M12 17h.01M16 17h.01', // calendar-days
  you: 'M7 8a5 5 0 1 0 10 0a5 5 0 1 0 -10 0M20 21a8 8 0 0 0-16 0', // user-round
  power: 'M12 2v10M18.4 6.6a9 9 0 1 1-12.77.04', // power
  wallet: 'M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4', // wallet
  store: 'M15 21v-5a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v5M17.774 10.31a1.12 1.12 0 0 0-1.549 0 2.5 2.5 0 0 1-3.451 0 1.12 1.12 0 0 0-1.548 0 2.5 2.5 0 0 1-3.452 0 1.12 1.12 0 0 0-1.549 0 2.5 2.5 0 0 1-3.77-3.248l2.889-4.184A2 2 0 0 1 7 2h10a2 2 0 0 1 1.653.873l2.895 4.192a2.5 2.5 0 0 1-3.774 3.244M4 10.95V19a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8.05', // store
  clock: 'M2 12a10 10 0 1 0 20 0a10 10 0 1 0 -20 0M12 6v6l4 2', // clock
  check: 'M20 6 9 17l-5-5', // check
  list: 'M13 5h8M13 12h8M13 19h8M3 17l2 2 4-4M3 7l2 2 4-4', // list-checks
  gift: 'M12 7v14M20 11v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8M7.5 7a1 1 0 0 1 0-5A4.8 8 0 0 1 12 7a4.8 8 0 0 1 4.5-5 1 1 0 0 1 0 5M4 7h16a1 1 0 0 1 1 1v2a1 1 0 0 1 -1 1h-16a1 1 0 0 1 -1 -1v-2a1 1 0 0 1 1 -1z', // gift
  tag: 'M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42zM7 7.5a0.5 0.5 0 1 0 1 0a0.5 0.5 0 1 0 -1 0', // tag
  bag: 'M16 10a4 4 0 0 1-8 0M3.103 6.034h17.794M3.4 5.467a2 2 0 0 0-.4 1.2V20a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6.667a2 2 0 0 0-.4-1.2l-2-2.667A2 2 0 0 0 17 2H7a2 2 0 0 0-1.6.8z', // shopping-bag
  guests: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M16 3.128a4 4 0 0 1 0 7.744M22 21v-2a4 4 0 0 0-3-3.87M5 7a4 4 0 1 0 8 0a4 4 0 1 0 -8 0', // users
  cake: 'M20 21v-8a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8M4 16s.5-1 2-1 2.5 2 4 2 2.5-2 4-2 2.5 2 4 2 2-1 2-1M2 21h20M7 8v3M12 8v3M17 8v3M7 4h.01M12 4h.01M17 4h.01', // cake
  sliders: 'M10 5H3M12 19H3M14 3v4M16 17v4M21 12h-9M21 19h-5M21 5h-7M8 10v4M8 12H3', // sliders-horizontal
  spark: 'M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594zM20 2v4M22 4h-4M2 20a2 2 0 1 0 4 0a2 2 0 1 0 -4 0', // sparkles
  arrow: 'M5 12h14M12 5l7 7-7 7', // arrow-right
  back: 'M15 18l-6-6 6-6', // chevron-left
  pulse: 'M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2', // activity
  shield: 'M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z', // shield
  x: 'M18 6 6 18M6 6l12 12', // x
  // For the Today home grid. The earlier app had truck and dumbbell; package and salad are new picks from the same set.
  pantry: 'M11 21.73a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73zM12 22V12M3.29 7L12 12 20.71 7M7.5 4.27l9 5.15', // package
  fitness: 'M17.596 12.768a2 2 0 1 0 2.829-2.829l-1.768-1.767a2 2 0 0 0 2.828-2.829l-2.828-2.828a2 2 0 0 0-2.829 2.828l-1.767-1.768a2 2 0 1 0-2.829 2.829zM2.5 21.5l1.4-1.4M20.1 3.9l1.4-1.4M5.343 21.485a2 2 0 1 0 2.829-2.828l1.767 1.768a2 2 0 1 0 2.829-2.829l-6.364-6.364a2 2 0 1 0-2.829 2.829l1.768 1.767a2 2 0 0 0-2.828 2.829zM9.6 14.4l4.8-4.8', // dumbbell
  diet: 'M19.496 12a2.5 2.5 0 00.399-2.214A2 2 0 0020.32 6.5 2 2 0 0019 3a2 2 0 00-1.5.68 2 2 0 00-3.287.424 2.5 2.5 0 00-3.189 2.06A3 3 0 0012 12l4-4M4 12a1 1 0 00-.99 1.133A9 9 0 0012 21a9 9 0 008.99-7.867A1 1 0 0020 12zM7 21h10M9.85 6.907A3.5 3.5 0 005.05 12', // salad
  truck: 'M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2M15 18H9M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.624l-3.48-4.35A1 1 0 0 0 17.52 8H14M15 18a2 2 0 1 0 4 0a2 2 0 1 0 -4 0M5 18a2 2 0 1 0 4 0a2 2 0 1 0 -4 0', // truck
  // Races in Coming up and Week (marathons, 5K and 10K runs, triathlons).
  medal: 'M7.21 15 2.66 7.14a2 2 0 0 1 .13-2.2L4.4 2.8A2 2 0 0 1 6 2h12a2 2 0 0 1 1.6.8l1.63 2.14a2 2 0 0 1 .13 2.2L16.79 15M11 12 5.12 2.2M13 12l5.88-9.8M8 7h8M7 17a5 5 0 1 0 10 0a5 5 0 1 0 -10 0M12 18v-2h-.5', // medal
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

/** The Alfred mark: four rounded squares, each turned 45°, set as a plus. Filled with currentColor. */
const MARK = [[22.73, 9.64, 31.12, 18.03], [35.93, 22.84, 44.32, 31.23], [22.84, 35.93, 31.23, 44.32], [9.64, 22.73, 18.03, 31.12]];
export function alfredMark() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '6 6 50.35 50.35');
  svg.setAttribute('class', 'alfred-mark');
  svg.setAttribute('aria-hidden', 'true');
  const g = document.createElementNS(svg.namespaceURI, 'g');
  g.setAttribute('fill', 'currentColor');
  for (const [x, y, cx, cy] of MARK) {
    const rect = document.createElementNS(svg.namespaceURI, 'rect');
    for (const [k, v] of [['x', x], ['y', y], ['width', 16.78], ['height', 16.78], ['rx', 4.2], ['transform', `rotate(45 ${cx} ${cy})`]]) rect.setAttribute(k, String(v));
    g.append(rect);
  }
  svg.append(g);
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

const shown = new Map(); // what each settled part showed at the last draw
/**
 * Marks `node` with `.swap` when what `key` shows (`value`) changed since the last draw, so it eases into its new state.
 * Never on the first draw, and never on a redraw that shows the same thing (the pages redraw on every poll).
 */
export function settle(node, key, value) {
  const before = shown.get(key);
  shown.set(key, value);
  if (before !== undefined && before !== value) node.classList.add('swap');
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

/** A calendar page for an ISO date: the month on a coloured band, a big day number, the weekday under it. tone 'warn' tints it. */
export function dateTile(iso, tone = '') {
  const d = new Date(`${String(iso ?? '').slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return div(`date ${tone}`, el('small', {}, ''), el('b', {}, '–'));
  const part = (key) => d.toLocaleDateString('en-IN', { [key]: 'short', timeZone: 'UTC' });
  return div(`date ${tone}`, el('small', {}, part('month')), el('b', {}, String(d.getUTCDate())), span('', part('weekday')));
}

/** A section title with an optional green link on the right. */
export const section = (title, href, action) => div('section', el('h2', {}, title), href && el('a', { href }, action));

/**
 * The floating bar: tabs [[id, label, icon], …] with the on/off switch in the middle.
 * `on` says whether Alfred is running; `toggle` is called on a tap.
 */
export function bottomBar(tabs, current, on, toggle) {
  const links = tabs.map(([id, label, name]) => {
    // Icons only: the label stays as the name, the tooltip and hidden text.
    const link = el('a', { href: `#${id}`, className: 'tab', title: label }, icon(name), span('sr', label));
    link.setAttribute('aria-label', label);
    link.dataset.key = `tab ${id}`;
    if (id === current) link.setAttribute('aria-current', 'page');
    return link;
  });
  const power = el('button', { type: 'button', className: `power${on ? '' : ' off'}`, onclick: toggle },
    span(on ? 'grain' : '', alfredMark()), span('sr', on ? 'Alfred is on' : 'Alfred is off'));
  power.title = on ? 'Alfred is on' : 'Alfred is off';
  power.dataset.key = 'power';
  settle(power, 'power-bar', on);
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

/**
 * A confirm sheet over the page: { title, body, yes, no }. Resolves true for `yes`; `no`, Esc and a tap on the backdrop give false.
 * A modal <dialog> keeps focus inside it, starts on the safe button and gives focus back afterwards, even after a redraw.
 */
export function confirmSheet({ title, body, yes, no }) {
  return new Promise((resolve) => {
    // A tap does not focus a button on every phone (iOS Safari), so fall back to the switch itself.
    const back = document.activeElement?.closest?.('[data-key]') ?? document.querySelector('[data-key="power"]');
    const keep = raised('sheet no', 'white', () => dialog.close(), no);
    keep.autofocus = true;
    const dialog = el('dialog', { className: 'sheet' }, div('sheet-body',
      el('h2', { id: 'sheet-title' }, title), el('p', { id: 'sheet-body' }, body),
      div('sheet-actions', raised('sheet yes', 'stop', () => dialog.close('yes'), icon('power'), yes), keep)));
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', 'sheet-title');
    dialog.setAttribute('aria-describedby', 'sheet-body');
    dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
    // Tab goes round the two buttons and never leaves the sheet.
    dialog.addEventListener('keydown', (e) => {
      if (e.key !== 'Tab') return;
      const buttons = [...dialog.querySelectorAll('button')];
      const at = buttons.indexOf(document.activeElement);
      e.preventDefault();
      buttons.at((at + (e.shiftKey ? -1 : 1)) % buttons.length).focus();
    });
    dialog.addEventListener('close', () => {
      dialog.remove();
      const key = back?.dataset?.key;
      (back?.isConnected ? back : key && document.querySelector(`[data-key="${CSS.escape(key)}"]`))?.focus?.({ preventScroll: true });
      resolve(dialog.returnValue === 'yes');
    });
    document.body.append(dialog);
    dialog.showModal();
  });
}
