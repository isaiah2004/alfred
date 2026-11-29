import { test } from 'node:test';
import assert from 'node:assert/strict';

const posts: string[] = [];
const asked: string[] = [];
let answer = false;
let killed = false;
const replies: Record<string, unknown> = { '/api/session': { week: null, midweek: [], recentMidweek: [] }, '/api/events?after=0': [], '/api/upcoming': { events: [], wishlist: [] } };
Object.assign(globalThis, {
  document: { querySelector: () => null, activeElement: null },
  confirm: (text: string) => { asked.push(text); return answer; },
  fetch: async (path: string, init?: { method?: string }) => {
    if (init?.method !== 'POST') return Response.json(path === '/api/status' ? { runs: [], killAll: killed, clock: null, capPerWeek: null, weekSpend: 0 } : replies[path]);
    posts.push(path);
    killed = path === '/api/kill';
    return Response.json({});
  },
});
// @ts-expect-error: a browser module without types; it runs here on the stubs above.
const app = await import('../public/ui/app-state.js');

test('turning Alfred off asks first, and a cancelled confirm sends nothing', async () => {
  await app.toggle();
  assert.deepEqual(posts, []);
  assert.deepEqual(asked, ['Turn Alfred off? He’ll stop right away and won’t order anything until you turn him back on.']);
  assert.equal(app.state.killed, false);
});

test('a double tap on the switch asks once and sends one request, and turning him on asks nothing', async () => {
  answer = true;
  asked.length = 0;
  await Promise.all([app.toggle(), app.toggle()]);
  assert.deepEqual([posts, asked.length, app.state.killed], [['/api/kill'], 1, true]);
  await Promise.all([app.toggle(), app.toggle()]);
  assert.deepEqual([posts, asked.length, app.state.killed], [['/api/kill', '/api/kill/clear'], 1, false]);
});
