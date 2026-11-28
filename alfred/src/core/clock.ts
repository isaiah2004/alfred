// Time as the scheduler sees it: the real clock, or a simulated one that runs a week in seconds.
import { ToolError } from './errors.ts';
import { sleep } from './util.ts';

export interface Clock {
  /** Milliseconds since the epoch. */
  now(): number;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
  /** Only a simulated clock has it: the time it showed at a past wall-clock moment. */
  at?(wallMs: number): number;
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
