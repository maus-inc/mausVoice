# The DeepSource Analysis check is accepted as skipped while the account quota is exhausted

Date: 2026-12-31
Status: accepted

## Context

`.deepsource.toml` configures DeepSource as a second static analyzer beside
SonarCloud. On a pull request it publishes a `DeepSource: Analysis` check, and
the branch expects a result from it.

That check reports `skipped` on every head of this branch. The check run carries
its own reason, which is the authoritative evidence:

```
Analysis quota is exhausted.
Your current Analysis quota has been exhausted. Upgrade your subscription plan to
increase your Analysis quota.
```

A quota belongs to the DeepSource account, not to the code, so no change
in this branch can lift it. It is also not a sandbox limit: DeepSource
checks out the code and runs the analysis on its own infrastructure, then
publishes the result to the pull request, so the reason above is that
account state rather than anything this branch controls.

The repository already carries a local analyzer that answers the same question
for a diff. Its enforced form is the pull request step `pnpm run fallow:audit`
(`fallow audit --gate new-only --skip architecture --base <base>` in
`.github/workflows/fallow.yml`), and it reports introduced findings only, so
inherited debt in a touched file does not mask a new defect. The form quoted in
the verification gate drops `--skip architecture`, so it is the stricter manual
step rather than the one CI runs. Running `fallow audit --gate new-only --base
<base>` by hand is therefore a superset of what the workflow checks.

## Decision

Accept the skipped check for this branch, and substitute the local analyzer with
its result recorded in the pull request verification gate. Rejected: waiting for
a quota reset with the branch frozen, because the wait does not depend on any
change here, and rejected: disabling the check or editing `.deepsource.toml`,
because a skipped check that everyone knows about is honest and a disabled one
is not.

The substitute runs on every head before a push:

```bash
node_modules/.bin/fallow audit --gate new-only --base <base-tip>
```

The base must be the pull request's base tip, and the result below records the
tip it was taken at. `--base` compares against the merge base of that ref, so an
older ref widens the audit: it includes work already merged into the base branch
after that ref and counts it as introduced, which can fail the gate on code this
branch never wrote. An earlier revision of this record quoted `a5bb393f`, 50
commits behind the base tip, and the audit then compared 120 changed files
instead of this branch's 51, so its result answered a broader question than the
one the gate asks.

Its result with `--base da9e70530faef6b1d96d5a988f311d48b220c3cc` is `verdict: pass`, `audit-verdict: pass`,
with `dead_code_introduced 0`, `complexity_introduced 0`,
`duplication_introduced 0`, `styling_introduced 0` and
`diff_risk_introduced 0`. The run before this branch's last two fixes
reported `dead_code_introduced 1` and `complexity_introduced 1`, both in
files this branch wrote, and both were fixed rather than suppressed, so
the gate does catch real work.

The substitute is not equivalent to the DeepSource ruleset. It does not run
DeepSource's own analyzers or its secret and anti-pattern batteries, so a
DeepSource-only rule can still fire on this branch once the quota returns. That
is the cost being accepted, and it is stated in the pull request rather than
hidden behind a green check.

## Consequences

The branch can be reviewed and merged on evidence that exists, and a reader can
see exactly which analyzer did not run and why.

The gap closes by itself on a plan with Analysis quota, or on a later branch
after a reset, and the next person to see a `skipped` DeepSource check on this
repository can read this record instead of re-deriving the cause.
