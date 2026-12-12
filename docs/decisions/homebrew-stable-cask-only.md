# Homebrew keeps one stable cask and discovers versions from GitHub's latest release

Date: 2026-12-07
Status: accepted

## Context

Issue #461 asked whether mausVoice should keep one Homebrew cask or add a beta cask like Voquill. The existing cask read `https://github.com/maus-inc/mausVoice/releases.atom`, which includes prereleases, and its regex could report a prerelease tag as a stable version without a matching asset. The release process already has a beta update channel through `latest-beta.json`, and every published release so far is a prerelease, so the tap has never received a cask from the automation.

Voquill ships separate stable and dev casks. Its dev cask exists because the dev build has a different bundle identifier and asset name. mausVoice has one bundle identifier and one universal DMG.

## Decision

Keep one cask, `mausvoice-desktop`, and serve stable releases only.

- The cask livecheck uses `url :url` with `strategy :github_latest`, so Homebrew reads GitHub's latest non-prerelease release.
- The cask jobs run only for a stable version, and the publishing job re-reads the release and refuses a prerelease or an older stable release.
- The renderer rejects a prerelease version even when called directly.
- Do not add a beta cask until a distinct beta bundle identifier and asset name exist and a separate decision accepts the maintenance cost.

## Consequences

The tap has one install path, one checksum and one set of instructions. Beta testers use the in-app beta channel, which already exists and is opt-in. A Homebrew user cannot receive a prerelease by accident.

Adding a beta cask later requires a new bundle identifier, a new asset naming scheme, a second cask, a second livecheck and a second publishing path. That is real work, and this record is the place to revisit it.
