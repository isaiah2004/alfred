import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { join } from 'node:path';
import { ROOT } from '../src/config.ts';
import { readTrace, verifyTrace } from '../src/core/trace.ts';
import { IDEM_KEY, liveBlurb, pathLeaks } from '../scripts/evidenceindex.ts';

const DIR = join(ROOT, 'evidence');
const traces = readdirSync(DIR, { recursive: true, withFileTypes: true })
  .filter((f) => f.isFile() && f.name.endsWith('.jsonl')).map((f) => join(f.parentPath, f.name));

test('every committed evidence trace verifies intact', () => {
  assert.ok(traces.length > 20, `only ${traces.length} traces`);
  for (const dir of ['default-week', 'recipe-week', 'kill', 'trap-pack']) assert.ok(traces.some((t) => t.includes(join(DIR, dir))), `no traces in ${dir}`);
  for (const [t, v] of traces.map((t) => [t, verifyTrace(t)] as const)) assert.ok(v.ok && !v.tornTail, `${t}: ${v.error ?? 'torn final line'}`);
});

test('every line the evidence index links to is the record its label names', () => {
  const links = [...readFileSync(join(DIR, 'README.md'), 'utf8').matchAll(/\[([\w./-]+\.jsonl):(\d+)\]\(\1#L\2\) `(\w+)`/g)];
  for (const [, file, line, label] of links) {
    const rec = readTrace(join(DIR, file!))[Number(line) - 1];
    assert.equal(rec?.seq, Number(line) - 1, `${file}#L${line}`);
    assert.ok([rec.type, rec.data.title, rec.data.status].includes(label), `${file}#L${line} is not ${label}`);
  }
  const labels = new Set(links.map((l) => l[3]));
  for (const want of ['session_ready', 'approval', 'session_submitted', 'signal_handled', 'midweek_ready', 'kill', 'delivered', 'run_end', 'injection_refused']) assert.ok(labels.has(want), `no link to ${want}`);
});

test('no committed evidence line holds a local path, a key-like string or this machine\'s home or user folder', () => {
  // The user name only as a path segment: CI's user is "runner", a word the traces use.
  const { username: user } = userInfo(), needles = [homedir(), `/${user}/`, `\\${user}\\`];
  for (const t of traces) assert.deepEqual(pathLeaks(readFileSync(t, 'utf8'), needles), [], t);
});

test('the leak scan finds drive, home and named paths and key-like strings in trace lines', () => {
  const fake = ['sk-' + 'or-v1-' + '0'.repeat(10), 'Bear' + 'er ' + 'a'.repeat(10)].map((k) => JSON.stringify({ auth: k }));
  const text = [JSON.stringify({ a: 'C:\\Users\\x' }), '{"a":"/home/x/alfred"}', '{"a":"paneer, 200 g"}', '{"who":"Someone"}', ...fake].join('\n');
  assert.deepEqual(pathLeaks(text, ['someone']), [1, 2, 4, 5, 6]);
});

test('the live week entry calls an integration live only if every source was live', () => {
  const o = { date: 'd', provider: 'p', model: 'm', costUsd: 0, modelCalls: 1, modelCallsFailed: 0, keenable: 'no recipe read', treg: 'token set; live, snapshot' };
  const text = liveBlurb(o);
  assert.match(text, /\*\*Snapshot or saved copy:\*\* Treg market check \(token set; live, snapshot\)\./);
  assert.match(text, /\*\*Not called this week:\*\* Keenable recipe read with `--live` \(no recipe read\)\./);
  assert.ok(!text.includes('Keenable read.'), 'claims a Keenable read');
  assert.match(liveBlurb({ ...o, keenable: 'keyless, keenable, 1 attempt(s)', treg: 'token set; live' }), /\*\*Live:\*\* [^*]*Keenable[^*]*Treg[^*]*\*\*Snapshot or saved copy:\*\* none\./);
});

test('committed evidence pads only 32-hex idemKeys, where secret scanners do not read them as keys', () => {
  for (const t of traces) {
    for (const [, gap, value] of readFileSync(t, 'utf8').matchAll(/"idemKey"(\s*:\s*)([^,}]*)/g)) {
      assert.ok(gap!.length > 12 && IDEM_KEY.test(value!), `${t}: an idemKey is not a padded 32-hex hash`);
    }
  }
});

test('a committed live week says what was live, the model, its calls and the total cost', () => {
  const weekTraces = traces.filter((t) => t.includes(join(DIR, 'live-week')));
  if (!weekTraces.length) return;
  const live = JSON.parse(readFileSync(join(DIR, 'live-week', 'live.json'), 'utf8'));
  assert.ok(live.provider !== 'offline', JSON.stringify(live));
  // Recounted from the committed traces: the model calls that succeeded, and every tool result's recorded cost.
  const results = weekTraces.flatMap((t) => readTrace(t)).filter((r) => r.type === 'tool_result');
  assert.equal(results.filter((r) => String(r.data.tool).startsWith('model.') && r.data.ok === true).length, live.modelCalls);
  const cost = results.reduce((n, r) => n + Number((r.data.result as { costUsd?: number } | undefined)?.costUsd ?? 0), 0);
  assert.ok(Math.abs(cost - live.costUsd) < 1e-9, `traces cost ${cost}, live.json ${live.costUsd}`);
  const readme = readFileSync(join(DIR, 'README.md'), 'utf8');
  for (const want of ['## Live week', '**Live:**', '**Snapshot or saved copy:**', '**Total cost:**', live.model]) assert.ok(readme.includes(want), want);
});
