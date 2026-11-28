import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import type { Db } from '../core/db.ts';
import type { Bus } from '../core/bus.ts';
import { handleSession } from './session.ts';
import { timelineRuns } from './timeline.ts';
import { createGuard } from './guard.ts';

/** Starts the bounded local monitoring server. */
export async function startDashboard(o: { db: Db; bus: Bus; port: number; publicDir: string; actions?: Parameters<typeof handleSession>[3]['actions'] }): Promise<{ port: number; close(): Promise<void> }> {
  const files: Record<string, string> = { '/': 'index.html', '/app.js': 'app.js', '/style.css': 'style.css', '/session.js': 'session.js', '/session.css': 'session.css', '/timeline.js': 'timeline.js', '/timeline.css': 'timeline.css' };
  const guard = createGuard();
  let port = o.port;
  const server = createServer(async (req, res) => {
    const json = (status: number, value: unknown) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(value)); };
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      // A framed page sends same-origin requests, so a hidden frame could collect real clicks.
      res.setHeader('content-security-policy', "frame-ancestors 'none'");
      res.setHeader('x-frame-options', 'DENY');
      const refused = guard.check(req, url.pathname, port);
      if (refused) { o.bus.publish('request_refused', { rule: refused.rule, method: (req.method ?? '').slice(0, 16), path: url.pathname.slice(0, 200) }); return json(refused.status, { error: refused.error }); }
      if (req.method === 'GET' && url.pathname === '/api/status') return json(200, { runs: o.db.listRuns(20), killAll: o.db.getControl('kill_all') === 'on', session: o.db.latestSession() ?? null });
      if (req.method === 'GET' && url.pathname === '/api/events') { const after = Number(url.searchParams.get('after') ?? 0); return json(200, o.bus.recent(300).filter((e) => (e.id ?? 0) > after)); }
      if (req.method === 'GET' && url.pathname === '/api/timeline') return json(200, timelineRuns(o.bus, url.searchParams.get('since')));
      if (req.method === 'GET' && url.pathname === '/api/stream') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
        res.write(': connected\n\n');
        const send = (event: unknown) => res.write(`data: ${JSON.stringify(event)}\n\n`);
        o.bus.on('event', send); const timer = setInterval(() => res.write(': heartbeat\n\n'), 15000);
        req.on('close', () => { clearInterval(timer); o.bus.off('event', send); }); return;
      }
      if (req.method === 'POST' && ['/api/kill', '/api/kill/clear'].includes(url.pathname)) {
        let size = 0; for await (const chunk of req) { size += chunk.length; if (size > 65536) { json(413, { error: 'body too large' }); return; } }
        if (url.pathname === '/api/kill') { o.db.setControl('kill_all', 'on'); o.bus.publish('kill_requested', { source: 'dashboard' }); json(202, { ok: true }); }
        else { o.db.setControl('kill_all', 'off'); o.db.setControl('scheduler', 'on'); json(200, { ok: true }); } return;
      }
      if (req.method === 'GET' && files[url.pathname]) { let content: string | Buffer = await readFile(`${o.publicDir}/${files[url.pathname]}`); if (url.pathname === '/') { content = content.toString('utf8').replace('__ALFRED_TOKEN__', guard.token); res.setHeader('cache-control', 'no-store'); } res.writeHead(200, { 'content-type': url.pathname.endsWith('.js') ? 'text/javascript; charset=utf-8' : url.pathname.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/html; charset=utf-8' }); res.end(content); return; }
      if (await handleSession(req, res, url, o)) return;
      json(404, { error: 'not found' });
    } catch { if (!res.headersSent) json(500, { error: 'internal error' }); else res.end(); }
  });
  await new Promise<void>((resolve) => server.listen(o.port, '127.0.0.1', resolve));
  const address = server.address(); port = typeof address === 'object' && address ? address.port : o.port;
  return { port, close: () => new Promise<void>((resolve, reject) => { server.close((e) => e ? reject(e) : resolve()); server.closeAllConnections(); }) };
}
