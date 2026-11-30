// The dashboard API for the redesigned pages. Relative URLs only, so the pages work on any host.
const TOKEN = document.querySelector('meta[name="alfred-token"]')?.content ?? '';

async function getJson(path) {
  const res = await fetch(path, { cache: 'no-store' });
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return res.json();
}

/** POSTs a change. Resolves to { ok, status, body }; the body's `error` is safe to show as text. */
async function post(path, body) {
  const res = await fetch(path, { method: 'POST', headers: { 'x-alfred-token': TOKEN, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  let json = {};
  try { json = await res.json(); } catch { /* an empty body is fine */ }
  return { ok: res.ok, status: res.status, body: json };
}

export const api = {
  /** { runs, killAll, session } : runs carry state, kind, cost_usd and timestamps. */
  status: () => getJson('/api/status'),
  /** { week, recentMidweek, midweek, session } : `week` is the Sunday session, never a mid-week top-up. */
  sessions: () => getJson('/api/session'),
  /** Recent bus events, oldest first. */
  events: (after = 0) => getJson(`/api/events?after=${after}`),
  /** Runs with their steps, for the job timeline. */
  timeline: (since) => getJson(`/api/timeline${since ? `?since=${encodeURIComponent(since)}` : ''}`),
  /** { events, wishlist } : trips, guests and occasions in the next 30 days, and the wishlist targets. */
  upcoming: () => getJson('/api/upcoming'),
  /** { diet } : the diet goals Alfred plans around, or null. */
  goals: () => getJson('/api/goals'),
  /** { pantry, fitness, workouts } : what is at home and when it runs out, the synced training days and races ahead. */
  household: () => getJson('/api/household'),
  pick: (sessionId, decisionId, optionId) => post(`/api/session/${encodeURIComponent(sessionId)}/pick`, { decisionId, optionId }),
  approve: (sessionId, comboHash) => post(`/api/session/${encodeURIComponent(sessionId)}/approve`, { comboHash }),
  /** { mandate, active } : the newest mandate (or null) with its budget used and left. */
  mandate: () => getJson('/api/mandate'),
  signMandate: () => post('/api/mandate/sign'),
  revokeMandate: () => post('/api/mandate/revoke'),
  kill: () => post('/api/kill'),
  resume: () => post('/api/kill/clear'),
};

/** Calls `onEvent` for each live bus event; reconnects on its own. Returns a stop function. */
export function live(onEvent) {
  const source = new EventSource('/api/stream');
  source.onmessage = (e) => { try { onEvent(JSON.parse(e.data)); } catch { /* a malformed event is skipped */ } };
  return () => source.close();
}

/**
 * Builds an element. String children become text nodes, so untrusted store text never becomes markup.
 * Props are for trusted constants only (className, type, onclick): never innerHTML, nor an href built from data.
 */
export function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}
