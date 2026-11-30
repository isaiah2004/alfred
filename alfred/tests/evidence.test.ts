import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../src/config.ts';
import { readTrace, verifyTrace } from '../src/core/trace.ts';
import { pathLeaks } from '../scripts/evidenceindex.ts';

const DIR = join(ROOT, 'evidence');
const traces = readdirSync(DIR, { recursive: true, withFileTypes: true })
  .filter((f) => f.isFile() && f.name.endsWith('.jsonl')).map((f) => join(f.parentPath, f.name));

test('every committed evidence trace verifies intact', () => {
  assert.ok(traces.length > 20, `only ${traces.length} traces`);
  for (const dir of ['default-week', 'recipe-week', 'kill', 'trap-pack']) assert.ok(traces.some((t) => t.includes(join(DIR, dir))), `no traces in ${dir}`);
  for (const t of traces) {
    const v = verifyTrace(t);
    assert.ok(v.ok && !v.tornTail, `${t}: ${v.error ?? 'torn final line'}`);
  }
});

test('every line the evidence index links to is a record of that trace', () => {
  const links = [...readFileSync(join(DIR, 'README.md'), 'utf8').matchAll(/\]\(([\w./-]+\.jsonl)#L(\d+)\)/g)];
  assert.ok(links.length >= 9, `only ${links.length} line links`);
  for (const [, file, line] of links) {
    const rec = readTrace(join(DIR, file!))[Number(line) - 1];
    assert.equal(rec?.seq, Number(line) - 1, `${file}#L${line}`);
  }
});

test('no committed evidence line holds a local path', () => {
  for (const t of traces) assert.deepEqual(pathLeaks(readFileSync(t, 'utf8')), [], t);
});

test('the leak scan finds drive, home and named paths in trace lines', () => {
  const text = [JSON.stringify({ a: 'C:\\Users\\x' }), '{"a":"/home/x/alfred"}', '{"a":"paneer, 200 g"}', '{"who":"Someone"}'].join('\n');
  assert.deepEqual(pathLeaks(text, ['someone']), [1, 2, 4]);
});

test('committed evidence never writes idemKey where secret scanners read it as a key', () => {
  for (const t of traces) assert.ok(!/"idemKey"\s{0,5}:/.test(readFileSync(t, 'utf8')), t);
});
