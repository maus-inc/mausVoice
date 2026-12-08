# mausVoice Homebrew tap

A [Homebrew](https://brew.sh) tap that installs the stable **mausVoice** macOS app from the official GitHub Releases.

## Install

```bash
brew tap maus-inc/mausvoice
brew install --cask mausvoice-desktop
```

Upgrade with:

```bash
brew upgrade --cask mausvoice-desktop
```

> `brew tap maus-inc/mausvoice` clones this repository
> (`maus-inc/homebrew-mausvoice`). The cask pulls the universal `.dmg` straight
> from the `maus-inc/mausVoice` GitHub Releases page.

## Stable releases only

The tap serves stable releases. The release workflow skips the cask jobs for a prerelease. The publishing job also re-reads the GitHub release and refuses to update the tap when the release is marked pre-release. A beta build reaches the app through the in-app beta update channel, not through Homebrew.

There is no separate beta cask. A beta cask would need a second bundle identifier, a second asset name and a second set of install instructions, while the in-app channel already covers beta testers. The single stable cask is the simplest architecture that matches the release process.

## Version tracking

The cask uses `strategy :github_latest`, which reads GitHub's latest non-prerelease release. `brew livecheck` discovers the newest stable upstream release. `brew outdated --cask` compares the installed version with the version in the published tap cask, so it reports an update only after the tap has moved. The download URL is templated on the release tag and the version.

## How the tap is published

The `release.yml` workflow in `maus-inc/mausVoice` publishes the cask after a stable release:

1. The `publish` job requires exactly one `mausVoice_<version>_universal.dmg` in the release artifacts and records its SHA-256.
2. The `validate-cask` job renders the cask and runs `ruby -c`, `brew audit --cask --online`, `brew style`, `brew fetch`, `hdiutil verify`, a real install and uninstall in a throwaway app directory, and `brew livecheck`.
3. The `publish-cask` job verifies the release is stable and latest, downloads the published DMG, and compares its SHA-256 with the build artifact.
4. `scripts/ci/publish-cask.mjs` fetches the tap, refuses a downgrade or a different digest for the same version, writes the cask and this README, commits, pushes with retry, and reads the remote tip back to verify the result.

The job authenticates with `RELEASE_TOKEN`, a PAT with `Contents: write` on `maus-inc/homebrew-mausvoice`. The token reaches git through an ephemeral credential helper, never a remote URL. The job checks the token's push permission before it downloads anything.

The cask and this README live in `maus-inc/mausVoice` under `homebrew-mausvoice/`. That directory is the source of truth. Do not edit the files in this repository by hand; the next release overwrites them.

## First-time setup (one-off, manual)

Create the tap repository and seed it with this README and an empty `Casks/` directory. Do not publish a cask from a prerelease. The first stable release creates it through `publish-cask.mjs`.

```bash
git clone https://github.com/maus-inc/mausVoice.git && cd mausVoice
git checkout <branch with homebrew-mausvoice/>
cd homebrew-mausvoice
git init -b main
mkdir -p Casks
touch Casks/.gitkeep
git add Casks/.gitkeep README.md
git commit -m "Seed the mausvoice tap"
git remote add origin https://github.com/maus-inc/homebrew-mausvoice.git
git push -u origin main
```

`prepareTap` accepts a tap with `README.md` and `Casks/`. The first stable release writes the cask, pins its checksum and replaces this README. Until then, `brew install --cask mausvoice-desktop` reports that the cask does not exist, which is the intended state for a tap that serves stable releases only.

Verify after the first stable release has published the cask:

```bash
brew tap maus-inc/mausvoice
brew install --cask mausvoice-desktop
brew audit --cask mausvoice-desktop
brew livecheck --cask mausvoice-desktop
```

The template in `homebrew-mausvoice/Casks/mausvoice-desktop.rb` is the source for the renderer. It is not published directly. The renderer replaces `{{tag}}`, requires a real `sha256`, and refuses `:no_check`, so a checksum-less cask is never published.

## Notes

- The cask installs the **universal** build (`mausVoice_<version>_universal.dmg`), which runs on both Apple silicon and Intel Macs.
- The app is currently **unsigned / not notarized**. Gatekeeper shows an "unidentified developer" warning on first launch; right-click the app and choose **Open** to proceed. See the caveats in the cask.
- `zap` removes app-specific data under `~/Library/` that carries the `com.mausinc.desktop` identifier. It does not remove the legacy `com.voquill.desktop` directory, which may belong to a separate installed app.
