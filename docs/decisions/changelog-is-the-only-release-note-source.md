# CHANGELOG.md is the only release-note source

Date: 2026-12-28
Status: accepted
Issue: #578

## Context

Release notes were produced in more than one place. `generate-release-body.mjs`
accepted free-form dispatch text, otherwise derived notes from commit subjects,
and fell back to a generic sentence. The updater manifest and `changelog.json`
carried whatever text that step produced. The desktop release-history dialog
rendered the entire GitHub release body, including the downloads table and
GitHub's generated PR list.

That made it impossible to state what a release told users, and a missing or
empty note could publish silently.

## Decision

`CHANGELOG.md` at the repository root is the single source. Each release is one
`## [<strict SemVer>] - <YYYY-MM-DD>` entry. `scripts/ci/changelog.mjs` is the
only parser, and it fails on a missing, duplicated, malformed or empty target
entry.

The release workflow validates the entry in the `validate` job, before any
platform build. The publish job extracts it once, writes the normalized notes
artifact, and every consumer reads that artifact. The dispatch no longer accepts
release notes.

The GitHub release body has two collapsible sections. What's new is the
canonical entry. What's changed is GitHub's generated technical history, fetched
through `releases/generate-notes`. The desktop history dialog extracts the
What's new section from each release body, so technical content stays on GitHub.

Rejected: Release Please and other release-management frameworks, because the
project publishes from a manual dispatch and signs its own artifacts; AI-authored
changelogs, because the notes are a product statement a maintainer writes;
keeping commit-subject fallback, because it makes an incomplete entry look
complete.

## Consequences

A maintainer must write the entry before dispatching. A release with no entry
fails early and visibly.

Historical release bodies keep working. The parser accepts the earlier
`<details>` wrapper, the `## What's new` heading, and a body that was only notes;
a body with no user-facing section renders as "No notes" rather than the whole
release page.

Changing the entry changes all three outputs with no second edit. Tests pin that
the same normalized string reaches the GitHub body, the updater manifest and
`changelog.json`.
