import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { Db } from '../src/core/db.ts';
import { Bus } from '../src/core/bus.ts';
import { startDashboard } from '../src/server/http.ts';

const PUBLIC = resolve('public');

function runData(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { job: 'checkin', tier: 'agent', startedAt: '2026-11-29T03:30:00.000Z', ms: 1200, usedModel: false, outcome: 'nothing_new', signalsIn: 0, signalsOut: 0, ...over };
}

async function start(t: TestContext) {
  const db = new Db(':memory:');
  const bus = new Bus(db);
  const server = await startDashboard({ db, bus, port: 0, publicDir: PUBLIC });
  t.after(async () => { await server.close(); db.close(); });
  const base = `http://127.0.0.1:${server.port}`;
  return { bus, base };
}

test('timeline route returns only runs started since the given time', async (t) => {
  const { bus, base } = await start(t);
  bus.publish('example', { message: 'not a run' });
  bus.publish('run_finished', runData({ job: 'sync', tier: 'script', startedAt: '2026-11-29T00:00:00.000Z' }));
  bus.publish('run_finished', runData({ job: 'checkin', startedAt: '2026-11-29T05:00:00.000Z' }));
  bus.publish('run_finished', runData({ job: 'weekly', tier: 'weekly', startedAt: '2026-11-30T00:00:00.000Z' }));

  const body = await (await fetch(`${base}/api/timeline?since=${encodeURIComponent('2026-11-29T04:00:00.000Z')}`)).json() as { runs: Record<string, unknown>[] };
  assert.deepEqual(body.runs.map((r) => r.job), ['checkin', 'weekly']);
  assert.deepEqual(Object.keys(body.runs[0]).sort(), ['job', 'ms', 'outcome', 'signalsIn', 'signalsOut', 'startedAt', 'tier', 'usedModel']);

  const all = await (await fetch(`${base}/api/timeline`)).json() as { runs: unknown[] };
  assert.equal(all.runs.length, 3);
});

test('malformed run events are skipped and valid runs are kept', async (t) => {
  const { bus, base } = await start(t);
  bus.publish('run_finished', runData({ job: 'mystery' }));
  bus.publish('run_finished', runData({ outcome: 'exploded' }));
  bus.publish('run_finished', runData({ ms: -5 }));
  bus.publish('run_finished', runData({ usedModel: 'yes' }));
  bus.publish('run_finished', runData({ startedAt: 'soon' }));
  bus.publish('run_finished', runData({ signalsIn: 1.5 }));
  bus.publish('run_finished', { job: 'sync' });
  bus.publish('run_finished', runData({ job: 'pantry.tick', tier: 'script' }));

  const body = await (await fetch(`${base}/api/timeline`)).json() as { runs: { job: string }[] };
  assert.deepEqual(body.runs.map((r) => r.job), ['pantry.tick']);
});

test('timeline returns at most 500 runs, the most recent ones', async (t) => {
  const { bus, base } = await start(t);
  for (let i = 0; i < 510; i++) bus.publish('run_finished', runData({ job: 'sync', tier: 'script', ms: i, outcome: 'done' }));
  const body = await (await fetch(`${base}/api/timeline`)).json() as { runs: { ms: number }[] };
  assert.equal(body.runs.length, 500);
  assert.equal(body.runs[0].ms, 10);
  assert.equal(body.runs.at(-1)?.ms, 509);
});

test('static whitelist serves the timeline script and stylesheet', async (t) => {
  const { base } = await start(t);
  const script = await fetch(`${base}/timeline.js`);
  assert.equal(script.status, 200);
  assert.match(script.headers.get('content-type') ?? '', /^text\/javascript/);
  const style = await fetch(`${base}/timeline.css`);
  assert.equal(style.status, 200);
  assert.match(style.headers.get('content-type') ?? '', /^text\/css/);
});

test('timeline script passes a syntax check', () => {
  assert.doesNotThrow(() => execFileSync(process.execPath, ['--check', resolve(PUBLIC, 'timeline.js')], { stdio: 'pipe' }));
});
