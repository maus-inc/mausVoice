# CI/CD security hardening for #481

Date: 2026-12-12
Status: Accepted
Issue: #481

This records what the CI/CD audit found, what changed, and what is still open.
It is written to be read before the next workflow change, not as a changelog.
The full findings table, workflow inventory, permission matrix, and the
`main`-branch findings are in `docs/security/481-ci-cd-audit-report.md`.

## Context

The audit worked from five threats. Each row names the control that answers it
and where that control lives.

| Threat | Control |
| --- | --- |
| Untrusted branch or PR code reaches a secret | No pull request job holds a secret. The one provider-backed integration job runs only on `refs/heads/main` inside the protected `integration` environment, and a fork guard remains as defence in depth. It fails closed when `GROQ_API_KEY` is empty, so a missing environment secret cannot produce a green run whose provider test skipped. |
| Untrusted code reaches a write token | Pull request jobs hold `contents: read` only. A repository-wide test fails if a `pull_request` workflow grants any write scope, references `secrets.`, or leaves a checkout token in `.git/config`. |
| A dependency or action is compromised | Every action is pinned to a commit SHA with a matching version comment, including the `personal-fork-ci/` fallbacks. The pin guard reads both directories. The secret scanner's own version and archive checksum are pinned and independently guarded. |
| A release is tampered with after the build | The release tag must already point at the dispatch commit or not exist; the publish action names that commit in `target_commitish`; the tap token is separate from the release token; the publish job rebuilds nothing and only moves artifacts it verified. |
| Secrets leak into logs or history | The scanner no longer exempts `.github/workflows/` or `docs/`. The remaining entries are exact files, shapes, and the 13 exact historical `reports/pr208/` artifact files that quote comment text. The workflow proves detection in both trees on every run. |

## Decision

### Secret isolation

`.github/workflows/test-desktop-integration.yml` used to run on every push with
`GROQ_API_KEY` in the job environment. Any branch push could read it. It now has
two jobs: a secret-free job for every push and pull request, and a
provider-backed job gated on `refs/heads/main` inside the `integration`
environment. The second job repeats its setup rather than consuming the first
job's workspace, because a privileged job must never execute build output an
untrusted ref could have written.

### Pull request coverage

`build-desktop`, `lint-desktop`, `test-desktop-unit`, and `test-docs` now run on
`pull_request`. Their `push` trigger is scoped to `main` so a branch push and its
pull request do not run the same jobs twice in different concurrency groups.
`test-docs` still deploys only on a push to `main`.

### Least privilege

`actions: write` is gone from `build-desktop` and `test-docs`; neither job reads
its own artifacts through the API. Every checkout that runs dependency installs
or repository code sets `persist-credentials: false`, so a later lifecycle
script cannot read the token from `.git/config`.

### Supply chain

The `personal-fork-ci/` fallback workflows were unpinned and under-permissioned.
They are now generated from the live workflows and compared byte for byte by
`scripts/ci/build-desktop-fork-sync.test.mjs`. The pin guard scans both
directories. `actions/dependency-review-action` is added as a pull-request check.

### Secret scanning

`gitleaks.toml` exempted `.github/workflows/` and `docs/` wholesale. Those are
the two places a CI credential is most likely to be pasted, so the scan was
blind at the boundary it exists to watch. The exemptions are removed, the
remaining path entries are exact files plus the 13 exact historical `reports/pr208/` artifact files, and two `generic-api-key` false
positives are matched by text rather than by path. Gitleaks is pinned to 8.30.1
with a pinned archive checksum and an independent version guard. A workflow step
writes the updater-key fixture into a workflow file and a docs file and requires
both to be detected.

