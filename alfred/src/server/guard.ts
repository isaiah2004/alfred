// Who may talk to the dashboard. It has no login, so these checks keep other web pages out.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { sha256 } from '../core/util.ts';

export interface Refusal {
  status: 403 | 421;
  rule: 'wrong_host' | 'cross_origin' | 'bad_token';
  error: string;
}

/**
 * One guard per dashboard start, each with a new token that only the served page learns.
 * `forwarded(port)` is the one extra host a codespace's private port forwarding names, if any.
 */
export function createGuard(forwarded?: (port: number) => string | undefined) {
  const token = randomBytes(32).toString('hex');
  const expected = Buffer.from(sha256(token));
  return {
    token,
    /** Why this request must be refused, or null. Anything but GET counts as a change. */
    check(req: IncomingMessage, path: string, port: number): Refusal | null {
      // A rebound DNS name reaches this socket but still sends its own name as the host.
      const { host, origin } = req.headers;
      const fwd = forwarded?.(port);
      if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}` && (fwd === undefined || host !== fwd)) {
        return { status: 421, rule: 'wrong_host', error: 'unknown host' };
      }
      if (req.method === 'GET') return null;
      const sameOrigin = origin === undefined ? req.headers['sec-fetch-site'] === 'same-origin' : origin === `http://${host}` || (fwd !== undefined && origin === `https://${fwd}`);
      if (!sameOrigin) return { status: 403, rule: 'cross_origin', error: 'cross-site request refused' };
      // Engaging the kill switch only stops things, so a page left open across a restart can still do it.
      if (req.method === 'POST' && path === '/api/kill') return null;
      if (!timingSafeEqual(Buffer.from(sha256(String(req.headers['x-alfred-token']))), expected)) {
        return { status: 403, rule: 'bad_token', error: 'this page is out of date, reload it and try again' };
      }
      return null;
    },
  };
}
