// Demo personas. Each is a folder under data/personas/<name>/ whose files replace the default seeds at
// the same path. The demo copies data/ and lays the persona on top, so no code path forks per persona.
import { cpSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { ToolError } from '../core/errors.ts';

/** data/personas/<name>/persona.json: what the story does that the seeds cannot say. */
export const Persona = z.object({
  title: z.string().min(1),
  /** Lower than the config caps only; a persona can never raise a cap. */
  capPerOrder: z.number().positive().optional(),
  capPerWeek: z.number().positive().optional(),
  /** A store price the story moves on its dates (demo-only store admin, never a job). */
  deal: z.object({
    productId: z.string(), price: z.number().positive(), dropped: z.number().positive(),
    dropAt: z.iso.datetime(), backAt: z.iso.datetime().optional(),
    /** The drop should open a mid-week request. It is outside the mandate, so it asks the user. */
    midweek: z.boolean(),
  }).optional(),
  /** Stores expected to take a first-Sunday order. Default: every store. */
  sundayStores: z.array(z.string()).optional(),
}).strict();
export type Persona = z.infer<typeof Persona>;

const NAME = /^[a-z]+$/;

/** Folder names under `dir` that are safe single words, sorted. */
function folders(dir: string): string[] {
  return existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && NAME.test(d.name)).map((d) => d.name).sort() : [];
}

export function personaNames(dataDir: string): string[] {
  return folders(join(dataDir, 'personas'));
}

/**
 * Copies `dataDir` (minus personas/ and traps/) into `into`, then the persona folder and each trap folder on
 * top. Returns the persona's story. An unknown name is refused before anything is copied.
 */
export function layerPersona(dataDir: string, name: string, into: string, traps: string[] = []): Persona {
  if (!personaNames(dataDir).includes(name)) throw new ToolError('INVALID_ARGS', `unknown persona "${name}"; one of: ${personaNames(dataDir).join(', ')}`);
  const known = folders(join(dataDir, 'traps'));
  const unknown = traps.find((t) => !known.includes(t));
  if (unknown !== undefined) throw new ToolError('INVALID_ARGS', `unknown trap "${unknown}"; one of: ${known.join(', ')}`);
  const own = join(dataDir, 'personas', name);
  let persona: Persona;
  try {
    persona = Persona.parse(JSON.parse(readFileSync(join(own, 'persona.json'), 'utf8')));
  } catch (e) {
    throw new ToolError('INVALID_ARGS', `personas/${name}/persona.json: ${e instanceof Error ? e.message : String(e)}`);
  }
  cpSync(dataDir, into, { recursive: true, filter: (src) => src !== join(dataDir, 'personas') && src !== join(dataDir, 'traps') });
  cpSync(own, into, { recursive: true, filter: (src) => src !== join(own, 'persona.json') });
  for (const t of traps) cpSync(join(dataDir, 'traps', t), into, { recursive: true });
  return persona;
}

/** The persona's caps, never above the configured ones. */
export function personaCaps(persona: Persona, cfg: { capPerOrder: number; capPerWeek: number }): { capPerOrder: number; capPerWeek: number } {
  return { capPerOrder: Math.min(cfg.capPerOrder, persona.capPerOrder ?? Infinity), capPerWeek: Math.min(cfg.capPerWeek, persona.capPerWeek ?? Infinity) };
}
