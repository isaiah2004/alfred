// "Your front page" on /m and /d: typed cards Alfred picked for your interests, each with its link.
// Notify only: "Remind me" and "Not for me" only mark a card; nothing is bought or booked.
// A thin renderer: one template per card kind, built with textContent, never HTML from data. Styles: frontpage.css.
import { clock, weekday } from './format.js';
const TOKEN = document.querySelector('meta[name="alfred-token"]')?.content ?? '';
const POLL_MS = 2000;

/** Builds an element; string children become text nodes. Never HTML. */
function h(tag, cls, ...children) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  for (const c of children) if (c !== undefined && c !== null && c !== false && c !== '') node.append(typeof c === 'string' ? document.createTextNode(c) : c);
  return node;
}
/** "Wed 2 Dec 19:10", the way the header badge writes a time. */
const when = (iso) => `${weekday(iso)} ${new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })} ${clock(iso)}`;
/** The URL if it is http(s), else undefined. */
const safeUrl = (u) => {
  try { const x = new URL(u); return x.protocol === 'http:' || x.protocol === 'https:' ? x : undefined; } catch { return undefined; }
};

/** Per kind: label, link text and a 24px stroke icon. An unknown kind gets the plain card. */
const KINDS = {
  event: ['Event', 'See the event', 'M7 3v3M17 3v3M4 9h16M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z'],
  release: ['Release', 'See showtimes', 'M4 5h16v14H4zM8 5v14M16 5v14M4 9.5h4M4 14.5h4M16 9.5h4M16 14.5h4'],
  deal: ['Deal', 'See the deal', 'M3.5 12.5V4h8.5l8.5 8.5-8 8zM8 8.5h.01'],
  club: ['Club', 'See the club', 'M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM3 20a6 6 0 0 1 12 0M16 5.2a3 3 0 0 1 0 5.6M18 14.5a6 6 0 0 1 3 5.5'],
  video: ['Video', 'Watch it', 'M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM10 9v6l5-3z'],
  plan: ['Plan', 'See the plan', 'M12 21s-6-5.5-6-11a6 6 0 0 1 12 0c0 5.5-6 11-6 11zM12 12a2 2 0 1 0 0-4 2 2 0 0 0 0 4z'],
};
const PLAIN = ['Card', 'Open link', ''];

function icon(d) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: '18', height: '18', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(k, v);
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', d);
  svg.append(path);
  return h('span', 'fp-icon', svg);
}

/** One front page card from a typed card. Every field goes in as text. */
function cardNode(c) {
  const known = Object.hasOwn(KINDS, c.kind);
  const [label, linkText, d] = known ? KINDS[c.kind] : PLAIN;
  const node = h('article', `fp-card ${known ? `fp-${c.kind}` : 'fp-plain'}`,
    h('div', 'fp-head', d && icon(d), h('span', 'fp-kind', label), c.interest && h('span', 'fp-chip', String(c.interest))),
    h('h3', 'fp-title', String(c.title ?? '')),
    c.why && h('p', 'fp-why', String(c.why)));
  node.dataset.kind = String(c.kind ?? '');
  const at = c.when && !Number.isNaN(Date.parse(c.when)) ? h('span', 'fp-when', when(c.when)) : undefined;
  if (at || c.where) node.append(h('div', 'fp-meta', at, c.where && h('span', 'fp-where', String(c.where))));
  const url = safeUrl(c.url);
  if (url) {
    const a = h('a', 'fp-link', linkText);
    a.href = url.href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    node.append(a);
  }
  const source = safeUrl(c.sourceUrl);
  if (source) node.append(h('div', 'fp-source', `from ${source.hostname.replace(/^www\./, '')}`));
  const button = (act, text, cls, disabled) => {
    const b = h('button', `btn ${cls}`, text);
    b.dataset.act = act;
    b.dataset.key = c.key;
    b.disabled = disabled;
    return b;
  };
  const reminded = c.status === 'reminded';
  node.append(h('div', 'fp-actions', button('remind', reminded ? 'Reminder set' : 'Remind me', 'btn-primary', reminded), button('skip', 'Not for me', 'btn-secondary', false)));
  return node;
}

const section = document.createElement('section');
section.id = 'frontpage';
section.setAttribute('aria-live', 'polite');
section.hidden = true;
const app = document.getElementById('app');
app?.parentElement?.insertBefore(section, app);

let last = '';
function render(cards) {
  const key = JSON.stringify(cards);
  if (key === last) return;
  last = key;
  section.hidden = !cards.length;
  section.replaceChildren(
    h('h2', 'fp-heading', 'Your front page'),
    h('p', 'fp-intro', 'Picked for your interests and checked against your calendar. Alfred only tells you; nothing is booked.'),
    h('div', 'fp-grid', ...cards.map(cardNode)));
}
section.addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-act]');
  if (!b) return;
  b.disabled = true;
  const res = await fetch(`/api/frontpage/${b.dataset.act}`, { method: 'POST', headers: { 'x-alfred-token': TOKEN, 'content-type': 'application/json' }, body: JSON.stringify({ key: b.dataset.key }) }).catch(() => undefined);
  if (!res?.ok) last = ''; // a refused click redraws the section, so its button is enabled again
  void refresh();
});

async function refresh() {
  try {
    const cards = (await (await fetch('/api/frontpage', { cache: 'no-store' })).json()).cards;
    render(Array.isArray(cards) ? cards : []);
  } catch { /* the next poll tries again */ }
}
void refresh();
setInterval(refresh, POLL_MS);
