# A style chosen while idle outranks the app's remembered style

Date: 2026-12-23
Status: accepted

## Context

In Manual styling with Automatic style loading on, starting a dictation loaded
the style stored for the focused app and wrote it over the live selection. The
stored style came from the previous dictation in that app, so it was always at
least one choice behind. A person who picked a style while the pill was idle
saw the pill change back to the app's older style at the next start, and the
whole utterance was processed with it. The stored style is updated only when a
dictation ends, so no amount of choosing between recordings could make the
selection stick.

## Decision

`local.explicitManualStyleToneId` records the style the person chose, while that
choice is still newer than the app's memory. `resolveManualStyleAtStart` reads it
with the app's tone, the active styles and the live selection, and returns one
of two outcomes.

- Adopt the app's style when no live explicit choice protects the selection, the
  app has a style, and that style is still active.
- Keep the live selection otherwise.

The protection ends when the app's memory catches up to the choice, because
there is nothing left to undo, and when a take saves the choice as that app's
style. Assigning a style from Writing Styles also ends it. That marker is not
kept per app, so an assignment to one app ends the protection for the focused
app too. The alternative, comparing the assignment's app against the focused
app at save time, needs a foreground lookup inside a settings write, and the
next take re-establishes the choice anyway.

Ending the protection is guarded by `local.explicitManualStyleChoiceVersion`,
which every explicit choice bumps. The version travels with the style snapshot
a take reads at its own stop, and a save clears only when the version is still
the one that snapshot recorded. Comparing style ids instead would let a save
erase a repeat pick of the same style made while it was queued, and reading the
version when the save runs would erase a pick made between the stop and a
deferred save.

A save reply is not allowed to rewind a newer selection either. `updateUser`
persists the whole user row, and a style pick writes that row without waiting
for that queue, so a reply that lands after a newer pick would restore the
selection the save was started for. The reply keeps the selection the row holds
when it arrives, which is what stops an older save from putting the pill back
and leaving the start rule looking at a marker that no longer matches the row.

Rejected: comparing `updatedAt` across the user and app-target rows. The two
writes happen in different tables and at different moments of the same
dictation, so their timestamps do not establish which choice is newer.

Rejected: disabling Automatic style loading. It is a separate feature, and the
bug is the precedence rule, not the feature.

## Consequences

The style the pill names is the style a take opens and closes with. The start
and stop snapshots read it through one helper, `snapshotLiveManualTone`, and the
two steps themselves live in `apps/desktop/src/utils/dictation-style-runner.ts`,
so the component and the lifecycle test run the same code rather than two
copies of it. The rule is a pure function, so the decision table is
tested without the store.

A preference save that fails never fails the take it was loading for. The
adoption write is best effort, the same as the focused-app lookup, because the
style is a preference and the recording is what the person asked for.

An explicit choice now wins over an app assignment stored before it, and the
following dictation overwrites that assignment. This matches how Manual mode
already treated app memory, as the last style used in that app. Turning
Automatic style loading off stops a start from adopting the assignment, but the
stop-time save still writes the take's style to that app, so the switch does not
keep an assignment. A person who wants it kept assigns it after the take that
would overwrite it.
