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
