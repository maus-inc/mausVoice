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

## Why no 32-bit Windows and no Linux musl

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

The publish step and that guard are compared directly. The step lists a glob
per kind, and a kind the guard requires without a glob would be built, named in
the release body and never uploaded, which is what the RPM row did before
`dist/**/*.rpm` was added. `scripts/ci/verify-release-artifacts.test.mjs` reads
the `files:` block and fails on any missing kind, and
`scripts/ci/build-desktop-fork-sync.test.mjs` fails when the fallback copy under
`personal-fork-ci/` stops matching the workflow it stands in for.

## Artifact naming

The bundler spells one architecture three ways (`x64` for MSI and NSIS,
`amd64` for DEB and AppImage, `x86_64` for RPM). `scripts/ci/release-artifacts.mjs`
holds one table, `archFromAssetName`, that reads the token from the suffix each
format writes and maps it to the updater vocabulary. The release body, the
missing-artifact guard and the updater manifest all read it, so a spelling is
added once and a version such as `0.1.7-arm64.1` cannot be read as the
architecture.

A new format still needs two edits. Add its suffix to `archFromAssetName`, and
add an entry to `INSTALLER_TYPES` in `scripts/ci/build-updater-manifest.mjs`,
which decides what the updater publishes and which key each installer takes.
DEB and RPM stay out of that registry on purpose, because Tauri v2 emits no
detached signature for them.

## Why the Windows ARM64 leg overrides three toolchain defaults

ggml refuses to configure its ARM backend with MSVC (`MSVC is not supported
for ARM, use clang` in `ggml/src/ggml-cpu/CMakeLists.txt`), so the leg builds
the transcription sidecar with clang while the Tauri app keeps MSVC. Three
defaults in that path are wrong for it, and each one failed the leg on its own.

- whisper-rs-sys asks cmake-rs for position independent code, cmake-rs builds
  the CMake flag list from the flags cc-rs produced, and cc-rs honours the
  request with `-fPIC` for a clang GNU driver. clang answers
  `unsupported option '-fPIC' for target 'aarch64-pc-windows-msvc'` during its
  own compiler test. Defining `CMAKE_C_FLAGS` and `CMAKE_CXX_FLAGS` in the
  environment makes cmake-rs skip that list, so the flags carry the target
  triple and nothing else.
- bindgen 0.71 returns `whisper_full_params` as an empty byte when it parses
  the ARM64 headers with libclang 22, so the size assertion in the generated
  bindings fails with `1_usize - 296_usize`. The x64 Windows leg parses the
  same header with the same libclang and succeeds, and every parser on the
  image is LLVM 22, so the leg installs `libclang==18.1.1` from PyPI and points
  `LIBCLANG_PATH` at it.
- The Tauri build selects the Visual Studio generator, which ignores `CC` and
  `CXX`. `CMAKE_GENERATOR=Ninja` is what carries the compiler choice to CMake.

The durable fix for the bindgen problem is bindgen 0.72 or newer, which
whisper-rs-sys 0.15 ships and whisper-rs 0.16 requires. That upgrade also moves
whisper.cpp from 1.7.6 to 1.8.3, which changes the transcription engine on
every platform, so it belongs in its own change with its own listening tests.
Until then the leg pins the parser instead.
