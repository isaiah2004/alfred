// Mandate routes: read the mandate card, sign the default terms, revoke. Thin: the rules live in agent/mandaterun.ts.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Mandates } from '../agent/mandaterun.ts';
import { ToolError } from '../core/errors.ts';

const MAX_BODY_BYTES = 4096;

/** Handles /api/mandate routes; returns false for any other request. */
export async function handleMandate(req: IncomingMessage, res: ServerResponse, url: URL, mandates: Mandates): Promise<boolean> {
  const read = req.method === 'GET' && url.pathname === '/api/mandate';
  const action = req.method === 'POST' ? /^\/api\/mandate\/(sign|revoke)$/.exec(url.pathname)?.[1] : undefined;
  if (!read && !action) return false;
  const reply = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
  if (action) {
    let size = 0;
    for await (const chunk of req) size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) return reply(413, { error: 'body too large' }), true;
    // Another site must not be able to sign or revoke through the user's browser.
    if (['cross-site', 'same-site'].includes(String(req.headers['sec-fetch-site']))) return reply(403, { error: 'cross-site request refused' }), true;
    try {
      if (action === 'sign') mandates.sign('user');
      else mandates.revoke('user');
    } catch (e) {
      return reply(e instanceof ToolError ? 409 : 500, { error: e instanceof ToolError ? e.message : 'internal error' }), true;
    }
  }
  reply(200, mandates.view());
  return true;
}
