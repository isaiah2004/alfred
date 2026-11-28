import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JOB_DEFS } from '../src/agent/registry.ts';
import { cliParams } from '../src/commands/run.ts';

test('a run from the CLI gets the same budget the scheduler gives that job', () => {
  for (const def of JOB_DEFS) assert.deepEqual(cliParams(def.name, 'T'), { now: 'T', budget: def.budget });
  assert.equal(cliParams('checkin').budget?.tokens, 4000);
  assert.equal(cliParams('nope').budget, undefined);
});
