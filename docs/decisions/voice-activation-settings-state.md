# Voice activation settings state boundary

Date: 2026-12-20

## Decision

The settings section keeps per-mount form and recorder state in `useState`.
Only the activation data itself lives in the store.

## Why

The component
`apps/desktop/src/components/settings/VoiceActivationSettingsSection.tsx` holds
`draft`, `busy`, `recordings`, `recorderOpen`, `confirmClear`, `saveError` and
similar values. They describe one visit to the settings panel. A draft the user
is typing, an open recorder, or a save error should not survive closing the
panel and returning, and a store slice would need an explicit reset on every
mount to avoid exactly that.

The persistent data (enabled, start and stop phrases, samples, shortcut) is
already read and written through the store actions, which is the single source
of truth the repository requires.

## Evidence

CodeRabbit asked on
`apps/desktop/src/components/settings/VoiceActivationSettingsSection.tsx:463`
to move the transient hooks into Zustand. The refactor would make the draft,
recorder, and error states outlive their component, so the thread was answered
with this boundary and resolved.

## Reuse

When a settings control holds data that must survive a remount, put it in the
store. When it holds what the user is doing right now, keep it in the component
and let unmount discard it.

## 2026-12-29: focus recovery is derived, not stored

`ModelDownloadStatus` kept a `recoverFocus` boolean in `useState`, set by one
effect from the phase transition and read by a child effect. The child effect
then had to ask whether focus had already been lost, so two components owned one
transition.

The card now holds an `actionRef` and runs the recovery inside the transition
effect it already had. That effect runs after the alert has rendered and
committed, so the button it focuses exists. It removes the extra state and the
extra render, and the recovery condition reads from the transition instead of a
copied flag. When the transfer succeeds the whole card unmounts, so the
recovery falls back to the enable switch. `useVoiceActivationModelMissing` reads `modelPhase`
from the store for the same reason: `enabling` is per mount, so a remount during
a download would otherwise prompt for a model that is already arriving.
