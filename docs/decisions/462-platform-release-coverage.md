# Release coverage for #462

Date: 2026-12-08
Issue: #462

## What ships

macOS 13.4 or newer as one universal disk image, Windows on x64 and ARM64,
Linux on x64 and ARM64 in DEB, RPM and AppImage. The build matrix is the
supported set. Anything else is unverified rather than refused.

## Why the macOS floor is 13.4

The local transcription engine links ONNX Runtime 1.23.2, resolved by
`runtime_asset()` in `packages/rust_transcription/build.rs` from
`onnxruntime-osx-universal2-1.23.2.tgz`. Both slices of the dylib in that
archive carry `LC_BUILD_VERSION` `minos 13.4.0` and `sdk 14.4.0`, measured on
2026-12-08 by parsing the Mach-O load commands. A binary that links it cannot
load on 13.0 to 13.3 whatever the app itself declares. `tauri.conf.json` carries 13.4
and `scripts/ci/verify-macos-deployment-target.mjs` reads the packaged Mach-O
load commands, so the declared value cannot drift from the built one.

## Why no Windows on Intel, no 32-bit, no musl

`runtime_asset()` in `packages/rust_transcription/build.rs` resolves a
prebuilt ONNX Runtime archive per target. There is no `windows-x86` or
`x86_64-unknown-linux-musl` entry, so those legs would build an app that
cannot transcribe. Adding a leg means adding an archive first.

## How a leg proves itself

Each leg carries `binary_format` and `binary_arch`. It runs
`scripts/ci/verify-binary-arch.mjs` against the packaged bundle, which reads
the PE machine field or the ELF `e_machine` rather than trusting the file
name, and fails when the bundle holds no such binary at all. The macOS leg
runs `scripts/ci/verify-macos-deployment-target.mjs`. The publish job runs
`scripts/ci/verify-release-artifacts.mjs` after the signing gate and before any
manifest is written, so a target that produced nothing stops the release
instead of shipping an incomplete set.

## Artifact naming

The bundler spells one architecture three ways (`x64` for MSI and NSIS,
`amd64` for DEB and AppImage, `x86_64` for RPM). `scripts/ci/release-artifacts.mjs`
holds one table that reads all three and maps them to the updater vocabulary,
and the release body, the missing-artifact guard and the updater manifest all
read it. A new format is added there once.
