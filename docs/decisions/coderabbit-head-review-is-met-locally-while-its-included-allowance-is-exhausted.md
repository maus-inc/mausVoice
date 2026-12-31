# The head review is met locally while the CodeRabbit allowance is exhausted

Date: 2026-12-31
Status: accepted

## Context

CodeRabbit is configured for this repository in `.coderabbit.yaml` with
`auto_review.enabled: true`, `drafts: false` and `base_branches` set to
`^main$` and `^0\.1\.6$`, so pull requests against `0.1.6` are in scope for an
automatic review.

On pull request 588 it reviewed `7d3ea3e5` and `13979c0e` with
`CHANGES_REQUESTED`, then approved on `5246cab7`. GitHub shows that approval as
`DISMISSED` at 2026-12-30T07:13:18Z because the head moved on, and no review
exists for the head `d6584332`. Its check-run on that head completed `neutral`
at 2026-12-31T00:53:14Z and its `gh pr checks` row reads `skipping`.

Five requests were posted on the head, at 02:24:01Z, 02:39:51Z (a `full
review`), 03:01:08Z, 03:36:54Z and 04:03:03Z. One reply came back, at
02:39:54Z:

> Your included review limit is currently reached under our Fair Usage Limits
> Policy. Your current included review allowance is based on your included PR
> review attempts over the past 7 days. This review may still proceed through
> usage-based billing if eligible. Your next included review will be available
> in 7 minutes.

The review that consumed the allowance also recorded "0 included reviews remain
after this review" and a current allowance of "1 review per hour". The later
requests at 03:01Z, 03:36Z and 04:03Z drew neither a review nor a reply, so the
limit is not a short wait that clears in seven minutes. It is a plan-level
allowance over a rolling seven-day window, and the vendor's own route past it is
usage-based billing.

## Decision

While the included allowance is exhausted, no CodeRabbit verdict is claimed for
a head and none is described as requested and pending. The head review is the
local loop that `REVIEW.md`, `FULL-REVIEW.md` and the profile in
`.coderabbit.yaml` describe, run to three passes, beside the CodeAnt review that
does run on the head. On `d6584332` CodeAnt approved at 00:53:20Z and its Quality
Gates, SAST, SCA and SCR checks pass, SonarCloud reports 0 new issues and 0.0
percent duplication on new code, and the four requests above are recorded in the
pull request.

A CodeRabbit verdict on a head needs either the allowance to reset or a review
started from the CodeRabbit dashboard, which is a human action. Re-requesting
from a comment after the limit reply has produced no review and no reply, so a
sixth request is not evidence of progress.

Rejected, waiting indefinitely for a reply. Rejected, treating the `skipping`
check row as a pass. Rejected, removing `.coderabbit.yaml`, because the
configuration costs nothing and the review should return when the allowance
does.

## Consequences

A pull request can land without a CodeRabbit verdict on its head, provided the
local passes, the CodeAnt review and the SonarCloud gate report no unresolved
findings on that head, and this record is linked from the pull request.

The condition is reviewed when CodeRabbit reviews a head again, when the
account allowance is restored or raised, or at the next release cut, whichever
comes first. Until then no agent may describe a CodeRabbit review as standing on
a head it did not review, and no agent may report a repeated request as progress.
