/**
 * Milliseconds on a monotonic clock that every process on this machine shares, for ordering events
 * across processes. `Date.now()` cannot do that: on Windows it differs by several ms between them.
 */
export const monotonicMs = (): number => Number(process.hrtime.bigint()) / 1e6;
