# Homebrew distribution audit

Scope: the complete path from a manual release dispatch to an updated `maus-inc/homebrew-mausvoice` tap, including cask rendering, checksum provenance, cross-repository publishing and version discovery. This report records the evidence for issue #461, the changes implemented on `ci/harden-homebrew-distribution`, and what remains unverified in this Linux sandbox.

## Method

I read the release workflow, the cask renderer, the release input validator, the tap repository, and the existing release documentation. I compared the implementation with Voquill's desktop release docs and both of its casks. I traced each failure mode to the code path that reaches it and wrote a test before or with the fix. The external references are:

- Homebrew `brew livecheck` documentation: https://docs.brew.sh/Brew-Livecheck
- Homebrew Cask Cookbook: https://docs.brew.sh/Cask-Cookbook
- GitHub REST API, get the latest release: https://docs.github.com/en/rest/releases/releases
- Voquill desktop release documentation: https://github.com/voquill/voquill/blob/main/docs/desktop-release.md
- Voquill stable cask: https://github.com/voquill/homebrew-voquill/blob/main/Casks/voquill-desktop.rb
- Voquill dev cask: https://github.com/voquill/homebrew-voquill/blob/main/Casks/voquill-desktop-dev.rb

GitHub defines the latest release as "the most recent non-prerelease, non-draft release" (`Get the latest release`, GitHub REST API). Homebrew's `GithubLatest` strategy reads that endpoint. The old cask read `releases.atom` instead, which includes prereleases.

## Lifecycle as it existed

1. A maintainer dispatches `release.yml` with a version, a prerelease checkbox, optional notes and an optional tag.
2. Each platform build validates the version again and writes it into `package.json` and `tauri.conf.json`.
3. The publish job resolves the tag a second time, builds the release body and updater manifest, and publishes the GitHub release.
4. `publish-cask` runs when the prerelease checkbox is false. It constructs a DMG URL from the inputs, downloads it with `curl`, hashes it, renders the cask, and pushes to the tap.

The tap repository currently contains a cask at version `0.1.5` with `sha256 :no_check`. Every release in the repository is marked prerelease, so the cask job has never run. That is the state the first stable release will replace.

## Strengths worth retaining

- The workflow default is `permissions: {}`, and every job names only the scope it needs. The cask job runs with `contents: read` and uses the maintainer PAT only for cross-repository work.
- Release jobs require `refs/heads/main`, use pinned actions, and the build and publish jobs use the protected `release` environment.
- The updater signature gate fails closed before publication, and the cask job is skipped for prereleases.
- The old cask job computed the checksum from the downloaded DMG, not from a build-side guess. That direction is correct and is preserved.
- The renderer already refused to publish a cask containing `:no_check`.

## Confirmed defects

| Severity | Defect | Evidence and reachable failure |
| --- | --- | --- |
| High | The tap fetch suppressed every failure with `git fetch --depth 1 origin main 2>/dev/null && git reset --hard FETCH_HEAD \|\| true`. | A network, authentication or repository error left an empty worktree. The job then committed a root commit with only the cask and pushed it, or failed later with an opaque push error. The tap could lose its README and history. |
| High | `git commit ... \|\| echo "Cask unchanged"` treated every commit failure as an unchanged cask. | A missing git identity, a hook rejection or a full disk produced "Cask unchanged" and continued to the push. |
| High | The cask URL was built from the dispatch inputs, not read from the published release. | A wrong or missing tag produced a 404 after publication. A substituted asset with the expected name would be hashed and published without comparison to the build artifact. |
| High | The cask livecheck read `releases.atom`, which includes prereleases. | Homebrew could offer a prerelease version to stable users. The regex `mausVoice-v(\d+(?:\.\d+)+)` also stopped at the hyphen in `mausVoice-v0.2.0-rc.1`, so it could report `0.2.0` while no `mausVoice_0.2.0_universal.dmg` asset existed. |
| High | The renderer replaced the version, checksum and tag with `String.replace` and never checked that the replacement happened. | A template edit that changed indentation or removed a line produced a cask with a stale version or `:no_check`, and only the `:no_check` substring check caught one of those cases. |
| Medium | The renderer did not validate the version, tag, tag/version consistency, required fields, URL shape, livecheck shape or zap paths. | A newline or quote in the tag could inject Ruby into the URL line. A malformed template could publish a cask with the wrong app name, homepage or cleanup paths. |
| Medium | The publish job did not prove the release was stable, was the latest stable release, or carried exactly one expected DMG. | A mislabelled prerelease, an older stable rerun, or a release missing the DMG could still reach the tap. |
| Medium | The tap update had no idempotency, downgrade guard, conflict retry or post-push verification. | A rerun rewrote the same version, a late older release could downgrade the cask, a concurrent push failed, and a successful push was never read back. |
| Medium | The token was embedded in the remote URL, and the job did not check the token's tap permission before downloading. | Git error text could expose the token, and a token without tap write access failed only at the final push. |
| Medium | No Homebrew validation ran before publication. | A syntactically invalid cask, an unreachable URL, a checksum mismatch, a broken `app` stanza or a livecheck failure reached the tap. |
| Low | Tag resolution was duplicated in the publish and cask jobs, and the tag input was unvalidated. | The release title, asset URL and cask URL could disagree about the tag. |
| Low | `zap` omitted the app cache, logs, preferences and WebKit data. | `brew uninstall --zap` left app-specific data behind. The existing paths were app-specific and safe, so this was an incomplete cleanup rather than a risk to unrelated data. |
| Low | The in-repo cask template and the live tap cask had drifted. | The tap used `mausVoice-v#{version}` while the template used `{{tag}}`, and the READMEs differed. The next publish would silently replace the tap copy. |

