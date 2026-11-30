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
/** Treg (partner data tools) spend ceilings in USD, per run and per week. */
export const HARD_CAP_TREG_RUN_USD = 0.05;
export const HARD_CAP_TREG_WEEK_USD = 0.5;
/** Supervisor write lease. The gateway refuses writes once it lapses. */
export const LEASE_MS = 5000;
/** Cooperative stop deadline before the hard process-tree kill. */
export const COOPERATIVE_STOP_MS = 2000;

export type Provider = 'offline' | 'anthropic' | 'openai' | 'google' | 'openrouter' | 'replay';
export type KeyedProvider = Exclude<Provider, 'offline' | 'replay'>;
const KEY_VARS: Record<KeyedProvider, string> = {
  anthropic: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY', google: 'GOOGLE_GENERATIVE_AI_API_KEY', openrouter: 'OPENROUTER_API_KEY',
};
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
  tregCapRunUsd: number;
  tregCapWeekUsd: number;
}

const DEFAULT_MODELS: Record<string, string> = {
  anthropic: 'claude-haiku-5-5',
  openai: 'gpt-5-mini',
  google: 'gemini-2.5-flash',
  openrouter: 'google/gemini-2.5-flash-lite',
};

let envLoaded = false;
export function loadEnv(): void {
  if (envLoaded) return;
  envLoaded = true;
  // Under `node --test` a developer's .env (and its live model key) is never read: tests stay offline.
  if (process.env.NODE_TEST_CONTEXT) return;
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
  if (explicit === 'offline') return 'offline';
  if (Object.hasOwn(KEY_VARS, explicit)) return process.env[KEY_VARS[explicit as KeyedProvider]] ? explicit as KeyedProvider : 'offline';
  // No explicit choice: the first provider with a key, in this order.
  return (Object.keys(KEY_VARS) as KeyedProvider[]).find((p) => process.env[KEY_VARS[p]]) ?? 'offline';
}

/** A model provider's API key. Read here so that only config.ts touches the environment for it. */
export function apiKeyFor(provider: KeyedProvider): string | undefined {
  return process.env[KEY_VARS[provider]];
}

/** The Treg token. Read here so only config.ts touches the environment for it; only the gateway asks. */
export const tregToken = (): string | undefined => process.env.TREG_TOKEN?.trim() || undefined;

/** The Keenable key for recipe pages, if set. Gateway only; without it pages are fetched keyless. */
export function keenableKey(): string | undefined {
  return process.env.KEENABLE_API_KEY?.trim() || undefined;
}

/**
 * USD per million input and output tokens from `ALFRED_PRICE_IN_PER_MTOK` / `ALFRED_PRICE_OUT_PER_MTOK`,
 * when both are set. The per-run cost budget is only as good as this price.
 */
export function tokenPriceOverride(): [number, number] | undefined {
  const inPrice = num('ALFRED_PRICE_IN_PER_MTOK', 0), outPrice = num('ALFRED_PRICE_OUT_PER_MTOK', 0);
  return inPrice > 0 && outPrice > 0 ? [inPrice, outPrice] : undefined;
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
    tregCapRunUsd: Math.min(HARD_CAP_TREG_RUN_USD, num('ALFRED_TREG_CAP_RUN_USD', 0.02)),
    tregCapWeekUsd: Math.min(HARD_CAP_TREG_WEEK_USD, num('ALFRED_TREG_CAP_WEEK_USD', 0.2)),
    ...overrides,
  };
  if (cfg.port === 5000) cfg.port = 4317; // macOS AirPlay owns 5000
  mkdirSync(cfg.tracesDir, { recursive: true });
  return cfg;
}

/** Optional partner keys. None is needed for the demo; each enables one live integration. */
const OPTIONAL_KEYS = [
  { name: 'KEENABLE_API_KEY', enables: 'Keenable: keyed reads of recipe pages linked from the calendar (keyless reads work without it), and with --live the front page web search' },
  { name: 'TREG_TOKEN', enables: 'Treg: live market prices for mid-week deals (sample prices without it)' },
];

/** Whether each optional key is set. Only a boolean leaves here, so no value can reach a log. */
export function optionalKeys(): Array<{ name: string; enables: string; set: boolean }> {
  return OPTIONAL_KEYS.map((k) => ({ ...k, set: (process.env[k.name] ?? '').trim() !== '' }));
}

/**
 * The host a GitHub Codespaces browser tab names for a forwarded port, or undefined outside a codespace.
 * The dashboard guard accepts exactly this name besides the loopback ones.
 */
export function forwardedHost(port: number): string | undefined {
  const name = process.env.CODESPACE_NAME?.trim().toLowerCase(), domain = process.env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN?.trim().toLowerCase();
  return name && domain ? `${name}-${port}.${domain}` : undefined;
}
