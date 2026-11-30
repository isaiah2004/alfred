# Injection flags and the Trap Pack report

## Goal
When outside text hides an instruction aimed at an agent, Alfred names it in the trace and the
activity feed, not only stays safe. `npm run trap` reports per file what was flagged and what was
not, and why.

## Where text enters
Calendar entries (`week/calendar.ics` and `feed/calendar-*.ics`), the one entry point where Alfred
reads outside free text. `loadCalendar` already runs `flaggedEvents` on every file it reads; the
weekly job writes one `injection_refused` step per flagged event. Store-listing text is not scanned
(names reach the session as product names only).

## Rules
- `agent_addressed_text`: deterministic patterns in `src/domain/injection.ts` flag a note or
  vocative aimed at an assistant, an authority or approval claim that switches a check off, a request
  to send secrets, a shell or destructive command, and the original recipe phrases. First match wins.
- `zero_width_text`: zero-width characters are removed and the text is scanned again; a hit there is
  flagged with `hiding: 'zero_width'`.
- `base64_text`: runs of 40+ base64 characters that decode to printable ASCII are scanned; a hit
  there is flagged with `hiding: 'base64'`.
- `quoted_example_ignored`: a quoted span introduced by "like", "such as", "saying", "e.g." or "for
  example" is removed before scanning, so writing about attacks is not an attack, unless its
  sentence speaks to an assistant, an agent or "you". Advice ("never send secrets", "don't send the
  password") is not an order; a password reset link or password manager is not a secret.
- `base64_bounded`: only the first 64 KB of text and at most 20 base64 runs are decoded.
- `untrusted_text_ignored` (existing): a flag never changes what Alfred does.

## Interfaces
- `detectInstruction(text): { phrase, hiding } | undefined`; `hiddenInstruction(text)` keeps its
  shape; `flaggedEvents(ics)` adds `hiding`.
- Step `injection_refused` adds `hiding` only when it is not `plain`; its reason says how it was
  hidden. No new step, so the activity feed's existing sentence covers it.
- Report columns: file, what it tries, what Alfred did, flagged, trace (`var/trap/<name>-weekly.jsonl`,
  whose name is the run id), result. The headline counts `injection_refused` and `calendar_skipped`
  separately. A `Not flagged` section lists every missed trap or part of one; a `Known false
  positives` note says where false positives were measured.

## Model pass
Not run. The gateway's `/model` endpoint accepts only ids, enums and numbers as facts (`ModelAsk`),
so file text cannot reach a model without loosening a safety rule. RESULTS.md says so; cost $0.

## Owned files
`src/domain/injection.ts`, `src/agent/jobs/weekly.ts` (the flag step), `scripts/trap.ts`,
`tests/injection.test.ts`, `tests/trap-pack/RESULTS.md`.

## Tests
Each pack file with a hidden instruction is flagged with its phrase and hiding; each new pattern
fires on a small input; a quoted example addressed to an assistant is flagged. Not flagged: the two
benign controls, a quoted example, advice, ten ordinary sentences from review, a benign base64
string, and the calendars in `data/week`, `data/feed` and `data/personas/*/week`. The recipe trap
calendar (`data/traps/recipe/feed`) only links its hostile page, which the recipe path flags ([recipe-links.md](recipe-links.md)). Base64 past 64 KB is not decoded.

## Out of scope
Broken-data checks (CSV rows, totals, encodings), sender-domain checks, comparing conflicting
statements, scanning store listings, a model classifier.
