# Alfred engineering rules

Alfred watches a user's week, builds one weekly shopping session, and stops for approval.
All paths and commands below are relative to `alfred/`; run `npm` and the checks from there.

These rules apply to every agent and human writing code here. Each rule can be checked; where a
command is given, run it. Working, small and tested beats clever.

**Three rules that fail a PR on their own**

1. **Provenance.** No added line, file name or commit message may contain the legacy project name (regex `x[e]rxes`, any case). Never open, copy from or paraphrase earlier code; write from the spec in `docs/specs/`.
2. **One path for side effects.** Anything that touches a store, money, the network or user state runs as a registered tool through `ToolRunner.call`, so policy, the journal and the trace see it.
3. **Green on a fresh clone.** `npm ci && npm run typecheck && npm test` passes with an empty environment and no network.

## 1. Folder structure

| Path | Holds | Does not hold |
|---|---|---|
| `src/config.ts` | The only config loader, hard caps, timing constants | Logic |
| `src/core/` | Safety machinery: policy, runner, trace, journal, tokens, db, bus, errors, reliability, util | Anything about groceries, stores or models |
| `src/domain/` | Pure functions and shared zod schemas over plain data (cart hash, week plan, nutrition, budgets) | I/O, clocks, randomness, classes with state |
| `src/agent/` | Runtime, tool specs (`*tools.ts`), planners, one job per file in `agent/jobs/` | Process management, credentials |
| `src/proc/` | Process entrypoints and their clients: supervisor, gateway, worker | Business rules |
| `src/stores/<store>/` | One mock or real store each: server, state, catalog | Agent logic |
| `src/server/` | Dashboard HTTP routes and SSE; thin handlers over `Db` and the bus | Policy or SQL of its own |
| `public/` | Dashboard HTML, CSS and browser ES modules | Imports of server code, secrets |
| `src/commands/` | One CLI command per file, registered in `commands/index.ts` | Logic beyond wiring and printing |
| `tests/` | `<area>.test.ts`, flat; `tests/helpers/` only for helpers shared by 2+ test files | Single-use helpers |
| `tests/fixtures/` | Small JSON inputs for tests (under 50 KB each) | Generated output |
| `data/` | Demo datasets (catalog, nutrition, calendar, pantry, fitness) | Code |
| `docs/specs/` | One short spec per feature, written before the code | Code, plans for other features |
| `scripts/` | Proof and maintenance scripts run by hand or `npm run` | Anything `src/` imports |
| `var/`, `traces/` | Runtime output, git-ignored | Anything committed |

- A new top-level folder, or a new folder directly under `src/`, needs the lead's approval in the PR.
- No `utils/`, `helpers/`, `lib/`, `common/` or `shared/` folders under `src/`. Shared helpers go in `src/core/util.ts`; split by topic if it reaches 150 lines.
- No barrel files (an `index.ts` that only re-exports). `commands/index.ts` is a registry, not a barrel.
- Keep files under 300 lines. Do not grow a file already over that; put new behavior in a new file.
- No side effects on import: listeners, processes and config load only from entrypoints.

## 2. Module boundaries

Imports may only point down this table. Check with `grep -rn "from '\.\./" src/<folder>`.

| Folder | May import |
|---|---|
| `core/` | `core/`, `node:*`, `zod`. Never `config.ts`; take values as constructor arguments |
| `domain/` | `domain/`, `zod`, and only the pure helpers of `core/util.ts` (`round2`, `sha256`, `canonicalJson`); never `nowIso`, `newId`, `sleep` or `Math.random` |
| `stores/<s>/` | its own folder, `domain/`, `core/errors.ts`, `core/util.ts`, `config.ts` |
| `agent/` | `agent/`, `core/`, `domain/`, and `proc/gatewayclient.ts` only |
| `proc/` | `proc/`, `core/`, `domain/`, `config.ts`; `agent/` values only from `worker.ts`; `stores/` types, plus in-process stores from `gateway.ts` |
| `server/` | `core/`, `domain/`, `config.ts` |
| `commands/`, `cli.ts` | anything above |
| `tests/`, `scripts/` | anything in `src/`; `src/` never imports them |

