# Secret scan reads its policy from the live protected branch

Date: 2026-12-28
Status: accepted

## Context

`Gitleaks updater-key scan` failed on every pull request based on `0.1.6` with
`The process '/usr/bin/git' failed with exit code 1` in `Checkout trusted scanner
policy`, and every later step then failed with `working directory .../scan-target.
No such file or directory`.

The step resolves the trusted policy ref from the pull request base. The base
`0.1.6` was not in its allowlist, so it fell back to `arena/0.1.6-consolidation`.
That branch no longer exists:

```
gh api repos/maus-inc/mausVoice/branches/arena/0.1.6-consolidation  -> 404
gh api repos/maus-inc/mausVoice/rulesets/<integration> --jq .conditions.ref_name.include
  -> ["refs/heads/main", "refs/heads/0.1.6"]
```

The same run passed on `a4b5d08b`, before the base merge brought the current
workflow in. The rename from `arena/0.1.6-consolidation` to `0.1.6` reached the
live ruleset and the workflow's documentation, and missed the workflow's
allowlist, the checked-in ruleset copy and the assertion that reads it.

## Decision

- The base added `0.1.6` to the resolver's allowlist in `47b9c2fc`, which is
  what makes a pull request based on `0.1.6` read its own base commit.
- This branch removes the dead ref from the fallback too.
  `.github/workflows/secret-scan.yml` allows `main|0.1.6` as a base, and the
  fallback for any other base reads `0.1.6`. Both are protected branches, so the
  policy still comes from a ref the pull request cannot write. The push path
  stays fail closed on an all-zero `before`, so it never falls back.
- `scripts/ci/rulesets/branch-protection.json` and
  `scripts/ci/repo-protection.test.mjs` name `refs/heads/0.1.6`, so the checked-in
  record matches the applied ruleset.
- `scripts/ci/release-shell-contracts.test.mjs` reads the fallback branch out of
  the workflow and asserts it is one of the protected branches, instead of
  matching the old branch name.

## Consequences

A branch rename is a change to every place that names the branch as an input, not
only to the ruleset. Search the workflow directory and `scripts/ci/rulesets/` for
the old name before declaring the rename done.

A pull request based on the renamed branch reads its own base, so it can pass while
the fallback is still stale. A pull request whose base is not on the allowlist reads
the fallback instead, and a stale fallback fails its required check with no change
in that pull request to blame. Update the fallback in the same change that renames
the branch, and treat a fallback ref that returns 404 as that defect.
