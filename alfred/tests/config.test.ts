import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apiKeyFor, detectProvider, tokenPriceOverride } from '../src/config.ts';

const VARS = ['ALFRED_PROVIDER', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY', 'OPENROUTER_API_KEY', 'ALFRED_PRICE_IN_PER_MTOK', 'ALFRED_PRICE_OUT_PER_MTOK'];

/** Runs `fn` with exactly these variables set, then restores the environment. */
function withEnv(env: Record<string, string>, fn: () => void): void {
  const saved = Object.fromEntries(VARS.map((k) => [k, process.env[k]]));
  for (const k of VARS) delete process.env[k];
  Object.assign(process.env, env);
  try { fn(); } finally {
    for (const k of VARS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
}

test('an OpenRouter key alone selects openrouter, and an explicit choice needs its key', () => {
  withEnv({ OPENROUTER_API_KEY: 'test-or' }, () => {
    assert.equal(detectProvider(), 'openrouter');
    assert.equal(apiKeyFor('openrouter'), 'test-or');
  });
  withEnv({ OPENROUTER_API_KEY: 'test-or', ANTHROPIC_API_KEY: 'test-a' }, () => assert.equal(detectProvider(), 'anthropic'));
  withEnv({ OPENROUTER_API_KEY: 'test-or', ANTHROPIC_API_KEY: 'test-a', ALFRED_PROVIDER: 'openrouter' }, () => assert.equal(detectProvider(), 'openrouter'));
  withEnv({ ALFRED_PROVIDER: 'openrouter' }, () => assert.equal(detectProvider(), 'offline'));
  withEnv({ OPENROUTER_API_KEY: 'test-or', ALFRED_PROVIDER: 'offline' }, () => assert.equal(detectProvider(), 'offline'));
});

test('a token price override needs both prices, each positive', () => {
  withEnv({}, () => assert.equal(tokenPriceOverride(), undefined));
  withEnv({ ALFRED_PRICE_IN_PER_MTOK: '0.1' }, () => assert.equal(tokenPriceOverride(), undefined));
  withEnv({ ALFRED_PRICE_IN_PER_MTOK: '0.1', ALFRED_PRICE_OUT_PER_MTOK: '-1' }, () => assert.equal(tokenPriceOverride(), undefined));
  withEnv({ ALFRED_PRICE_IN_PER_MTOK: '0.1', ALFRED_PRICE_OUT_PER_MTOK: '0.4' }, () => assert.deepEqual(tokenPriceOverride(), [0.1, 0.4]));
});
