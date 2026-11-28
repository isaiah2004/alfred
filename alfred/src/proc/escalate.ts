// An urgent signal cannot wait for the next check-in slot: once a script run writes one, ask the
// scheduler for an extra check-in. The scheduler still decides whether it runs (its debounce).
import type { Bus, BusEvent } from '../core/bus.ts';
import type { Db } from '../core/db.ts';
import { asToolError } from '../core/errors.ts';

export interface Escalator {
  /** Requests still starting; a paced clock waits for them. */
  readonly pending: number;
  stop(): void;
}

/**
 * Rule `escalate_urgent`: after a script-tier `run_finished` with `signalsOut > 0`, any unhandled urgent
 * signal written after the last escalation asks for a check-in.
 */
export function escalateUrgent(o: {
  bus: Bus;
  db: Pick<Db, 'unhandledSignals' | 'getControl'>;
  requestCheckin: (reason: string) => Promise<void>;
}): Escalator {
  let pending = 0;
  const onEvent = (e: BusEvent) => {
    if (e.type !== 'run_finished' || e.data.tier !== 'script' || !(Number(e.data.signalsOut) > 0)) return;
    const last = o.db.getControl('last_escalation') ?? '';
    const urgent = o.db.unhandledSignals().filter((s) => s.urgent && s.at > last);
    if (!urgent.length) return;
    pending++;
    const kinds = [...new Set(urgent.map((s) => s.kind))].join(', ');
    o.requestCheckin(`${urgent.length} urgent signal(s): ${kinds}`)
      .catch((err: unknown) => { o.bus.publish('scheduler_error', { error: asToolError(err).message }); })
      .finally(() => { pending--; });
  };
  o.bus.on('event', onEvent);
  return { get pending() { return pending; }, stop: () => { o.bus.off('event', onEvent); } };
}
