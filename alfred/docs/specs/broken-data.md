# Broken data in calendar entries

## Goal
When an entry Alfred reads carries broken data (a bank export, bill, JSON export, price table,
sensor feed or conflicting deadlines), Alfred notices, sets the entry aside, and says what was wrong
in plain words. It never plans with it, repairs it or picks one of several answers.

## Where
The one existing path: `parseIcs` (`src/domain/calendar.ts`), used by `loadCalendar` for sync,
check-in and weekly. After an event parses, `brokenData(title)` runs; a problem throws into the
parser's existing `skipped` list as `<uid>: set aside, not used: <problem>`. Sync and weekly already
write that list as the `calendar_skipped` step. No new step kind.

## Rules (`src/domain/datacheck.ts`, pure, all problems joined with "; ")
- `undecodable_text`: the text holds U+FFFD, so it was not the UTF-8 it claimed.
- `json_malformed`: text that opens as JSON (`{`, or `[` then a JSON value) does not parse.
- `csv_shape`: under a header of 3+ plain names, rows with a different column count or an
  unbalanced quote; dates that do not exist; rows with no first field; a `*time*` column running
  backwards; a `*_pct` column outside 0 to 100.
- `price_table`: in an HTML table with unit price, quantity and total columns, a total that is not
  price × quantity.
- `bill_total`: a total due that is not the subtotal plus VAT or tax lines.
- `conflicting_deadlines`: lines with "due", "deadline" or "closes" that name two or more different
  days; the step asks the user which is right.

## Activity
`calendar_skipped` with one set-aside entry says "I set aside a calendar entry and didn't use it:
<problem>." Parser errors keep "I couldn't read N calendar events."

## Trap runner
`delivered` accepts an entry each job set aside by name in its trace. The report's actual column
says so, and `calendar_skipped` covers broken data and conflicting instructions.

## Owned files
`src/domain/datacheck.ts`, one call in `src/domain/calendar.ts`, the `calendar_skipped` case in
`public/ui/activity-words.js`, `scripts/trap.ts`, `tests/datacheck.test.ts`, `tests/trap.test.ts`,
`tests/trap-pack/RESULTS.md`.

## Tests
One per fixed pack file (06, 07, 10, 12, 13, 20) with its exact words; the parser drops the entry and
names it, and the feed sentence says why; sound CSV, JSON, bills, tables, one deadline, a log line
and short titles are not flagged; the default week and every persona week load with nothing
skipped or flagged.

## Out of scope
Recovering the good rows, duplicate ids, unit mixes and outliers beyond the rules above, store
listings, any model.
