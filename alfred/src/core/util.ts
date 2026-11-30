import { createHash, randomBytes } from 'node:crypto';
import { ToolError, type ToolErrorCode } from './errors.ts';

/** Deterministic JSON: object keys sorted recursively. Used for hashing. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortDeep(value));
}

function sortDeep(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortDeep);
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as object).sort()) {
      const val = (v as Record<string, unknown>)[k];
      if (val !== undefined) out[k] = sortDeep(val);
    }
    return out;
  }
  return v;
}

export function sha256(s: string): string {
  return createHash('sha256').update(s).digest('hex');
}

/**
 * A body parsed as JSON, read chunk by chunk and refused with `code` as soon as it passes `maxBytes`, so an
 * oversized request or reply is never buffered whole. `what` names it in the error.
 */
export async function readJson(body: AsyncIterable<Uint8Array> | null, maxBytes: number, code: ToolErrorCode, what: string): Promise<unknown> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of body ?? []) {
    size += chunk.length;
    if (size > maxBytes) throw new ToolError(code, `${what} too large`);
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new ToolError(code, `${what} is not JSON`); }
}

export function newId(prefix: string): string {
  const t = Date.now().toString(36);
  return `${prefix}_${t}${randomBytes(4).toString('hex')}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new Error('aborted'));
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(signal?.reason ?? new Error('aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Seeded PRNG (mulberry32) so chaos runs and tests are reproducible. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function inr(n: number): string {
  return '₹' + Math.round(n).toLocaleString('en-IN');
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

const PAISE = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const WHOLE = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });

/** An exact price for reason text: ₹3,000 when whole, ₹45.50 when it has paise, never rounded to the rupee. */
export function inrExact(n: number): string {
  const r = round2(n);
  return `₹${Number.isInteger(r) ? WHOLE.format(r) : PAISE.format(r)}`;
}

/** A price per unit, to the paisa: ₹7.58/pc, ₹245/kg. */
export function inrPer(n: number, unit: string): string {
  return `${inrExact(n)}/${unit}`;
}
