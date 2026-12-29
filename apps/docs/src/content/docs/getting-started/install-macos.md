---
title: "Install on macOS"
description: "Install an unsigned mausVoice release on macOS and grant the permissions dictation needs."
sidebar:
  order: 3
---

Current public artifacts are intentionally unsigned and are not notarized. macOS therefore requires an explicit first-open confirmation even when the download is valid.

Releases need macOS 13.4 or newer. The bundled ONNX Runtime is built against that version, so an older system cannot load the local transcription engine. One universal disk image covers both Apple Silicon and Intel, and macOS picks the matching slice when the app launches.

## Disk image

1. Open the latest [mausVoice release](https://github.com/maus-inc/mausVoice/releases) and download the macOS `.dmg`.
2. Open the disk image and drag mausVoice into **Applications**.
3. In Finder, open **Applications**, Control-click mausVoice, choose **Open**, and confirm. Using the context menu is important when the normal double-click is blocked as coming from an unidentified developer.
4. Complete microphone and input/accessibility permission prompts during onboarding.

A warning by itself does not establish whether a file is safe. Verify that the download came from the `maus-inc/mausVoice` release page and inspect the release notes and checksums when supplied.

## Window frame

macOS draws the traffic lights in the top-left corner of the app header, so close, minimize and zoom behave the way they do in other macOS windows. The app paints the rest of the header itself.

## Homebrew cask

The release workflow updates a Homebrew cask only after a stable release. It validates the cask with Homebrew on macOS and verifies the published DMG checksum before it pushes to `maus-inc/homebrew-mausvoice`. Prereleases never reach the tap.

```bash
brew tap maus-inc/mausvoice
brew install --cask mausvoice-desktop
```

Upgrade it later with:

```bash
brew upgrade --cask mausvoice-desktop
```

Check the stable version the tap can see with:

```bash
brew livecheck --cask mausvoice-desktop
```

If macOS permissions were denied, open **System Settings → Privacy & Security** and review Microphone and Accessibility/Input Monitoring access for mausVoice. Permission labels can differ between macOS versions. Restart mausVoice after changing them so the native event tap and recorder are recreated.
