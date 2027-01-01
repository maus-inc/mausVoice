# A contended CodeRabbit allowance is recorded, not retried

Date: 2026-12-31
Status: accepted, corrected 2027-01-01

## Context

CodeRabbit's included allowance is a rolling allowance held per developer seat
and shared by every pull request that seat touches. A review becomes available
as earlier ones age out, and the refill rate falls to one review per hour once a
seat has 60 or more delivered reviews in the past seven days. Every refusal
names the wait and links the same policy.

Contention is observable rather than theoretical on a busy seat. The hourly slot
can open between two requests, and another pull request on the same seat can
spend it first. The branch that prompted this record waited several slots that
way.

Retrying is not neutral. Each refusal is answered with the same message, and the
refill rate is derived from recent review attempts, so repeated requests do not
improve the odds and they add noise to the pull request. Pushing an empty commit
to trigger an automatic attempt spends the same shared allowance and moves the
head the review is meant to cover.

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

The gap this record described is closed for the branch it was written on.
CodeRabbit reviewed that head once the allowance aged out, and every finding from
that review is fixed on a later head.

The durable part is the mechanism above. Per-head evidence for one pull request,
such as which request was refused at what time and which head carries the review,
belongs in that pull request's description, not in this record.

## Consequences

A reader can see why a head may carry no CodeRabbit assessment, and the review
that exists is neither hidden nor presented as current.

The gap closes the moment a slot frees or usage-based reviews are enabled, and
the next agent that finds a pull request blocked by a bot review can read this
record instead of spending an hour rediscovering the rolling-window behaviour.
