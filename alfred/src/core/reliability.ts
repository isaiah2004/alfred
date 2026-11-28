import { ToolError, asToolError } from './errors.ts';
import { sleep } from './util.ts';

/** Run `fn` with a deadline. The inner signal aborts on timeout or when the parent aborts. */
export async function withTimeout<T>(ms: number, parent: AbortSignal | undefined, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ctl = new AbortController();
  const onParent = () => ctl.abort(parent?.reason ?? new ToolError('ABORTED', 'aborted'));
  if (parent?.aborted) throw new ToolError('ABORTED', 'aborted before start', { sent: false });
  parent?.addEventListener('abort', onParent, { once: true });
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const err = new ToolError('TIMEOUT', `timed out after ${ms}ms`);
      ctl.abort(err);
      reject(err);
    }, ms);
  });
  const aborted = new Promise<never>((_, reject) => {
    ctl.signal.addEventListener('abort', () => reject(asToolError(ctl.signal.reason ?? new ToolError('ABORTED', 'aborted'))), { once: true });
  });
  try {
    return await Promise.race([fn(ctl.signal), timeout, aborted]);
  } finally {
    clearTimeout(timer);
    parent?.removeEventListener('abort', onParent);
  }
}

export interface RetryOptions {
  retries: number;
  baseMs: number;
  maxMs: number;
  signal?: AbortSignal;
  onRetry?: (attempt: number, err: ToolError, delayMs: number) => void;
  random?: () => number;
}

/** Exponential backoff with full jitter. Retries only errors marked retryable. */
export async function retry<T>(fn: (attempt: number) => Promise<T>, o: RetryOptions): Promise<T> {
  let attempt = 0;
  const rnd = o.random ?? Math.random;
  for (;;) {
    try {
      return await fn(attempt);
    } catch (e) {
      const err = asToolError(e);
      if (!err.retryable || attempt >= o.retries || o.signal?.aborted) throw err;
      const delay = Math.min(o.maxMs, o.baseMs * 2 ** attempt) * (0.5 + rnd() / 2);
      o.onRetry?.(attempt + 1, err, Math.round(delay));
      await sleep(delay, o.signal);
      attempt++;
    }
  }
}

export type BreakerState = 'closed' | 'open' | 'half_open';

/**
 * Circuit breaker per dependency. Opens after `threshold` consecutive
 * failures, rejects calls while open, lets one probe through after `coolMs`.
 */
export class CircuitBreaker {
  readonly name: string;
  private failures = 0;
  private openedAt = 0;
  state: BreakerState = 'closed';
  private threshold: number;
  private coolMs: number;
  private now: () => number;
  constructor(name: string, threshold = 4, coolMs = 3000, now: () => number = Date.now) {
    this.name = name;
    this.threshold = threshold;
    this.coolMs = coolMs;
    this.now = now;
  }
  async exec<T>(fn: () => Promise<T>): Promise<T> {
    if (this.state === 'open') {
      if (this.now() - this.openedAt < this.coolMs) throw new ToolError('CIRCUIT_OPEN', `circuit ${this.name} is open`);
      this.state = 'half_open';
    }
    try {
      const r = await fn();
      this.failures = 0;
      this.state = 'closed';
      return r;
    } catch (e) {
      const err = asToolError(e);
      // Only infrastructure failures count against the breaker; business errors do not.
      if (['TIMEOUT', 'UNAVAILABLE'].includes(err.code)) {
        this.failures++;
        if (this.state === 'half_open' || this.failures >= this.threshold) {
          this.state = 'open';
          this.openedAt = this.now();
        }
      }
      throw err;
    }
  }
}
