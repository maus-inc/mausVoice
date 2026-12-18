# Credential incident response

Use this when a credential may have been exposed: a leaked token in a commit, a
workflow log, a pull request comment, a compromised dependency, or a compromised
third-party action.

The goal is to make the exposed credential worthless before you investigate how
it escaped. Rotation is cheap; a stolen token with a window is not.

## 1. Contain

1. Quarantine the workflow or job that exposed the value and remove or replace
   the code that exposed it. Re-running the unchanged workflow can leak the
   replacement the same way, so do this before provisioning a new secret.
2. Revoke the credential at its source. Do not wait for the repository to be
   cleaned: a token in a commit is already public to anyone with read access.
3. If the credential is a GitHub PAT, revoke it in **Settings → Developer
   settings → Personal access tokens**, then check **Settings → Applications**
   for any OAuth app that was granted access.
4. If the credential is an environment secret, rotate it in the environment.
   Environment secrets are not inherited by other jobs, so a repository secret
   with the same name is a separate value and must be rotated too.
5. If the credential signed a release, treat the release as untrusted. Delete the
   release and its tag, rotate `UPDATER_PRIVATE_KEY` and `UPDATER_PUBLIC_KEY`,
   and publish a new signed release from a known-good commit. Installed clients
   verify against the public key built into the app, so a release signed only
   with the replacement key fails on every client built before the rotation.
   Give those users a trusted manual path: download the new build from the
   release page, verify its published checksum and signature, and install it
   over the old version. Automatic updates resume once the installed client
   carries the new public key. Do not keep a compromised old key in use.

## 2. Rotate every credential that could have been exposed

Rotate all of the following that the compromised job or workflow could reach,
not only the one you found in the log:

- `RELEASE_TOKEN` — creates releases in this repository.
- `HOMEBREW_TAP_TOKEN` — writes the cask to `maus-inc/homebrew-mausvoice`.
- `UPDATER_PRIVATE_KEY` and `UPDATER_PUBLIC_KEY` — sign and verify auto-updates.
- `GROQ_API_KEY` — provider credential in the `integration` environment.
- `SONARQUBE_TOKEN`, `EXA_API_KEY`, and any other secret referenced by a
  workflow the compromised job could run.
- `GITHUB_TOKEN` — no action needed; it expires with the job. Confirm the job
  did not have a write scope it should not have had.

After rotating, search the repository and its history for the old value
directly, for example `git grep <value> $(git rev-list --all)`. A clean secret
scan is supplementary, not proof: the scan covers pull requests and pushes to
`main`, not every branch push; the working-tree check fails only on updater-key
findings; and the exact `reports/pr208/` historical files are exempt. A green scan can therefore coexist with an old value outside
the range or in an exempt directory.

## 3. Remove the exposure

1. Remove the value from the working tree and from history. A revert is not
   enough: the commit is still in the range the scanner reads.
2. If the value is in a test fixture, build the fixture at runtime from
   fragments instead of adding a path exemption. If an exemption is unavoidable,
   scope it to the exact file and explain why in `gitleaks.toml`.
3. If a `.gitleaksignore` fingerprint is needed, land it on `main` in its own
   reviewed change. A pull request that adds a fingerprint is visible in the
   diff, but the baseline is only authoritative once it is on the base branch.

## 4. Verify

1. Confirm the secret scan is green on the latest commit.
2. Confirm the workflow that consumed the credential ran with the new value and
   passed.
3. Confirm the old value no longer authenticates, for example with a read-only
   API call that the old token used to allow.
4. Record what happened in `docs/decisions/` with the date, the credential, the
   window it was exposed, and the rotation evidence.

## 5. Prevent the repeat

If the exposure came from a workflow, add a test rather than a comment. The
guards in `scripts/ci/workflow-security-policy.test.mjs` exist so that a pull
request job cannot read a secret, hold a write scope, or persist a checkout
token. Extend that file when a new class of exposure appears.
