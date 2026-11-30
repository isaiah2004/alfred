// The "Your front page" routes. Notify only: they read the cards the sync tier built and mark one
// reminded or hidden. Nothing is bought or booked.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import type { Db } from '../core/db.ts';
import { readFrontPage } from '../agent/jobs/interests.ts';
import { FRONT_PAGE_KEY } from '../domain/interests.ts';

const MAX_BODY_BYTES = 2048;
const Body = z.object({ key: z.string().min(1).max(400) }).strict();

async function body(req: IncomingMessage): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) { size += chunk.length; if (size <= MAX_BODY_BYTES) chunks.push(chunk); }
  if (size > MAX_BODY_BYTES) return undefined;
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { return undefined; }
}

/** GET /api/frontpage, POST /api/frontpage/{remind,skip}; false for any other request. */
export async function handleFrontPage(req: IncomingMessage, res: ServerResponse, url: URL, db: Db): Promise<boolean> {
  const send = (status: number, value: unknown) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(value)); return true; };
  const action = req.method === 'POST' ? /^\/api\/frontpage\/(remind|skip)$/.exec(url.pathname)?.[1] : undefined;
  if (!(req.method === 'GET' && url.pathname === '/api/frontpage') && !action) return false;
  if (!action) {
    const cards = readFrontPage(db.getControl(FRONT_PAGE_KEY)).cards.filter((c) => c.status !== 'hidden');
    return send(200, { cards: cards.sort((a, b) => (a.when ?? '9').localeCompare(b.when ?? '9')) });
  }
  if (['cross-site', 'same-site'].includes(String(req.headers['sec-fetch-site']))) return send(403, { error: 'cross-site request refused' });
  const parsed = Body.safeParse(await body(req));
  if (!parsed.success) return send(400, { error: 'invalid body' });
  // Read after the last await, so the write below lands on the state as it is now.
  const state = readFrontPage(db.getControl(FRONT_PAGE_KEY));
  const card = state.cards.find((c) => c.key === parsed.data.key);
  if (!card) return send(404, { error: 'no such card' });
  card.status = action === 'remind' ? 'reminded' : 'hidden';
  db.setControl(FRONT_PAGE_KEY, JSON.stringify(state));
  return send(200, { ok: true, status: card.status });
}
