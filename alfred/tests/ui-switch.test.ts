import { test } from 'node:test';
import assert from 'node:assert/strict';

const posts: string[] = [];
const asked: string[] = [];
let answer = false;
let killed = false;
const replies: Record<string, unknown> = { '/api/session': { week: null, midweek: [], recentMidweek: [] }, '/api/events?after=0': [], '/api/upcoming': { events: [], wishlist: [] } };
Object.assign(globalThis, {
  document: { querySelector: () => null, activeElement: null },
  fetch: async (path: string, init?: { method?: string }) => {
    if (init?.method !== 'POST') return Response.json(path === '/api/status' ? { runs: [], killAll: killed, clock: null, capPerWeek: null, weekSpend: 0 } : replies[path]);
    posts.push(path);
    killed = path === '/api/kill';
    return Response.json({});
  },
});
// @ts-expect-error: a browser module without types; it runs here on the stubs above.
const app = await import('../public/ui/app-state.js');
// @ts-expect-error: a browser module without types; rulePick is pure.
const { rulePick } = await import('../public/ui/mobile-kit.js');
// The sheet itself needs a browser; here it answers like the customer would, after a moment.
app.ask.off = async () => { asked.push(app.OFF_SHEET.title); await new Promise((r) => setTimeout(r, 5)); return answer; };

test('turning Alfred off asks first in a sheet, and cancelling it sends nothing', async () => {
  await app.toggle();
  assert.deepEqual(posts, []);
  assert.deepEqual(asked, ['Turn Alfred off?']);
  assert.deepEqual(app.OFF_SHEET, { title: 'Turn Alfred off?', body: 'He’ll stop right away and won’t order anything until you turn him back on.', yes: 'Turn off', no: 'Keep him on' });
  assert.equal(app.state.killed, false);
});

test('a double tap on the switch asks once and sends one request, and turning him on asks nothing', async () => {
  answer = true;
  asked.length = 0;
  await Promise.all([app.toggle(), app.toggle()]);
  assert.deepEqual([posts, asked.length, app.state.killed], [['/api/kill'], 1, true]);
  // A tap landing right after the sheet closes is the one that confirmed: it must not turn him back on.
  await app.toggle();
  assert.deepEqual(posts, ['/api/kill']);
  await new Promise((r) => setTimeout(r, 650));
  await Promise.all([app.toggle(), app.toggle()]);
  assert.deepEqual([posts, asked.length, app.state.killed], [['/api/kill', '/api/kill/clear'], 1, false]);
});

test('a rule pick in What I did says what was bought, or why not in plain words, and never just skipped', () => {
  const d = (chosenId: string | undefined, reason: string) => ({ topic: 'foam_roller', reason, chosenId, options: [{ id: 'D1', label: 'Grid foam roller' }] });
  assert.deepEqual([
    rulePick(d('D1', 'meets your target')),
    rulePick(d(undefined, 'above your target ₹1,399 (now ₹1,499)')),
    rulePick(d(undefined, 'not available at any store this week')),
    rulePick(d(undefined, '')),
    rulePick(d(undefined, 'above your target unset (now ₹1,499)')),
  ], [
    'Foam roller: Grid foam roller',
    'Foam roller: not bought, waiting for the price to drop to ₹1,399.',
    'Foam roller: not bought, not available at any store this week.',
    'Foam roller: not bought this week',
    'Foam roller: not bought, no target price is set for it.',
  ]);
});
