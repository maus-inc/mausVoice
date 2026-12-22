---
title: "Floating pill"
description: "Read, move, and reset the native recording indicator across displays."
sidebar:
  order: 4
---

The pill is the small always-on-top recording indicator implemented separately for macOS, Windows, and GTK/Linux. It reports recording state and gives quick spatial feedback. With **Review before insert** enabled it also hosts the editable review panel, so a transcript can be corrected in the same surface you were watching while you spoke. [The review guide](../guides/transcript-review/) shows every decision and the expiry.

## Read the outcome message

When a dictation finishes in a way you should know about, the app shows a short message instead of dropping straight to idle. The message names what happened to the recording:

- **Saved for retry** when the audio was stored and the transcript can be produced later from History.
- **Audio not saved** when the recording could not be stored, so it cannot be retried.
- **Recording not kept** when Incognito mode, an ephemeral session, or Agent mode keeps the recording out of History by design.
- **Partial result. Audio not saved** when only part of the audio reached the provider and nothing was stored for a retry.
- **No audio captured** when the microphone delivered nothing usable.
- **Recording failed** when capture stopped with an error.
- **Please restart MausVoice to continue** when the microphone could not be released and a restart is the only fix.
- **Connection unavailable. Recording continues locally.** when the streaming provider could not connect while the microphone kept recording.

The message stays for between one and five seconds and never blocks the next recording. Starting a new dictation takes over the pill immediately, and a message from an earlier recording cannot replace it.

A pill you set to hidden does not appear for a message without a button, so the same text is shown in the app window instead. It is shown in one place only: the window carries the message when the pill cannot draw it, and the pill carries it otherwise.

## Reposition it

1. Press and hold the idle pill until its outline indicates that dragging is armed.
2. Keep holding and move the pointer. The pill follows from the point where it was grabbed.
3. Release at the desired position. The ring fades after release and the position is persisted.

Positioning is clamped to the visible monitor area. On multi-monitor systems the native implementation identifies the relevant display and recovers toward an available monitor if a saved display is disconnected.

Use the tray menu's **Reset Pill Position** action to return to the default placement. The reset item is disabled when there is no moved position to reset. Native position-change events keep this menu state synchronized.

## Find the pill

The pill can sit on any display. Under Settings, Appearance, Pill, choose Alt, Shift or Control in **Show pill position with modifier double-tap**, then double-tap that key. On macOS those are the Option, Shift and Control keys. The pill draws its long-press outline at its current position, complete from the first frame, holds it, then fades it. A keyboard trigger does not play the sweep or the confirmation pulse that a pointer hold plays.

The setting starts at Disabled and stays disabled after an upgrade. The gesture never starts a recording, moves the pill, or changes its saved visibility. A hidden pill appears for the outline and hides again when it ends.

On Windows and macOS the gesture reads the same global keyboard listener dictation uses, so it works while another application has focus. The gesture itself consumes no keys, so normal modifier shortcuts and typing are unaffected.

On Linux, the gesture needs a global keyboard listener. An X11 session has one. A Wayland session does not, so the setting stays hidden there.

On macOS, choosing Control means a double-tap also starts the system Dictation shortcut. If both are enabled, a Control double-tap can start Dictation and play the pill animation. Choose Alt or Shift if that conflict matters.

On Linux, placement depends on the active display backend. The helper uses layer-shell on supporting Wayland compositors and attempts an X11/Xwayland fallback when the compositor does not support layer-shell, notably on GNOME/Mutter. Dictation can continue even if no usable overlay backend is available.
