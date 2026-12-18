# Sandbox coverage gaps

This register lists the repository verification stages that a network-restricted Linux x86-64 sandbox still cannot run even with `vendor/sandbox-toolchain`.

Read `engineering/sandbox-vendored-toolchain.md` first and check `vendor/sandbox-toolchain` (`FETCH.md`, `MANIFEST.sha256`, `system/PKGS.txt`) before citing any gap here. Report a gap number in a pull request only when an item in `Open gaps` or `Accepted environment limits` actually blocked a required gate for your diff.

On a host with unrestricted egress or native platform tooling, none of these gaps apply unless the host itself lacks the required hardware or credentials. Probe before reporting a gate as blocked.

## Open gaps

These gaps are vendorable or wiring-dependent items that remain open for restricted Linux x86-64 sandboxes.

### G10 (partial). Unvendored transcription model bundles

`vendor/sandbox-toolchain` ships Whisper `ggml-tiny.bin`, Whisper `ggml-base.bin`, and the SenseVoice ONNX bundle under `models/`. Point `RUST_TRANSCRIPTION_MODELS_DIR` at a `/tmp` copy of those directories to run the corresponding `#[ignore]` integration tests in `packages/rust_transcription/tests/sidecar_integration.rs`.

The larger bundles remain unvendored because of archive size:

- Parakeet CTC and Parakeet TDT ONNX bundles
- Canary 1B ONNX bundle
- Larger Whisper GGML weights (`small`, `medium`, `large`)

Those tests fetch from `huggingface.co`, which a restricted sandbox cannot reach. When a change touches those model loaders, run the non-ignored tests plus the vendored whisper and SenseVoice tests locally, and report `G10` for the unvendored bundles.

### G11 (partial). `tauri-driver` does not start on glibc 2.36

`drivers/tauri-driver/tauri-driver` requires `GLIBC_2.39` and a restricted sandbox host
provides `GLIBC_2.36`, so the binary cannot start. Measured on 2026-12-18 with
`objdump -T`, which reports `pidfd_spawnp` and `pidfd_getpid` at `GLIBC_2.39`.

Relinking against the vendored Debian 12 sysroot does not lower the floor. The
requirement comes from the prebuilt Rust standard library, not from the link step, and a
rebuild with `-C link-arg=--sysroot` produced the same floor.

`WebKitWebDriver` and `chromedriver` are present and are not the blocker. Report `G11`
for the WebDriver suite and say the driver binary cannot start. The fix is `G29`.

### G14. Release bundlers and platform installer packaging

`tauri build` packaging produces `.dmg` on macOS, `.exe`/`.msi` on Windows, and `.AppImage`/`.deb`/`.rpm` on Linux. The vendored payload does not carry `appimagetool`, `linuxdeploy`, NSIS, WiX, or signing and notarization keys.

Run compile, clippy, and test gates locally, and leave installer bundling and signing to `.github/workflows/build-desktop.yml` and `.github/workflows/release.yml`. Report `G14` when a task requires an actual release bundle check.

### G28. Sysroot runtime closure

The Debian sysroot is link-time only. It carries no `libc.so.6`, no `ld-linux`, no
`libgcc_s.so.1` and no `libz.so.1`, and its own `libpsl.so.5` records `NEEDED
libunistring.so.2` and `NEEDED libidn2.so.0`, which it does not ship. A transitive walk
from `WebKitWebDriver` and `libwebkit2gtk-4.1.so.0` resolves 153 objects and leaves 12
`NEEDED` entries unresolved.

Expect `pnpm gen:bindings` and the desktop Rust test binary to fail to start on a host
that lacks those libraries. Report `G28` when a gate fails at load time with
`libunistring.so.2` or `libpulsecommon-16.1.so`.

`libpulsecommon-16.1.so` is present but sits in `usr/lib/x86_64-linux-gnu/pulseaudio/`,
which the loader does not search. `setup-toolchain.sh` adds that directory.

### G29. Static `tauri-driver`

