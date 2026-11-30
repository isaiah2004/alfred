import { generateText, Output } from 'ai';
import { createAnthropic } from '@ai-sdk/anthropic';
import { createOpenAI } from '@ai-sdk/openai';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { z } from 'zod';
import { apiKeyFor, tokenPriceOverride, type Config } from '../config.ts';

// Approximate USD per million input/output tokens; arbitrary model overrides may differ.
// OpenRouter serves many models, so its default for an unlisted one is deliberately high: the cost budget trips early, never late.
// Set ALFRED_PRICE_IN_PER_MTOK and ALFRED_PRICE_OUT_PER_MTOK to the chosen model's real price.
const TOKEN_PRICES = { anthropic: [1, 5], openai: [0.25, 2], google: [0.3, 2.5], openrouter: [3, 15] } as const;
// Known OpenRouter models, from its /api/v1/models pricing, checked 2026-11-28.
const OPENROUTER_PRICES: Record<string, readonly [number, number]> = {
  'google/gemini-2.5-flash-lite': [0.1, 0.4],
  'particle-ai/particle-1:free': [0, 0],
};

/** USD per million input/output tokens: the env override, then a known model, then the provider default. */
export function tokenPrices(provider: keyof typeof TOKEN_PRICES, model: string): readonly [number, number] {
  const known = provider === 'openrouter' && Object.hasOwn(OPENROUTER_PRICES, model) ? OPENROUTER_PRICES[model] : undefined;
  return tokenPriceOverride() ?? known ?? TOKEN_PRICES[provider];
}
const OPENROUTER_URL = 'https://openrouter.ai/api/v1';

/** The configured model, or undefined offline. `fetch` lets a caller cap redirects and reply size. */
export function languageModel(cfg: Pick<Config, 'provider' | 'model'>, fetch?: typeof globalThis.fetch) {
  const provider = cfg.provider;
  if (provider === 'offline' || provider === 'replay') return undefined;
  const apiKey = apiKeyFor(provider);
  const model = provider === 'anthropic'
    ? createAnthropic({ apiKey, fetch })(cfg.model)
    : provider === 'openai'
      ? createOpenAI({ apiKey, fetch })(cfg.model)
      : provider === 'openrouter'
        // OpenRouter speaks the OpenAI chat-completions API.
        ? createOpenAI({ baseURL: OPENROUTER_URL, apiKey, fetch }).chat(cfg.model)
        : createGoogleGenerativeAI({ apiKey, fetch })(cfg.model);
  return { model, provider };
}

export interface ModelRequest { system: string; prompt: string; choices: [string, ...string[]]; maxOutputTokens: number }
export interface ModelReply { choice: unknown; inputTokens: number; outputTokens: number; costUsd: number }
/** What the gateway calls. Tests inject a fake, so they never reach a provider. */
export type ModelProvider = (req: ModelRequest, signal: AbortSignal) => Promise<ModelReply>;

/** Gateway-only: the provider key is read here, through config.ts, and never leaves this process. */
export function createProvider(cfg: Pick<Config, 'provider' | 'model'>): ModelProvider | undefined {
  const built = languageModel(cfg);
  if (!built) return undefined;
  const { model, provider } = built;
  const [inputPrice, outputPrice] = tokenPrices(provider, cfg.model);
  return async ({ system, prompt, choices, maxOutputTokens }, signal) => {
    const result = await generateText({
      model, system, prompt, maxOutputTokens, maxRetries: 0, abortSignal: signal,
      output: Output.object({ schema: z.object({ choice: z.enum(choices) }).strict() }),
    });
    const inputTokens = result.totalUsage.inputTokens ?? 0;
    const outputTokens = result.totalUsage.outputTokens ?? 0;
    return { choice: result.output.choice, inputTokens, outputTokens, costUsd: (inputTokens * inputPrice + outputTokens * outputPrice) / 1_000_000 };
  };
}
