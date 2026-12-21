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
