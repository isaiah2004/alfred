// The daily pantry script: signals what will run out before the next Sunday session.
import type { RunState } from '../../core/db.ts';
import { PantryItem } from '../../domain/schemas.ts';
import { runOutBeforeSunday } from '../../domain/signals.ts';
import { emit, readRows, runNow, runScripts, type ScriptDeps, type ScriptRt } from './sync.ts';

export async function pantryTick(rt: ScriptRt, { sink, dataDir }: ScriptDeps): Promise<{ state: RunState; reason: string }> {
  const now = runNow(rt);
  return runScripts(rt, [['pantry.tick', () => {
    const pantry = readRows(dataDir, 'week/pantry.json', PantryItem);
    return emit(sink, now, 'pantry.tick', runOutBeforeSunday(pantry, now));
  }]]);
}
