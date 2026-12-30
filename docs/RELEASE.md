# Releasing mausVoice

How to cut a release. One workflow, manual dispatch, nothing else.

## Before you start

- The release carries **no OS code signing**. No Apple notary, no Windows
  codesign. The GitHub Release page is the distribution channel.
- The **updater** is signed separately, with a minisign key held in repository
  secrets. Nothing key-shaped is committed: the checked-in Tauri config ships
  `createUpdaterArtifacts: false` and an empty `pubkey`, and the build job
  enables both only when the secrets exist. Without them the pipeline **fails
  closed**, for a stable release and a prerelease alike: the publish job's
  manifest-eligibility gate errors out rather than publish a release with no
  updater manifest, because clients fetch it from `releases/latest/download/`
  and would 404 forever. The gate runs BEFORE the channel is chosen, so there
  is no unsigned release path at all -- its own error message says "Both stable
  and beta releases require a signed updater manifest". A prerelease is
  published to the BETA channel (`latest-beta.json`), not unsigned.
- Releases are authored by **your account** (`Owie6789`), not
  `github-actions[bot]`, because the `RELEASE_TOKEN` secret holds your PAT.
  If that secret is ever missing, the workflow falls back to
  `GITHUB_TOKEN` (release would show as `github-actions[bot]`).
- Repo secrets the pipeline reads: `RELEASE_TOKEN` (release authorship)
  and the updater trio
  `UPDATER_PRIVATE_KEY`, `UPDATER_PRIVATE_KEY_PASSWORD`, `UPDATER_PUBLIC_KEY`.
  Don't add Apple/Azure code-signing secrets. The workflow doesn't use them.

## Steps

### 1. Bump the version (if you haven't)

Version lives in two committed files, and the release workflow injects it into a
third at build time:

- `apps/desktop/package.json`
- `apps/desktop/src-tauri/tauri.conf.json`

The workflow also accepts a version input and syncs both files inside the build
checkout, but bumping them first keeps the repo honest (the tag, the release
title, and the built binaries should agree).

```bash
# after editing the two files
git add apps/desktop/package.json apps/desktop/src-tauri/tauri.conf.json
git commit -m "chore: bump desktop version to 0.1.3"
git push
```

> Optional: if you only ever ship from a clean `main`, merge/push to main
> before releasing so the release builds the latest commit.

### 2. Add the changelog entry

`CHANGELOG.md` at the repository root is the only source of user-facing release
notes. Add `## [<version>] - <YYYY-MM-DD>` with the sections for this release,
commit it to `main`, and leave older entries alone. The `validate` job fails
before any build when the entry is missing, duplicated, malformed or empty.

The release page shows this entry under **What's new**. GitHub's generated pull
request and contributor history sits in a separate **What's changed** section.

### 3. Run the workflow

- Repo → **Actions** → **Release mausVoice** → **Run workflow**
- Inputs:
  - **Version** (required): `0.1.3` or `0.2.0-rc.1`. Used for the tag
    (`mausVoice-v0.1.3`) and release title.
  - **Prerelease**: check for pre-releases/RCs. Leave off for a real release.
  - **Tag**: optional override. Defaults to `mausVoice-v{version}`.

What happens: five builds run in parallel, one per platform and processor
architecture (macOS universal, Windows x64, Windows ARM64, Linux x64, Linux
ARM64 with deb, rpm and AppImage). Each leg verifies the packaged binaries
carry the architecture it claims before it uploads. A publish job then
assembles the release: versioned tag, generated body, all bundles attached.

### 4. Watch it

- The `Build` matrix typically takes 20-40 min (macOS universal is the slow
  one; Windows redirects its cargo target off the workspace path to avoid
  path limits, to `D:\cargo` when the runner has a scratch drive and to
  `RUNNER_TEMP` when it does not).
- The `Publish` job runs after all five finish and creates the GitHub
  Release (draft: false, prerelease per your input).
- A failed build job retries the whole `Release mausVoice` run. The system
  is concurrency-locked (`release-mausvoice` group), so it won't double-post.

### 5. Verify

Open `https://github.com/maus-inc/mausVoice/releases` and check:

- The tag `mausVoice-v{version}` exists and the release is authored by
  **Owie6789**
- macOS: one universal `.dmg` present
- Windows: `-setup.exe` and `.msi` present for both x64 and ARM64
- Linux: `.deb`, `.rpm` and `.AppImage` present for both x64 and ARM64
- Every binary in the bundles reports the architecture its artifact name
  claims, and every macOS binary requires no newer system than 13.4
- Release body has a **What's new** section with the CHANGELOG entry, a
  **What's changed** section with GitHub's generated history, a **Downloads**
  table, and install notes
