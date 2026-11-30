# Evidence: committed execution traces

## Goal
The hackathon asks for real execution traces showing the agent's actions and decisions. `var/` and
`traces/` are runtime output and never committed, so `npm run evidence` regenerates one committed
folder, `alfred/evidence/`, from real offline runs, with an index that points at the lines that
prove each claim.

## What it runs (offline, no key: `ALFRED_PROVIDER=offline`)
1. `default-week/`: one full default demo week, auto approvals (`runDemo`, as `demo:check` runs it).
2. `recipe-week/`: `--persona host --trap recipe`, the shared recipe that hides an instruction.
3. `kill/`: one `cartchurn` run through the real supervisor, killed by the `kill_all` flag.
4. `trap-pack/`: `npm run trap` as a child process; its `var/trap/*.jsonl` traces.

## The live week (`npm run evidence -- --live`, costs real money)
5. `live-week/`: the host persona week, once, in its own process (`scripts/evidencelive.ts`) with the
   environment the script started with, so `alfred/.env` is read only by `config.ts`: the model key's provider,
   Keenable with `--live` (keyless unless `KEENABLE_API_KEY` is set). The parent passes `TREG_TOKEN` blank,
   so Treg is never live in this week. Stores stay mock. `live.json` records the date, provider and model, model calls,
   the Keenable read (tier, source, attempts), the Treg source and the total cost (sum of `runs.cost_usd`).
   Without `--live`, a committed `live-week/` is kept as recorded and verified again.

## Rules
- `evidence_wiped_first`: built in a temp folder and swapped in only when every check passed; one command,
  no flags. Note that the trap run rewrites `tests/trap-pack/RESULTS.md` (deterministic).
- `evidence_offline`: the parent drops `--live` from its argv, reads `.env`, keeps every model, Keenable and Treg
  key only for the leak scan and deletes each variable holding one, so no offline run or child it forks sees a key;
  it fails if the provider is not `offline`, `live` is on, a Treg token is visible, or a demo week made a model call.
- `evidence_stamped`: the index names the last commit outside `evidence/`, with `-dirty` if that code
  has uncommitted changes.
- `evidence_verified`: every source trace is verified before copying and every copied file after;
  any broken chain fails the script. Records are never edited, redacted or re-chained.
- `evidence_scanner_safe`: gitleaks takes the journal's idempotency hashes for API keys, and decodes
  JSON escapes. The copy pads the colon after `idemKey` with 8 spaces of JSON whitespace on each
  side, past its pattern, and only when the value is a 32-hex hash; anything else fails the script. The parsed records, and so every hash, are unchanged; no allowlist.
- `evidence_pruned_syncs`: in the demo weeks, a `sync` run that raised no signal is not copied (they
  are 90% of the bytes). It is still listed, with its record count and final hash, in `runs.tsv`.
  The week's first sync is always copied.
- `evidence_no_local_paths`: a copied line holding the home folder, temp folder, working folder, user
  name, or a drive-letter or `/Users/`, `/home/` path fails the script with the file and line. No
  redaction: editing a record would break its hash, and re-chaining would forge a trace.
- `evidence_claims_found`: the index links file and line for the first Sunday session and its
  approval, the mid-week deal, the kill, a follow-up reaching `delivered`, and the refused
  injection. A claim with no matching record fails the script. Matching is by record type and
  `data.title`/`data.status`, so new step types are copied and indexed without changes here.
- `evidence_no_keys`: every copied line is scanned for `sk-` keys (OpenRouter's included) and `Bearer` tokens and for the
  model keys (whole and a 12-character prefix); the live process also scans for its Keenable and Treg secrets.
  Only a file and line are ever reported.
- Line N of an intact trace is the record with `seq` N-1.

## Files
`scripts/evidence.ts` (runs and copies), `scripts/evidencelive.ts` (the live week), `scripts/evidenceindex.ts` (claims, leak scan, README),
`tests/evidence.test.ts`, `package.json` (one script line), `README.md` (Evidence section),
`evidence/**` (generated).

## Tests
`tests/evidence.test.ts`, on the committed folder: every trace verifies; every `file#Lnn` link in
`evidence/README.md` names a line that exists and is a trace record; no copied line holds a local path or a key-like string; a committed live week's model call count and total cost
match its traces; an integration is called live only if every source it used was live.

## Out of scope
Regenerating `tests/kill-results.*` or `tests/trap-pack/RESULTS.md` content (the trap run may
rewrite `RESULTS.md`; it is deterministic). More than one live week; live stores.
