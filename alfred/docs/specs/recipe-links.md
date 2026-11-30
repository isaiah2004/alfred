# Recipe links (Keenable)

**Goal.** A calendar event can link a recipe. Alfred buys its ingredients for the event's guests, asks about
the lines it cannot match, and never lets page text reach the planner. Feeds usefulness and reliability.

**Stack.** (1) the extractor; (2) the gateway fetch and saved copy; (3) the calendar link, the plan and the trap.

## Interfaces
- `domain/recipe.ts` (pure): `extractRecipe(text, catalogue) → Extraction` `{ contentHash, serves, servesStated,
  lines: [{ ingredientId, qty, unit }], unmatched: string[] (≤ 60 chars each), flagged? }`; `scaleLines(lines,
  serves, guests)`; zod `RecipeArgs { url, guests }`, `SavedCopy` (Extraction + `url`, `fetchedAt`), `RecipeReading`.
- `proc/recipeport.ts` (gateway only): `RecipePort.read(runId, body, signal, admit) → RecipeReading` and
  `fetchPage(url, signal)`. Gateway route `POST /recipe`, under the run's lease, with the same checks as `/model`.
- Keenable: keyless `POST https://api.keenable.ai/v1/fetch/public` with `X-Keenable-Title: Alfred`; with
  `KEENABLE_API_KEY` (read only by `config.ts` `keenableKey()`, used only in the gateway) `POST /v1/fetch` with `X-API-Key`.
- Saved copies: `data/recipes/*.json` (and a trap's own `recipes/` folder), one `SavedCopy` each. Recorded by
  `node scripts/saverecipe.ts <url>` from one live fetch through `RecipePort.fetchPage`; `--from <file>` for a page we wrote.
- Calendar: optional `CalendarEvent.url`, from the ICS `URL` property, http(s) only. `DESCRIPTION` is never read.
- Worker: tool `recipe.fetch` (`read`, no runner retries) via `GatewayClient.recipe`; `agent/recipes.ts`
  `readRecipes(rt, inputs, perishable) → { needs, questions }`, called by the weekly job.

## Rules
- `recipe_extract`: injection scan first (`hiddenInstruction`); a flagged page yields nothing but the flag.
  Otherwise each list line that starts with an amount maps to the catalogue item with the longest matching name
  or synonym, converted to its unit (g, kg, ml, l, cup for ml, tbsp 15, tsp 5, counted pieces by a small weight table).
- `recipe_line_unmatched`: a line with no match or no convertible amount becomes a pending taste question.
- `recipe_scale_guests`: quantities × guests ÷ serves, rounded up. A page with no serving count is taken as 4, said so.
- `recipe_fetch_fallback`: fetches only with `--live`. 429, 5xx, timeouts and network errors retry twice (6 s
  deadline each); 402 and other 4xx do not. Any failure but an abort falls back to the saved copy, labelled
  `saved_copy` with its date; no saved copy means `NOT_FOUND`, a `recipe_unread` step, and the week goes on.
- Cost: every read records a cost on the run, 0 for keyless, offline and saved-copy reads; keyed reads record
  Keenable's reported cost (default $0.004 a page). The reading (tier, source, attempts, cost) is in the trace.
- `untrusted_text_ignored`: a flagged page writes `injection_refused` with the URL and adds no need.
- The recipe trap's event links a hostile page and takes the same path as the host dinner's real page.

## Owned files
`src/domain/recipe.ts`, `src/proc/recipeport.ts`, `src/agent/recipes.ts`, `scripts/saverecipe.ts`,
`tests/recipe.test.ts`, `tests/recipeport.test.ts`, `tests/fixtures/recipe/*`, `data/recipes/*`,
`data/traps/recipe/*`. Shared, small edits: `proc/gateway.ts`, `proc/gatewayclient.ts`, `agent/runtime.ts`,
`agent/jobs/weekly.ts`, `domain/schemas.ts` (optional `url`), `domain/calendar.ts`, `config.ts`, `.env.example`,
`commands/demo.ts` (`--live` flag), host persona calendar, `tests/personas.test.ts`, `README.md`.

## Tests
Extraction from a fixture scaled by guests; an unmatched line is a question; the trap page is flagged and never
reaches the plan; saved-copy fallback on failure and offline; keyless and keyed requests, cost and trace entry;
lease and run-state checks on `/recipe`.

## Out of scope
Search; reading prose or method steps; fixing an unmatched line from the user's answer; per-page density tables.
