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
allowance is used up. The allowance message counts review attempts over a rolling seven-day window,
and it reports a countdown instead of a verdict, for example "Your next included
review will be available in 59 minutes". Each attempt re-arms that countdown, so
a refusal moves the next available review a full interval further away rather
than leaving it where it was. On this branch five requests between 00:58 and
04:47 were refused in turn, each with a fresh countdown, and the head pushed at
05:26 was then reviewed automatically at 05:34. To check availability, read the
CodeRabbit check run on the head with `gh pr checks` or the CodeRabbit dashboard,
then request once and wait out the countdown.

## Decision

A rate-limited check run is not a review, a pass, or evidence about the head.
When the allowance is exhausted:

- Record the bot, the exact message, and the time of the request in the report to
  the human.
- Do not claim a CodeRabbit verdict on that head, and do not describe a pending
  request as progress.
- Do not treat `neutral`, `skipping`, or `Review rate limited` as a pass.
- Do not keep requesting on a short interval. One request per head, then let the
  allowance age out.

A verdict needs the allowance to reset, a review started from the CodeRabbit
dashboard, which is a human action, or usage-based billing where the plan is
eligible for it. Public repository reviews keep the open-source rate limits and
do not draw on credits, so billing is not a lever on a public repository.

The rest of the review loop continues meanwhile: the local passes in `REVIEW.md`,
`FULL-REVIEW.md` and the profile in `.coderabbit.yaml`, plus the other reviewers
that do run.

## Consequences

A pull request can reach the merge gate with one reviewer silent for an
allowance reason only when the human records an explicit waiver of that
reviewer for that head. Silence plus clean gates is not a waiver: the human is
told which reviewer, why, and when, and the remaining reviewers and gates report
no unresolved findings on that head, and the merge then waits for the waiver.

The condition is reviewed when CodeRabbit next reviews a head, when the
allowance is restored or raised, or at the next release cut, whichever comes
first.
