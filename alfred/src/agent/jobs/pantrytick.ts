// The daily pantry script: signals what will run out before the next Sunday session, counting what orders delivered.
import type { RunState } from '../../core/db.ts';
import { DELIVERIES_KEY, parseDeliveries, restock } from '../../domain/carryover.ts';
import { PantryItem } from '../../domain/schemas.ts';
import { runOutBeforeSunday } from '../../domain/signals.ts';
import { emit, readRows, runNow, runScripts, type ScriptDeps, type ScriptRt } from './sync.ts';

export async function pantryTick(rt: ScriptRt, { sink, dataDir }: ScriptDeps): Promise<{ state: RunState; reason: string }> {
  const now = runNow(rt);
  return runScripts(rt, [['pantry.tick', () => {
    const pantry = restock(readRows(dataDir, 'week/pantry.json', PantryItem), parseDeliveries(sink.getControl(DELIVERIES_KEY)) ?? [], now);
    return emit(sink, now, 'pantry.tick', runOutBeforeSunday(pantry, now));
  }]]);
}
