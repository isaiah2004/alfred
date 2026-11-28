import { generateText, Output } from 'ai';
import { createAnthropic } from '@ai-sdk/anthropic';
import { createOpenAI } from '@ai-sdk/openai';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { z } from 'zod';
import type { Config } from '../config.ts';
import { ToolError } from '../core/errors.ts';
import { withTimeout } from '../core/reliability.ts';
import { RecoveryAction, RecoveryView } from '../agent/planner.ts';

// Approximate USD per million input/output tokens; arbitrary model overrides may differ.
const TOKEN_PRICES = { anthropic: [1, 5], openai: [0.25, 2], google: [0.3, 2.5] } as const;

/** Gateway-only port: credentials stay here and only validated recovery data enters prompts. */
export function createGenerate(cfg: Pick<Config, 'provider' | 'model'>):
  ((view: RecoveryView) => Promise<{ action: RecoveryAction; costUsd: number }>) | undefined {
  if (cfg.provider === 'offline') return undefined;
  const provider = cfg.provider;
  if (provider === 'replay') {
    return async () => { throw new ToolError('INVALID_ARGS', 'Replay has no live model port'); };
  }
  const model = provider === 'anthropic'
    ? createAnthropic({ apiKey: process.env.ANTHROPIC_API_KEY })(cfg.model)
    : provider === 'openai'
      ? createOpenAI({ apiKey: process.env.OPENAI_API_KEY })(cfg.model)
      : createGoogleGenerativeAI({ apiKey: process.env.GOOGLE_GENERATIVE_AI_API_KEY })(cfg.model);
  return async view => {
    const prompt = JSON.stringify(RecoveryView.parse(view));
    const result = await withTimeout(5000, undefined, signal => generateText({
      model,
      system: 'Choose one recovery action from the schema using only the supplied recovery facts.',
      prompt,
      output: Output.object({ schema: z.object({ action: RecoveryAction }).strict() }),
      maxRetries: 0,
      abortSignal: signal,
    }));
    const [inputPrice, outputPrice] = TOKEN_PRICES[provider];
    const usage = result.totalUsage;
    const costUsd = ((usage.inputTokens ?? 0) * inputPrice + (usage.outputTokens ?? 0) * outputPrice) / 1_000_000;
    return { action: result.output.action, costUsd };
  };
}
