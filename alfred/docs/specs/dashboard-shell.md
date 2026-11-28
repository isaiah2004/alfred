# Dashboard shell

## Goal
Provide a local live monitoring page with a kill control and a compact session summary.

## Inputs
The dashboard reads run, session, and control state from `Db`, and event updates from `Bus`.

## Outputs
Static dashboard assets, JSON status and event routes, SSE updates, and kill control requests.

## Rules
Serve only the three dashboard assets, bound request bodies to 64 KB, and render event data as text.

## Owned files
`src/server/**`, `public/**`, `src/commands/serve.ts`, one registry entry, and `tests/dashboard.test.ts`.

## Tests
`tests/dashboard.test.ts` covers status, kill, SSE, static serving, routing, traversal, and body limits.

## Out of scope
Detailed session pages and a supervisor that acts on the kill flag.
