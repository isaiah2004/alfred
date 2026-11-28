import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { ROOT } from '../src/config.ts';

const ENV_READERS = ['src/config.ts', 'src/proc/gateway.ts', 'src/proc/supervisor.ts', 'src/stores/dealsmart/server.ts', 'src/stores/instamart/server.ts'];

test('only config, the gateway, the supervisor and the store entrypoints read the environment', () => {
  const files = readdirSync(join(ROOT, 'src'), { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'));
  const readers = files.map((f) => relative(ROOT, join(ROOT, 'src', f)).split(sep).join('/'))
    .filter((f) => readFileSync(join(ROOT, f), 'utf8').includes('process.env'));
  assert.deepEqual(readers.sort(), [...ENV_READERS].sort());
});
