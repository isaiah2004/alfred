# What Alfred did

Goal: `/m#activity` shows the trace the way a customer reads it, as the checklist from the customer UI spec (`docs/specs/ui-customer.md`). It has a "WHAT I DID · N STEPS" header, green check boxes with one plain sentence each, "+N earlier" to show older rows, a turning dashed box for a run still in progress, and a peach dashed box for a pick waiting for you. A small "Details for nerds" link at the bottom leads to `/classic`, which stays as it is.

## Interfaces

- `public/ui/activity-words.js` is pure and has no DOM:
  - `activitySteps(events, { runs, asks, running })` returns `[{ text, state }]`, oldest first. `state` is one of `done`, `bad`, `ask` or `wait`.
  - `runSentence(run)` turns one `/api/timeline` run into a sentence, or `null`.
  - `openPicks(week)`, `thing(id)` and `when(ts, days)` are helpers.
- Inputs:
  - `events` are the bus events the page already holds: `/api/events` plus the live stream.
  - `runs` are `/api/timeline` runs. They fill in only the time before the oldest event.
  - `asks` come from the week's open picks.
  - `running` holds the run ids from `/api/status`.
- `public/ui/mobile-activity.js` has `activityView` (rewritten) and `rulesView` (unchanged). `mobile.js` is not touched.

## Rules

- `plain_words`: each step title, store reply, approval and alarm is mapped to a first-person sentence. Anything unmapped, such as policy allows, intents, budgets and a new rule id, is left out, never shown raw. No job names, tool names, seq numbers, hashes or rule ids appear.
- `said_once`: a sentence said again, such as the half-hourly price check, is kept once, at its latest place.
- `searches_summed`: a run's price searches become one line, "I checked prices for N wishlist items at Store", placed before what they found.
- `asks_while_open`: "I'm waiting for your pick on X" appears only while the week waits for approval and the pick has nothing chosen.
- `safety_plain`: safety events each get their own plain line.
  - A `trace.policy` with verdict `deny` says "I stopped a step that broke your safety rules". When it carries a tripwire kind, it uses that kind's line instead.
  - A verdict of `needs_approval` says "I held a step back until you approve it".
  - An `injection_quarantine` denial, an `injection` tripwire, or any step whose title or rule names injection says "I left a product out: its listing had a hidden instruction."
  - A store reply that was refused or aborted is not told again as a store that didn't answer.
  - `request_refused` says "I refused a request that broke a rule".
  - `kill_requested` says only "You turned Alfred off". Each run that `run_finished` reports as killed says it stopped.
  - `kill_failed` says "Turning Alfred off didn't fully go through".
- `runs_finish`: a `run_finished` event is told through `runSentence` when the run failed or was killed, or when the run said nothing else.
- `missing_is_quiet`: missing `data`, amounts or names never print "undefined". A row is left out, or it reads "store" or "something". Lookups use `Object.hasOwn`.
- `timeline_fills_gaps`: timeline runs are fetched once at start, then at most once a minute. After a failure the wait doubles, up to 16 minutes. Only runs older than the oldest held event are summed up, and quiet syncs are skipped.
- `toggle_without_redraw`: "+N earlier" toggles a class and remembers the choice in `ctx.open`.

## Owned files

- `public/ui/activity-words.js`
- `public/ui/mobile-activity.js`
- `public/ui/mobile-activity.css`
- `tests/activity-words.test.ts`
- One `<link>` line in `public/ui/mobile.html`

## Tests

`tests/activity-words.test.ts` checks:
- the plain sentences and the absence of internal words;
- that repeats are kept once;
- the in-progress step;
- the timeline summary;
- the safety lines, including injection;
- `run_finished`;
- unknown types, missing data and an empty list;
- names, days and open picks.

## Out of scope

- Desktop.
- Server changes.
- A longer event history than the 300 events the server keeps.
