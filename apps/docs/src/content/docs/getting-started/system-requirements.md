---
title: "System requirements"
description: "Check the supported desktop targets and practical requirements before installing."
sidebar:
  order: 2
---

mausVoice is built as a Tauri desktop application and ships separate packages for macOS, Windows, and Linux. Use an artifact intended for your platform; installers are not interchangeable.

## Supported targets

Each release builds a package set for every platform and processor architecture listed below. Pick the set that matches the machine you are installing on. An ARM64 package does not run on an x64 machine. An x64 package can start under emulation on Windows on ARM, but the local transcription sidecar is a native binary, so the ARM64 package is the supported choice there.

| Platform | Processor | Packages |
| --- | --- | --- |
| macOS 13.4 or newer | Apple Silicon and Intel | Universal `.dmg` |
| Windows | x64 | `.exe` installer, `.msi` |
| Windows | ARM64 | `.exe` installer, `.msi` |
| Linux | x64 | `.deb`, `.rpm`, `.AppImage` |
| Linux | ARM64 | `.deb`, `.rpm`, `.AppImage` |

Each row is built and checked by the `Build Desktop` job in `.github/workflows/build-desktop.yml`, one leg per platform and processor type, and the same five legs run in `.github/workflows/release.yml` before anything is published. A release is only produced when every leg uploaded its packages and passed its architecture check.

- **macOS:** the minimum is 13.4. The bundled ONNX Runtime builds against that version, so an older system cannot load it. One universal bundle covers Apple Silicon and Intel.
- **Windows:** Windows must be a 64-bit installation, because neither installer contains a 32-bit build. Current releases produce an NSIS installer and an MSI for both processor types. Both embed the WebView2 bootstrapper, which downloads the runtime during installation when it is missing, so the install needs an internet connection unless WebView2 is already present. Global capture and text insertion may request elevated input access. Check **Settings → System → About** for the processor type when you are unsure which installer to download.
- **Linux:** releases provide Debian, RPM and AppImage packages for x64 and ARM64. They are built on Ubuntu 22.04, so they need glibc 2.35 or newer. Desktop behavior varies more because global shortcuts, simulated input, and overlays depend on X11 or the active Wayland compositor. Run `uname -m` to confirm the architecture, which prints `x86_64` or `aarch64`.

All platforms need a working microphone or audio input device. API-backed transcription and post-processing need network access to their configured endpoints. Local transcription can run without a provider connection after its model has been downloaded.

## Storage and compute

Reserve space for the app plus any local models. The selectable downloads range from **77 MB** for Whisper Tiny to **3.1 GB** for Whisper Large v3, with the ONNX Parakeet/Canary models between roughly **613 MB and 1.03 GB** and the sherpa-onnx SenseVoice model at roughly **226 MB**. Temporary download and installation overhead means free space should exceed the displayed model size. Larger models generally demand more memory and take longer on modest hardware.

GPU availability is discovered by the local sidecar. Do not assume the presence of a GPU guarantees acceleration: the supported execution device must appear in the local model configuration. CPU remains the portable fallback.

## Before troubleshooting

Use the latest release artifact, not a source archive. Confirm that the microphone works in another native application, and identify whether the session is X11 or Wayland on Linux with `echo $XDG_SESSION_TYPE`. Those details narrow most first-run failures quickly.
