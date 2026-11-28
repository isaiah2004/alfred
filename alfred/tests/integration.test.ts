import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startAlfred } from '../src/commands/start.ts';
import { loadConfig, ROOT } from '../src/config.ts';
import type { Clock } from '../src/core/clock.ts';
import { sleep } from '../src/core/util.ts';
import { timelineRuns } from '../src/server/timeline.ts';
import { pageHeaders } from './helpers/dashboard.ts';

/** Monday 30 November 2026, 07:59 IST. */
const START = '2026-11-30T02:29:00.000Z';
const MINUTE = 60_000;

/** Time moves only when the test sets it; the scheduler's own loop waits until it is stopped. */
function frozenClock(t: number): Clock & { t: number } {
  return {
    t,
    now() { return this.t; },
    sleep: (_ms, signal) => new Promise((_, reject) => signal?.addEventListener('abort', () => reject(signal.reason), { once: true })),
  };
}

async function until(what: string, ok: () => boolean, timeoutMs = 20_000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(50);
  }
}

/** A data folder with no fitness feed and no wishlist, so the scripts find nothing to signal. */
function quietData(dir: string): string {
  const data = join(dir, 'data');
  mkdirSync(join(data, 'week'), { recursive: true });
  mkdirSync(join(data, 'feed'));
  copyFileSync(join(ROOT, 'data', 'stores.json'), join(data, 'stores.json'));
  copyFileSync(join(ROOT, 'data', 'week', 'calendar.ics'), join(data, 'week', 'calendar.ics'));
  writeFileSync(join(data, 'feed', 'fitness.json'), '[]');
  return data;
}

test('scheduled jobs run through the real supervisor, and a kill pauses the scheduler until it is cleared', { timeout: 90_000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'alfred-test-'));
  const cfg = loadConfig({ varDir: dir, tracesDir: dir, dbPath: join(dir, 'alfred.db'), dataDir: quietData(dir), port: 0, live: false });
  const clock = frozenClock(Date.parse(START));
  const alfred = await startAlfred(cfg, { clock });
  t.after(async () => {
    await alfred.stop();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const { supervisor, scheduler } = alfred;
  const runs = () => timelineRuns(supervisor.bus, null).runs;
  const events = () => supervisor.bus.recent(1000).map((e) => e.type);
  const count = (type: string) => events().filter((e) => e === type).length;
  const at = async (minutes: number) => { clock.t = Date.parse(START) + minutes * MINUTE; await scheduler.tick(); };
  const base = `http://127.0.0.1:${alfred.port}`;
  const headers = await pageHeaders(base);
  const post = (path: string) => fetch(`${base}${path}`, { method: 'POST', headers });

  // 07:59: starting the scheduler runs its first tick, and only sync is due.
  await until('the first sync', () => runs().length === 1);
  assert.deepEqual(runs()[0], { job: 'sync', tier: 'script', startedAt: START, ms: runs()[0].ms, usedModel: false, outcome: 'done', signalsIn: 0, signalsOut: 0 });

  // 08:00: the half-hourly sync and the morning check-in, which finds nothing and calls no model.
  await at(1);
  await until('the 08:00 runs', () => runs().length === 3);
  const checkin = runs().find((r) => r.job === 'checkin');
  assert.deepEqual({ ...checkin, ms: 0 }, { job: 'checkin', tier: 'agent', startedAt: '2026-11-30T02:30:00.000Z', ms: 0, usedModel: false, outcome: 'nothing_new', signalsIn: 0, signalsOut: 0 });
  assert.equal(count('run_finished'), 3);

  // The dashboard's kill button pauses the scheduler: the 08:30 sync does not start.
  assert.equal((await post('/api/kill')).status, 202);
  await until('the kill to pause the scheduler', () => supervisor.db.getControl('scheduler') === 'paused');
  const started = count('run_started');
  await at(31);
  assert.equal(count('scheduler_paused'), 1);
  assert.equal(count('run_started'), started);

  // Clearing it resumes the scheduler, and the sync that was held back runs at the next minute.
  assert.equal((await post('/api/kill/clear')).status, 200);
  assert.equal(supervisor.db.getControl('scheduler'), 'on');
  await at(32);
  assert.equal(count('scheduler_resumed'), 1);
  await until('the sync after the clear', () => runs().length === 4);
  assert.equal(runs()[3].startedAt, '2026-11-30T03:01:00.000Z');
});
