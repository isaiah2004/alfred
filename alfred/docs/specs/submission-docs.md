# Submission docs

## Goal
A judge can run Alfred, understand how it decides and see what keeps it safe, from three files. Docs only.

## Interfaces
None. No code, script or config changes.

## Rules
- `claims_match_code`: every statement is true of `main` at the PR's base, checked in the code or by running it.
- `commands_run_as_written`: each command shown exists. One that fails today is shown with the failure.
- `gaps_are_listed`: anything missing, dormant or broken appears under Limitations or Known gaps.
- `no_marketing`: plain sentences; tables where they help.

## Owned files
- `../README.md`: pitch, quick start, the demo, architecture, commands, safety in brief, testing, limitations.
- `AGENT.md`: job tiers, signals, check-in rules, weekly planner, budgets, escalation.
- `SAFETY.md`: threat model, each control with its enforcing file, known gaps.
- This spec.

## Tests
No new tests. Proof: `npm run doctor`, `demo`, `demo:check`, `trap`, `killtest`, `typecheck`, `test`, `secrets`.

## Out of scope
Fixing anything the review found, new commands, the video script.
