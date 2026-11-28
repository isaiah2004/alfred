// The Sunday session page. Store, product and reason text is untrusted: it only ever becomes text.
const root = document.querySelector('#session');
const TOKEN = document.querySelector('meta[name="alfred-token"]').content;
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
const resultFor = (s, storeId) => s.results.find((r) => r.storeId === storeId);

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
    const node = button(`${d.id} ${o.id}`, 'option', () => chosen || act('pick', { decisionId: d.id, optionId: o.id }),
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
    !d.chosenId && text('p', d.options.length ? 'Nothing picked yet.' : 'There is nothing to choose from.', 'note'), group);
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
  // Approving covers every cart that has not been submitted, which is also what a retry re-asks.
  const left = s.carts.filter((c) => c.lines.length && resultFor(s, c.storeId)?.status !== 'submitted');
  const again = left.map((c) => resultFor(s, c.storeId)).filter((r) => r?.status === 'needs_reapproval' || r?.status === 'failed');
  const stale = again.some((r) => r.status === 'needs_reapproval');
  const tastes = s.decisions.filter((d) => d.kind === 'taste' && d.status === 'pending');
  const missing = tastes.filter((d) => d.chosenId === undefined).map((d) => words(d.topic));
  const open = ['ready', 'approved', 'partial', 'failed'].includes(s.status) && left.length > 0;

  let note = '';
  if (s.status === 'killed') note = 'Stopped by the kill switch.';
  else if (s.status === 'draft') note = 'Alfred is still preparing this week.';
  else if (!open && !s.results.length) note = 'Nothing to order this week.';
  else if (!open) {
    note = s.results.every((r) => r.status === 'submitted')
      ? 'All orders are placed.' : 'Finished. Check the result for each store above.';
  } else if (missing.length) note = `Pick an option for ${missing.join(' and ')} before approving.`;
  else if (stale) note = 'A store cart no longer matches what you approved. Check the reason above, then approve again.';
  else if (again.length) note = 'Not every order went through. The reason is shown under the store.';
  else if (tastes.length) note = 'Approving accepts the suggested picks above.';

  const status = text('p', note, 'note');
  if (!open) Object.assign(status, { tabIndex: -1 }).dataset.key = 'approve'; // keeps focus after the button goes
  status.setAttribute('role', 'status');
  const names = again.map((r) => storeName(r.storeId)).join(' and ');
  let label = 'Approve all';
  if (again.length) label = stale ? `Re-approve ${names}` : `Try ${names} again`;
  const approve = open && button('approve', 'primary', () => act('approve', { comboHash: s.comboHash }),
    busy ? 'Working…' : `${label} · ${money(total(left))}`);
  if (approve) approve.disabled = busy || missing.length > 0;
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
    ...s.carts.map((c) => storeCard(c, resultFor(s, c.storeId))),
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
      { method: 'POST', headers: { 'content-type': 'application/json', 'x-alfred-token': TOKEN }, body: JSON.stringify(body) });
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