The baseline is the base commit's `.gitleaksignore`, read through `git
cat-file`. A baseline supplied by the head is ignored on every event, including
a same-repository pull request, because one diff can add a credential and the
fingerprint that hides it. A new suppression lands on the base branch first, in
its own reviewed change.

The enforcement scan reads `gitleaks.toml` from the base commit, not from the
head, so the new exemptions take effect only after this change lands on the
base. The fixture probe reads the head policy on purpose: it proves the rule
this pull request adds fires, which the base policy cannot yet do.

### Release integrity

The publish job refuses a tag that already points at another commit, names the
dispatch commit in `target_commitish`, and uses a dedicated
`HOMEBREW_TAP_TOKEN` for the tap instead of the release token. The tag check is
`scripts/ci/verify-release-tag.sh`, tested against a stubbed `gh` for a missing
tag, a lightweight tag, a one- and two-level annotated tag, a chain ending in a
non-commit, a tag left on the previous commit, and an auth failure that must
fail closed. The build no longer receives the real
`UPDATER_PRIVATE_KEY`. It generates a per-run ephemeral key, uses it only to
make Tauri emit the updater bundles, and uploads no signature. A separate
`sign` job downloads the artifacts, records their SHA-256 digests, signs every
updater bundle and the DMG with the real key, and uploads the signatures. The
publish job copies the signatures next to the artifacts, verifies the digests
are unchanged, and never holds the private key.

### Supply-chain evidence

A checksum proves the bytes match and a signature proves who signed, but
neither says what is inside the installer or which commit produced it. The
publish job now attaches two more assets.

- `sbom.cdx.json` is a CycloneDX 1.5 document built by
  `scripts/ci/build-sbom.mjs` from `pnpm-lock.yaml` and every committed
  `Cargo.lock`. It is deterministic: no timestamp, and a serial number derived
  from the commit, so re-running a release cannot publish a different SBOM for
  the same source.
- `provenance.json` is built by `scripts/ci/build-provenance.mjs`. It records
  the repository, commit, ref, workflow, run id and attempt, event, tag,
  version, and a SHA-256 and size per artifact. `--verify` runs before
  publication and fails when the identity disagrees with the dispatch, an
  artifact is missing from the record, a recorded file is absent, a digest
  changed, or a digest disagrees with the sign job's `unsigned-sha256.txt`.

### Rust advisory scanning

`rust-security.yml` queries OSV for every crate resolved in each committed
`Cargo.lock` through `scripts/ci/check-rust-advisories.mjs`. The tree already
carried advisories when this landed, so the pull-request run compares against
the base commit's lockfiles and fails only on an advisory the base does not
already carry. A weekly scheduled run reports the full inventory to the job
summary. A reviewed suppression file, `scripts/ci/rust-advisory-suppressions.json`,
carries a reason, the exact version it covers and an expiry per entry. An
expired entry, an entry without a version, and an entry that matches nothing
all fail the scan, so a suppression cannot outlive the crate it was written
for.

## Consequences

### Operator actions required

1. Add the `integration` environment in repository settings with required
   reviewers, and store `GROQ_API_KEY` as an environment secret, not a
   repository secret.
2. Create a `HOMEBREW_TAP_TOKEN` secret with write access to
   `maus-inc/homebrew-mausvoice` and nothing else. Scope `RELEASE_TOKEN` to this
   repository. The cask job now fails closed if `HOMEBREW_TAP_TOKEN` is absent.
3. Enable the dependency graph in repository settings. The dependency review
   job reads it; without it the check fails rather than skipping.
4. Repository rulesets protect `main` and `0.1.6`. They
   require a pull request, one approving review, a code-owner review, approval
   after the last push, resolved threads, and the always-running checks
   `Gitleaks updater-key scan`, `Changed-code audit`, `Review dependency
   changes`, `Full-diff coding standards review`, and `Body and visual
   evidence`. They disable force pushes and deletion and have no bypass actors.
   A second ruleset protects `v*`, `mausVoice-v*`, and `desktop-v*` tags against
   updates and deletion. The settings are in `scripts/ci/rulesets/` and are
   applied by `scripts/ci/apply-repo-rulesets.sh`. Do not require a path-filtered
   workflow (`Build Desktop`, `Lint Desktop`, `Test Desktop Unit`, `Test Desktop
   Integration`, `Test Docs`, `Verify Vendored Skills`, `NPM Security Checks`,
   `Rust Security`) on its own: a change
   outside its paths leaves it pending and blocks the pull request. Keep those
   advisory or add one always-running aggregator job that reports their
   conditional result.

### Residual risks and follow-ups

- **No cryptographic build attestation yet.** The SBOM and the provenance
  record are generated and verified inside the publish job. A GitHub
  build-provenance attestation signed through OIDC would need `id-token: write`
  and `attestations: write`, which this change did not add to a job that already
  holds `contents: write`.
- **The Rust advisory backlog is inherited, not cleared.** The pull-request gate
  blocks a new advisory and the scheduled run reports the existing ones; the
  crates that already carry advisories need their own upgrade work. Inheritance is
  keyed on advisory id and package name, so a change that resolves another version
  of an already-advised crate inherits the finding rather than being blocked by
  it. The question the gate answers is whether the change brought an advisory in,
  and the same advisory on the same package is not one. A suppression is stricter
  and names one resolved version, so it cannot hide a second affected version.
- **Branch and tag protection is applied, and tag creation is restricted.**
  Ruleset `29369366` protects both branches, `29369367` protects release tags
  against updates and deletion with no bypass, and `29372551` restricts tag
  creation to the release identity (`@Owie6789`, user id `151057755`). The
  creation bypass is separate so the protection ruleset keeps no bypass.
- **The sign job trusts the pinned Tauri CLI package.** It checks out no source
  and compiles nothing, but `npx @tauri-apps/cli@2.10.1` executes the signing
  tool in the same job as the key. A compromised CLI package could read the key;
  the pin limits the exposure to that one dependency.
- **Stacked PRs read a protected policy, not their base.** A PR whose base is
  not `main` or `0.1.6` now reads `gitleaks.toml` from `0.1.6`. The scan range
  still comes from the PR, so stacked PRs keep coverage without trusting a
  feature branch's policy.
- **`main` still carries the legacy updater key and release dispatch.** The
  consolidation branch does not. Fixing `main` needs a separate security PR and
  a key rotation; it cannot be done from a branch based on consolidation.
- **Third-party actions are pinned, not audited.** A SHA pin stops a moved tag;
  it does not prove the pinned code is safe. `RELEASE_TOKEN`,
  `HOMEBREW_TAP_TOKEN`, and `UPDATER_*` are the credentials worth rotating if an
  upstream action is ever compromised.
- **Self-hosted or larger runners are not configured.** The workflows assume
  GitHub-hosted runners. A compromised runner is outside what a workflow file
  can defend against.

## Correction, 2026-12-28

`arena/0.1.6-consolidation` was retired as the integration branch and `0.1.6`
took its place. Two things moved with it.

- The `Protect integration branches` ruleset (`29369366`) now targets
  `refs/heads/main` and `refs/heads/0.1.6`. Every rule and parameter it carried
  is unchanged, and `scripts/ci/rulesets/branch-protection.json` now mirrors the
  live parameter set so applying it replaces nothing with a default.
- The secret scan reads its trusted policy from `0.1.6` when a pull request
  base is not protected. `scripts/ci/release-shell-contracts.test.mjs` runs the
  workflow's own resolution shell against each base, so a future branch rename
  fails the suite instead of silently restoring the retired fallback.

Consequence: PR #576 targeted `arena/0.1.6-consolidation` when the ruleset
moved, so it sat outside protection for part of the day. The human retargeted it
to `0.1.6` at 2026-12-28T16:09:50Z and it is covered again. The retired branch no
longer exists on the remote, and the repository API returns 404 for it on
2026-12-28. No open pull request targets it.
