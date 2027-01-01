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

## Update 2026-12-31, head `81b0ce78`

The pause was cleared and the review still did not arrive on request.

The check run for `81b0ce78` reads `completed/skipped` with the title `Review
paused`, last updated at `21:34:34Z`. A resume request at `22:43:11Z` was
acknowledged at `22:43:30Z` with a confirmation that automatic reviews would
resume for this pull request. Three review requests followed, at `22:46:32Z`,
`23:01:35Z` and `23:10:20Z`, the last one containing only the tag. None produced a reply, a review or a new check suite.
Asking GitHub to add the app as a requested reviewer was accepted by the API and
added nothing, because an app is not a reviewer account.

The silence is the seat, not this branch. Apart from the `06:10:22Z` review of
#595 recorded above, no open pull request received a CodeRabbit review between
`02:28:52Z` on #592 and the last request at `23:10:20Z`, and the refusal this
record paraphrases names 109 review attempts in seven days against an allowance
of one review per hour.

The two human actions that lift it are unchanged: enable usage-based reviews in
the CodeRabbit billing settings, or ask for the review in a window when the seat
is quiet. Until one of them happens this branch carries no CodeRabbit assessment
of its final diff. The reviews it does carry are from `f445ce81` and `18d194cd`,
both superseded, with every finding fixed and every thread resolved. CodeAnt is
`APPROVED` on `81b0ce78` and SonarCloud's gate passed there with zero new issues,
so the head is not unreviewed, it is unreviewed by that one bot.
