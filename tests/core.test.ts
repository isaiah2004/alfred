import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Db } from '../src/core/db.ts';
import { Bus } from '../src/core/bus.ts';
import { canonicalJson, seededRandom } from '../src/core/util.ts';

test('canonicalJson sorts keys recursively and drops undefined', () => {
  assert.equal(canonicalJson({ b: 1, a: { d: [2, { z: 1, y: 2 }], c: undefined } }), '{"a":{"d":[2,{"y":2,"z":1}]},"b":1}');
});

test('seededRandom is deterministic', () => {
  const a = seededRandom(42);
  const b = seededRandom(42);
  for (let i = 0; i < 5; i++) assert.equal(a(), b());
});

test('killed run state is sticky', () => {
  const db = new Db(':memory:');
  db.createRun({ id: 'r1', kind: 'session', trigger: 'test' });
  assert.ok(db.setRunState('r1', 'killed', 'test kill'));
  assert.equal(db.setRunState('r1', 'completed'), false);
  assert.equal(db.getRun('r1')?.state, 'killed');
});

test('bus persists and emits events', () => {
  const db = new Db(':memory:');
  const bus = new Bus(db);
  const seen: string[] = [];
  bus.on('event', (e) => seen.push(e.type));
  bus.publish('step', { n: 1 }, 'r1');
  assert.deepEqual(seen, ['step']);
  assert.equal(bus.recent(10, 'r1')[0].data.n, 1);
});
