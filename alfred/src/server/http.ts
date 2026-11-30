import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import type { Db } from '../core/db.ts';
import type { Bus, BusEvent } from '../core/bus.ts';
import type { Clock } from '../core/clock.ts';
import { SPEND_WINDOW_MS } from '../core/policy.ts';
import { handleSession } from './session.ts';
import { handleMandate } from './mandate.ts';
import type { Mandates } from '../agent/mandaterun.ts';
import { handleOccasion, type StartOccasionRun } from './occasion.ts';
import { z } from 'zod';
import { FRONT_PAGE_KEY, readFrontPage } from '../domain/interests.ts';
import { timelineRuns } from './timeline.ts';
import { createGuard } from './guard.ts';
import { upcoming } from './upcoming.ts';
import { goals } from './goals.ts';
import { household } from './household.ts';
import { orderUpdates } from './orders.ts';
import { weekTimeSaved } from './timesaved.ts';
import { createVoice } from './voice.ts';

const MarkBody = z.object({ key: z.string().min(1).max(400) }).strict();
const VoiceBody = z.object({ text: z.string().min(1).max(500) }).strict();

/** Starts the bounded local monitoring server. */
export async function startDashboard(o: { db: Db; bus: Bus; port: number; publicDir: string; costBudgetUsd?: number; caps?: { capPerOrder: number; capPerWeek: number }; dataDir?: string; clock?: Clock & { done?(): boolean }; checkEveryMinutes?: number; actions?: Parameters<typeof handleSession>[3]['actions']; forwardedHost?: (port: number) => string | undefined; tracesDir?: string; mandates?: Mandates; occasionRun?: StartOccasionRun }): Promise<{ port: number; close(): Promise<void> }> {
  // Pages get the guard token. `/` is the judge portal; `/classic` keeps the original page.
  const pages: Record<string, string> = { '/': 'ui/portal.html', '/classic': 'index.html', '/portal': 'ui/portal.html', '/m': 'ui/mobile.html', '/d': 'ui/desktop.html' };
  const files: Record<string, string> = { '/app.js': 'app.js', '/style.css': 'style.css', '/session.js': 'session.js', '/session.css': 'session.css', '/timeline.js': 'timeline.js', '/timeline.css': 'timeline.css' };
  /** A page, a classic asset, or a flat `public/ui/` script or stylesheet; never a path out of `public/`. */
  const fileFor = (path: string) => pages[path] ?? files[path] ?? (/^\/ui\/[a-z0-9-]+\.(js|css)$/.test(path) ? path.slice(1) : undefined);
  const guard = createGuard(o.forwardedHost);
  const timeSaved = o.tracesDir ? weekTimeSaved(o.tracesDir) : undefined;
  // One clock on the pages. Stored events and runs keep their wall-clock stamps; under a simulated
  // clock they are mapped to its time here, on the way out. Nothing is written back.
  const at = o.clock?.at?.bind(o.clock);
  const shown = (wall: string) => at ? new Date(at(Date.parse(wall))).toISOString() : wall;
  const stamp = (e: BusEvent) => ({ ...e, ts: shown(e.ts) });
  let port = o.port;
  // Voice replays the page's own taps against this server, with the page's token: same routes, same checks.
  const voice = createVoice({ bus: o.bus, call: async (method, path, body) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { origin: `http://127.0.0.1:${port}`, 'x-alfred-token': guard.token, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  } });
  const server = createServer(async (req, res) => {
    const json = (status: number, value: unknown) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(value)); };
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      // A framed page sends same-origin requests, so a hidden frame could collect real clicks.
      res.setHeader('content-security-policy', "frame-ancestors 'none'");
      res.setHeader('x-frame-options', 'DENY');
      const refused = guard.check(req, url.pathname, port);
      if (refused) { o.bus.publish('request_refused', { rule: refused.rule, method: (req.method ?? '').slice(0, 16), path: url.pathname.slice(0, 200) }); return json(refused.status, { error: refused.error }); }
      if (req.method === 'GET' && url.pathname === '/api/status') return json(200, {
        runs: o.db.listRuns(20).map((r) => ({ ...r, started_at: shown(r.started_at), ended_at: r.ended_at && shown(r.ended_at) })), killAll: o.db.getControl('kill_all') === 'on', session: o.db.latestSession() ?? null, costBudgetUsd: o.costBudgetUsd ?? null,
        // Read-only: the caps come from config, and `weekSpend` is the sum policy holds against the weekly one.
        capPerOrder: o.caps?.capPerOrder ?? null, capPerWeek: o.caps?.capPerWeek ?? null,
        weekSpend: o.db.spendSince(new Date(Date.now() - SPEND_WINDOW_MS).toISOString()), clock: { simulated: at !== undefined, now: new Date(o.clock?.now() ?? Date.now()).toISOString(), ...(o.clock?.done?.() && { done: true }) },
      });
      if (req.method === 'GET' && url.pathname === '/api/events') { const after = Number(url.searchParams.get('after') ?? 0); return json(200, o.bus.recent(300).filter((e) => (e.id ?? 0) > after).map(stamp)); }
      if (req.method === 'GET' && url.pathname === '/api/goals') return json(200, goals(o.dataDir));
      if (req.method === 'GET' && url.pathname === '/api/upcoming') return json(200, { ...upcoming(o.dataDir, o.clock?.now() ?? Date.now()), checkEveryMinutes: o.checkEveryMinutes ?? null });
      if (req.method === 'GET' && url.pathname === '/api/household') return json(200, household(o.dataDir, o.clock?.now() ?? Date.now(), o.db.getControl('fitness_days')));
      if (req.method === 'GET' && url.pathname === '/api/orders') return json(200, orderUpdates(o.db, shown));
      if (req.method === 'GET' && url.pathname === '/api/timeline') return json(200, timelineRuns(o.bus, url.searchParams.get('since'), at));
      if (req.method === 'GET' && url.pathname === '/api/stream') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
        res.write(': connected\n\n');
        const send = (event: BusEvent) => res.write(`data: ${JSON.stringify(stamp(event))}\n\n`);
        o.bus.on('event', send); const timer = setInterval(() => res.write(': heartbeat\n\n'), 15000);
        req.on('close', () => { clearInterval(timer); o.bus.off('event', send); }); return;
      }
      // Your front page is notify only: these read the cards the sync tier built, and mark one reminded or hidden.
      if (req.method === 'GET' && url.pathname === '/api/frontpage') return json(200, { cards: readFrontPage(o.db.getControl(FRONT_PAGE_KEY)).cards.filter((c) => c.status !== 'hidden' && !(c.when && Date.parse(c.when) < (o.clock?.now() ?? Date.now()))).sort((a, b) => (a.when ?? '~').localeCompare(b.when ?? '~')) });
      const mark = req.method === 'POST' ? /^\/api\/frontpage\/(remind|skip)$/.exec(url.pathname)?.[1] : undefined;
      if (mark) {
        let raw = ''; for await (const chunk of req) { raw += chunk; if (raw.length > 2048) return json(413, { error: 'body too large' }); }
        const key = MarkBody.safeParse((() => { try { return JSON.parse(raw); } catch { return undefined; } })()).data?.key;
        const state = readFrontPage(o.db.getControl(FRONT_PAGE_KEY));
        const card = state.cards.find((c) => c.key === key);
        if (!card) return json(404, { error: 'no such card' });
        card.status = mark === 'remind' ? 'reminded' : 'hidden';
        o.db.setControl(FRONT_PAGE_KEY, JSON.stringify(state)); return json(200, { ok: true, status: card.status });
      }
      if (req.method === 'POST' && url.pathname === '/api/voice') {
        if (['cross-site', 'same-site'].includes(String(req.headers['sec-fetch-site']))) return json(403, { error: 'cross-site request refused' });
        let raw = ''; for await (const chunk of req) { raw += chunk; if (raw.length > 2048) return json(413, { error: 'body too large' }); }
        const text = VoiceBody.safeParse((() => { try { return JSON.parse(raw); } catch { return undefined; } })()).data?.text;
        return text ? json(200, await voice(text)) : json(400, { error: 'say something first' });
      }
      if (req.method === 'POST' && ['/api/kill', '/api/kill/clear'].includes(url.pathname)) {
        let size = 0; for await (const chunk of req) { size += chunk.length; if (size > 65536) { json(413, { error: 'body too large' }); return; } }
        if (url.pathname === '/api/kill') { o.db.setControl('kill_all', 'on'); o.bus.publish('kill_requested', { source: 'dashboard' }); json(202, { ok: true }); }
        else { o.db.setControl('kill_all', 'off'); o.db.setControl('scheduler', 'on'); json(200, { ok: true }); } return;
      }
      const file = req.method === 'GET' ? fileFor(url.pathname) : undefined;
      if (file) {
        let content: string | Buffer;
        try { content = await readFile(`${o.publicDir}/${file}`); } catch { return json(404, { error: 'not found' }); }
        if (file.endsWith('.html')) { content = content.toString('utf8').replace('__ALFRED_TOKEN__', guard.token); res.setHeader('cache-control', 'no-store'); }
        res.writeHead(200, { 'content-type': file.endsWith('.js') ? 'text/javascript; charset=utf-8' : file.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/html; charset=utf-8' });
        res.end(content); return;
      }
      if (await handleOccasion(req, res, url, { db: o.db, start: o.occasionRun })) return;
      if (await handleSession(req, res, url, { ...o, timeSaved })) return;
      if (o.mandates && await handleMandate(req, res, url, o.mandates)) return;
      json(404, { error: 'not found' });
    } catch { if (!res.headersSent) json(500, { error: 'internal error' }); else res.end(); }
  });
  await new Promise<void>((resolve) => server.listen(o.port, '127.0.0.1', resolve));
  const address = server.address(); port = typeof address === 'object' && address ? address.port : o.port;
  return { port, close: () => new Promise<void>((resolve, reject) => { server.close((e) => e ? reject(e) : resolve()); server.closeAllConnections(); }) };
}
