# Demo personas (`alfred demo --persona`, `--pace`)

## Goal
Recorded walkthroughs need several believable weeks, each with one clear outcome, and a pace a camera can
follow. `npm run demo -- --persona <name>` runs the same simulated week on another person's seeds;
`--pace slow` stretches it to about 5 minutes. No code path forks per persona: only data changes.

## Interfaces
- `data/personas/<name>/`: files at the same paths as `data/` (`week/*.json`, `week/calendar.ics`,
  `feed/*`) that replace the default seeds, plus `persona.json` (`Persona` in `agent/persona.ts`):
  `title`, optional `capPerOrder` / `capPerWeek`, optional story `deal` `{ productId, price, dropped,
  dropAt, backAt?, midweek }`, optional `sundayStores`.
- `agent/persona.ts`: `personaNames(dataDir)`, `layerPersona(dataDir, name, into)` copies `data/` (minus
  `personas/`) into `into`, then the persona on top, and returns its `Persona`; `personaCaps(persona, cfg)`.
- `commands/demo.ts`: `runDemo({ persona })` runs on the layered copy (`cfg.dataDir`), so the scheduler,
  jobs, dashboard (`/api/upcoming`) and stores all see the persona. `demo --persona NAME --pace slow|fast`.

## Rules
- `persona_default`: no flag is `default`, whose folder holds only `persona.json`: today's week unchanged.
- `persona_name_known`: a name must be a folder under `data/personas/` (lowercase letters only); anything
  else is refused before a file is copied. `data/` itself is never written.
- `persona_caps_lower_only`: a persona's caps are `min(config cap, persona cap)`; it can never raise one.
- `persona_story_deal`: the demo's price move (was the hard-coded D2015 drop) comes from `persona.deal`;
  `demo_story_checked` expects a mid-week order for it only when `midweek` is true, and first-Sunday
  orders at `sundayStores` (default every store).
- `demo_week_left`: each approval line ends with `₹X left this week` (weekly cap minus the spend policy
  holds against it, the same sum as `/api/status` `capPerWeek - weekSpend`).
- `demo_pace`: `fast` is 90 s per simulated week (today's default), `slow` 300 s. `--speed` still wins.
  Only `PacedClock`'s speed changes: the `/api/status` clock mapping and trace hashing are untouched.

## Personas
| Name | Key outcome |
|---|---|
| `default` | Today's week: guests, a Goa trip, the whey deal mid-week |
| `host` | Dinner for 6 on Saturday: `guests_scale_up` on perishables; Rohan's birthday: gift options all within ₹1,500 |
| `saver` | Weekly cap ₹3,800: `budget_trim` drops the wishlist watch and shoes first; the whey deal ending Wednesday opens a mid-week approval that fits in what is left |

## Owned files
`src/agent/persona.ts`, `src/commands/demo.ts`, `tests/personas.test.ts`, `data/personas/**`, this spec,
the README demo section.

## Tests
`tests/personas.test.ts`: names and caps; one test per persona asserting its outcome by running its first
Sunday offline (real stages, planner and mock-store search, no model, no processes).

## Out of scope
UI changes (the pages read `/api/status` and the trace as before).
