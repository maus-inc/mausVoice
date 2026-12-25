---
title: "Pill and multi-monitor issues"
description: "Reset an off-screen pill and distinguish overlay placement from recording health."
sidebar:
  order: 9
---

Use the tray/menu-bar action **Reset Pill Position**. It is enabled after a custom position exists and returns the pill according to the configured monitor reset strategy.

If a monitor was disconnected, current native implementations check whether the saved display remains available and recover toward a visible or primary display. Restart after changing the display topology if the native overlay was created before the change.

To move it manually, long-press until the ring appears, drag, and release. A quick click does not arm a move. Position clamping uses the visible monitor footprint, so the pill should not be deliberately placed fully off-screen.

If dictation works but the pill is absent, investigate overlay support rather than providers. The Linux helper uses layer-shell where supported and can fall back to X11/Xwayland on unsupported compositors such as GNOME/Mutter; audio and shortcuts may remain functional even when neither overlay path succeeds.

## When the pill never appears

A failed pill is a missing surface, not a failed launch. The dashboard, the tray, dictation and the composer review window do not depend on the pill, so mausVoice keeps running when the sidecar cannot start, reports that it is not ready, or exits during startup. Reviews then open in the composer window instead, and the app answers "no native pill" for the rest of that launch rather than retrying on every review.

The desktop writes one line per startup checkpoint to the log file, named `setup-...`, before that stage starts, carrying the stage before it and the gap since that checkpoint, plus the total since the process started, ending at `setup-complete`. A launch that stalls leaves the checkpoint of the stage it is inside as the final line, and the gap on the next line would have been that stage's duration. The native pill adds two records of its own after the `setup-native-pill` checkpoint: `native-pill-spawn` and `native-pill-ready`. A failure line names the reason, such as a missing binary, an exit before ready, or a readiness deadline. See [Diagnostic report](./diagnostic-report/) for where that log lives.

Restart after fixing the cause. The pill's answer is decided once per launch, so a repaired sidecar is picked up by the next start rather than mid-session.
