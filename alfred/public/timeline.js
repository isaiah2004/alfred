// The run timeline: one row per job, one bar per run, placed by simulated start time.
// Run data is untrusted: it only ever becomes textContent or a title/aria-label attribute.
const root = document.querySelector('#timeline');
const JOBS = ['sync', 'pantry.tick', 'checkin', 'weekly', 'followup'];
const OUTCOMES = { done: 'Done', nothing_new: 'Nothing new', failed: 'Failed', killed: 'Killed' };
const CLOCK = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' });
const MIN_SPAN_MS = 60000;
const REFRESH_MS = 3000;

function el(tag, className = '', textContent = '') {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = textContent;
  return node;
}

function describe(run) {
  const duration = run.ms < 1000 ? `${Math.round(run.ms)} ms` : `${(run.ms / 1000).toFixed(1)} s`;
  const model = run.usedModel ? ' · model' : '';
  return `${run.job} · ${CLOCK.format(new Date(run.startedAt))} · ${duration} · ${OUTCOMES[run.outcome]} · signals ${run.signalsIn} in, ${run.signalsOut} out${model}`;
}

function bar(run, from, span) {
  const node = el('span', `tl-bar ${run.outcome}`);
  const text = describe(run);
  node.style.left = `${((Date.parse(run.startedAt) - from) / span) * 100}%`;
  node.style.width = `max(2px, ${(run.ms / span) * 100}%)`;
  node.title = text;
  node.setAttribute('aria-label', text);
  if (run.usedModel) node.append(el('i', 'tl-model'));
  return node;
}

function row(label, content) {
  const node = el('div', 'tl-row');
  node.append(el('span', 'tl-job', label), content);
  return node;
}

function key(swatch, label) {
  const node = el('span', 'tl-key');
  node.append(swatch, document.createTextNode(label));
  return node;
}

function legend() {
  const list = el('div', 'tl-legend');
  for (const [outcome, label] of Object.entries(OUTCOMES)) list.append(key(el('i', `tl-swatch ${outcome}`), label));
  list.append(key(el('i', 'tl-model tl-model-key'), 'Used a model'));
  return list;
}

function draw(runs, note = '') {
  const children = [el('h2', '', 'Timeline')];
  if (note) children.push(el('p', 'tl-note', note));
  if (runs.length === 0) {
    children.push(el('p', 'tl-note', 'No runs yet'));
  } else {
    const starts = runs.map((r) => Date.parse(r.startedAt));
    const ends = runs.map((r, i) => starts[i] + r.ms);
    const from = Math.min(...starts);
    const span = Math.max(Math.max(...ends) - from, MIN_SPAN_MS);
    for (const job of JOBS) {
      const track = el('div', 'tl-track');
      for (const run of runs) if (run.job === job) track.append(bar(run, from, span));
      children.push(row(job, track));
    }
    children.push(row('', el('span', 'tl-ends', `${CLOCK.format(new Date(from))} → ${CLOCK.format(new Date(from + span))}`)));
  }
  children.push(legend());
  root.replaceChildren(...children);
}

let lastRuns = [];
async function refresh() {
  try {
    const response = await fetch('/api/timeline');
    if (!response.ok) throw new Error(`timeline ${response.status}`);
    const { runs } = await response.json();
    lastRuns = runs;
    draw(runs);
  } catch {
    // Keep the last good picture on screen; the next poll tries again.
    draw(lastRuns, 'Timeline unavailable, retrying');
  }
}

refresh();
setInterval(refresh, REFRESH_MS);
