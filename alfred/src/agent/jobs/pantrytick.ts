// The daily pantry script: signals what will run out before the next Sunday session.
import { z } from 'zod';
import type { RunState } from '../../core/db.ts';
import { PantryItem } from '../../domain/schemas.ts';
import { runOutBeforeSunday } from '../../domain/signals.ts';
import { emit, readData, runNow, runScripts, type ScriptDeps, type ScriptRt } from './sync.ts';

export async function pantryTick(rt: ScriptRt, { sink, dataDir }: ScriptDeps): Promise<{ state: RunState; reason: string }> {
  const now = runNow(rt);
  return runScripts(rt, [['pantry.tick', () => {
    const pantry = readData(dataDir, 'week/pantry.json', z.array(PantryItem));
    return emit(sink, now, 'pantry.tick', runOutBeforeSunday(pantry, now));
  }]]);
}
