# Review remediation stops at the behaviour

Date: 2026-12-01
Status: accepted

## Context

Review of the pill boundary work raised findings about how the tests are written
alongside findings about what ships. Fixing the former would move the recorded
silhouette and ink measurements the pull request's evidence depends on, so the line
had to be drawn once and stated rather than settled finding by finding.

## Decision

A finding is fixed when it concerns behaviour, geometry, an OS call, or a claim the
code makes about itself. A finding about test style is left alone: splitting a large
test, renaming a fixture, or rewriting an assertion that already fails when the
behaviour breaks.

Left open, deliberately: the GTK pill's captured-frame tests keep one shared Cairo
setup per test rather than a fixture, and the recorder asserts across a timeline of
its own. Each could read better; none changes what is drawn.

`paint_contact` used to be on this list for repeating `settle`'s step loop. It does
not any more: it calls `settle` itself, so a change to the spring setup reaches
every caller. The record kept the old wording past the fix, which made a closed
finding read as an open one -- worth correcting rather than leaving, because the
whole point of the list is that a reader can trust it to be current.

Platforms that are compiled and linted but never launched are reported as such. No
finding is closed by pointing at another instance of the same pattern.

## Consequences

The measurements stay comparable across review rounds, because the tests that
produce them do not move for style. A reviewer who wants the test style changed has
to accept re-measuring, and this is a limit on what review can ask for rather than a
claim that the tests could not be tidier.
