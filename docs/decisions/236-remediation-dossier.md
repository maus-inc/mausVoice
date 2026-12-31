# PR 236 remediation record

Date: 2026-12-26. Author: MausAgent, for Owie6789.

This file records the decisions the remediation took and the reasons for them. The
per-head status, the gate results and the thread verdicts live in the folded blocks of
pull request 574, because those change with every commit and a copy here goes stale.

## State this record answers for

- Pull request 236 ("0.1.6 consolidation: every open PR except 208") was merged into
  `0.1.6` at 2026-12-26T20:37:18Z by Owie6789, merge commit
  `d2832ad3e9b3dbe07d0bf8a88505c3aadb26f483`, head
  `1e6ad2354ac310916ba1364629ec439c31630cc7`.
- `gh pr reopen 236` returns "can't be reopened because it was already merged". An open,
  unmerged, clean 236 cannot exist again.
- The remediation ships as pull request 574, branch `integration/236-remediation`, base
  `0.1.6`. That base is the only merge target this work has.

## What a remediation of 236 has to satisfy

These requirements do not change between heads, which is why they belong here.

1. 236 is open and unmerged. Violated and irreversible. The merge commit above is the
   record, and GitHub refuses the reopen.
2. 236 was reviewed and green before it merged. Violated. It merged with five red checks
   (Gitleaks, Full-diff coding standards review, Kilo Code Review, CodeAnt SAST, CodeAnt
   Quality Gates), which is the reason this work exists.
3. Every recovered review thread is remediated or dispositioned with evidence.
4. Review rounds from more than one reviewer cover the integrated head. `.coderabbit.yaml`
   auto-reviews a `main` or `0.1.6` base, but the included review allowance ran out during
   this work, so CodeRabbit answered each request with the Fair Usage Limits notice and
   every round on this head is requested by comment. CodeAnt reviews the head itself.
5. Sonar reports zero new issues, zero hotspots and zero duplication on a head that
   carries the fixes.
6. Every required check passes on the shipped head.
7. The fixes ship on a pull request against `0.1.6`, never `main`.
8. A standards attestation covers the full diff and its receipt names the head it was
   built from.
9. The pull request body keeps its four unfolded sections and folds every log.
10. No force push, no commit on the base, and the base merges into the branch rather than
    the reverse.
11. Every fix carries a test that fails without it, measured by mutation rather than
    asserted. Changing `-D warnings` to `-W warnings` on the `Lint Rust` clippy line in
    `lint-desktop.yml` fails `scripts/ci/windows-tauri-imports.test.mjs` with "the step
    must deny warnings", and the line was restored afterwards. `--all-targets` is not a
    mutation for that guard: its assertions require `--locked` and `-D warnings` and
    accept the extra flag, so adding it passes.
12. A durable record exists. This file holds the decisions, and the pull request holds
    the per-head status.
13. The report names the tool output or API response behind every claim.

## How the 236 threads were triaged

The method, reproducible from the GitHub API at the date above.

1. Fetched every review thread with `PullRequest.reviewThreads`, 100 per page with its own
   cursor: 1219 threads, 390 unresolved.
2. Deduplicated by path and normalised first-comment body: 386 unique unresolved
   findings.
3. Compared each finding's longest backticked snippet against the file at the integration
   head. 300 findings quote code the head no longer contains. 86 quote code that is still
   present.
4. Read all 86. Split them into advisory (style, `useCallback`, comment wording, i18n key
   churn), unverifiable on Linux (macOS and Windows crates only), and real defects.

The measurement is worth keeping because the raw thread count overstates the work by
about three times, and because a snippet check alone is not a triage. A rewritten region
still holds its old neighbours, so the first pass through these threads read findings as
live where the head had already closed them.

## Decisions taken

This file owns one decision, how the 236 remediation is scoped and delivered, plus the
triage method that produced the scope. Each decision taken along the way lives in its own
file, so a later change can supersede one without touching the others.

- Delivery and scope, this file. 236 cannot be reopened, so the fixes ship as one
  integration pull request against `0.1.6`, and the scope comes from the snippet check
  above rather than from the raw thread count.
- The no-machine-id fallback is decided in
  `docs/decisions/api-key-fallback-secret-per-install.md`, which records the per-install
  secret and the three read derivations. The follow-up that remains is migrating the rows
  written under the profile-only derivation, which needs a decision before it is built.
- The 60 character i18n id bound is decided in
  `docs/decisions/i18n-ids-truncate-the-message.md`, with the collision measurement that
  answers the findings calling it a defect.
- The guard precision holes in `scripts/ci/release-shell-contracts.test.mjs` and
  `scripts/ci/pr28-contracts.test.mjs` are decided in
  `docs/decisions/ci-guards-assert-resolved-commands.md`, which lists the six holes and
  the reader change that closed each one.
- The macOS and Windows only crates are verified by their CI jobs, not on the Linux
  sandbox, as recorded in `docs/decisions/windows-gated-tests-run-on-windows.md`.
  `Test Rust Transcription (Windows)` and `Build Desktop (macOS)` on 574 are the evidence
  for those paths.
