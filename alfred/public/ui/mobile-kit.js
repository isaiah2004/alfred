// Small building blocks for the phone pages. Server text only ever becomes text nodes.
import { el } from './api.js';
import { day, money, plural, storeName, words } from './format.js';
import { resultFor } from './mobile-model.js';

const ICONS = {
  total: 'M3 7h18v12H3zM3 11h18M7 15h4',
  stores: 'M4 10v10h16V10M3 10l2-6h14l2 6zM10 20v-5h4v5',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l4 2',
  check: 'M5 13l4 4L19 7',
  arrow: 'M4 12h15M13 6l6 6-6 6',
  back: 'M15 5l-7 7 7 7',
  spark: 'M12 3l2 7 7 2-7 2-2 7-2-7-7-2 7-2z',
  home: 'M4 11l8-7 8 7v9H4z',
  list: 'M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01',
  pulse: 'M3 12h4l3-7 4 14 3-7h4',
  shield: 'M12 3l8 3v5c0 5-3.5 8.5-8 10-4.5-1.5-8-5-8-10V6z',
  power: 'M12 3v9M7 6.5a8 8 0 1 0 10 0',
  play: 'M8 5l11 7-11 7z',
};

export function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

export const div = (className, ...children) => el('div', { className }, ...children);
export const span = (className, ...children) => el('span', { className }, ...children);
export const chip = (tone, ...children) => span(`chip ${tone}`, ...children);
export const heading = (title, aside) => div('section', el('h2', {}, title), aside && span('sub', aside));

/** A button that keeps keyboard focus across redraws through its key. */
export function button(key, className, onclick, ...children) {
  const node = el('button', { type: 'button', className, onclick }, ...children);
  node.dataset.key = key;
  return node;
}

/** A disclosure that stays open across redraws. */
export function fold(ctx, key, label, ...children) {
  const summary = el('summary', {}, label);
  summary.dataset.key = key;
  return el('details', { className: 'fold', open: ctx.open.has(key), ontoggle: (e) => ctx.open[e.target.open ? 'add' : 'delete'](key) },
    summary, div('stack', ...children));
}

export function thumb(storeId, className = 'thumb') {
  const node = span(`${className} grain ${storeId === 'dealsmart' ? 'sun' : 'sky'}`, storeName(storeId).charAt(0));
  node.setAttribute('aria-hidden', 'true');
  return node;
}

/** Rows of `{ title, note, state }`: state is 'done', 'wait' or 'bad'. */
export const steps = (title, rows) => div('card steps', div('steps-title', title), el('ul', {}, ...rows.map((r) => el('li', {},
  span(`tick ${r.state}`, r.state === 'done' && icon('check'), r.state === 'bad' && '!'),
  span('', r.title, r.note && el('small', {}, r.note))))));

/** Some server sentences print bare rupees (₹1299) or timestamps; show them like everywhere else. */
export const tidy = (text) => text.replace(/\b\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d\d:\d\d)/g, day).replace(/₹(\d+(?:\.\d+)?)(?!\d|[.,]\d)/g, (_, n) => money(Number(n))).replace(/\b1 packs\b/g, plural(1, 'pack'));

export const topic = (id) => words(id).replace(/^./, (c) => c.toUpperCase());
export const sum = (carts) => carts.reduce((total, c) => total + c.total, 0);

/** Everything settled by code: rule decisions, then the changes made for this week. */
export function decided(s) {
  const rules = s.decisions.filter((d) => d.kind === 'rule').map((d) => ({
    state: 'done', note: tidy(d.reason), title: `${topic(d.topic)}: ${d.options.find((o) => o.id === d.chosenId)?.label ?? 'skipped'}`,
  }));
  const changes = s.adjustments.map((a) => ({ state: 'done', title: topic(a.rule), note: [words(s.needs.find((n) => n.id === a.needId)?.item ?? ''), tidy(a.reason)].filter(Boolean).join(': ') }));
  return [rules.length > 0 && steps('Settled by rule', rules), changes.length > 0 && steps('Changed for your week', changes)];
}

export const BADGES = { submitted: ['ok', 'Ordered'], handed_off: ['pick', 'Ready to pay'], failed: ['bad', 'Failed'], needs_reapproval: ['warn', 'Approve again'], pending: ['', 'Pending'] };

/** One row per store: what is in the cart and, after approval, what happened to it. */
export const storeRows = (s) => s.carts.filter((c) => c.lines.length || resultFor(s, c.storeId)).map((c) => {
  const r = resultFor(s, c.storeId);
  const [tone, label] = r ? (Object.hasOwn(BADGES, r.status) ? BADGES[r.status] : ['', topic(r.status)]) : ['', 'In cart'];
  return div('card row', thumb(c.storeId),
    div('grow', el('strong', {}, `${storeName(c.storeId)} · ${plural(c.lines.length, 'item')}`),
      el('small', {}, r?.orderId ? `Order ${r.orderId}` : r?.detail ? tidy(words(r.detail)) : c.lines.map((l) => l.name).join(', '))),
    div('end', el('b', { className: 'price num' }, money(c.total)), chip(tone, label)));
});
