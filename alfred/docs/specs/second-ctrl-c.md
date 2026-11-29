# A second Ctrl-C exits (`alfred demo`, `alfred start`)

## Goal
If shutdown hangs after Ctrl-C (a stuck gateway or worker that `alfred.stop()` waits on), a second
Ctrl-C ends the process at once instead of leaving the user to kill it by hand. Stacked on
`demo-hold.md`.

## Interfaces
- `interruptible(first, exit?)` in `commands/start.ts`: returns a SIGINT listener. The first call runs
  `first` (the command's clean stop); any later call runs `exit(130)`. `exit` defaults to `process.exit`
  and is injectable for the test.
- `alfred start` and `alfred demo` register `interruptible(...)` as their SIGINT listener.

## Rules
- `second_ctrl_c_exits`: the first Ctrl-C stops cleanly as before, with the same exit codes (`start` 0;
  `demo` 130 mid-week, the week's result during the hold). A second Ctrl-C exits 130 at once.
- The supervisor's own SIGINT re-raise cannot count as a second press: since `demo-hold.md` it re-raises
  only when no other SIGINT listener exists, and these commands always have one.
- `process.exit` in `commands/` is a deliberate exception to ENGINEERING section 5, asked for by the lead:
  there is no other way to end a process whose shutdown hangs.

## Owned files
`src/commands/start.ts`, `src/commands/demo.ts` (the listener line), `tests/demo.test.ts`.

## Tests
- The first interrupt runs the clean stop once; a second calls `exit(130)` and does not run it again.

## Out of scope
Making `alfred.stop()` itself time out.
