import { z } from 'zod';
import { TOOL_ERROR_CODES } from '../core/errors.ts';
import { withTimeout } from '../core/reliability.ts';
import { NeedSource } from '../domain/schemas.ts';
import { Capability, StoreConfig } from '../domain/stores.ts';

export const RecoveryView = z.object({
  capability: Capability,
  storeId: StoreConfig.shape.id,
  errorCode: z.enum(TOOL_ERROR_CODES),
  attempt: z.number().int().nonnegative(),
  needSource: NeedSource,
  perishable: z.boolean(),
  alternatives: z.number().int().nonnegative(),
  priceDeltaPct: z.number().optional(),
  budgetLeft: z.number().nonnegative(),
}).strict();
export type RecoveryView = z.infer<typeof RecoveryView>;

export const RecoveryAction = z.enum(['retry', 'substitute', 'skip_item', 'ask_user', 'stop_run']);
export type RecoveryAction = z.infer<typeof RecoveryAction>;

/** Deterministic recovery never bypasses a policy, token, abort or cap stop. */
export function offlineRecover(input: RecoveryView): { action: RecoveryAction; rule: string; reason: string } {
  const v = RecoveryView.parse(input);
  if (['POLICY_DENIED', 'ABORTED', 'TOKEN_INVALID', 'CAP_EXCEEDED'].includes(v.errorCode)) {
    return { action: 'stop_run', rule: 'safety_stop', reason: 'A safety boundary stopped the run.' };
  }
  if (v.errorCode === 'OUT_OF_STOCK') {
    return v.alternatives > 0
      ? { action: 'substitute', rule: 'stock_substitute', reason: 'Another candidate is available.' }
      : { action: 'skip_item', rule: 'stock_skip', reason: 'No other candidate is available.' };
  }
  if (v.errorCode === 'PRICE_CHANGED') {
    return v.priceDeltaPct !== undefined && v.priceDeltaPct <= 10
      ? { action: 'substitute', rule: 'price_within_limit', reason: 'The price increase is at most ten percent.' }
      : { action: 'ask_user', rule: 'price_approval', reason: 'The price increase needs user approval.' };
  }
  if (['TIMEOUT', 'UNAVAILABLE', 'CIRCUIT_OPEN'].includes(v.errorCode)) {
    if (v.attempt < 2) return { action: 'retry', rule: 'transient_retry', reason: 'Retry allowance remains.' };
    if (!v.perishable) return { action: 'skip_item', rule: 'transient_skip', reason: 'A non-perishable can wait.' };
    if (v.needSource === 'diet') {
      return { action: 'ask_user', rule: 'diet_approval', reason: 'A perishable diet need requires a choice.' };
    }
  }
  return { action: 'ask_user', rule: 'unhandled_failure', reason: 'No automatic recovery rule applies.' };
}

/** Validates both boundaries and confines model choices below deterministic safety stops. */
export function makeRecover(deps: {
  generate?: (view: RecoveryView) => Promise<{ action: unknown; costUsd: number }>;
  costLeft: () => number;
}): (view: RecoveryView) => Promise<{
  action: RecoveryAction; rule: string; reason: string; by: 'model' | 'offline';
}> {
  return async input => {
    const view = RecoveryView.parse(input);
    const offline = offlineRecover(view);
    if (offline.action === 'stop_run') {
      return { ...offline, rule: 'model_cannot_escalate', by: 'offline' };
    }
    // Approvals the rules require (price rise, perishable diet need) are never skipped by the model.
    if (offline.rule === 'price_approval' || offline.rule === 'diet_approval') {
      return { ...offline, by: 'offline' };
    }
    const generate = deps.generate;
    if (!generate) return { ...offline, by: 'offline' };
    const fallback = { ...offline, rule: 'model_fallback', by: 'offline' as const };
    try {
      const budget = deps.costLeft();
      if (!(budget > 0)) return fallback;
      const result = await withTimeout(5000, undefined, () => generate(view));
      const action = RecoveryAction.safeParse(result.action);
      if (!action.success || action.data === 'stop_run' || !Number.isFinite(result.costUsd)
        || result.costUsd < 0 || result.costUsd > budget || !(deps.costLeft() > 0)) return fallback;
      return { action: action.data, rule: 'model_recovery', reason: 'The model selected a validated recovery action.', by: 'model' };
    } catch {
      // Provider failures cannot prevent deterministic recovery.
      return fallback;
    }
  };
}
