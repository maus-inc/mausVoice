# The CodeRabbit re-review of a finished branch is accepted as unavailable while the seat allowance is contended

Date: 2026-12-31
Status: accepted

## Context

CodeRabbit reviewed this branch twice on 2026-12-30, at 10:28 on `b6c76e5` and at
11:29 on `1c8a6bb`, and every finding from both reviews is fixed on the current
head with all review threads resolved. The head then moved on, and CodeRabbit has
not reviewed the finished work.

Its included allowance cannot currently pay for that review. The policy it links
from every refusal says each limit is a rolling allowance, that reviews become
available as earlier ones age out, and that the refill rate falls to one review
per hour once a developer seat has 60 or more delivered reviews in the past seven
days. The bot's own replies on this pull request state the position directly:

- `2026-12-30T10:08:39Z`: "Your next included review will be available in 9 minutes."
- `2026-12-31T03:25:55Z`: "Your next included review will be available in 27 minutes."
- `2026-12-31T05:03:41Z`: "Your next included review will be available in 58 minutes."
- `2026-12-31T06:02:19Z`: "Your next included review will be available in 15 seconds."

The allowance is held per developer seat and shared by every pull request that
seat touches, and this account has several open pull requests at once. The
contention is observable: at `06:02:34` the hourly slot opened, a request from
this branch at `06:02:19` was refused as four seconds early, and pull request
#595 received a full CodeRabbit review at `06:10:22`. The refill is real and it
is being spent elsewhere.

Retrying is not neutral. Each refusal is answered with the same message and the
refill rate is derived from recent review attempts, so repeated requests do not
improve the odds and they add noise to the pull request.

## Decision

Accept that CodeRabbit cannot review this head on demand, and record the gap with
its evidence rather than leaving the dismissed review unexplained. The work is
covered by two independent signals that did run on the head: CodeAnt's review,
which is `APPROVED` on `25c48ad`, and SonarCloud's gate, which passed with zero
new issues and zero annotations. The human decision that lifts the gap is one of
two: enable usage-based reviews for the seat in the CodeRabbit dashboard, which
its refusals name as the way an over-limit review can still proceed, or ask for
the review in a window when the other pull requests on this seat are quiet.

Rejected: pushing empty commits to trigger automatic attempts, because a push
spends the same shared allowance and moves the head that the review is meant to
cover. Rejected: requesting on every push, because the refusals state that the
allowance does not depend on the current push.

## Consequences

A reader can see why the head carries no CodeRabbit assessment, and the review
that exists is neither hidden nor presented as current.

The gap closes the moment a slot frees or usage-based reviews are enabled, and
the next agent that finds this pull request blocked by a bot review can read this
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