## Voquill comparison

Voquill ships two casks, `voquill-desktop` and `voquill-desktop-dev`. They use different tags (`desktop-v<version>` and `desktop-dev-v<version>`), different asset names (`Voquill_` and `VoquillDev_`), and different app bundles. The dev cask exists because the dev build has a distinct bundle identifier and a separate installation. Their release documentation describes a dev-to-prod promotion flow with rolling channel releases.

Voquill's casks do not use `livecheck`. Their automation writes a concrete version and checksum, and their commit messages record the source tag. Their `zap` block removes Application Support, Caches, Preferences and Saved Application State.

The useful lesson is the cleanup list. The channel split is not a reason to copy the second cask. mausVoice already has an in-app beta channel that reads `latest-beta.json`. A beta cask would need a second bundle identifier, a second asset naming scheme and a second set of install instructions. It would also let Homebrew users install a build that the app's own stable channel deliberately excludes.

## Release-channel decision

Keep one stable cask, `mausvoice-desktop`, and make prereleases impossible to offer through it:

- The cask livecheck uses `url :url` with `strategy :github_latest`. Homebrew reads GitHub's latest non-prerelease release.
- The cask jobs run only when the validated version is stable.
- `publish-cask` re-reads the GitHub release and refuses a prerelease or an older stable release.
- The renderer rejects a prerelease version even if a caller reaches it directly.

A separate beta cask remains possible later. It needs a distinct bundle identifier and asset name first, and a new decision record. It is not justified today.

## Implemented changes

- `scripts/ci/validate-release-inputs.mjs` now validates the tag, resolves the canonical tag and DMG name, compares SemVer versions, and writes the workflow outputs in one call.
- `scripts/ci/render-cask.mjs` validates the template and the rendered cask. It requires exactly one version, checksum and tag placeholder, a stable version, a matching tag, the expected URL, the expected app and homepage, a `:github_latest` livecheck, and app-specific zap paths under `~/Library/`.
- `scripts/ci/publish-cask.mjs` fetches the real tap tip, fails on a fetch error, refuses a downgrade or a same-version checksum change, treats an unchanged cask as success, retries a non-fast-forward push, verifies the remote tip after the push, and keeps the token out of the remote URL and error text.
- `.github/workflows/release.yml` adds a `validate` job whose outputs every later job consumes. The publish job requires exactly one expected DMG and records its SHA-256. A new `validate-cask` job runs on macOS and performs `ruby -c`, `brew audit --cask --online`, `brew style`, `brew fetch`, `hdiutil verify`, a real install and uninstall in a temporary app directory, and `brew livecheck`. The `publish-cask` job verifies the release is stable and latest, downloads the exact asset, compares its SHA-256 with the build artifact, and delegates the tap update to the script.
- The cask template uses `strategy :github_latest`, adds cache, log, preference and WebKit paths to `zap`, and remains the source of truth for the tap.
- The tap README describes the stable-only behavior and the validation chain. The release workflow publishes it with the cask.
- `apps/docs` records the new release process and the stable-only Homebrew behavior.

## Verification

Run locally on the Linux sandbox:

- `node --test scripts/ci/validate-release-inputs.test.mjs`: passed.
- `node --test scripts/ci/render-cask.test.mjs`: passed.
- `node --test scripts/ci/publish-cask.test.mjs`: passed, including a real bare-repository push, an idempotent rerun, a downgrade refusal, a same-version checksum conflict, a malformed tap cask, a non-fast-forward retry and a token-redaction check.
- `node --test scripts/ci/release-cask-workflow.test.mjs`: passed.
- `node --test scripts/ci/release-shell-contracts.test.mjs`: passed.
- `node --test scripts/ci/check-workflow-pins.test.mjs`: passed.
- `node --test scripts/ci/check-workspace-hygiene.test.mjs`: passed.

Not run in this sandbox:

- The macOS `validate-cask` steps (`brew audit`, `brew style`, `brew fetch`, `hdiutil verify`, install, uninstall, livecheck). This host is Linux and has no Homebrew cask support. The release workflow runs them on `macos-15`.
- A real release dispatch. The workflow only runs on `refs/heads/main` and is manual, so this branch cannot dispatch it. The workflow text, scripts and tests are the evidence available before the first stable release.

The first stable release is the end-to-end verification. A `validate-cask` failure, or a `publish-cask` failure before the tap push, leaves the tap unchanged. A failure after the push, including a `verifyRemote` mismatch, means the tap may already have changed. Inspect the remote tip before deciding how to recover. The job log names the step and the mismatch.
