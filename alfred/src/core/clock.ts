// Time as the scheduler sees it: the real clock, or a simulated one that runs a week in seconds.
import { z } from 'zod';
import { ToolError } from './errors.ts';
import { sleep } from './util.ts';

export interface Clock {
  /** Milliseconds since the epoch. */
  now(): number;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
  /** Only a simulated clock has it: the time it showed at a past wall-clock moment. */
  at?(wallMs: number): number;
  /** Only a simulated clock that has stopped for good at the end of its week has it. */
  done?(): boolean;
}

export const realClock: Clock = { now: () => Date.now(), sleep };

/** Starts at `startIso`; one millisecond of the `base` clock is `speed` simulated ones. */
export class SimClock implements Clock {
  private startMs: number;
  private speed: number;
  private base: Clock;
  private originMs: number;

  constructor(startIso: string, speed: number, base: Clock = realClock) {
    this.startMs = Date.parse(startIso);
    if (Number.isNaN(this.startMs) || !(speed > 0)) throw new ToolError('INVALID_ARGS', `invalid clock: start ${startIso}, speed ${speed}`);
    this.speed = speed;
    this.base = base;
    this.originMs = base.now();
  }

  now(): number {
    return this.startMs + (this.base.now() - this.originMs) * this.speed;
  }

  /** Waits `ms` of simulated time. */
  sleep(ms: number, signal?: AbortSignal): Promise<void> {
    return this.base.sleep(ms / this.speed, signal);
  }
}

/** The control key under which the process that owns the week's clock publishes it, for the others. */
export const CLOCK_MARK = 'clock_mark';
/** The latest time a JS Date can hold, in ms since the epoch. */
const MAX_TIME_MS = 8.64e15;
/** The fastest a mark may say its clock runs, in simulated ms per real ms: far past any demo pace. */
const MAX_RATE = 1e9;
const TimeMs = z.number().min(0).max(MAX_TIME_MS);
/** Where the owner's clock stood at one wall-clock moment, and how fast it was running then. Out of range is no mark. */
export const ClockMark = z.object({ simMs: TimeMs, wallMs: TimeMs, rate: z.number().min(0).max(MAX_RATE) });
export type ClockMark = z.infer<typeof ClockMark>;
/** A mark is extrapolated this far at most: past it the owner has stalled, so its clock holds. */
const MARK_REACH_MS = 1000;
/** A follower's sleep re-reads the marks at least this often, so a held clock holds the sleeper too. */
const NAP_MS = 1000;
/** A mark older than this is from an owner that is gone, so it is no mark: real time. The owner publishes every 250 ms. */
const MARK_STALE_MS = 2000;

/** The mark to publish for `clock` now. The rate is measured since `prev`, so a held clock publishes 0. */
export function nextMark(clock: Clock, prev?: ClockMark): ClockMark {
  const simMs = clock.now();
  const wallMs = Date.now();
  const rate = !prev ? 1 : wallMs > prev.wallMs ? Math.max(0, (simMs - prev.simMs) / (wallMs - prev.wallMs)) : prev.rate;
  return { simMs, wallMs, rate };
}

/**
 * The owner's clock, followed in another process from the raw marks `read` returns. Without a
 * readable, fresh mark it is the real clock: a process with no owner publishing runs in real time.
 */
export function followClock(read: () => string | undefined): Clock {
  const mark = (): ClockMark | undefined => {
    const raw = read();
    if (raw === undefined) return undefined;
    let m: ClockMark | undefined;
    try { m = ClockMark.safeParse(JSON.parse(raw)).data; } catch { return undefined; /* unreadable: real time */ }
    return m && Math.abs(Date.now() - m.wallMs) <= MARK_STALE_MS ? m : undefined;
  };
  const at = (m: ClockMark | undefined) => (m ? Math.max(0, Math.min(m.simMs + Math.min(Date.now() - m.wallMs, MARK_REACH_MS) * m.rate, MAX_TIME_MS)) : Date.now());
  return {
    now: () => at(mark()),
    async sleep(ms, signal) {
      const until = at(mark()) + ms;
      for (let m = mark(); at(m) < until; m = mark()) await sleep(Math.min((until - at(m)) / Math.max(m?.rate ?? 1, 1), NAP_MS), signal);
    },
  };
}
