# Push a head only after its standards receipt and verification gate pass

Date: 2026-12-01
Status: accepted

## Context

A head was pushed to `origin` before the pre-push standards receipt existed, before the
complete verification gate ran on the final tree, and before the PR body was checked
against the new head. The push was treated as a transport step, not as a gated release
action. The cause was that the lefthook pre-push job, which runs the standards review,
was not installed in the working copy. Installing lefthook would have replaced the
repository's `commit-msg` hook, so the install was skipped, and nothing else stopped the
push.

## Decision

Before any push, in this order:

1. Run `node scripts/ci/standards-review.mjs prepare <base>` and fill every CS row in
   `receipt.md` from evidence, or report the gap.
2. Run `node scripts/ci/standards-review.mjs pre-push origin` with the outgoing ref line
   on stdin. If it renamed `receipt.md` to `last-review.md`, restore it before the real
   hook runs.
3. Run the verification gate on the exact head.
4. Push.
5. After the push, once the PR exists (including after a first push), paste
   `last-review.md` into the PR description's verification gate.

Steps 1 to 3 gate the push. Step 5 records the result after it, and cannot be done
before a PR exists.

## Consequences

The receipt and the gate are checked against the exact head that is pushed, so a
reviewer can trust the recorded evidence. The cost is a longer pre-push run, and a head
cannot be sent to a shared branch as a quick sync. Any tool that pushes on the agent's
behalf must go through the same gate.
