// Sunday session routes. Thin handlers: approval and spending rules live behind SessionActions.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import type { SessionActions } from '../agent/checkout.ts';
import type { Db } from '../core/db.ts';
import { ToolError } from '../core/errors.ts';
import { Session } from '../domain/schemas.ts';
import type { TimeSaved } from '../domain/timesaved.ts';

const MAX_BODY_BYTES = 16 * 1024;
const PickBody = z.object({ decisionId: z.string().min(1), optionId: z.string().min(1) });
const ApproveBody = z.object({ comboHash: z.string() });

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function readBody<T>(req: IncomingMessage, schema: z.ZodType<T>): Promise<T> {
  const chunks: Buffer[] = [];
  let size = 0;
  // An oversized body is drained but not kept, so the client still receives the 413.
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= MAX_BODY_BYTES) chunks.push(chunk);
  }
  if (size > MAX_BODY_BYTES) throw new HttpError(413, 'body too large');
  let json: unknown;
  try {
    json = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    throw new HttpError(400, 'body is not valid JSON');
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) throw new HttpError(400, 'invalid body');
  return parsed.data;
}

/** Another site must not be able to pick or approve through the user's browser. */
async function change(req: IncomingMessage, id: string, action: string, db: Db, actions?: SessionActions): Promise<Session> {
  if (['cross-site', 'same-site'].includes(String(req.headers['sec-fetch-site']))) throw new HttpError(403, 'cross-site request refused');
  if (!actions) throw new HttpError(503, 'checkout not wired yet');
  const pick = action === 'pick' ? await readBody(req, PickBody) : undefined;
  const seen = pick ? undefined : (await readBody(req, ApproveBody)).comboHash;
  const stored = db.getSession(id);
  if (!stored) throw new HttpError(404, 'unknown session');
  const session = Session.parse(stored);
  if (pick) {
    const decision = session.decisions.find((d) => d.id === pick.decisionId);
    if (!decision?.options.some((o) => o.id === pick.optionId)) throw new HttpError(404, 'unknown decision or option');
    return actions.pick(id, pick.decisionId, pick.optionId);
  }
  // The user approves only what the page showed them.
  if (seen !== session.comboHash) throw new HttpError(409, 'the carts changed, review them and approve again');
  actions.approveAll(id);
  return actions.submit(id);
}

/** Browsers percent-encode an id in a path; one that cannot be decoded names no session. */
function decodeId(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new HttpError(404, 'unknown session');
  }
}

function failure(e: unknown): [number, string] {
  if (e instanceof HttpError) return [e.status, e.message];
  if (e instanceof ToolError && e.code !== 'INTERNAL') {
    return [e.code === 'NOT_FOUND' ? 404 : e.code === 'INVALID_ARGS' ? 400 : 409, e.message];
  }
  return [500, 'internal error'];
}

/** Handles the session routes; returns false for any other request. */
export async function handleSession(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  deps: { db: Db; actions?: SessionActions; timeSaved?: () => TimeSaved },
): Promise<boolean> {
  const latest = req.method === 'GET' && url.pathname === '/api/session';
  const route = req.method === 'POST' ? /^\/api\/session\/([^/]+)\/(pick|approve)$/.exec(url.pathname) : null;
  if (!latest && !route) return false;
  let status = 200;
  let body: unknown;
  try {
    if (route) {
      body = { session: await change(req, decodeId(route[1]!), route[2]!, deps.db, deps.actions) };
    } else {
      const stored = deps.db.latestSession();
      const week = deps.db.latestWeekSession();
      const parsed = (rows: unknown[]) => rows.flatMap((m) => Session.safeParse(m).data ?? []); // a bad row is skipped, not fatal
      body = {
        session: stored ? Session.parse(stored) : null, midweek: parsed(deps.db.pendingMidweekSessions()),
        // The redesigned pages show the Sunday session and the mid-week top-ups side by side.
        week: week ? Session.safeParse(week).data ?? null : null, recentMidweek: parsed(deps.db.recentMidweekSessions(5)),
        // Read-only: the week's steps counted from its traces, and the estimated minutes they saved.
        ...(deps.timeSaved && { timeSaved: deps.timeSaved() }),
      };
    }
  } catch (e) {
    const [code, error] = failure(e);
    status = code;
    body = { error };
  }
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
  return true;
}
