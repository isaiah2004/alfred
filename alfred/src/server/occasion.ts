// The occasion nudge routes. Thin: the `occasion` job notices, plans and stages; these only read its state and start it.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import type { Db } from '../core/db.ts';
import { OCCASION_KEY, OccasionState, nudgeText } from '../domain/occasion.ts';
import { Session } from '../domain/schemas.ts';

const MAX_BODY_BYTES = 4096;
const ChooseBody = z.object({ plan: z.number().int().min(0).max(2) }).strict();
export type StartOccasionRun = (params: { mode: 'plan' | 'cart'; plan?: number }) => Promise<unknown>;

/** The occasion; a cart that can no longer go through (failed, or its store cart changed) goes back to the plans, to choose again. */
function read(db: Db) {
  let s; try { s = OccasionState.parse(JSON.parse(db.getControl(OCCASION_KEY) ?? 'null')); } catch { return undefined; }
  const cart = s.status === 'cart_ready' && s.sessionId ? Session.safeParse(db.getSession(s.sessionId)).data : undefined;
  // Never once any store took an order: choosing again would be a second purchase.
  const stuck = cart && !cart.results.some((r) => r.status === 'submitted') && (cart.status === 'failed' || cart.results.some((r) => r.status === 'failed' || r.status === 'needs_reapproval'));
  // The dead cart leaves the pending top-ups, so it isn't shown as a mid-week top-up waiting for you.
  if (stuck) { db.saveSession({ ...cart, status: 'expired' }); db.setControl(OCCASION_KEY, JSON.stringify(s = { ...s, status: 'planned' })); }
  return s;
}

async function body(req: IncomingMessage): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) { size += chunk.length; if (size <= MAX_BODY_BYTES) chunks.push(chunk); }
  if (size > MAX_BODY_BYTES) return undefined;
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { return undefined; }
}

/** GET /api/occasion, POST /api/occasion/{plan,dismiss,choose}; false for any other request. */
export async function handleOccasion(req: IncomingMessage, res: ServerResponse, url: URL, o: { db: Db; start?: StartOccasionRun }): Promise<boolean> {
  const send = (status: number, value: unknown) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(value)); return true; };
  const action = req.method === 'POST' ? /^\/api\/occasion\/(plan|dismiss|choose)$/.exec(url.pathname)?.[1] : undefined;
  if (!(req.method === 'GET' && url.pathname === '/api/occasion') && !action) return false;
  if (!action) {
    const s = read(o.db);
    // What the occasion cart actually ordered, store by store, so the card can say so instead of "waiting for your approval".
    const cart = s?.status === 'cart_ready' && s.sessionId ? Session.safeParse(o.db.getSession(s.sessionId)).data : undefined;
    const ordered = (cart?.results ?? []).filter((r) => r.status === 'submitted').map((r) => ({ storeId: r.storeId, total: cart!.carts.find((c) => c.storeId === r.storeId)?.total ?? 0 }));
    const missed = ordered.length ? cart!.results.filter((r) => r.status === 'failed').map((r) => r.storeId) : [];
    return send(200, { occasion: s && s.status !== 'dismissed' ? { ...s, nudge: nudgeText(s), ...(ordered.length && { ordered, missed }) } : null });
  }
  if (['cross-site', 'same-site'].includes(String(req.headers['sec-fetch-site']))) return send(403, { error: 'cross-site request refused' });
  const parsed = action === 'choose' ? ChooseBody.safeParse(await body(req)) : undefined;
  if (parsed && !parsed.success) return send(400, { error: 'invalid body' });
  // Read after the last await, so the status checked is the one set below in the same tick: two clicks start one run.
  const s = read(o.db);
  if (!s) return send(404, { error: 'no occasion is coming up' });
  // One paid plan per nudge; dismiss always works, so a run that died mid-step never leaves the card stuck.
  const allowed = action === 'choose' ? s.status === 'planned' && parsed!.data!.plan < (s.plans?.length ?? 0) : action === 'plan' ? s.status === 'noticed' : s.status !== 'dismissed';
  if (!allowed) return send(409, { error: `the occasion is ${s.status}` });
  if (action === 'dismiss') { o.db.setControl(OCCASION_KEY, JSON.stringify({ ...s, status: 'dismissed' })); return send(200, { ok: true }); }
  if (!o.start) return send(503, { error: 'planning is not wired yet' });
  o.db.setControl(OCCASION_KEY, JSON.stringify({ ...s, status: action === 'plan' ? 'planning' : 'chosen' }));
  try {
    await o.start(action === 'plan' ? { mode: 'plan' } : { mode: 'cart', plan: parsed!.data!.plan });
  } catch {
    o.db.setControl(OCCASION_KEY, JSON.stringify(s));
    return send(409, { error: 'Alfred is switched off, so nothing can start' });
  }
  return send(202, { ok: true });
}
