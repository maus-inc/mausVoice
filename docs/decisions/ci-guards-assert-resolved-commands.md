# The CI shell guards assert on resolved commands, not on literals

Date: 2026-12-30
Status: accepted

## Context

`scripts/ci/release-shell-contracts.test.mjs` and `scripts/ci/pr28-contracts.test.mjs`
read the workflow YAML as text and assert on what each job runs. Text matching let
real defects through, and the 236 remediation found six of them.

- A path was compared as written, so a step running a script out of a checkout
  mounted at another directory passed a check that meant to cover it.
- A step without a `name:` was skipped, because the reader keyed on the name.
- A release-environment match searched the whole file, so a match in one job
  satisfied a check about another job.
- `secrets['NAME']` reads the same secret as `secrets.NAME`, and a check for the
  dotted form alone passed a fork-unguarded job.
- A checkout named through a workflow variable was treated as naming a fixture,
  so the script it provides was never scanned.
- `--help` anywhere in a line counted as a probe, which hid a real `gitleaks
  detect` scan behind the word.

## Decision

Each guard resolves the value it asserts on before comparing, and each fix landed
with a case that fails without it. A step is identified by its resolved `run` or
`uses` body rather than by its `name:`. A release-environment claim is bounded to
the job that declares it. Secret reads are matched in both syntaxes. A checkout is
resolved through the variable that names it. A `--help` probe counts only at the
command position of the line it appears on.

Suppressions were rejected. Each hole was closed in the reader, so every guard that
shares the reader benefits.

## Consequences

The readers are longer and carry comments naming the defect each branch exists for.
A new guard must assert on a resolved value, and a literal comparison in these
files is a regression rather than a shortcut.
