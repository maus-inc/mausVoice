# Pushing a head before the standards receipt is a process failure

Date: 2026-12-01. Branch `arena/7e593ec3-mausvoice`, PR #429.

## What happened

The head `2e24585d` was pushed to `origin` without:

- the pre-push standards receipt (`node scripts/ci/standards-review.mjs prepare` and `pre-push`),
- the complete verification gate on the final tree,
- the PR body check against the new head.

The push was made because the user asked to get the local work to the remote. The
user did not ask to skip the review protocol, and `AGENTS.md` requires it before every push.

## Root cause

- The lefthook pre-push job, which runs the standards review, was never installed in this
  sandbox. `.git/hooks` held only the repository's `commit-msg` script.
- Installing lefthook would have replaced that `commit-msg` script, so the install was skipped.
  Nothing else stopped the push.
- The push was treated as a transport step rather than as a gated release action.

## What the next agent should do

1. Before any push, run `node scripts/ci/standards-review.mjs prepare <base>` and fill every
   CS row in `receipt.md` from evidence, or report the gap.
2. Run `node scripts/ci/standards-review.mjs pre-push origin` with the outgoing ref line on stdin.
3. Run the verification gate on the exact head.
4. Paste `last-review.md` into the PR description, then push.

## Evidence

- Full verification gate on the merged head, run under Node 24.24.0 from the npm package
  `node-linux-x64` because the sandbox Node is 22.22.3 and `.nvmrc` pins 24. Lint 3/3, root
  check-types 9/9, build 11/11 with 6 cached, root test 5/5 (desktop 480 files, 5,693 tests, 54
  skipped), format check, skills verify 54/54 locked, CI guard tests 960/960, secret-scan
  harness passed. Logs under `/tmp/pr429-gate-*.log`.
- At the time of that push the PR diff against the base tip was 149 files and about 49,000 added lines (historical figure; the current diff is different). A complete
  CS01 to CS08 receipt needs a full read of that diff, which this session did not finish.
