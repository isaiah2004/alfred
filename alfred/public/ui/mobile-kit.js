// Small building blocks for the phone pages. Server text only ever becomes text nodes.
import { el } from './api.js';
import { day, money, plural, storeName, words } from './format.js';
import { resultFor } from './mobile-model.js';
import { div, icon, span } from './kit.js';

export { div, icon, span };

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
  const node = span(`${className} grain ${storeId === 'dealsmart' ? 'green' : 'navy'}`, storeName(storeId).charAt(0));
  node.setAttribute('aria-hidden', 'true');
  return node;
}

/** Rows of `{ title, note, state }`: state is 'done', 'wait' or 'bad'. */
export const steps = (title, rows) => div('card steps', div('steps-title', title), el('ul', {}, ...rows.map((r) => el('li', {},
  span(`box ${r.state === 'done' ? 'grain' : r.state}`, r.state === 'done' && icon('check'), r.state === 'bad' && icon('x')),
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
