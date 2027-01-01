# A take's stop-time style is what its app remembers

Date: 2026-12-29

Issue #590's review asked which of two writes owns an app's remembered style:
the style a take captured at its stop, or a per-app pick the person made while
that take was still finalizing. The answer was already fixed by code and by a
test, but nowhere written down, so the code comment claimed a protection the
write does not perform.

## Decision

The take's stop-time style wins for that one app row.

- `saveManualStyleForApp` writes the take's stop snapshot to the app target after
  the take has finished delivering. A per-app pick made in the meantime is
  replaced by that snapshot.
- The person's explicit choice is a separate record and is never cleared by this
  write. A choice newer than the stop keeps protecting every app whose row the
  take did not write, which is what makes the deferral safe.
- The write is skipped when the row already holds the take's style, and it never
  writes a style that has been deleted.

The reasoning is dictation-shaped: the person spoke that sentence while a style
was selected, and the app they spoke it into should remember the style it was
spoken in. A pick made during finalization describes the next recording, and the
next take writes it when it ends.

## Evidence

- `apps/desktop/src/actions/app-target.actions.test.ts`, test "keeps a pick made
  between the stop and a deferred save": the take still writes its own style and
  the newer explicit choice survives.
- `apps/desktop/src/actions/app-target.actions.ts`, the comment above the
  satisfied marker: a cancelled or failed write leaves the row on its old tone
  and the choice keeps protecting that app.

## Consequences

- A per-app pick made while a take finalizes is visibly replaced when the take
  finishes. The row follows the take, and the next recording picks the person's
  choice up again through the start-time restore.
- The comment above the deferred write in `DictationSideEffects` now states this
  precedence instead of claiming a version ordering the write does not use.
- If a later change makes the direct pick outrank the take, it replaces this
  rule and updates that test. Layering a second guard on top would leave two
  owners of one row.
