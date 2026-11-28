import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PriceBook, storeTools } from '../src/agent/storetools.ts';
import { replay } from '../src/commands/replay.ts';
import { loadConfig } from '../src/config.ts';
import { Bus } from '../src/core/bus.ts';
import { Db } from '../src/core/db.ts';
import { IntentJournal } from '../src/core/journal.ts';
import { PolicyEngine } from '../src/core/policy.ts';
import { ToolRunner } from '../src/core/runner.ts';
import { ToolRegistry } from '../src/core/tools.ts';
import { TraceWriter } from '../src/core/trace.ts';
import { parseStores } from '../src/domain/stores.ts';

function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'alfred-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cfg = loadConfig({ varDir: dir, tracesDir: dir, dbPath: join(dir, 'alfred.db') });
  const trace = new TraceWriter(dir, 'run_a');
  const run = async (...args: string[]) => {
    const lines: string[] = [];
    const code = await replay(args, cfg, (text) => lines.push(text));
    return { code, text: lines.join('\n') };
  };
  /** One call and its recorded decision, in the shape the runner writes. */
  const decided = (tool: string, args: unknown, verdict: string, rule: string) => {
    trace.write('tool_call', { tool, args });
    trace.write('policy', { tool, verdict, rule, reason: 'recorded' });
  };
  return { cfg, trace, run, decided };
}

test('a trace from the real runner replays clean and an edited line fails it', async (t) => {
  const { cfg, trace, run } = setup(t);
  const db = new Db(':memory:');
  t.after(() => db.close());
  db.createRun({ id: 'run_a', kind: 'weekly', trigger: 'test' });
  const stores = parseStores(JSON.parse(readFileSync(join(cfg.dataDir, 'stores.json'), 'utf8')));
  const registry = new ToolRegistry();
  for (const tool of storeTools({ call: async () => ({ products: [] }) }, stores, new PriceBook())) registry.register(tool);
  const runner = new ToolRunner({
    registry, trace, bus: new Bus(db), journal: new IntentJournal(db), policy: new PolicyEngine(),
    policyCtx: {
      runId: 'run_a', runState: () => 'running', killAll: () => false, leaseValid: () => true, costUsd: () => 0, costBudgetUsd: 1,
      capPerOrder: 4000, capPerWeek: 9000, weekSpend: () => 0, quarantined: () => false, verifyApproval: () => ({ ok: false, reason: 'no' }), live: false,
    },
  });
  const signal = AbortSignal.timeout(5000);
  await runner.call('instamart.search', { query: 'oats\u001b[2J' }, { signal, why: 'x'.repeat(500) });
  await runner.call('instamart.update_cart', { items: 'none' }, { signal });
  trace.write('run_end', { state: 'completed', reason: 'done' });

  const clean = await run('run_a');
  assert.equal(clean.code, 0);
  assert.match(clean.text, /^chain: INTACT \(7 records\)/);
  assert.match(clean.text, /rule=read_ok .*\[not re-checkable\]/);
  assert.match(clean.text, /rule=schema .*\[re-checked: same\]/);
  assert.match(clean.text, /state=completed reason=done/);
  assert.ok(!clean.text.includes('\u001b') && !clean.text.includes('x'.repeat(100)));

  writeFileSync(trace.path, readFileSync(trace.path, 'utf8').replace('"rule":"read_ok"', '"rule":"write_ok"'));
  const edited = await run('run_a');
  assert.equal(edited.code, 1);
  assert.match(edited.text, /^chain: BROKEN: content hash mismatch/);
});

test('decisions that today\'s rules would change are flagged and fail the replay', async (t) => {
  const { trace, run, decided } = setup(t);
  decided('ghost.search', {}, 'allow', 'read_ok');
  decided('instamart.search', {}, 'allow', 'write_ok');
  decided('instamart.update_cart', { items: [] }, 'deny', 'schema');
  const { code, text } = await run('run_a', '--json');
  const report = JSON.parse(text);
  assert.equal(code, 1);
  assert.equal(report.chain.ok, true);
  assert.deepEqual(report.policy, { same: 0, differs: 3, notRechecked: 0 });
  assert.equal(report.records[1].recheck.today, 'deny (registered_tools_only)');
});

test('loop and budget limits are re-counted from the recorded calls', async (t) => {
  const { trace, run, decided } = setup(t);
  const write = (rule: string) => decided('instamart.update_cart', { items: [] }, rule === 'write_ok' ? 'allow' : 'deny', rule);
  // A kill switch denial is decided before the engine counts the call, so it must not count here.
  write('kill_switch');
  for (let i = 0; i < 3; i++) write('write_ok');
  write('tool_loop');
  trace.write('step', { title: 'budget', toolCalls: 4 });
  decided('instamart.search', {}, 'deny', 'tool_budget');
  const first = await run('run_a');
  assert.equal(first.code, 0);
  assert.match(first.text, /policy: 2 re-checked the same, 0 differ, 4 not re-checkable/);
  write('write_ok');
  const second = await run('run_a');
  assert.equal(second.code, 1);
  assert.match(second.text, /DIFFERS TODAY: deny \(tool_loop\)/);
});

test('calls that cannot be paired with their decision are not re-checked', async (t) => {
  const { trace, run } = setup(t);
  trace.write('tool_call', { tool: 'instamart.search', args: { query: 'a' } });
  trace.write('tool_call', { tool: 'instamart.search', args: { query: 'b' } });
  for (let i = 0; i < 2; i++) trace.write('policy', { tool: 'instamart.search', verdict: 'deny', rule: 'schema' });
  const { code, text } = await run('run_a');
  assert.equal(code, 0);
  assert.match(text, /0 differ, 2 not re-checkable/);
});

test('a malformed trace line, a missing run and a bad flag exit non-zero', async (t) => {
  const { trace, run } = setup(t);
  trace.write('run_start', { job: 'weekly' });
  trace.write('policy', { tool: { toString: 1 }, rule: { toString: 1 } });
  assert.equal((await run('run_a')).code, 0);
  appendFileSync(trace.path, 'null\n');
  const broken = await run('run_a');
  assert.equal(broken.code, 1);
  assert.match(broken.text, /^chain: BROKEN/);
  assert.equal((await run('run_missing')).code, 1);
  assert.equal((await run('--nope')).code, 2);
});

test('without a run id the ten most recent runs are listed', async (t) => {
  const { cfg, run } = setup(t);
  assert.deepEqual(await run(), { code: 0, text: 'no runs yet' });
  const db = new Db(cfg.dbPath);
  for (let i = 0; i < 12; i++) db.createRun({ id: `run_${i}`, kind: 'sync', trigger: 'test' });
  db.close();
  const listed = await run();
  assert.equal(listed.code, 0);
  assert.equal(listed.text.split('\n').length, 10);
});
