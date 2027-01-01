# A local model delete runs after a five second undo window, not on the click

Date: 2026-12-29
Status: accepted

## Context

The catalogue's `Delete` removed the model files on the click. That is a multi
gigabyte action, and the panel offered no confirmation and no way back. The
row's own download path is already reversible in the sense that a cancelled
download can be restarted, but a delete could not be undone at all.

A confirmation dialog was the obvious alternative. The panel already has one
modal on screen, and a dialog for a reversible action that costs only a few
seconds of download adds a second modal for no gain.

## Decision

`requestLocalTranscriptionModelDelete` starts a five second window. The row
reads `Deleting...` while the files are still on disk, a snackbar reads
`Removing <model>.` with an `Undo` button, and the timer lives in the actions
module rather than in component state, so the row, the dialog and the settings
page can all unmount without cancelling the delete. `undoLocalTranscriptionModelDelete`
clears the timer and leaves the files.

A download cannot start on a model the window owns, and a delete cannot start
on a model whose transfer owns the files. Both refusals come from the same
place, because the two operations move the same bytes.

The snackbar's `duration` and the action's `expiresAt` are the same constant,
so `Undo` cannot outlive the timer that it reverses. Quitting inside the window
leaves the files, and the next status read reports the model installed, because
the pending flag is session-only in the store's partialized `local` slice.

## Consequences

Deleting is recoverable without a second modal, and the published row state
never claims a delete that has not happened. The cost is a five second delay
before the disk space returns, which the row's `Deleting...` label makes
visible rather than silent.

A future surface that deletes a model must call `requestLocalTranscriptionModelDelete`
rather than the sidecar delete directly, or it will bypass both the window and
the transfer guard.
