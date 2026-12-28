# Repository protection for #481

Applied on 2026-12-12 with repository rulesets. The source of truth is
`scripts/ci/rulesets/`; `scripts/ci/apply-repo-rulesets.sh` applies it
idempotently, and `scripts/ci/repo-protection.test.mjs` keeps the JSON honest.

## Branch ruleset

Name: `Protect integration branches` (id `29369366`)

Targets: `refs/heads/main`, `refs/heads/0.1.6`

The ruleset protected `refs/heads/arena/0.1.6-consolidation` until 2026-12-28.
The consolidation branch is retired and 0.1.6 carries the integration work, so
the target moved with it. PR #576 still targets the retired branch and is
therefore no longer covered by this ruleset. That consequence is recorded in
`docs/decisions/481-ci-cd-security-hardening.md` and the pull request that
retargeted the ruleset.

Enforcement: active. Bypass actors: none, so administrators are subject too.

Rules:

- deletion blocked;
- non-fast-forward (force push) blocked;
- pull request required: one approving review, code-owner review, stale
  reviews dismissed on push, approval required after the last push, and all
  review threads resolved;
- required status checks, strict (the branch must be up to date):
  `Gitleaks updater-key scan`, `Changed-code audit`, `Review dependency
  changes`, `Full-diff coding standards review`, `Body and visual evidence`.

Path-filtered workflows (`Build Desktop`, `Lint Desktop`, `Test Desktop Unit`,
`Test Desktop Integration`, `Test Docs`, `Verify Vendored Skills`, `NPM Security
Checks`, `Rust Security`) are deliberately not required. A change outside their
paths leaves them pending, which would block the pull request forever.

## Tag ruleset

Name: `Protect release tags` (id `29369367`)

Targets: `refs/tags/v*`, `refs/tags/mausVoice-v*`, `refs/tags/desktop-v*`

Enforcement: active. Bypass actors: none.

Rules: deletion blocked; update blocked, so even a fast-forward move to a descendant commit is rejected.

## Tag creation ruleset

Name: `Restrict release tag creation` (id `29372551`)

Targets: the same `refs/tags/v*`, `refs/tags/mausVoice-v*`,
`refs/tags/desktop-v*` patterns.

Enforcement: active. Rule: creation blocked.

The only bypass actor is the release identity, `@Owie6789` (user id
`151057755`), with `bypass_mode: always`. The bypass lives in a separate
ruleset because a ruleset bypass applies to every rule in that ruleset. The
`Protect release tags` ruleset keeps update and deletion blocked with no
bypass, so even the release identity cannot move or delete a protected tag.

## Apply or verify

```bash
# Apply (idempotent: updates by name, creates when absent)
scripts/ci/apply-repo-rulesets.sh maus-inc/mausVoice

# Verify the active rulesets
gh api repos/maus-inc/mausVoice/rulesets \
  --jq '.[] | "\(.id) \(.name) \(.target) \(.enforcement)"'
gh api repos/maus-inc/mausVoice/rulesets/29369366 --jq '.rules'
gh api repos/maus-inc/mausVoice/rulesets/29369367 --jq '.rules'
gh api repos/maus-inc/mausVoice/rulesets/29372551 --jq '.rules, .bypass_actors'
```

## Why this is the control

A workflow check can be skipped, renamed, or removed by the change it judges.
The ruleset is repository state, evaluated by GitHub before a merge or a ref
update, so it does not depend on the pull request's own workflow files. It is
the only control here that survives a change to `.github/workflows/`.
