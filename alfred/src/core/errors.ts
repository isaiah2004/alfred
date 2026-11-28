export const TOOL_ERROR_CODES = [
  'TIMEOUT',
  'UNAVAILABLE',
  'CIRCUIT_OPEN',
  'OUT_OF_STOCK',
  'PRICE_CHANGED',
  'NOT_FOUND',
  'INVALID_ARGS',
  'POLICY_DENIED',
  'NEEDS_APPROVAL',
  'NO_LEASE',
  'ABORTED',
  'TOKEN_INVALID',
  'CAP_EXCEEDED',
  'INTERNAL',
  'BUDGET_DEADLINE',
  'BUDGET_TOKENS',
] as const;

export type ToolErrorCode = (typeof TOOL_ERROR_CODES)[number];

const RETRYABLE: ToolErrorCode[] = ['TIMEOUT', 'UNAVAILABLE'];

export class ToolError extends Error {
  readonly code: ToolErrorCode;
  readonly retryable: boolean;
  readonly details: Record<string, unknown>;
  constructor(code: ToolErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'ToolError';
    this.code = code;
    this.retryable = RETRYABLE.includes(code);
    this.details = details;
  }
  toJSON() {
    return { code: this.code, message: this.message, retryable: this.retryable, details: this.details };
  }
}

export function asToolError(e: unknown): ToolError {
  if (e instanceof ToolError) return e;
  if (e && typeof e === 'object' && 'code' in e && typeof (e as { code: unknown }).code === 'string') {
    const code = (e as { code: string }).code as ToolErrorCode;
    const msg = (e as { message?: string }).message ?? code;
    const details = ((e as { details?: Record<string, unknown> }).details) ?? {};
    if ((TOOL_ERROR_CODES as readonly string[]).includes(code)) {
      return new ToolError(code, msg, details);
    }
  }
  if (e instanceof Error && (e.name === 'AbortError' || /aborted/i.test(e.message))) return new ToolError('ABORTED', e.message);
  return new ToolError('INTERNAL', e instanceof Error ? e.message : String(e));
}
