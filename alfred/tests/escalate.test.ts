import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Bus } from '../src/core/bus.ts';
import { Db } from '../src/core/db.ts';
import { escalateUrgent } from '../src/proc/escalate.ts';

const AT = '2026-11-30T00:00:00.000Z';

function setup(t: { after(fn: () => void): void }) {
  const db = new Db(':memory:');
  const bus = new Bus(db);
  const asked: string[] = [];
  const escalator = escalateUrgent({ bus, db, requestCheckin: async (reason) => { asked.push(reason); } });
  t.after(() => { escalator.stop(); db.close(); });
  const signal = (key: string, urgent: boolean, at = AT) =>
    db.addSignal({ id: `sig_${key}`, at, kind: 'deal_hit', source: 'deals.watch', key, data: {}, urgent });
  const finished = (tier: string, signalsOut: number) => bus.publish('run_finished', { job: 'sync', tier, signalsOut });
  return { db, asked, escalator, signal, finished };
}

test('a script run that wrote an urgent signal asks for one check-in', async (t) => {
  const { asked, escalator, signal, finished } = setup(t);
  signal('deal_hit:D2015', true);
  finished('script', 1);
  assert.equal(escalator.pending, 1);
  await Promise.resolve();
  assert.deepEqual(asked, ['1 urgent signal(s): deal_hit']);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(escalator.pending, 0);
});

test('a signal that is not urgent, or a run that wrote nothing, asks for nothing', (t) => {
  const { asked, signal, finished } = setup(t);
  signal('deal_hit:D2001', false);
  finished('script', 1);
  signal('deal_hit:D2015', true);
  finished('script', 0);
  finished('agent', 1);
  assert.deepEqual(asked, []);
});

test('an urgent signal from before the last escalation does not ask again', (t) => {
  const { db, asked, signal, finished } = setup(t);
  signal('deal_hit:D2015', true, AT);
  db.setControl('last_escalation', '2026-11-30T00:30:00.000Z');
  finished('script', 1);
  assert.deepEqual(asked, []);
  signal('runs_out_before_sunday:curd', true, '2026-11-30T06:00:00.000Z');
  finished('script', 1);
  assert.equal(asked.length, 1);
});

test('a failed request is published as a scheduler error, never thrown', async (t) => {
  const db = new Db(':memory:');
  const bus = new Bus(db);
  const escalator = escalateUrgent({ bus, db, requestCheckin: () => Promise.reject(new Error('busy database')) });
  t.after(() => { escalator.stop(); db.close(); });
  db.addSignal({ id: 'sig_1', at: AT, kind: 'deal_hit', source: 'deals.watch', key: 'k', data: {}, urgent: true });
  bus.publish('run_finished', { job: 'sync', tier: 'script', signalsOut: 1 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(bus.recent(5).at(-1)?.type, 'scheduler_error');
  assert.equal(escalator.pending, 0);
});
