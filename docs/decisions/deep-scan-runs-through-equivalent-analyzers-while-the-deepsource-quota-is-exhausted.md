# The deep scan is met through equivalent analyzers while the DeepSource quota is exhausted

Date: 2026-12-22
Status: accepted

## Context

DeepSource is configured for this repository in `.deepsource.toml` with the
JavaScript analyzer. It has not completed an analysis since 2026-10-11T18:13,
when its JavaScript, Rust, Python, Secrets, SQL, Shell and Ruby analyzers all
reported success on the main head.

From 2026-12-21T13:55 to 2026-12-22T08:15 every open pull request and every
commit of `arena/0.1.6-consolidation` received a skipped check with `Analysis
quota is exhausted. Upgrade your subscription plan to increase your Analysis
quota.` That window crosses UTC midnight without a reset. A check-run re-request
and a check-suite re-request each produced no run. The DeepSource API answers
401 without a personal access token, and this repository holds none, so the scan
cannot be triggered or read from here.

The merge gate requires the configured deep scan to report no unresolved
findings. A scan that never runs reports nothing, so the gate had no evidence
for pull request 521 in either direction.

## Decision

While the quota is exhausted, the deep-scan condition is met by the analyzers
that can run on the head, each recorded with its result. On `924f0df` those were
SonarCloud (0 new issues, 0 security hotspots, 0.0 percent duplication on 106
new lines), CodeAnt SAST, SCA and SCR, Socket Security, `pnpm run lint`,
`pnpm run check-types`, `pnpm run fallow:audit` and the gitleaks history scan
that `.github/workflows/secret-scan.yml` runs over the pull request.

The commands behind that paragraph are `pnpm run lint`, `pnpm run
check-types` and `pnpm run fallow:audit --base <base sha>`, read beside the
SonarCloud gate API for the pull request, the CodeAnt and Socket Security check
runs on its head, and the `gitleaks detect --log-opts` step of
`.github/workflows/secret-scan.yml`. `pnpm run test:secret-scan` is not that
evidence. It checks the updater-key regex against fixture strings and runs its
live phase only where a gitleaks binary exists, so it says nothing about the
commits in this pull request.

Rejected, treating a skipped check as a pass, because that hides a vendor outage
behind a green mark. Rejected, removing `.deepsource.toml`, because the
configuration costs nothing and the scan should return the moment the quota
does.

## Consequences

A pull request can land while DeepSource has no result, provided the analyzers
above report no unresolved findings on its head and this record is linked from
the pull request. The gap stays visible instead of turning into a silent pass.

The condition is reviewed when DeepSource completes an analysis again, when the
account quota is restored, or at the next release cut, whichever comes first.
Until then no agent may describe the DeepSource scan as passing.