- Prerelease checkbox matches what you set
- One manifest is attached, named for the channel: `latest.json` for a
  stable release, `latest-beta.json` for a prerelease. Either way it lists
  `darwin-aarch64`, `darwin-x86_64`, `windows-x86_64`, `windows-aarch64`,
  `linux-x86_64` and `linux-aarch64`, each alongside its `.sig`. The run cannot reach this point without signing
  configured, so there is no unsigned release to inspect. A prerelease must
  NOT carry `latest.json`: clients on the stable channel fetch that path, and
  prereleases are only for clients that opted into the beta channel.
- Confirm an older installed build offers and installs the update.

## Troubleshooting

| Symptom                                             | Cause / fix                                                                                                                                                                           |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Build job fails                                     | Read the Actions log. Batch all fixes, push once. CI minutes are finite. Integration tests failing with a Groq 429/timeout is a rate limit, not your code: wait for reset and rerun. |
| One leg fails, the rest pass                        | Platform-specific toolchain issue. macOS needs its two Rust targets; check the "Ensure universal macOS Rust targets" step. Windows legs resolve `CARGO_TARGET_DIR` in the "Resolve build directories (Windows)" step. An ARM64 leg that cannot download or resolve a prebuilt archive means that archive is missing, not that the runner is wrong. A clang `-fPIC` rejection or a bindgen layout assertion is the ARM64 toolchain settings, described in `docs/decisions/462-platform-release-coverage.md`. |
| `Verify every required release artifact is present` fails | A build leg uploaded nothing for a platform, architecture or format the release promises. The message names the missing target. Check that leg's upload step before changing the guard in `scripts/ci/verify-release-artifacts.mjs`. |
| Release shows `github-actions[bot]`                 | `RELEASE_TOKEN` secret missing/wrong. Set it again: `gh secret set RELEASE_TOKEN --repo maus-inc/mausVoice --body "$(gh auth token)"` (or a fine-grained PAT with repo contents).     |
| Tag already exists                                  | You're releasing a version that was already tagged. Pick a new version or delete the old tag (only if you're sure).                                                                   |
| No Linux `.AppImage`                                | The matrix bundles `deb,rpm,appimage`; if AppImage packaging fails the whole Linux job fails. Check the log for linuxdeploy errors.                                                    |
| Body looks wrong                                    | `scripts/ci/generate-release-body.mjs` builds the release description from the matching `CHANGELOG.md` entry. You can run it locally with `ARTIFACTS_DIR=... RELEASE_VERSION=... RELEASE_TAG=... CHANGELOG_FILE=...` to preview. |
| Publish fails: `UPDATER_*` "are not configured"     | Expected fail-closed gate, for either channel. The only way through is to set the `UPDATER_*` secrets and rerun -- releasing as a prerelease hits the same gate, because it runs before the channel is chosen. |

## How the pieces fit

| Piece                                   | Role                                                                           |
| --------------------------------------- | ------------------------------------------------------------------------------ |
| `.github/workflows/release.yml`         | The whole pipeline: dispatch → five-way build → publish                       |
| `scripts/ci/generate-release-body.mjs`  | Produces the release description (title, canonical What's new, What's changed, Downloads, install steps) |
| `scripts/ci/build-updater-manifest.mjs` | Builds the signed `latest.json` the app's updater reads                        |
| `RELEASE_TOKEN` secret                  | Authorizes release creation as the maintainer                                  |
| `UPDATER_*` secrets                     | Minisign keypair that signs updater bundles (the manifest references them)     |
| `docs/RELEASE.md`                       | This file. Update it when the pipeline changes.                                |

## Rules that keep the pipeline healthy

- Never commit a signing key, a real `pubkey`, or `createUpdaterArtifacts: true`.
  The key that signs an update is the key the app trusts to execute code; a
  repo-visible one lets anyone mint a "valid" update. Keys come from secrets at
  build time, and the edit stays inside the build checkout.
- Never publish `latest.json` for a prerelease. `build-updater-manifest.mjs`
  throws unless the prerelease output path is exactly `latest-beta.json`, so a
  prerelease cannot reach the stable channel's file even if the publish job
  asked it to. The job is what CHOOSES that path, not what refuses: if either
  the choice or the throw is removed, that's a bug.
- No Apple/notary/Azure code signing. Anything referencing it will stall the run.
- `release.yml` is the single release path. The old multi-channel
  orchestrator (`release.yml` 3-channel, `_release-desktop-impl.yml`,
  `release-enterprise-*`, `release-docs`, `retry-release`, `publish-packages`)
  was removed. Don't recreate it.
- Keep `personal-fork-ci/workflows/` in sync with live CI templates; it's
  the re-apply fallback when a push token can't touch `.github/workflows/`.