The payload carries no `rust-std` for `x86_64-unknown-linux-musl`, which is what a static
`tauri-driver` needs. A musl build of 2.0.6 has zero `GLIBC_` references and starts on any
host. Report `G29` alongside `G11` until the target lands.

### G30. `x86_64-pc-windows-gnu` standard library

The payload installs `rust-std` for `x86_64-pc-windows-msvc` and
`aarch64-apple-darwin`. The `windows-gnu` target is absent, so a local
`cargo check --target x86_64-pc-windows-gnu` cannot compile `#[cfg(windows)]` code even
though `x86_64-w64-mingw32-gcc` is present. Report `G30` when a change touches
Windows-gated Rust and say that `rust-windows-gated` on `windows-2022` is the only
compiler that saw it.

### G31. `playwright-core` for `ui-capture`

`scripts/verify/ui-harness.mjs` and the `ui-capture` skill need `playwright-core`. The
repository does not depend on it and the payload does not carry it, so a capture needs
`npm install --prefix /tmp/ui-capture-deps playwright-core` and that needs the npm
registry. Report `G31` when a UI change needs a recording, and inspect `apps/preview`
instead.

### G32. No audio device and no null sink

The sandbox has no sound server and no capture device, so `cpal` enumerates nothing.
Report `G32` for a change whose behaviour depends on a real input device. The fault-path
script `scripts/ci/run-alsa-fault-tests.sh` covers the failure modes without hardware.

### G33. No Vulkan device

The sysroot carries the Vulkan loader and no ICD, so `vkEnumeratePhysicalDevices`
returns zero devices. Report `G33` when a change selects a GPU execution provider.

### G34. No offline `pnpm` or `node_modules`

The payload carries no `pnpm` and no package store, so the root TypeScript gates need the
npm registry. Report `G34` when a diff cannot be type-checked, linted or tested locally
because the workspace never installed. Do not report `G34` for a Rust-only diff.

### G35. Local Sonar rule parity

`eslint-plugin-sonarjs` is not installed and the SonarCloud result cannot be read from
the sandbox. Report `G35` for a rule that only Sonar catches, and name the rule. Read the
Sonar annotation on the pull request after the first push.

### G36. Unvendored Parakeet, Canary and larger Whisper bundles

Extends `G10` with the bundles still missing: Parakeet CTC, Parakeet TDT, Canary 1B, and
`ggml-small` and above. Report `G36` for those loaders.

### G37. Installer bundles and signing

`appimagetool` and NSIS are not in the payload, so no Linux AppImage or Windows installer
bundle can be produced locally. See `G14` for the signing half, which no artifact can
close. Report `G37` when a change needs a produced bundle.

### G38. Stageshow films, `lefthook` and accented speech

`stageshow` needs a `node_modules` tree for `film.mjs`, which `G34` blocks. The payload
also carries no non-US-accented English audio, so accent recognition is unmeasured
locally. Report `G38` for a film gate or an accented-speech claim.

## Accepted environment limits

These constraints belong to the sandbox runtime itself and cannot be closed by vendoring files. Report them explicitly when a change depends on them, and verify them on CI or a developer machine.

- **External provider credentials.** `apps/desktop/test/integration/` tests that call live APIs (such as `GROQ_API_KEY`) require real credentials and external network egress.
- **Physical audio devices.** Real microphone capture and playback require OS audio hardware. Use unit mocks and `scripts/ci/run-alsa-fault-tests.sh` for Linux fault-path coverage.
- **Native macOS and Windows linking and execution.** Cross-target `rust-std` in `vendor/sandbox-toolchain` supports `cargo check --target` for `x86_64-pc-windows-msvc` and `aarch64-apple-darwin`, but linking and executing platform-specific code (`#[cfg(windows)]`, `#[cfg(target_os = "macos")]`, `apps/windows-installer`, `packages/rust_macos_pill`, `packages/rust_windows_pill`) runs on CI runners (`windows-2022` and macOS).
- **Container runtime.** The sandbox has no Docker daemon, so the `config/` compose stack cannot run inside it.
- **Interactive desktop windowing.** Real compositor rendering and manual hardware interaction require a desktop session outside headless `xvfb` and preview harnesses.
- **Sandbox resource ceilings.** Memory limits require `CARGO_BUILD_JOBS=1` on `cargo test` to avoid linker OOM kills, and workspace snapshot caps require keeping fetched toolchains, `CARGO_HOME`, and `CARGO_TARGET_DIR` under `/tmp`.

