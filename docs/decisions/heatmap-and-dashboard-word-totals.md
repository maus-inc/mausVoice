# Heatmap and dashboard word totals share one floor, not one counter

Date: 2026-12-29
Status: accepted

## Context

Issue #590 area 5 reported a dashboard lifetime total of 114 words beside a
heatmap tooltip of 128 words for the same day. A day cannot exceed the lifetime
total when both describe the same usage, so the two read as contradictory.

The two figures come from different tables:

- The dashboard cards read `user_profiles.words_total` and
  `user_profiles.words_this_month`. The live meter increments them in the same
  transaction that records a live usage event (`record_usage_words_in_transaction`).
- The heatmap reads `daily_word_activity`, repaired by `backfill_missing_transcriptions`
  from saved transcriptions that never produced a live event, such as an import
  or a transcript filled in after an empty insert.

The backfill deliberately leaves the profile counters alone. Pre-ledger history
is already counted in those counters, so adding backfilled rows to them would
count that history twice. That is why the existing test
`backfill_skips_remote_and_failed_rows_and_does_not_repeat_totals` asserts the
counters stay flat while the chart grows.

## Decision

The daily ledger is the authoritative local record. The displayed profile totals
take the larger of the stored counter and the ledger sum, and never add the two:

- `words_total = max(user_profiles.words_total, SUM(daily_word_activity.word_count))`
- `words_this_month` follows the same rule against the current month's ledger sum.
  A stored month that is not the current month is replaced with the ledger's
  current-month sum, because the stored figure describes a month that has ended.

This is applied where the dashboard reads the profile, in `user_get_one`, through
`ledger_word_floor` and `floor_profile_totals` in `daily_activity_queries.rs`.

## Consequences

- A heatmap day can no longer exceed the lifetime total, and a day in the
  current month can no longer exceed the current-month total. A day from an
  earlier month is bounded by the lifetime total alone, because the
  current-month total does not cover it. The reported 114 against 128 becomes
  128 against 128.
- Pre-ledger history already in the profile counter is preserved, because the
  rule takes the maximum rather than summing.
- The stored counters are unchanged; the floor is a read-time display rule. A
  later live increment still applies to the stored counter and the ledger alike,
  so the floor keeps holding.
- If a future change makes one figure authoritative over the other, it replaces
  this rule rather than layering a second one on top.
