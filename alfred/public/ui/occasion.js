// The occasion nudge on /m and /d: "Plan it" or "Not this time", then the plans, then a pointer to the top-up approval.
// Model text (theme, reason) is shown HTML-escaped only; nothing on this card is ever sent back but a plan's index.
const TOKEN = document.querySelector('meta[name="alfred-token"]')?.content ?? '';
const POLL_MS = 1500;
const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const inr = (n) => `₹${Number(n).toLocaleString('en-IN')}`;

const card = document.createElement('section');
card.id = 'occasion';
card.setAttribute('aria-live', 'polite');
card.style.cssText = 'margin:12px 16px;padding:16px;border-radius:var(--r-card,18px);background:var(--card,#fff);color:var(--ink,#101828);'
  + 'border:1px solid var(--line,#ECE8F2);box-shadow:var(--shadow-card,none);font-family:var(--f-body,system-ui)';
card.hidden = true;
const app = document.getElementById('app');
app?.parentElement?.insertBefore(card, app);

async function post(path, body) {
  const res = await fetch(path, { method: 'POST', headers: { 'x-alfred-token': TOKEN, 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) }).catch(() => undefined);
  if (!res?.ok) last = ''; // a refused click redraws the card, so its button is enabled again
  void refresh();
}

function planHtml(p, i) {
  const split = Object.entries(p.split).map(([k, v]) => `${esc(k.replace('_', ' '))} ${inr(v)}`).join(' · ');
  return `<div style="margin-top:10px;padding:12px;border-radius:var(--r-md,14px);background:var(--chip,#F3F0F7)">
    <strong>${esc(p.theme)}</strong><div style="color:var(--ink2,#344054);margin:4px 0">${esc(p.reason)}</div>
    <div style="color:var(--muted,#667085);font-size:13px">${p.items.map((x) => esc(x.term)).join(', ')} — ${split}</div>
    <button class="btn btn-primary" data-plan="${i}" style="margin-top:8px;min-height:40px">Choose this plan</button></div>`;
}

let last = '';
function render(o) {
  const key = JSON.stringify(o);
  if (key === last) return;
  last = key;
  card.hidden = !o;
  if (!o) return;
  if (o.ordered?.length) {
    // Ordered: one compact line. Every item was chosen to arrive at least a day before the date.
    const day = (offset) => new Date(Date.parse(`${o.date}T00:00:00Z`) + offset * 86_400_000).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).replace(',', '');
    const store = (id) => ({ dealsmart: 'DealsMart', instamart: 'Instamart' })[id] ?? id;
    const missed = o.missed?.length ? ` · ${o.missed.map(store).join(' and ')} did not go through` : '';
    card.innerHTML = `<div style="font:600 15px/1.4 var(--f-body,system-ui)">Ordered for ${esc(day(0))} · ${o.ordered.map((x) => `${inr(x.total)} at ${esc(store(x.storeId))}`).join(' + ')}, arrives by ${esc(day(-1))}${esc(missed)}</div>`;
    return;
  }
  const who = `<div style="color:var(--muted,#667085);font-size:13px;margin-bottom:6px">For ${esc(o.name)} · budget ${inr(o.budget)} · outside the mandate, so I'll ask before buying</div>`;
  const body = {
    noticed: `<div class="occasion-actions" style="display:flex;gap:8px;margin-top:10px"><button class="btn btn-primary" data-act="plan">Plan it</button><button class="btn btn-secondary" data-act="dismiss">Not this time</button></div>`,
    planning: '<p>Planning…</p>',
    planned: `<div style="font-size:13px;color:var(--muted,#667085)">${o.source === 'model' ? 'Plans from the planner model' : o.why && o.why !== 'no_model' ? 'The planner model gave no usable answer: the usual gift shortlist' : 'No planner model: the usual gift shortlist'}</div>${(o.plans ?? []).map(planHtml).join('')}`,
    chosen: '<p>Finding things that arrive a day early…</p>',
    cart_ready: '<p><strong>The occasion cart is ready.</strong> It is waiting for your approval with the top-ups.</p>',
  }[o.status] ?? '';
  // Every state but the nudge itself (which has its own) offers a way out, so a run that died never strands the card.
  const out = o.status === 'noticed' ? '' : '<button class="btn btn-secondary" data-act="dismiss" style="margin-top:10px;min-height:40px">Not this time</button>';
  card.innerHTML = `<div style="font:700 17px/1.3 var(--f-head,system-ui)">${esc(o.nudge)}</div>${who}${body}${out}`;
}

card.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  b.disabled = true;
  if (b.dataset.act) void post(`/api/occasion/${b.dataset.act}`);
  else if (b.dataset.plan !== undefined) void post('/api/occasion/choose', { plan: Number(b.dataset.plan) });
});

async function refresh() {
  try { render((await (await fetch('/api/occasion', { cache: 'no-store' })).json()).occasion); } catch { /* the next poll tries again */ }
}
void refresh();
setInterval(refresh, POLL_MS);
