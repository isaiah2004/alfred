// GET /api/goals: read-only diet goals from the data folder, for the customer You page.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DietGoals } from '../domain/schemas.ts';

/** The diet goals Alfred plans around, or null when the data folder or its file is missing or bad. */
export function goals(dataDir: string | undefined): { diet: DietGoals | null } {
  if (!dataDir) return { diet: null };
  try {
    return { diet: DietGoals.parse(JSON.parse(readFileSync(join(dataDir, 'week', 'diet.json'), 'utf8'))) };
  } catch {
    return { diet: null };
  }
}
