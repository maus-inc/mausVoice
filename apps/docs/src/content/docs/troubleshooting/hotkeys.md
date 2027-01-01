---
title: "Hotkey not detected"
description: "Resolve shortcut conflicts and platform registration before changing transcription settings."
sidebar:
  order: 2
---

If the pill does not react, transcription has not started. Leave provider and model settings alone until shortcut capture works.

Open **Settings → Shortcuts → Hotkey shortcuts**, confirm **Hold to dictate**, and test it while a plain editor has focus. Choose a combination not reserved by the OS, window manager, keyboard utility, or target app. Compact keyboards can map Fn at firmware level, preventing applications from seeing it normally.

On macOS, revisit input/accessibility permission and restart the app. On Windows, run **Configure input permissions** and test outside elevated applications first. On Linux, identify X11 or Wayland. Sway must include `~/.config/sway/mausvoice-hotkeys`; Hyprland must source `~/.config/hypr/mausvoice-hotkeys.conf`; reload the compositor after changes.

If the binding works only with mausVoice focused, global capture is blocked or not registered. If another shortcut works, keep the replacement and report the specific unavailable key combination and platform.

## Global hotkey stops working after sleep or unlock (Windows)

The Windows low-level keyboard hook used for global capture is torn down when the workstation sleeps or the session is locked. mausVoice installs a hidden top-level tool window that subscribes to `WM_POWERBROADCAST` and `WM_WTSSESSION_CHANGE`, and a native recovery episode re-registers the hook and reopens the held microphone when the machine comes back.

One wake can arrive as three notifications, an APM resume, the display returning to on, and a session unlock, and they are folded into a single recovery within three seconds. Recovery also checks before it acts: a capture stream that survived the suspend is left open rather than being rebuilt, the microphone the user chose is the one that gets reopened, and the pill process is replaced only when it exited after reaching its ready state.

mausVoice writes one line per recovery step and a summary line for the whole recovery. The summary names each subsystem and its outcome, for example:

```
... 690ms: keyboard=ok, audio=skipped, pill=skipped
```

`skipped` means that subsystem had nothing to recover, such as no held capture stream or a pill that never started. `failed` means it did not come back, and the line says why. If a hotkey still does not work after waking, include that line in a diagnostic report.
