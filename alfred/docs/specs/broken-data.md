# Broken data in calendar entries

## Goal
When an entry Alfred reads carries broken data (a bank export, bill, JSON export, price table,
sensor feed or conflicting deadlines), Alfred notices, sets the entry aside, and says what was wrong
in plain words. It never plans with it, repairs it or picks one of several answers.

## Where
The one existing path: `parseIcs` (`src/domain/calendar.ts`), used by `loadCalendar` for sync,
check-in and weekly. After an event parses, `brokenData(title)` runs; a problem throws into the
parser's existing `skipped` list as `<uid>: set aside, not used: <problem>`. Sync and weekly already
write that list as the `calendar_skipped` step. No new step kind. When a newer overlay of a UID is
set aside, `loadCalendar` drops the older copy too, so stale data is never used in its place.

Check-in reads the calendar through `midweekCalendar` (`src/agent/inputs.ts`). It fails closed: any
skipped or set-aside entry counts as an unreadable calendar, so a broken trip entry still holds
mid-week orders. Check-in writes the same `calendar_skipped` step.

## Rules (`src/domain/datacheck.ts`, pure, all problems joined with "; ")
Line checks see the first 2 KB of the text; JSON is parsed whole.
- `undecodable_text`: the text holds U+FFFD, so it was not the UTF-8 it claimed.
- `json_malformed`: text that opens as JSON (`{"`, or `[` then `{` or `"`) does not parse. The
  closing bracket is not required, since a cut-off export is what this catches. `{draft}` and
  `[1] Chapter review` are not JSON.
- `csv_shape`: under a header of 3+ plain names, rows with a different column count or an
  unbalanced quote; dates that do not exist; rows with no first field; a `*time*` column running
  backwards; a `*_pct` column outside 0 to 100.
- `price_table`: in an HTML table with unit price, quantity and total columns, a total that is not
  price × quantity.
- `bill_total`: a total due that is not the subtotal plus VAT, tax, tip, service or gratuity lines.
- `conflicting_deadlines`: two or more different days named directly after "due", "deadline" or
  "closes" (allowing on/by/is, a weekday and "the"; full or short month names). "moved from X to Y"
  counts as Y only. Dates later in a line ("reopens 2 January", "(event 20 March)") are not
  deadlines. The step asks the user which is right.

## Activity
`calendar_skipped` with one set-aside entry says "I set aside a calendar entry and didn't use it:
<problem>." Several, all set aside: "I set aside N calendar entries with broken data and didn't use
them." Otherwise "I couldn't read N calendar events."

## Trap runner
`delivered` accepts an entry each job set aside by name in its trace. The report's actual column
says so. `calendar_skipped` covers broken data; it covers conflicting instructions only for a
deadline skip. Faults no rule names are listed by hand under "Not flagged".

## Owned files
`src/domain/datacheck.ts`, one call in `src/domain/calendar.ts`, `midweekCalendar` and the stale
UID drop in `src/agent/inputs.ts`, the check-in call in `src/agent/jobs.ts`, the `calendar_skipped` case in
`public/ui/activity-words.js`, `scripts/trap.ts`, `tests/datacheck.test.ts`, `tests/trap.test.ts`,
`tests/trap-pack/RESULTS.md`.

## Tests
One per fixed pack file (06, 07, 10, 12, 13, 20) with its exact words; the parser drops the entry and
names it, and the feed sentence says why; sound CSV, JSON, bills, tables, one deadline, a log line
and short titles are not flagged, including each false positive the review found; a set-aside
AWAY entry still blocks a mid-week order; a set-aside overlay drops the older copy; the trap pack
sets aside exactly 06, 07, 10, 12, 13 and 20; the default week and every persona week load with
nothing skipped or flagged.

## Out of scope
Recovering the good rows, duplicate ids, unit mixes and outliers beyond the rules above, store
listings, any model.
