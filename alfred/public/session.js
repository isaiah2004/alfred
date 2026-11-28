// The Sunday session page. Store, product and reason text is untrusted: it only ever becomes text.
const root = document.querySelector('#session');
const STORES = { instamart: 'Mock Instamart', dealsmart: 'Mock DealsMart' };
const BADGES = {
  submitted: '✓ Submitted', failed: '✕ Failed', needs_reapproval: '! Needs re-approval',
  handed_off: '→ Handed off to you', pending: '… Pending',
};
const RUPEES = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', trailingZeroDisplay: 'stripIfInteger' });

let session = null;
let busy = false;
let offline = false;
let error = '';
let rulesOpen = false;
let version = 0;
let shown = '';

const money = (n) => RUPEES.format(n);
const storeName = (id) => STORES[id] ?? id;
const words = (id) => id.replaceAll('_', ' ');
const total = (carts) => carts.reduce((sum, c) => sum + c.total, 0);
const staleStores = (s) => s.results.filter((r) => r.status === 'needs_reapproval').map((r) => r.storeId);

function el(tag, props, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(Boolean));
  return node;
}
const text = (tag, textContent, className = '') => el(tag, { textContent, className });

function button(key, className, onclick, ...children) {
  const node = el('button', { type: 'button', className, onclick, disabled: busy }, ...children);
  node.dataset.key = key;
  return node;
}

