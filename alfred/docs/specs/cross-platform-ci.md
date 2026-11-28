# Cross-platform CI

## Goal
Prove on every push to `main` and every pull request that Alfred installs, typechecks, passes its tests and passes the secret scan on Ubuntu, Windows and macOS.

## Interfaces
- Workflow file: `.github/workflows/ci.yml` at the repository root.
- Runs `npm ci`, `npm run typecheck`, `npm test` and `npm run secrets -- --all` from `alfred/`.
- No secrets, keys or network services are used. Tests are offline and keyless.

## Rules
- `matrix_os`: `ubuntu-latest`, `windows-latest`, `macos-latest`; `fail-fast: false` so every OS reports its own result.
- `node_version`: `24`, with the npm cache keyed on `alfred/package-lock.json`.
- `read_only_token`: `permissions: contents: read`.
- `cancel_superseded`: a `concurrency` group per workflow and ref cancels older in-progress runs.
- `job_timeout`: `timeout-minutes: 15`.
- Actions pinned to major versions: `actions/checkout@v4`, `actions/setup-node@v4`.

## Owned files
- `.github/workflows/ci.yml`
- `alfred/docs/specs/cross-platform-ci.md`

## Tests
The workflow itself is the test: a green run on each of the three operating systems is the proof. Local run on Windows: typecheck, 302 tests and the secret scan pass before the change.

## Out of scope
- Deploy, release or artifact upload steps.
- Linting or formatting checks beyond the existing scripts.
- Caching `node_modules` beyond what `setup-node` provides.
