# CI/CD security audit for #481

Date: 2026-12-12
Scope: `.github/workflows/**`, `personal-fork-ci/**`, `scripts/ci/**`,
`gitleaks.toml`, the release scripts those workflows call, and the repository
settings that decide whether any of it is enforced.

This report follows the evidence format the issue asks for. It separates what
was fixed here from what is still open, and it does not call a repository
setting verified just because a workflow file exists.

## Audit baselines

| Item | Value |
| --- | --- |
| `main` | `bfbf88a605c35dd94181bd94e6f3f5640c4e9a75` |
| `arena/0.1.6-consolidation` (this branch's base) | `5efdb22f68567368fba7ff389efd6caf716ac79d` |
| Merge base | `3a37f922ee5c2cccaedc34e4feac7c86c78f23bd` |
| Commits on `main` not on consolidation | 7 |
| Commits on consolidation not on `main` | 1973 |

The seven `main`-only commits are README and documentation changes
(`3c04b4f7e`, `6537f1cb2`, `f64aa0362`, `1eb9eb559`, `0e7bd1745`, `72d4163db`,
`bfbf88a60`). None carries a security fix, dependency change, or workflow
correction. The consolidation branch is the correct base for this work, and the
recent merged pull requests target it.

## Workflow inventory

| Workflow | Triggers after this change | Secrets | Environment |
| --- | --- | --- | --- |
| `build-desktop` | push `main`, pull_request | none | none |
| `dependency-review` (new) | pull_request | none | none |
| `fallow` | pull_request, workflow_dispatch | none | none |
| `format-and-i18n` | push `main`, pull_request, workflow_dispatch | none | none |
| `lint-desktop` | push `main`, pull_request | none | none |
| `pr-body` | pull_request | none | none |
| `release` | workflow_dispatch | `RELEASE_TOKEN`, `HOMEBREW_TAP_TOKEN`, `UPDATER_*` | `release` |
| `rust-security` | pull_request, schedule, workflow_dispatch | none | none |
| `secret-scan` | push `main`, pull_request | none | none |
| `test-desktop-integration` | push `main`, pull_request | `GROQ_API_KEY` (main only) | `integration` |
| `test-desktop-unit` | push `main`, pull_request | none | none |
| `test-docs` | push `main`, pull_request, workflow_dispatch | none | `github-pages` |
| `test-package-rust-transcription` | push `main`, pull_request, workflow_dispatch | none | none |
| `verify-skills` | push `main`, pull_request | none | none |

## Permission matrix

Every workflow keeps `permissions: {}` at the top level. Job grants after this
change:

| Workflow / job | Permission | Reason | Required |
| --- | --- | --- | --- |
| `build-desktop` / build | `contents: read` | checkout | yes |
| `build-desktop` / build (before) | `actions: write` | none | **removed** |
| `dependency-review` / review | `contents: read`, `pull-requests: read` | read diff and advisory data | yes |
| `lint-desktop` / lint | `contents: read`, `pull-requests: read` | checkout, PR annotations | yes |
| `secret-scan` / gitleaks | `contents: read` | checkout history | yes |
| `test-desktop-integration` / secret-free | `contents: read` | checkout | yes |
| `test-desktop-integration` / credentialed | `contents: read` | checkout; secret is `GROQ_API_KEY` | yes |
| `test-desktop-unit` / all | `contents: read` | checkout | yes |
| `test-docs` / build | `contents: read` | checkout | yes |
| `test-docs` / build (before) | `actions: write` | none | **removed** |
| `test-docs` / deploy | `contents: read`, `pages: write`, `id-token: write` | Pages publication and OIDC | yes |
| `release` / build | `contents: read` | checkout; ephemeral signing key only, real key in the `sign` job | yes |
| `release` / publish | `contents: write` | create release and upload assets | yes |
| `release` / publish (before) | `contents: write` plus `UPDATER_PRIVATE_KEY` in env | none; the key was only checked for presence | **removed** |
| `release` / publish-cask | `contents: read` | read the published release; tap token is separate | yes |
| `rust-security` / advisories | `contents: read` | checkout and the base blob listing | yes |

## Findings

| Finding | Severity | Branch | Evidence | Exploitability | Impact | Remediation | Regression test | Verification | Residual risk |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `GROQ_API_KEY` was in a job that ran on every branch push | Critical | consolidation | `test-desktop-integration.yml` before this change: one `push` job with `GROQ_API_KEY` | Push access to any branch | Any branch could read the integration credential | Secret-free job on every push/PR; provider job gated on `refs/heads/main` inside `integration`; it rebuilds instead of consuming the other job's workspace and fails closed when `GROQ_API_KEY` is empty | `scripts/ci/workflow-security-policy.test.mjs` | Local suite passes; CI pending | A repository admin can still add a secret to a PR job; the test fails that diff |
| Secret scanner exempted `.github/workflows/` and `docs/` | High | consolidation | `gitleaks.toml` allowlist before this change | Commit to an exempt path | A credential pasted into a workflow or doc was never reported | Exemptions removed from the workflow and docs trees; only the 13 exact historical `reports/pr208/` files are exempt, and the directory itself is not; live probe writes a fixture into both trees | `gitleaks-policy.test.mjs`; `secret-scan.yml` probe step | 8/8 local tests pass; probe reproduced locally | Shape allowlists still exist for public Firebase keys and `pk_live_` fixtures, and the exact `reports/pr208/` historical files are still exempt while the directory is not; the enforcement scan reads a protected branch's policy, so these exemptions take effect only after this change lands there |
| Gitleaks 8.18.0, checksum fetched from the same release | Medium | consolidation | `secret-scan.yml` install step | Compromised release account | Unverified scanner binary | 8.30.1 with an in-repo SHA-256 and an exact version guard | `release-shell-contracts.test.mjs` | Local checks pass; CI pending | The pin is manual; a scheduled "latest release" check is not added |
| Desktop build, lint, unit, docs gates were push-only | High | consolidation | `build-desktop.yml`, `lint-desktop.yml`, `test-desktop-unit.yml`, `test-docs.yml` before this change | Fork PR | A fork contribution got partial coverage | `pull_request` added; push scoped to `main`; read-only permissions; `persist-credentials: false` | `workflow-security-policy.test.mjs` | Local suite passes; CI pending | Path filters still decide which checks run; a change outside a filter is not verified by that workflow |
| Release tag could point at a later commit | High | consolidation | `release.yml` publish job before this change | Maintainer dispatch, branch advances during build | Installers built from A published under a tag naming B | `target_commitish` set to the dispatch SHA; pre-existing tag must point at that SHA | `release-tag-verification.test.mjs` (6 cases, including tag left on the parent) | 6/6 local tests pass | A tag can still be deleted and recreated by a repository admin |
| Release and tap shared `RELEASE_TOKEN` | High | consolidation | `release.yml` cask job before this change | Leak of either credential | A release token could rewrite the tap, and vice versa | `HOMEBREW_TAP_TOKEN` for the tap; release reads use `GITHUB_TOKEN`; cask fails closed when absent | `release-integrity.test.mjs`, `release-cask-workflow.test.mjs` | Local tests pass | Token scopes are a repository setting and are not verified here |
| Publish job received `UPDATER_PRIVATE_KEY` | High | consolidation | `release.yml` manifest step before this change | Compromised publish script | Could sign a new artifact | Private key removed from the publish job; an isolated `sign` job holds it, signs the artifacts, and the publish job verifies the digests | `release-integrity.test.mjs`, `release-signing.test.mjs` | Local tests pass | The `sign` job trusts the pinned Tauri CLI package |
| Fallback workflows were unpinned and push-only | High | consolidation | `personal-fork-ci/workflows/*.yml` before this change | Restoring a fallback | Restored weaker CI than the workflow it replaces | Regenerated from live workflows; pin guard scans the directory; byte-for-byte sync test | `check-workflow-pins.test.mjs`, `build-desktop-fork-sync.test.mjs` | Local tests pass | The fallback is still a second copy that must be regenerated |
| Same-repo PR could supply its own `.gitleaksignore` | Medium | consolidation | `secret-scan.yml` strip step before this change | Same-repo branch | One diff could add a credential and the fingerprint hiding it | The head-supplied baseline is ignored on every event; the protected policy ref's baseline is authoritative, so a stacked PR reads the consolidation branch | `release-shell-contracts.test.mjs` | Local test passes | A suppression must land on the base in a separate reviewed change |
| No dependency review | Medium | both | no workflow before this change | PR adding a vulnerable package | Known-vulnerable dependency merges | `dependency-review.yml`, pinned, read-only | `check-workflow-pins.test.mjs` | Local test passes; CI pending | Needs the dependency graph enabled in repository settings |
| No branch protection or ruleset on either branch | Critical | both | `GET /branches/{branch}/protection` returned 404; `GET /rulesets` returned `[]` | Direct push or unreviewed merge | Every workflow control can be bypassed | Rulesets `29369366` (branches), `29369367` (tags) and `29372551` (tag creation) applied 2026-12-12; files in `scripts/ci/rulesets/`, applied by `scripts/ci/apply-repo-rulesets.sh` | `repo-protection.test.mjs` | Rulesets active; update/deletion have no bypass; creation has one release-identity bypass | Tag creation is restricted to the release identity (`@Owie6789`); the creation bypass is separate from the no-bypass protection ruleset |
| Hardcoded updater private key on `main` | Critical | main | `origin/main:.github/workflows/release.yml` line 263 | Read access to `main` | Anyone with the key can sign updates trusted by clients built with it | Not changed here; consolidation already uses a secret. Needs a `main`-targeted security PR and key rotation | `gitleaks.toml` rule detects the preamble | Rule reproduced locally | **Open on `main`.** Rotate the key and remove the value before using that key again |
| Release dispatch not ref-restricted on `main` | Critical | main | legacy `release.yml` on `main` | Workflow dispatch against a branch | Privileged jobs run branch code | Not changed here; consolidation has the `refs/heads/main` assertion | `release-integrity.test.mjs` (consolidation) | Local test passes for consolidation | **Open on `main`** |
| Updater endpoint mismatch on `main` | Medium | main | `tauri.prod.conf.json` points at `mausvoice/mausvoice`; releases publish to `maus-inc/mausVoice` | None by itself | Clients may poll a stale endpoint | Not changed here | none | Not verified | **Open on `main`** |
| Signing shares the build boundary | High | consolidation | `release.yml` build job before this change passed `TAURI_SIGNING_PRIVATE_KEY` to `tauri build` | Compromised build script or dependency | Signing key is present while arbitrary build logic runs | Build uses a per-run ephemeral key; an isolated `sign` job holds the real key, signs the artifacts, and the publish job verifies the digests | `release-signing.test.mjs` | Local tests pass | The `sign` job trusts the pinned Tauri CLI package |
| No SBOM or provenance record | Medium | consolidation | release published checksums and a signed manifest only | None by itself | A checksum does not prove which commit or workflow produced the bytes | `scripts/ci/build-sbom.mjs` writes a deterministic CycloneDX 1.5 SBOM, `scripts/ci/build-provenance.mjs` records commit, ref, workflow, run and every artifact digest, and the publish job verifies the record and attaches both | `build-sbom.test.mjs`, `build-provenance.test.mjs` | Local suites pass; the release run exercises the wiring | **Reduced, not closed.** No cryptographic, OIDC-signed build attestation yet; the record is generated and verified in the publish job rather than attested by an independent service. `main` still carries the legacy pipeline |
| No Rust advisory scan | Medium | consolidation | dependency review covered the GitHub graph only and compares a pull-request diff | Vulnerable Rust crate | An advisory published after a crate landed was never checked | `rust-security.yml` queries OSV for every crate resolved in each committed `Cargo.lock`; a pull request fails on an advisory the base does not already carry; weekly runs report the full inventory | `check-rust-advisories.test.mjs` (25 cases, including the local OSV stand-in) | Local suite passes; the workflow runs on a Rust manifest change and on schedule | **Reduced.** The inherited advisory backlog is not cleared; the gate blocks new debt, and a reviewed, expiring suppression file exists for anything that cannot be upgraded |

Confirmed vulnerabilities are the first two rows, the `main` key, and the
`main` release dispatch. Branch protection is now applied through repository
rulesets. The rest are hardening
items: the old behaviour was unsafe by construction, but no evidence shows it
was used.

## Verification

Run locally against this branch. The first table ran on 2026-12-12; the whole
set re-ran on the supply-chain change, which added the last three rows:

| Check | Result |
| --- | --- |
| `node --test scripts/ci/release-shell-contracts.test.mjs` | 35 pass |
| `node --test scripts/ci/gitleaks-policy.test.mjs` | 8 pass |
| `node --test scripts/ci/workflow-security-policy.test.mjs` | 7 pass |
| `node --test scripts/ci/release-integrity.test.mjs` | 7 pass |
| `node --test scripts/ci/release-tag-verification.test.mjs` | 6 pass |
| `node --test scripts/ci/check-workflow-pins.test.mjs` | 5 pass |
| `node --test scripts/ci/build-desktop-fork-sync.test.mjs` | 8 pass |
| `node --test scripts/ci/pr28-contracts.test.mjs` | 173 pass |
| `node --test scripts/ci/check-gitleaks-config.test.mjs` | 44 pass |
| `node --test scripts/ci/release-cask-workflow.test.mjs` | 10 pass |
| `node --test scripts/ci/check-rust-advisories.test.mjs` | 25 pass |
| `node --test scripts/ci/build-sbom.test.mjs` | 10 pass |
| `node --test scripts/ci/build-provenance.test.mjs` | 13 pass |
| Gitleaks 8.30.1 against the repository | 0 findings |
| Gitleaks 8.30.1 against a workflow-file fixture | detected, exit 1 |
| Gitleaks 8.30.1 against a docs-file fixture | detected, exit 1 |

CI results are recorded on the pull request. A local result is not a substitute
for the workflow run, and this report is updated only from an actual run.

## Operator actions

These are repository settings. A workflow file cannot perform them, and this
branch does not change them.

Correction, 2026-12-28: the integration branch is `0.1.6`. Read
`arena/0.1.6-consolidation` in this section as the branch it named on the audit
date. The current target is recorded in
`docs/security/481-repository-protection.md` and the correction in
`docs/decisions/481-ci-cd-security-hardening.md`.

1. Protect `main` and `arena/0.1.6-consolidation`: require a pull request, one
   approving review, CODEOWNERS review, up-to-date branches, and the
   always-running checks `Gitleaks updater-key scan`, `Changed-code audit`,
   `Review dependency changes`, `Full-diff coding standards review`, and
   `Body and visual evidence`. Disable
   force pushes and branch deletion. Do not grant administrators an
   unconditional bypass. Do not make a path-filtered workflow (`Build Desktop`,
   `Lint Desktop`, `Test Desktop Unit`, `Test Desktop Integration`, `Test Docs`,
   `Verify Vendored Skills`) a required check on its own: a change outside its
   paths leaves it pending and blocks the pull request. Either keep those as
   advisory or add one always-running aggregator job that reports their
   conditional result.
2. Create the `integration` environment with required reviewers and move
   `GROQ_API_KEY` to an environment secret.
3. Create `HOMEBREW_TAP_TOKEN` scoped to `maus-inc/homebrew-mausvoice` only, and
   scope `RELEASE_TOKEN` to this repository.
4. Enable the dependency graph, secret scanning, and code scanning alerts, and
   route them to the owner in CODEOWNERS.
5. Rotate the updater signing key that `main` still carries, then remove the
   value from `main` in a separate security PR. Do not reuse that key.
6. Add a `main`-targeted fix for the legacy release dispatch and the updater
   endpoint mismatch.

## Residual risks

- The `main` branch is 1973 commits behind and still carries the legacy key and
  release dispatch. This PR cannot fix `main` without a separate change.
- The rulesets in `docs/security/481-repository-protection.md` require the
  always-running checks. A path-filtered workflow is advisory, so a Rust or UI
  change can merge with that job red or never started.
- No cryptographic build attestation is produced. The SBOM and provenance record
  are generated and verified inside the publish job; an OIDC attestation signed
  by an independent service is a follow-up.
- The Rust advisory backlog is inherited, not cleared. The pull-request gate
  blocks a new advisory; the scheduled run reports the existing ones.
- Pinned actions are not audited. A SHA pin stops a moved tag; it does not prove
  the pinned code is safe.
- Self-hosted runners are not in use. A compromised runner is outside what a
  workflow file can defend against.
