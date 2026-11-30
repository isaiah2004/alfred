// "Your front page" on /m and /d: typed cards Alfred picked for your interests, each with its link.
// Notify only: "Remind me" and "Not for me" only mark a card; nothing is bought or booked.
// A thin renderer: one template per card kind, built with textContent, never HTML from data.
const TOKEN = document.querySelector('meta[name="alfred-token"]')?.content ?? '';
const POLL_MS = 2000;

/** Builds an element; string children become text nodes. */
function h(tag, style, ...children) {
  const node = document.createElement(tag);
  if (style) node.style.cssText = style;
  for (const c of children) if (c !== undefined && c !== null && c !== false) node.append(typeof c === 'string' ? document.createTextNode(c) : c);
  return node;
}
const MUTED = 'color:var(--muted,#667085);font-size:13px';
const when = (iso) => {
  const d = new Date(Date.parse(iso) + 330 * 60_000);
  return `${d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).replace(',', '')} ${d.toISOString().slice(11, 16)}`;
};
const place = (c) => [c.when && when(c.when), c.where].filter(Boolean).join(' · ');

/** Per kind: its label, and the detail line under the why. */
const TEMPLATES = {
  event: (c) => ['Event', place(c)],
  release: (c) => ['Release', place(c)],
  club: (c) => ['Club', place(c)],
  plan: (c) => ['Plan', place(c)],
  deal: (c) => ['Deal', c.where ?? ''],
  video: () => ['Video', ''],
};

function cardNode(c) {
  const [label, detail] = (TEMPLATES[c.kind] ?? TEMPLATES.event)(c);
  const link = h('a', 'font-size:13px', 'Open link');
  link.href = /^https?:\/\//i.test(c.url) ? c.url : '#';
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  const button = (act, text, cls, disabled) => {
    const b = h('button', 'min-height:40px', text);
    b.className = `btn ${cls}`;
    b.dataset.act = act;
    b.dataset.key = c.key;
    b.disabled = disabled;
    return b;
  };
  const reminded = c.status === 'reminded';
  const node = h('article', 'margin-top:10px;padding:12px;border-radius:var(--r-md,14px);background:var(--chip,#F3F0F7)',
    h('div', 'color:var(--muted,#667085);font-size:12px;text-transform:uppercase;letter-spacing:.04em', `${label} · ${c.interest}`),
    h('strong', '', c.title),
    h('div', 'color:var(--ink2,#344054);margin:4px 0', c.why),
    detail && h('div', MUTED, detail),
    link,
    h('div', 'display:flex;gap:8px;margin-top:8px', button('remind', reminded ? 'Reminder set' : 'Remind me', 'btn-primary', reminded), button('skip', 'Not for me', 'btn-secondary', false)));
  node.className = 'fp-card';
  node.dataset.kind = c.kind;
  return node;
}

const section = document.createElement('section');
section.id = 'frontpage';
section.setAttribute('aria-live', 'polite');
section.style.cssText = 'margin:12px 16px;padding:16px;border-radius:var(--r-card,18px);background:var(--card,#fff);color:var(--ink,#101828);'
  + 'border:1px solid var(--line,#ECE8F2);box-shadow:var(--shadow-card,none);font-family:var(--f-body,system-ui)';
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
    h('h2', 'font:700 17px/1.3 var(--f-head,system-ui);margin:0', 'Your front page'),
    h('div', MUTED, 'Picked for your interests and checked against your calendar. Alfred only tells you; nothing is booked.'),
    ...cards.map(cardNode));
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