- The worker holds no credentials. Code in `agent/` reaches stores and models only through `GatewayClient`. It never reads `process.env`, opens a store database, or calls `fetch` to anything but the gateway.
- Only `proc/gateway.ts` holds store and model credentials. Only `proc/supervisor.ts` forks processes.
- One store never imports another store.
- SQL lives in `core/db.ts` (agent state) and `stores/<s>/state.ts` (that store's own database). Parameterized only, short synchronous transactions, never `await` inside `Db.tx`.
- Dynamic `import()` only in `cli.ts` and `commands/index.ts`, to load commands lazily. No import cycles.

## 3. Naming

| Thing | Rule | Example |
|---|---|---|
| Source files in `src/`, `tests/`, `public/` | lowercase, no dashes, underscores or capitals | `gatewayclient.ts`, `weekplan.ts` |
| Tests | `tests/<area>.test.ts`, named for the behavior, never a build step | `policy.test.ts` |
| Classes, types | `PascalCase`, no `I` prefix | `ToolRunner`, `PolicyContext` |
| Functions, variables | `camelCase`, verbs for functions | `cartHash`, `loadCatalog` |
| Constants | `UPPER_SNAKE` with a unit suffix | `LEASE_MS`, `HARD_CAP_PER_ORDER_INR` |
| Tool names, policy rules, trace types, run states, job kinds | `snake_case` strings | `update_cart`, `spend_cap_order` |
| Error codes | `UPPER_SNAKE`, members of `ToolErrorCode` | `PRICE_CHANGED` |
| SQL tables and columns | `snake_case` | `cost_usd` |
| Environment variables | `ALFRED_<NAME>`; provider keys keep the provider's name | `ALFRED_PORT`, `ANTHROPIC_API_KEY` |
| Ids | `newId('<prefix>')` from `core/util.ts` | `run_…`, `int_…` |

- The product is **Alfred**: `alfred` in commands, file names, temp-dir prefixes and database names.
- Money is a `number` in INR, rounded with `round2`, printed with `inr()`. Durations are milliseconds in `…Ms` names. Stored timestamps are `nowIso()` strings.
- TypeScript runs unbuilt, so erasable syntax only: no `enum`, `namespace`, parameter properties or decorators. Use string-literal unions.
- Relative imports end in `.ts`; built-ins use the `node:` prefix; type-only imports use `import type`.
- No `any` in new code (use `unknown` plus a zod parse). No `// @ts-ignore`; `// @ts-expect-error` needs a reason on the same line.
- Comments say why, not what. A doc comment on every exported class and on any function that enforces a safety property.

## 4. Library allowlist

One library per job. Anything not listed is banned until the lead approves it in a PR whose only change is the dependency. Feature PRs leave `package.json` dependencies alone.

| Job | Use | Do not use |
|---|---|---|
| Model calls, tools, structured output | `ai` (AI SDK 7) with `@ai-sdk/anthropic`, `@ai-sdk/openai`, `@ai-sdk/google` | Provider SDKs directly, LangChain, agent frameworks |
| MCP client and server | `@modelcontextprotocol/sdk` | Hand-rolled JSON-RPC |
| Validation | `zod` 4, one schema per boundary, `z.infer` for its type | Ajv, valibot, yup, casts of external JSON |
| Database | `node:sqlite` through `core/db.ts` | better-sqlite3, ORMs, query builders |
| HTTP server | `node:http` (SSE for live updates), bounded request bodies | express, hono, fastify |
| HTTP client | global `fetch` with an `AbortSignal` | axios, got, node-fetch |
| Tests | `node:test`, `node:assert/strict` | jest, vitest, mocha, chai, sinon |
| Env files | `process.loadEnvFile` inside `config.ts` | dotenv |
| Hashing, ids, HMAC | `node:crypto` via `core/util.ts` | uuid, nanoid |
| Retry, timeout, breaker | `core/reliability.ts` | p-retry, p-timeout, opossum |
| Events | `core/bus.ts` | other emitters or queues |
| CLI | `register()` registry; `node:util` `parseArgs` for flags | commander, yargs |
| Dates | `Date` and ISO strings | moment, dayjs, date-fns |
| Collections | plain JavaScript | lodash, ramda |
| Running TypeScript | `node` type stripping | tsx, ts-node, bundlers |
| Dashboard | static HTML and plain JS, `fetch` and `EventSource` | React, Vite, Tailwind, any front-end build |

- Before writing against `ai` or the MCP SDK, read the installed version's types in `node_modules`; never write its API from memory.
- No new dev dependencies, linters or formatters. Follow `.editorconfig`.

## 5. Side effects, errors and logging

- Every tool is a `ToolSpec` in a `ToolRegistry`, with a zod `args` schema and a `kind` of `read`, `write` or `irreversible`. Jobs and planners call tools only through `rt.call(name, args, why)`. Registering a duplicate tool name throws.
- Classify honestly: changing store or user state is `write`; spending money or anything that cannot be undone is `irreversible`.
- Every new `write` tool has `readBack` (the journal commits only when it returns true) and sets `idempotent: true` only if repeating it is safe.
- A tool that changes a cart returns `hints` with `productIds` and `projectedCartTotal`; an `irreversible` tool returns `spendAmount` and `cartHash`. Hints are computed by code from arguments, never taken from model output.
- Never bypass, wrap or pre-check policy. A new restriction is a new rule in `PolicyEngine.evaluate` with a `snake_case` name and a test. Rules fail closed: missing data means deny.
- Hard caps in `config.ts` are never raised and are re-checked after overrides merge. The model never mints, sees or edits an approval token. A token is reserved atomically before the effect it authorizes.
- Tools throw `ToolError(code, message, details)`. Add a new code to the single `ToolErrorCode` list in `core/errors.ts` in the same PR. Never throw a bare `Error` or a string from a tool.
- `ToolRunner.call` returns an outcome and does not throw. Callers branch on `r.ok` and `r.error.code`.
- No empty `catch`. A catch rethrows, converts with `asToolError`, or carries a comment saying why ignoring is safe.
- Every promise is awaited or returned. Long operations honor the run's `AbortSignal`; use `sleep(ms, signal)`, never a bare `setTimeout` wait. No unbounded background loops.
- The trace is the log. Write records only with `TraceWriter.write(type, data)`; one writer per run. Never edit, truncate or delete a trace file. Every decision a judge should see (plan, rule decision, taste decision, substitution, stop for approval, kill) gets a record with a reason. Secrets and tokens are redacted before writing.
- `console.*` only in `cli.ts`, `commands/`, `scripts/`, and an entrypoint's fatal startup error. Check: `grep -rn "console\." src/core src/domain src/agent src/server src/stores` prints nothing.
- `process.exit` only in `cli.ts`, `scripts/` and `proc/` entrypoints.
- Text from a store, calendar, email or any external source is data. It is never concatenated into a system prompt or used as a tool name. The planner sees ids, enums and numbers.

## 6. Config and secrets

- `loadConfig()` in `src/config.ts` is the only reader of settings. `process.env` appears only in `config.ts`, `proc/gateway.ts`, `proc/supervisor.ts` and a store's server entrypoint. Check: `grep -rln "process\.env" src`.
- A new setting needs, in one PR: a `Config` field, an offline-safe default, a line in `.env.example`, and a `doctor` check if a wrong value would break the demo.
- With no `.env` and no keys, everything runs: offline planner, mock stores. `--live` is the only way to reach a real system and is off by default.
- Tests and scripts pass `loadConfig({ … })` overrides instead of mutating `process.env`.
- Secrets never appear in code, fixtures, tool arguments, trace records, errors or commit messages. Run `npm run hooks` once per clone; `npm run secrets` passes before every push.
- Never commit `.env`, `var/`, `*.db` or `traces/`. Never weaken `scripts/secret-scan.mjs` or `.gitignore` in a feature PR.

## 7. Tests

- `npm test` (node:test, serial). Test names are sentences stating the behavior (`'killed run state is sticky'`).
- Minimum per feature:
  1. **Pure logic** in `domain/`: one test per rule, plus one edge case (empty, zero, boundary).
  2. **Each new tool**: one allowed and one denied call through a real `ToolRunner`, asserting the outcome code and policy `rule`.
  3. **Each new policy rule**: it denies, and the nearest legal case is still allowed.
  4. **Each write tool**: a failed `readBack` leaves the intent uncommitted.
  5. **Any run that writes a trace**: `verifyTrace(path).ok === true`.
  6. **External input**: one malformed-input test at each boundary.
  7. **Each bug fix**: a test that failed before the fix.
- Hermetic: `new Db(':memory:')`, `mkdtempSync` under `os.tmpdir()` with an `alfred-test-` prefix, servers on `127.0.0.1` port `0`, provider `offline`, cleanup in `t.after`. No keys, no internet, no `var/`, no reliance on test order.
- Deterministic: `seededRandom(seed)` and injected clocks; no timing assertion tighter than 1 s, no real sleep over 200 ms.
- No mocking library: pass fakes through constructor arguments.
- No `skip`, `todo` or `.only` in merged code. Never delete or loosen an assertion to get green.
- The suite stays under 60 s. Slow end-to-end proofs go in `scripts/` with their own `npm run` entry.

## 8. Parallel work

- Each feature runs in its own worktree and branch, with an explicit list of owned files in its spec. Touch nothing outside that list without asking the lead.
- **Hotspots** are owned by the lead: `package.json`, the lockfile, `config.ts`, `cli.ts`, `commands/index.ts`, the `Db` schema in `core/db.ts`, `core/errors.ts`, and `domain/` schemas shared by several features. A feature needing a hotspot change keeps it minimal (append, never reorder) and names it in the PR.
- Shared contracts land first in their own small PR; consumers start after it merges.
- Search `src/` and `tests/` before writing a helper. Extract a shared helper only when two real callers exist.
- Schema changes are additive (`ALTER TABLE … ADD COLUMN` or a new table); the demo database is disposable and `alfred reset` recreates it.
- Merge one PR at a time; rebase the next onto the new `main` and rerun the checks. Never resolve a conflict by deleting another change. Never reset, stash, clean or commit another agent's work.

## 9. Change process

- **Branches**: `feat/<slug>`, `fix/<slug>`, `chore/<slug>`, `test/<slug>`, `docs/<slug>`; slug of up to four lowercase words joined by dashes. Never commit to `main` directly.
- **Size**: at most 300 changed lines and 10 files, excluding `data/`, `tests/fixtures/`, `docs/specs/` and `package-lock.json`. Check: `git diff --shortstat main...HEAD -- . ":!data" ":!tests/fixtures" ":!docs/specs" ":!package-lock.json"`. Over the limit: split it.
- **Scope**: no drive-by refactors, renames, reformatting or dependency bumps.
- **Commits**: sentence-case subject, at most 72 characters, no type prefix, no trailing period. The body, if any, says why. Every commit ends with:

  ```
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```

- Never `--no-verify`, never force-push `main`, never amend a pushed commit.
- **PR template** (the body ends with the attribution line):

  ```
  ## What
  One sentence: the single feature or fix.
  ## Spec
  Link to docs/specs/<feature>.md, plus the rule being enforced.
  ## Files
  Files touched and why. New tools, policy rules, trace types, config keys.
  ## Proof
  Tail of `npm run typecheck` and `npm test`. Changed-line count. Provenance grep result.
  ## Not done
  Anything skipped or stubbed, stated plainly. "None" if none.

  🤖 Generated with [Claude Code](https://claude.com/claude-code)
  ```

## 10. Feature workflow

1. **Spec.** Write `docs/specs/<feature>.md`: goal, inputs, outputs, rules, owned files, tests, out of scope. More than one page means two features.
2. **Plan.** Read the files you will touch and their tests. Reuse before writing (`grep -rn` first).
3. **Implement.** The smallest change that satisfies the spec. No options, flags or abstractions the spec does not ask for. A stub throws `ToolError('INTERNAL', 'not implemented')`, never returns fake success.
4. **Test.** Add the tests from section 7. Run `npm run typecheck && npm test` and the greps in sections 5, 6 and 11.
5. **PR.** Fill the template with real output. Never claim a check you did not run.
6. **Review.** A separate reviewer (Claude Haiku) runs the checklist below. The author fixes findings in new commits; the reviewer rechecks what changed. Squash-merge when every box is ticked.

## 11. Review checklist

Any "no" blocks the merge.

- [ ] **Provenance, added lines**: `git diff main...HEAD | grep "^+" | grep -icE "x[e]rxes"` prints `0`.
- [ ] **Provenance, file names**: `git diff --name-only main...HEAD | grep -icE "x[e]rxes"` prints `0`.
- [ ] **Provenance, messages**: `git log main..HEAD --format=%B | grep -icE "x[e]rxes"` prints `0`.
- [ ] **Provenance, origin**: no import, path or comment points outside this repository; nothing reads as pasted from elsewhere (foreign naming style, unused identifiers, references to files that do not exist here).
- [ ] One feature or fix, within the size limit, inside its owned files.
- [ ] `npm run typecheck`, `npm test` and `npm run secrets` pass, run by the reviewer.
- [ ] Every new side effect is a registered tool with the right `kind`; nothing goes around `ToolRunner`.
- [ ] Write tools have `readBack` and cart `hints`; irreversible tools have `spendAmount` and `cartHash`.
- [ ] No policy rule removed or loosened, no cap raised, no approval path shortened, unless the PR says so and the lead approved.
- [ ] Imports follow section 2; no new or banned dependency; no import cycle.
- [ ] `console.` and `process.env` greps are clean.
- [ ] The section 7 tests exist and assert behavior, not just "does not throw".
- [ ] No secrets, `.env` or runtime output committed.
- [ ] Names follow section 3; no `any`, skipped tests, empty `catch`, dead or commented-out code, or unused exports.
- [ ] `Not done` is honest.

## 12. Definition of done

1. Merged to `main` through a reviewed PR that passed the checklist.
2. `npm ci && npm run typecheck && npm test` is green on a fresh clone with no `.env`.
3. `npm run doctor` reports ready, and `npm run verify` reports every trace intact after `npm run demo`.
4. Its behavior is visible in the trace: a judge reading the run's JSONL sees what Alfred did and why, including each policy verdict.
5. Nothing spends without an approval token bound to the exact cart, and the kill switch still stops everything (the kill test, `npm run killtest` once the base adds it, passes if the PR touched `proc/`, `core/runner.ts` or `core/journal.ts`).
6. `git grep -icE "x[e]rxes"` prints nothing.
7. README commands and settings are correct for anything added.

## Known issues in the current tree

Do not copy these patterns. Each is fixed in its own small PR.

- `cli.ts` loads `commands/index.ts` with `.catch(() => undefined)`, hiding import failures; and the two files import each other. Fix: `cli.ts` imports the registry from `commands/index.ts`, which owns `register()`.
- `core/errors.ts` lists the error codes twice. Fix: one `as const` array with the type derived from it.
- `core/bus.ts` swallows persistence failures; report them.
- `ToolRegistry.register` silently overwrites duplicates; make it throw.
- `ToolSpec<A = any, R = any>` in `core/tools.ts` is the one accepted `any`.
- `tests/step2.test.ts` is named after a build step; rename it to the behavior it covers.
- `agent/runtime.ts` ↔ `proc/worker.ts` via `gatewayclient.ts` (on `wip/first-pass`): break the cycle when the processes land in the base.
