# CodeRabbit reviews every branch that work is stacked on

Date: 2026-12-26
Status: accepted

## Context

`.coderabbit.yaml` restricted `auto_review.base_branches` to `^main$` and the arena
consolidation branch. CodeRabbit therefore reported "reviews are disabled for this base
branch" on every pull request stacked on `0.1.6`, which is where feature work lands while
the release branch is the integration point. The list is maintained per stacking base:
the consolidation entry arrived the same way, by adding it when stacked work on that base
needed review coverage.

## Decision

`^0\.1\.6$` joins `auto_review.base_branches`. A branch that work is stacked on is a base
CodeRabbit has to review. Leaving it off that list does not skip one review, it removes
review coverage from every pull request based on the branch, and nothing fails when it
happens.

## Consequences

Adding a stacking base is a change to `.coderabbit.yaml`, not to the pull requests based
on it. When a new integration branch becomes the place feature work is cut from, add it
to the same list in the pull request that introduces the branch.
