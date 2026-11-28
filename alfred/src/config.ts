import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Hard spending ceilings, enforced in code. Environment variables can lower
 * them but never raise them.
 */
export const HARD_CAP_PER_ORDER_INR = 5000;
export const HARD_CAP_PER_WEEK_INR = 12000;
/** Supervisor write lease. The gateway refuses writes once it lapses. */
export const LEASE_MS = 5000;
/** Cooperative stop deadline before the hard process-tree kill. */
export const COOPERATIVE_STOP_MS = 2000;

export type Provider = 'offline' | 'anthropic' | 'openai' | 'google' | 'replay';
export type ApprovalMode = 'token' | 'handoff';

export interface Config {
  root: string;
  dataDir: string;
  varDir: string;
  tracesDir: string;
  dbPath: string;
  sentinelPath: string;
  provider: Provider;
  model: string;
  approvalMode: ApprovalMode;
  live: boolean;
  capPerOrder: number;
  capPerWeek: number;
  port: number;
  costBudgetUsd: number;
}

const DEFAULT_MODELS: Record<string, string> = {
  anthropic: 'claude-haiku-5-5',
  openai: 'gpt-5-mini',
  google: 'gemini-2.5-flash',
};

let envLoaded = false;
export function loadEnv(): void {
  if (envLoaded) return;
  envLoaded = true;
  const p = join(ROOT, '.env');
  if (existsSync(p)) {
    try { process.loadEnvFile(p); } catch { /* malformed .env is reported by doctor */ }
  }
}

function num(name: string, fallback: number): number {
  const v = process.env[name];
  if (v === undefined || v.trim() === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function detectProvider(): Provider {
  const explicit = (process.env.ALFRED_PROVIDER ?? '').trim().toLowerCase();
  if (['offline', 'anthropic', 'openai', 'google'].includes(explicit)) {
    const p = explicit as Provider;
    if (p === 'offline') return p;
    const key = { anthropic: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY', google: 'GOOGLE_GENERATIVE_AI_API_KEY' }[p as 'anthropic'];
    return process.env[key] ? p : 'offline';
  }
  if (process.env.ANTHROPIC_API_KEY) return 'anthropic';
  if (process.env.OPENAI_API_KEY) return 'openai';
  if (process.env.GOOGLE_GENERATIVE_AI_API_KEY) return 'google';
  return 'offline';
}

/** A model provider's API key. Read here so that only config.ts touches the environment for it. */
export function apiKeyFor(provider: 'anthropic' | 'openai' | 'google'): string | undefined {
  return process.env[{ anthropic: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY', google: 'GOOGLE_GENERATIVE_AI_API_KEY' }[provider]];
}

export function loadConfig(overrides: Partial<Config> = {}): Config {
  loadEnv();
  const varDir = process.env.ALFRED_VAR_DIR ? resolve(process.env.ALFRED_VAR_DIR) : join(ROOT, 'var');
  mkdirSync(varDir, { recursive: true });
  const provider = detectProvider();
  const cfg: Config = {
    root: ROOT,
    dataDir: join(ROOT, 'data'),
    varDir,
    tracesDir: process.env.ALFRED_TRACES_DIR ? resolve(process.env.ALFRED_TRACES_DIR) : join(ROOT, 'traces'),
    dbPath: join(varDir, 'alfred.db'),
    sentinelPath: join(varDir, 'KILL'),
    provider,
    model: (process.env.ALFRED_MODEL ?? '').trim() || DEFAULT_MODELS[provider] || 'offline-planner',
    approvalMode: process.env.ALFRED_APPROVAL_MODE === 'handoff' ? 'handoff' : 'token',
    live: process.argv.includes('--live'),
    capPerOrder: Math.min(HARD_CAP_PER_ORDER_INR, num('ALFRED_CAP_PER_ORDER', HARD_CAP_PER_ORDER_INR)),
    capPerWeek: Math.min(HARD_CAP_PER_WEEK_INR, num('ALFRED_CAP_PER_WEEK', HARD_CAP_PER_WEEK_INR)),
    port: num('ALFRED_PORT', 4317),
    costBudgetUsd: num('ALFRED_COST_BUDGET_USD', 0.5),
    ...overrides,
  };
  if (cfg.port === 5000) cfg.port = 4317; // macOS AirPlay owns 5000
  mkdirSync(cfg.tracesDir, { recursive: true });
  return cfg;
}
