---
title: "Install on Windows"
description: "Install mausVoice on Windows and handle SmartScreen and input-capture setup."
sidebar:
  order: 4
---

Download the Windows installer from the latest [GitHub release](https://github.com/maus-inc/mausVoice/releases), then run it. Public release artifacts are currently unsigned, so Microsoft Defender SmartScreen may identify an unknown publisher.

## Choose the architecture

Releases publish an x64 installer and an ARM64 installer. Open **Settings → System → About** and read **System type**. A machine that reports a 64-bit ARM-based processor needs the ARM64 installer. A machine that reports a 64-bit x64-based processor needs the x64 installer. A 32-bit Windows installation is not supported, because neither installer contains a 32-bit build. The local transcription sidecar is a native binary, so a package built for the other processor type is not a supported configuration even where emulation lets it start.

Both installers contain the same application. Both embed the WebView2 bootstrapper, which installs the runtime when it is missing. That step needs an internet connection, so install on a connected machine unless WebView2 is already present.

## SmartScreen flow

1. Confirm that the installer came from `github.com/maus-inc/mausVoice/releases`.
2. In the SmartScreen dialog, choose **More info**.
3. Select **Run anyway**, then finish the installer.
4. Launch mausVoice from the Start menu and complete onboarding.

The installer includes the WebView2 bootstrapper required by the Tauri interface. If installation is interrupted, rerun the same installer before attempting manual WebView repairs.

## Window frame

Windows keeps the custom title bar, with minimize, maximize and close drawn as three square cells at the right edge. Hovering the maximize cell shows the Windows 11 Snap Layouts flyout, so the window snaps the same way a window with a native frame does. The flyout needs Windows 11, and a zone has to fit the window's 800 logical pixel minimum width, so the narrowest zones stay unavailable until the shell gains a compact navigation surface. Closing the window hides mausVoice to the notification area rather than ending the process.

## Input setup

mausVoice needs more than clipboard access to deliver text into another application. Settings can show a Windows input-setup action that grants administrator privileges and input-capture access; Windows displays a User Account Control prompt when that action runs. Complete it only from the installed mausVoice application.

The default Windows dictation shortcut is **Left Windows/Meta + Left Control**. If that combination is reserved by another utility, change **Settings → Shortcuts → Hotkey shortcuts → Hold to dictate**. Test with Notepad before debugging a browser, game, terminal, or elevated application because those targets can impose their own input restrictions.
