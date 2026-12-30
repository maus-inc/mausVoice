# Changelog

All notable, user-facing changes to mausVoice. This file is the only source of
release notes for GitHub Releases, the updater manifest, and the in-app What's
new dialog. Add one `## [<version>] - <YYYY-MM-DD>` entry per release and leave
older entries untouched. The release process guide documents the format.

## [0.1.6] - 2026-12-28

### Highlights

- Release notes now come from this file. The GitHub release, the updater
  manifest and the in-app What's new dialog all show the same text.

### Improved

- The GitHub release page separates the user-facing notes from GitHub's
  generated technical history, so merged pull requests and contributor credits
  no longer appear above the changelog.
- The past releases dialog shows each release's curated notes instead of the
  entire release body.

### Fixed

- A release with a missing, duplicated or malformed changelog entry stops before
  any artifact is published, instead of falling back to commit subjects or a
  generic description.
