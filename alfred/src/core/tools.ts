import type { z } from 'zod';

/** How dangerous a tool is. Policy treats each kind differently. */
export type ToolKind = 'read' | 'write' | 'irreversible';

export interface ToolCtx {
  runId: string;
  signal: AbortSignal;
  idemKey?: string;
  approvalToken?: string;
}

/** What a tool call means for policy, computed from its arguments by code (never by the model). */
export interface PolicyHints {
  productIds?: string[];
  /** Cart total the store would hold after this call, if it changes the cart. */
  projectedCartTotal?: number;
  /** Money this call would spend right now (irreversible tools). */
  spendAmount?: number;
  /** Cart hash the call acts on (irreversible tools). */
  cartHash?: string;
  /** True if something in the cart has no price read from the store. */
  unpriced?: boolean;
  /** Why no price could be read, when a store read failed. */
  unpricedReason?: string;
  /** True if the call would reach a real (non-mock) system. */
  live?: boolean;
}

export interface ToolSpec<A = any, R = any> {
  name: string;
  kind: ToolKind;
  description: string;
  args: z.ZodType<A>;
  /** Default 8s. */
  timeoutMs?: number;
  /** Retries for retryable errors. Writes retry only when idempotent. */
  retries?: number;
  idempotent?: boolean;
  /** Dependency name for the circuit breaker (e.g. "instamart"). */
  dependency?: string;
  /** For a read meant to be polled: identical calls one run may make before `tool_loop` trips. */
  maxRepeats?: number;
  /** `signal` is the run's: a read behind a hint must stop when the run does. */
  hints?: (args: A, signal?: AbortSignal) => PolicyHints | Promise<PolicyHints>;
  execute: (args: A, ctx: ToolCtx) => Promise<R>;
  /**
   * For writes: read the real state back and confirm the effect landed.
   * The intent journal commits only after this returns true.
   */
  readBack?: (args: A, result: R, ctx: ToolCtx) => Promise<boolean>;
}

export class ToolRegistry {
  private tools = new Map<string, ToolSpec>();
  register(t: ToolSpec): this {
    if (/(^|_)(shell|exec|eval|spawn|bash|cmd)($|_)/i.test(t.name)) throw new Error(`refusing to register shell-like tool ${t.name}`);
    if (this.tools.has(t.name)) throw new Error(`tool ${t.name} is already registered`);
    this.tools.set(t.name, t);
    return this;
  }
  get(name: string): ToolSpec | undefined {
    return this.tools.get(name);
  }
  list(): ToolSpec[] {
    return [...this.tools.values()];
  }
}
