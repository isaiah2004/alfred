import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.ts';
import { Db } from '../src/core/db.ts';
import { Supervisor } from '../src/proc/supervisor.ts';

test('a run executed in this process writes under its lease until release or a kill', { timeout: 30_000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'alfred-test-'));
  const sup = new Supervisor(loadConfig({ varDir: dir, tracesDir: dir, dbPath: join(dir, 'alfred.db'), live: false }));
  t.after(async () => {
    await sup.stop();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  await sup.start();
  const open = async (id: string) => {
    sup.db.createRun({ id, kind: 'checkout', trigger: 'test' });
    const lease = await sup.lease(id);
    return { lease, write: () => lease.client.call('dealsmart.clear_cart', {}, AbortSignal.timeout(5000)) };
  };
  const released = await open('run_released');
  assert.equal(released.lease.valid(), true);
  await released.write();
  await released.lease.release();
  await assert.rejects(released.write(), { code: 'NO_LEASE' });
  const killed = await open('run_killed');
  await sup.kill('run_killed', 'test');
  await assert.rejects(killed.write(), { code: 'NO_LEASE' });
  assert.equal(sup.db.getRun('run_killed')?.state, 'killed');
});

test('spend is summed from the given moment and an empty ledger is zero', () => {
  const db = new Db(':memory:');
  assert.equal(db.spendSince('2000-01-01T00:00:00.000Z'), 0);
  db.addSpend('run_1', 'order_1', 100.5);
  db.addSpend('run_1', 'order_2', 200);
  assert.equal(db.spendSince('2000-01-01T00:00:00.000Z'), 300.5);
  assert.equal(db.spendSince('2999-01-01T00:00:00.000Z'), 0);
  db.close();
});