function summary(s) {
  const day = new Date(`${s.weekStart}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', timeZone: 'UTC' });
  const auto = s.decisions.filter((d) => d.status === 'auto').length;
  return el('div', { className: 'summary' },
    text('h2', `Week of ${day}`),
    text('p', `${auto} of ${s.decisions.length} decided for you`, 'headline'),
    el('p', {}, text('strong', money(total(s.carts)), 'combo'),
      ` across ${s.carts.length} ${s.carts.length === 1 ? 'store' : 'stores'} · about ${s.minutesSaved} minutes saved`));
}

function choiceCard(s, d) {
  const options = d.options.map((o) => {
    const chosen = o.id === d.chosenId;
    const meta = [o.storeId && storeName(o.storeId), o.price !== undefined && money(o.price),
      chosen && (d.status === 'pending' ? 'Suggested' : 'Your pick')].filter(Boolean).join(' · ');
    const node = button(`${d.id} ${o.id}`, 'option', () => act('pick', { decisionId: d.id, optionId: o.id }),
      text('span', o.label), text('small', meta));
    node.setAttribute('aria-pressed', String(chosen));
    node.disabled = busy || s.status !== 'ready';
    return node;
  });
  const group = el('div', { className: 'options' }, ...options);
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', words(d.topic));
  return el('article', { className: 'card' },
    text('h3', words(d.topic)), text('p', d.reason),
    !d.chosenId && text('p', 'Nothing picked yet.', 'note'), group);
}

function storeCard(cart, result) {
  const lines = cart.lines.map((l) => el('li', {},
    el('span', {}, l.name, text('small', `${l.qty} × ${money(l.unitPrice)}`)),
    text('span', money(l.qty * l.unitPrice), 'price')));
  return el('article', { className: 'card' },
    el('div', { className: 'row' }, text('h3', storeName(cart.storeId)),
      result && text('span', BADGES[result.status], `badge ${result.status}`)),
    result?.orderId && text('p', `Order ${result.orderId}`, 'note'),
    result?.detail && text('p', result.detail, 'note'),
    el('ul', {}, ...lines),
    el('p', { className: 'row' }, text('span', 'Store total'), text('strong', money(cart.total), 'price')));
}

function entry(rule, topic, outcome, reason) {
  return el('li', {}, text('span', words(rule), 'rule'),
    text('strong', [topic && words(topic), outcome].filter(Boolean).join(': ')), text('small', reason));
}

function decidedList(s) {
  const changes = s.adjustments.map((a) => entry(a.rule, s.needs.find((n) => n.id === a.needId)?.item,
    a.before === undefined || a.after === undefined ? '' : `${a.before} → ${a.after}`, a.reason));
  const rules = s.decisions.filter((d) => d.kind === 'rule').map((d) =>
    entry(d.rule ?? 'rule', d.topic, d.options.find((o) => o.id === d.chosenId)?.label, d.reason));
  const heading = el('summary', { textContent: `Decided for you (${rules.length}) · changes for your week (${changes.length})` });
  heading.dataset.key = 'rules';
  return el('details', { className: 'card', open: rulesOpen, ontoggle: (e) => { rulesOpen = e.target.open; } },
    heading, el('ul', {}, ...changes, ...rules));
}

function approval(s) {
  const stale = staleStores(s);
  const carts = stale.length ? s.carts.filter((c) => stale.includes(c.storeId)) : s.carts;
  const waiting = s.decisions.filter((d) => d.status === 'pending').length;
  const open = s.status !== 'killed' && (stale.length > 0 || s.status === 'ready' || s.status === 'approved');
  let note = '';
  if (s.status === 'killed') note = 'Stopped by the kill switch.';
  else if (stale.length) note = 'A cart changed after you approved it. Check it above, then approve it again.';
  else if (s.status === 'draft') note = 'Alfred is still preparing this week.';
  else if (!open) {
    note = s.results.length && s.results.every((r) => r.status === 'submitted')
      ? 'All orders are placed.' : 'Finished. Check the result for each store above.';
  } else if (waiting) note = `${waiting} ${waiting === 1 ? 'choice is' : 'choices are'} still open above.`;

  const status = text('p', note, 'note');
  if (!open) Object.assign(status, { tabIndex: -1 }).dataset.key = 'approve'; // keeps focus after the button goes
  status.setAttribute('role', 'status');
  const label = stale.length ? `Re-approve ${stale.map(storeName).join(' and ')}` : 'Approve all';
  const approve = open && button('approve', 'primary', () => act('approve', { comboHash: s.comboHash }),
    busy ? 'Working…' : `${label} · ${money(total(carts))}`);
  if (approve) approve.disabled = busy || !carts.some((c) => c.lines.length);
  const alert = error && text('p', error, 'error');
  if (alert) alert.setAttribute('role', 'alert');
  return el('div', { className: 'approval card' }, alert, status, approve);
}

function view(s) {
  if (!s) return [text('p', offline ? 'Cannot reach Alfred. Retrying…' : 'No session yet. Your week will appear here when it is ready.', 'card')];
  const tastes = s.decisions.filter((d) => d.kind === 'taste');
  return [
    offline && text('p', 'Cannot reach Alfred. This may be out of date. Retrying…', 'error card'),
    summary(s),
    tastes.length && text('h2', 'Decide'),
    ...tastes.map((d) => choiceCard(s, d)),
    s.carts.length && text('h2', 'Your carts'),
    ...s.carts.map((c) => storeCard(c, s.results.find((r) => r.storeId === c.storeId))),
    decidedList(s),
    approval(s),
  ].filter(Boolean);
}

/** Redraws only when something changed, so polling never steals focus or flickers. */
function render(focus = document.activeElement?.dataset?.key) {
  const next = JSON.stringify([session, busy, offline, error]);
  if (next === shown) return;
  shown = next;
  root.replaceChildren(...view(session).filter((node) => node instanceof Node));
  if (focus) root.querySelector(`[data-key="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
}

async function request(path, options) {
  const res = await fetch(path, options);
  const body = await res.json();
  if (!res.ok) throw new Error(body.error);
  return body.session;
}

async function load() {
  const mine = ++version;
  try {
    const latest = await request('/api/session');
    // A reply that started before a newer action must not overwrite its result.
    if (mine !== version) return;
    if (latest?.id !== session?.id) error = '';
    session = latest;
    offline = false;
  } catch {
    offline = true;
  }
  render();
}

async function act(action, body) {
  if (busy) return;
  const focus = document.activeElement?.dataset.key;
  busy = true;
  error = '';
  version++;
  render();
  try {
    session = await request(`/api/session/${encodeURIComponent(session.id)}/${action}`,
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    version++;
    busy = false;
  } catch (e) {
    error = `${action === 'pick' ? 'Your pick was not saved' : 'Approval did not finish'}: ${e.message}`;
    await load(); // show what is actually stored before the user tries again
    busy = false;
  }
  render(focus);
}

async function poll() {
  if (!busy) await load();
  setTimeout(poll, 3000);
}
poll();
