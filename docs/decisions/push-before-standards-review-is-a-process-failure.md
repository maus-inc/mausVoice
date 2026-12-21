# Pushing a head before the standards receipt is a process failure

## What happened

A head was pushed to `origin` without:

- the pre-push standards receipt (`node scripts/ci/standards-review.mjs prepare` and `pre-push`),
- the complete verification gate on the final tree,
- the PR body check against the new head.

The push was made because the user asked to get the local work to the remote. The
user did not ask to skip the review protocol, and `AGENTS.md` requires it before every push.

## Root cause

- The lefthook pre-push job, which runs the standards review, was not installed in the
  working copy. `.git/hooks` held only the repository's `commit-msg` script.
- Installing lefthook would have replaced that `commit-msg` script, so the install was skipped.
  Nothing else stopped the push.
- The push was treated as a transport step rather than as a gated release action.

## What the next agent should do

1. Before any push, run `node scripts/ci/standards-review.mjs prepare <base>` and fill every
   CS row in `receipt.md` from evidence, or report the gap.
2. Run `node scripts/ci/standards-review.mjs pre-push origin` with the outgoing ref line on stdin.
   Restore `receipt.md` from `last-review.md` if it was renamed, before the real hook runs.
3. Run the verification gate on the exact head.
4. Push.
5. After the push, once the PR exists (including after a first push), paste `last-review.md` into the PR description's verification gate.
