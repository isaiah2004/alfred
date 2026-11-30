import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { ROOT } from '../src/config.ts';
import { readTrace, verifyTrace } from '../src/core/trace.ts';
import { dealBlurb, IDEM_KEY, liveBlurb, notLiveDeal, pathLeaks, TREG_TOOL, type LiveSummary } from '../scripts/evidenceindex.ts';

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

test('a committed live deal names the Treg tool, its calls, their cost and the deal_vs_market outcome; none means no entry', () => {
  const readme = readFileSync(join(DIR, 'README.md'), 'utf8');
  if (!existsSync(join(DIR, 'live-deal'))) return assert.ok(!readme.includes('## Live deal'));
  const { deal } = JSON.parse(readFileSync(join(DIR, 'live-deal', 'live.json'), 'utf8')) as LiveSummary;
  assert.ok(deal && deal.tool === TREG_TOOL && deal.calls >= 1 && deal.costUsd >= 0 && deal.outcome && deal.reason, JSON.stringify(deal));
  for (const want of ['## Live deal', TREG_TOOL, 'X-Treg-Cost-Micro', `$${deal.costUsd.toFixed(6)}`, deal.outcome, '**Total cost:**']) assert.ok(readme.includes(want), want);
});

test('the live deal entry is built from the summary and links the Treg call and the market check', () => {
  const rec = (seq: number, type: string, data: Record<string, unknown>) => ({ seq, ts: '', runId: 'r', type, data, prev: '', hash: '' });
  const traces = [{ file: 'live-deal/002-checkin.jsonl', records: [rec(0, 'run_start', {}), rec(1, 'tool_result', { tool: 'treg.shopping' }), rec(2, 'step', { title: 'deal_vs_market' })] }];
  const o: LiveSummary = { date: '2026-11-30', provider: 'openrouter', model: 'm', costUsd: 0.0021, modelCalls: 3, modelCallsFailed: 0, keenable: 'no recipe read', treg: 'token set; live',
    deal: { tool: TREG_TOOL, calls: 1, costUsd: 0.002, costClamped: false, outcome: 'buy now (signal handled: midweek, rule wait_loses_value)', reason: 'Checked 12 shops online: 8% under the usual price' } };
  const text = dealBlurb(o, traces);
  for (const want of [TREG_TOOL, '1 call,', '$0.002000', 'X-Treg-Cost-Micro', o.deal!.outcome, o.deal!.reason, '3 model calls', '$0.002100',
    '[live-deal/002-checkin.jsonl:2](live-deal/002-checkin.jsonl#L2) `tool_result`', '[live-deal/002-checkin.jsonl:3](live-deal/002-checkin.jsonl#L3) `deal_vs_market`']) assert.ok(text.includes(want), want);
  assert.throws(() => dealBlurb({ ...o, deal: { ...o.deal!, calls: 0 } }, traces), /no Treg call/);
});

test('a live deal is kept only if every Treg call went live and the market check was recorded', () => {
  const live = { ok: true, source: 'live' };
  assert.equal(notLiveDeal([live, live], true), undefined);
  assert.equal(notLiveDeal([], true), 'no Treg call');
  assert.equal(notLiveDeal([live, { ok: true, source: 'snapshot' }], true), 'Treg source snapshot');
  assert.equal(notLiveDeal([{ ok: false }], true), 'Treg source error');
  assert.equal(notLiveDeal([live], false), 'no deal_vs_market step');
});

test('without TREG_TOKEN the live deal is skipped before anything runs', () => {
  const varDir = mkdtempSync(join(tmpdir(), 'alfred-livedeal-'));
  try {
    const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'scripts', 'evidencelive.ts'), varDir, 'deal', '--live'],
      { cwd: ROOT, encoding: 'utf8', env: { ...process.env, TREG_TOKEN: '', ALFRED_PROVIDER: 'offline' } });
    assert.equal(r.status, 3, r.stderr);
    assert.equal(r.stdout.trim(), 'live-deal: skipped, TREG_TOKEN not set');
    assert.deepEqual(readdirSync(varDir), []);
  } finally { rmSync(varDir, { recursive: true, force: true }); }
});