## Closed gaps

Every gap ID below is covered by `vendor/sandbox-toolchain` on Linux x86-64. Do not report these gates as unrunnable before fetching the matching tools per `engineering/sandbox-vendored-toolchain.md` and `FETCH.md` on the branch.

| Gap ID        | Capability                                                                                                                                                                                                        | Branch location                                              |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| G9            | `ffmpeg`, `ffprobe`, `gifsicle` for `ui-capture` video and GIF encoding                                                                                                                                           | `system/tools/bin/`                                          |
| G10 (partial) | Whisper `ggml-tiny.bin`, `ggml-base.bin`, and SenseVoice ONNX weights                                                                                                                                             | `models/`                                                    |
| G12           | `rust-std` for `x86_64-pc-windows-msvc` and `aarch64-apple-darwin` for cross-target `cargo check`                                                                                                                 | `rust/targets/`                                              |
| G13           | `gitleaks` static binary for `pnpm run test:secret-scan` Phase 2 and commit-range secret scans                                                                                                                    | `system/tools/bin/gitleaks`                                  |
| G16           | Debuggers and syscall tracers (`gdb`, `strace`, `ltrace`, `valgrind` with `libc6-dbg`)                                                                                                                            | `system/tools/`                                              |
| G17           | Native build systems (`ninja`, `meson`, `autoconf`, `automake`, `libtool`, `m4`, `bison`, `flex`)                                                                                                                 | `system/tools/`                                              |
| G18           | Database clients (`sqlite3`, `psql`, `mariadb`, `redis-cli`)                                                                                                                                                      | `system/tools/bin/`                                          |
| G19           | OCR (`tesseract` and `eng.traineddata` for `ui-capture` caption checks)                                                                                                                                           | `system/tools/bin/tesseract`, `system/tools/share/tessdata/` |
| G20           | Shell, crypto, archive, and network utilities (`shellcheck`, `shfmt`, `gpg`, `git-lfs`, `zstd`, `brotli`, `7z`, `dig`, `tcpdump`)                                                                                 | `system/tools/bin/`                                          |
| G21           | Cross-compilers and emulation (`x86_64-w64-mingw32-gcc`, `aarch64-linux-gnu-gcc`, `qemu-aarch64-static`)                                                                                                          | `system/tools/`                                              |
| G22           | Supply-chain and SBOM scanners (`trivy`, `syft`, `grype`, `osv-scanner`)                                                                                                                                          | `system/tools/bin/`                                          |
| G23           | Native `clang-14`, `clang++-14`, and GNU binutils                                                                                                                                                                 | `system/tools/`                                              |
| G24           | Fontconfig utilities, DejaVu and Liberation fonts, `tzdata`, and `en_US.UTF-8` locale data                                                                                                                        | `system/tools/`                                              |
| G25           | Headless Chromium with its shared-library closure                                                                                                                                                                 | `system/tools/bin/chromium`, `system/tools/lib/chromium/`    |
| G26           | Additional language runtimes (OpenJDK 17 headless JRE, Ruby, CPython, Perl)                                                                                                                                       | `system/tools/`                                              |
| G27           | Profiling, diagram, document, X11, and signing tools (`perf`, `mtr`, `hyperfine`, `heaptrack`, `pandoc`, `potrace`, `plantuml`, `asciidoctor`, `exiftool`, `binwalk`, `lldb`, `xdotool`, `scrot`, `osslsigncode`) | `system/tools/`                                              |

For rebuild rules and handoff instructions, see `engineering/sandbox-vendor-handoff-prompt.md` and `docs/sandbox-toolchain-vendor-spec.md`.
