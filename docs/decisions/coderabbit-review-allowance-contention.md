# A contended CodeRabbit allowance is recorded, not retried

Date: 2026-12-31
Status: accepted, corrected 2027-01-01

## Context

CodeRabbit's included allowance is a rolling allowance held per developer seat
and shared by every pull request that seat touches. The bot's refusal message
says the allowance is based on review attempts over the past seven days, and the
refill rate drops once a seat crosses the threshold its plan defines: 60
delivered reviews in seven days on the Essentials band, and higher counts on
Team and Advanced, where the same one-per-hour rate applies from a larger
volume. The exact bands are per plan and live in the Fair Usage Limits Policy
the refusal links, so this record names the mechanism and not a number that only
one plan uses.

Contention is observable rather than theoretical on a busy seat. The hourly slot
can open between two requests, and another pull request on the same seat can
spend it first. The branch that prompted this record waited several slots that
way.

Retrying makes the wait longer. The refusal counts review attempts and reports
the countdown to the next slot, so every request re-arms that countdown from the
moment it arrives. On this branch refusals at `00:58Z`, `01:58Z`, `03:01Z` and
`04:47Z` each answered with a fresh wait, which is why
`a-rate-limited-review-is-not-a-verdict.md` now states the same mechanism. A
burst of retries therefore delays the review it is trying to obtain and adds
noise to the pull request. Pushing an empty commit to trigger an automatic
attempt spends the same shared allowance and moves the head the review is meant
to cover.

## Decision

When the allowance is contended, record the gap with its evidence rather than
leaving a dismissed review unexplained, and do not request again until a slot is
likely free. The evidence is the bot's own message, its timestamp, and the check
run state on the head.

The human levers are the ones the refusals name: enable usage-based reviews where
the plan is eligible for it, or ask for the review in a window when the other
pull requests on the seat are quiet. A public repository stays on the
open-source limits, so credits are not a lever there.

## Correction, 2027-01-01

The gap this record described closed on head `36f2f339`, which CodeRabbit
reviewed once the allowance aged out. Every finding from that review is fixed on
a later head.

The durable part is the mechanism above. Per-head evidence for one pull request,
such as which request was refused at what time and which head carries the review,
belongs in that pull request's description, not in this record.

## Consequences

A reader can see why a head may carry no CodeRabbit assessment, and the review
that exists is neither hidden nor presented as current.

The gap closes the moment a slot frees or usage-based reviews are enabled, and
the next agent that finds a pull request blocked by a bot review can read this
record instead of spending an hour rediscovering the rolling-window behaviour.
