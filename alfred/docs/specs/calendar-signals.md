# Calendar signals

Goal: turn calendar dates into explainable weekly grocery quantities.

Inputs: iCalendar text, shared CalendarEvent and Need values, week start and
household size. Outputs: parsed events and skipped reasons, adjusted needs and
Adjustment records, and sorted upcoming occasions.

Rules: away_pause_perishables counts unique away dates in the seven-day week,
rounds quantities up and drops zero quantities. guests_scale_up then scales
pantry and diet perishables by guest person-days over household person-days.
Wishlist and gift needs stay unchanged. All-day DTEND is exclusive; dates use
UTC only. Malformed events are skipped independently; summaries remain data.

Owned files: data/week/calendar.ics, src/domain/calendar.ts,
tests/calendar.test.ts, docs/specs/calendar-signals.md (all under alfred/).

Tests: sample and folded parsing, malformed event isolation, away reduction and
full-week removal, guest scaling, protected sources, outside-week and empty
calendars, overlapping trips, rule ordering, and occasion window boundaries.

Out of scope: file loading, recurrence expansion, timezone conversion and gifting.
