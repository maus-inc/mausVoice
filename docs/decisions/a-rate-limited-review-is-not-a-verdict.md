# A rate-limited review is not a verdict

Date: 2026-12-31
Status: accepted

## Context

CodeRabbit reports two different outcomes that both look like a completed check
run. A real review ends with `success` and a review carrying findings or none. An
exhausted included allowance ends with a check run titled `Review rate limited`,
every review step marked `Skipped`, and a reply comment quoting the Fair Usage
Limits Policy. The `gh pr checks` row for the second reads `neutral`.

Two causes produce a missing review on a stacked pull request, and they need
different responses. The base branch may be absent from
`auto_review.base_branches` in `.coderabbit.yaml`, which
`coderabbit-reviews-every-stacking-base.md` covers. Or the author's included
allowance is used up. The allowance message states the current rate, for example
one review per hour over a rolling seven-day window, and each new request
re-anchors that window rather than advancing it, so repeated requests do not
converge on a review.

## Decision

A rate-limited check run is not a review, a pass, or evidence about the head.
When the allowance is exhausted:

- Record the bot, the exact message, and the time of the request in the report to
  the human.
- Do not claim a CodeRabbit verdict on that head, and do not describe a pending
  request as progress.
- Do not treat `neutral`, `skipping`, or `Review rate limited` as a pass.
- Do not keep requesting on a short interval. Each request re-anchors the window.

A verdict needs the allowance to reset, usage-based billing, or a review started
from the CodeRabbit dashboard, which is a human action. The rest of the review
loop continues meanwhile: the local passes in `REVIEW.md`, `FULL-REVIEW.md` and
the profile in `.coderabbit.yaml`, plus the other reviewers that do run.

## Consequences

A pull request can reach the merge gate with one reviewer silent for an
allowance reason, provided the human is told which reviewer, why, and when, and
the remaining reviewers and gates report no unresolved findings on that head.

The condition is reviewed when CodeRabbit next reviews a head, when the
allowance is restored or raised, or at the next release cut, whichever comes
first.
