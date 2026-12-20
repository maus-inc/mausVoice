# Sandbox coverage gaps

This register lists the repository verification stages that a network-restricted Linux x86-64 sandbox still cannot run even with `vendor/sandbox-toolchain`.

Read `engineering/sandbox-vendored-toolchain.md` first and check `vendor/sandbox-toolchain` (`FETCH.md`, `MANIFEST.sha256`, `system/PKGS.txt`) before citing any gap here. Report a gap number in a pull request only when an item in `Open gaps` or `Accepted environment limits` actually blocked a required gate for your diff.

On a host with unrestricted egress or native platform tooling, none of these gaps apply unless the host itself lacks the required hardware or credentials. Probe before reporting a gate as blocked.

## Open gaps

These gaps are vendorable or wiring-dependent items that remain open for restricted Linux x86-64 sandboxes.

### G10 (closed for the bundles a sidecar test loads). Unvendored larger Whisper weights

`vendor/sandbox-toolchain` ships Whisper `ggml-tiny.bin`, Whisper `ggml-base.bin`, the
SenseVoice ONNX bundle, and since the fifth delivery the Parakeet TDT, Parakeet CTC and
Canary 1B bundles under `models/onnx/`. `FETCH.md` step 7b defines `copy_bundle` and step 7n
uses it to lay the bundles out on the slugs the sidecar reads.

Each sidecar in `packages/rust_transcription/tests/sidecar_integration.rs` gets a private
`TempDir` for `RUST_TRANSCRIPTION_MODELS_DIR`, so exporting that variable in the parent
shell changes nothing and the test downloads. The harness reads
`RUST_TRANSCRIPTION_TEST_MODELS_DIR` instead, and only the three ONNX end-to-end tests use
it. That variable names a root holding one directory per model slug, seeded from the payload.
The harness canonicalizes the root, copies only `<root>/<slug>` into the sidecar's private
`TempDir`, and fails with the missing path when the bundle is absent. A copy rather than a
link is deliberate, because the tests rewrite and delete model paths and a write through a
link would land in the seeded tree. Parallel seeded tests therefore share nothing.

Only Whisper `small`, `medium`, `large` and `turbo` remain unvendored, and no test loads
them. Their digests are pinned in `packages/rust_transcription/src/models.rs`. Report `G10`
only for a task that needs one of those four.

### G11 (closed). `tauri-driver` does not start on glibc 2.36

Closed by `G29`. The payload now carries a static musl `tauri-driver` 2.0.6 with zero
`GLIBC_` references, and `setup-toolchain.sh` exports `TAURI_DRIVER_BIN` and
`MAUSVOICE_WEBKIT_WEBDRIVER`. `drivers/DRIVERS.txt` records the build. The driver chain
answers `/status` with `{"value":{"ready":true,"message":"No sessions"}}`.

What still cannot run by default is a full WebDriver session against the desktop app,
because that needs a debug build of the Tauri binary and a display server. The route exists
and `engineering/sandbox-vendored-toolchain.md` records it in the Desktop WebDriver row:
put `drivers/tauri-driver` and `drivers/chromedriver-*` on `PATH`, build the desktop debug
binary with the vendored 1.88.0 toolchain and the G28 closure, pass
`runtime-libs/bin/WebKitWebDriver` as `--native-driver`, and run the suite under
`xvfb-run -a`. Run that procedure before reporting the session blocked. When a step fails,
first separate the two causes: an assertion failure, a spec error or a wrong driver path is
a defect to fix, and only a failure of the environment itself, such as a missing display or
a driver the payload does not carry, is the accepted limit. Report the limit with the
failing step and the gap ID, and never as `G11`.

### G14. Release bundlers and platform installer packaging

`tauri build` packaging produces `.dmg` on macOS, `.exe`/`.msi` on Windows, and `.AppImage`/`.deb`/`.rpm` on Linux. The vendored payload does not carry WiX, the GTK deploy plugin, or signing and notarization keys. Since `G37` it carries `makensis` 3.08 with its data directory, so the NSIS half of a Windows installer builds locally, and it carries `appimagetool` with `linuxdeploy` and `mksquashfs`, so a plain AppDir AppImage builds locally.

Run compile, clippy, and test gates locally, and leave installer bundling and signing to `.github/workflows/build-desktop.yml` and `.github/workflows/release.yml`. Report `G14` when a task requires an actual release bundle check.

### G28 (closed). Sysroot runtime closure

Closed. `runtime-libs/` carries the Debian 12 closure the dev sysroot lacks, including
glibc 2.36 with its own `ld-linux-x86-64.so.2`, `libgcc_s`, `libz`, `libstdc++`,
`libunistring`, `libidn2`, `libpsl`, `libpulse` with `libpulsecommon-16.1`, and
`libsystemd` through `libelogind0`. Four programs from that closure start here:
`makensis`, `WebKitWebDriver`, `vulkaninfo` and `pulseaudio`. `setup-toolchain.sh` copies it into `/tmp/sysroot` so linking
resolves, and sets `CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_RUNNER` to
`runtime-libs/bin/run-with-runtime` so test binaries start on the bundled loader.
`runtime-libs/RUNTIME.txt` has the package list and the loader rules.

Do not put `runtime-libs` on `LD_LIBRARY_PATH`. The host loader with a bundled
`libc.so.6` is a mismatched pair and aborts.

### G29 (closed). Static `tauri-driver`

Closed. `drivers/tauri-driver/tauri-driver` is 2.0.6 built for
`x86_64-unknown-linux-musl`, statically linked, with `ldd` reporting `statically linked`
and `objdump -T | grep -c GLIBC` reporting `0`.

### G30 (closed). `x86_64-pc-windows-gnu` standard library

Closed. `rust/targets/x86_64-pc-windows-gnu/rust-std-1.88.0.tar.xz` is present and
`setup-toolchain.sh` installs all three cross-target standard libraries. A local
`cargo test --no-run --target x86_64-pc-windows-gnu` links a real `.exe` through the
relocated MinGW-w64 cross toolchain at `rust/targets/x86_64-pc-windows-gnu/mingw`, whose
`bin/x86_64-w64-mingw32-gcc` wrapper passes `-B` at the moved sysroot. No `RUSTFLAGS` are
needed. The `include/` tree ships without the 1,579 case-mismatched symlinks Debian's
package carries, which do not resolve on a case-sensitive filesystem. `rust-windows-gated` on `windows-2022` still runs, because
only it compiles against the MSVC toolchain.

### G31 (closed). `playwright-core` for `ui-capture`

Closed. `ui/node_modules/playwright-core` is the npm tarball 1.66.1 unpacked, and
`setup-toolchain.sh` exports `NODE_PATH` and `PLAYWRIGHT_CHROMIUM_PATH` pointing at the
vendored Chromium launcher. A launch against the vendored browser was verified.

Point `PLAYWRIGHT_CHROMIUM_PATH` at `system/tools/bin/chromium`, not at
`system/tools/lib/chromium/chromium`. The raw binary has no `rpath` and dies on
`libopenh264.so.7`.

### G32 (closed for capture paths, open for hardware). No audio hardware

The payload carries the `libpulse` closure and `runtime-libs/bin/virtual-mic`, which
starts the bundled PulseAudio, loads a null sink and a 16 kHz mono pipe source named
`virtmic`, feeds it known PCM and records it back through `parec`. `cpal` therefore
enumerates a device and a capture path can be exercised with content whose expected
result is known.

Measured here: a 1 s 440 Hz tone at 16 kHz was fed through `virtual-mic feed` and
recorded as 16,000 samples at RMS 8,485, the exact value for a full-scale sine, with 879
zero crossings, which is 440 Hz.

Start the daemon with `--daemonize=no`. The daemonised path re-executes `/proc/self/exe`,
which is the bundle loader, and dies with "cannot self execute".

What stays open is hardware behaviour: real device enumeration, a physical microphone's
gain and noise floor, hotplug and permission prompts. Report `G32` for a change that
depends on those. `scripts/ci/run-alsa-fault-tests.sh` covers the failure modes without
hardware.

### G33 (closed). No Vulkan device

Closed. `runtime-libs` carries `libvulkan_lvp.so` from `mesa-vulkan-drivers` and
`libvulkan.so.1`, with an ICD manifest at
`runtime-libs/usr/share/vulkan/icd.d/lvp_icd.x86_64.json` that names its library by a
relative path. `setup-toolchain.sh` exports `VK_ICD_FILENAMES`.

Lavapipe is a CPU implementation and reports itself as `llvmpipe`. A change that asserts a
hardware adapter or a specific Vulkan extension set is still unverifiable locally.

### G34 (closed). No offline `pnpm` or `node_modules`

Closed. `node/store.tar.xz` is a populated pnpm v10 store, and `FETCH.md` Step 7o unpacks
it and runs `pnpm install --frozen-lockfile --offline --store-dir` against it. Verified on
a clean copy of the tree with no `node_modules`: the install finished in 11.3 seconds and
`pnpm exec prettier --version` answered `3.9.6`.

The store is pinned to the lockfile of the delivery date. After a dependency change,
`--offline` fails on the new package and names it. Refill the store and push a new
archive, or report `G34` for that diff alone.

### G35 (partial). Local Sonar rule parity

The rule family is now vendored. `sonar/run.mjs` runs `eslint-plugin-sonarjs` recommended
rules over TypeScript with its own `node_modules`, and it is proven to report:
`sonarjs/no-nested-conditional` and `sonarjs/no-all-duplicated-branches` both fire on a
probe file, and `apps/desktop/src/main.tsx` reports 0 findings.

What stays open is the service half, and it is out of reach by decision. `GET
https://sonarcloud.io/api/authentication/validate` with the `SONARQUBE_TOKEN` a session
provides returned `{"valid":false}` over HTTP 200, and `/api/qualityprofiles/search` returned
HTTP 401. Re-validated on 2026-12-19 with the same result, so the token a sandbox receives is
not a SonarCloud credential. A scoped token cannot be issued to a sandbox, so the analysis
stays on the pull request annotation and this register keeps it that way. The token is read
from the environment only, never written to the repository, and no script prints it.

The project key is `maus-inc`, renamed from `maus-inc_voquill` on 2026-12-18 and configured
in `sonar-project.properties` and `.sonarcloud.properties`. Both files must carry the same
key, or the GitHub App analysis lands on no project.

Report `G35` for a rule that only the service catches, such as a dataflow or duplication
finding, and name the rule. Read the annotation on the pull request after the first push.
No credential belongs in this branch, so the service half cannot be closed by vendoring.

### G36 (closed for every test that loads a model). Unvendored larger Whisper bundles

Parakeet TDT, Parakeet CTC and Canary 1B are all vendored now, so every model the sidecar
tests load is present under `models/onnx/`. Only `ggml-small` and above are unvendored, and
no test loads them: `sidecar_integration.rs` uses `tiny` and `base`. Report `G36` only for a
task that needs a larger Whisper model, and fetch it from the pinned revision in
`packages/rust_transcription/src/models.rs`.

Parakeet CTC is split at `model_int8.onnx_data.part-00..06`, 610,974,468 bytes assembled,
SHA-256 `13620792…53d9`. The sidecar looks for the bundle at `<models_dir>/<slug>/`, and
`FETCH.md` step 7n copies each payload directory onto its slug (`parakeet-tdt-0.6b`,
`parakeet-ctc-0.6b`, `canary-1b`). An earlier revision of that step copied them to the
payload's own directory names, which the sidecar never reads.

The vendored digests are the measured values at the pinned revisions. `models.rs` pinned
two Hugging Face revisions that no longer exist, which made both downloads return 404 for
every user; that is fixed and recorded in `models/MODELS.txt`.

### G37 (closed). Installer bundles and signing

Both packaging tools are vendored. `runtime-libs/bin/makensis` runs `usr/bin/makensis` 3.08
with `NSISDIR` set to the bundle's `share/nsis`, and produces a Windows installer `.exe` on
Linux, verified at 91,617 bytes for a two-line script.

`runtime-libs/bin/appimagetool` and `runtime-libs/bin/linuxdeploy` run the AppImages at git
`11d54c9` and `07333c6` with `APPIMAGE_EXTRACT_AND_RUN=1`, because a sandbox has no FUSE,
and with `mksquashfs` and `file` on `PATH`. Verified here: `bin/appimagetool` built a
948,728-byte AppImage from a two-file AppDir and the result ran and printed its payload;
`bin/linuxdeploy --version` printed `1-alpha`. `mksquashfs` needs `liblzo2.so.2`, which the
bundle now carries, and `bin/mksquashfs` runs it on the bundle loader so the bundled libc
never reaches host tools.

What stays open is the GTK deploy plugin for a full Tauri AppImage and every signature,
which is `G14`.

### G38 (partial). Stageshow films, `lefthook` and accented speech

`stageshow` needs a `node_modules` tree for `film.mjs`, which `G34` no longer blocks, so a
film gate can run once the store is unpacked. The copied skill resolves `playwright-core`
from its own directory, and Node's ESM loader ignores `NODE_PATH`, so link the payload copy
into the copy you film from before running the gate: `mkdir -p <copy>/node_modules` and
`ln -s <vendor>/ui/node_modules/playwright-core <copy>/node_modules/playwright-core`. Set
`CHROME_PATH` to `<vendor>/system/tools/bin/chromium` as before. `lefthook` 2.2.2 is vendored at
`system/tools/bin/lefthook`, `lefthook validate` reports `All good` against this
repository's `lefthook.yml`, and `lefthook run pre-commit` runs the hook jobs without
`lefthook install`.

Accented English audio is not in the payload, and this sandbox could not fetch a corpus
to add. The canonical CSTR VCTK host (CC BY 4.0) answered HTTP 403 to both the handle page
and a HEAD on `DS_10283_3443.zip`, and the Hugging Face copy `CSTR-Edinburgh/vctk` serves
only `README.md`, `vctk.py` and `.gitattributes`, so it downloads the audio from DataShare
rather than hosting it. A public branch needs a corpus whose per-file licence allows
redistribution with attribution. The next delivery takes one VCTK speaker per accent group
the corpus actually labels, which are Scottish, Irish, Indian and Welsh, keeps each
`pXXX_YYY.txt` transcript beside its wav, records the CC BY 4.0 attribution and the speaker
ids in the payload README, leaves `MANIFEST.sha256` as digest rows only so `sha256sum -c`
still parses it, and adds a script that reports word error rate per accent against the
local model. That script runs by hand, not as a CI gate, because ASR output varies between
runs.

Report `G38` for an accented-speech claim only. Do not report it for a film gate or a hook
run.

### G39 (open, partly verified). A local WebDriver run needs a display, four host paths and an embedded frontend

Measured in this Arena agent sandbox on 2026-12-20. The suite now runs here. `app.render.spec.ts`
passes end to end through `tauri-driver` and `WebKitWebDriver` against a binary built from the
vendored payload, and `contracts.spec.ts` boots and reports 2 passing and 3 failing. The three
failures are named at the end and are still open.

The earlier four findings stand. `Xvfb` needs `libaudit.so.1`, `libcap-ng.so.0`, the sysroot lib
directory on its loader path and a working `xkbcomp` with the keymap data. The binary needs
`GLIBC_2.39`, which only the host glibc provides, so every non-glibc library comes from the
sysroot on `LD_LIBRARY_PATH`. Six inputs were added to that list by the run recorded here.

1. **The payload stores soname symlinks as text files.** Thirty-three entries in the sysroot and
   more in `runtime-libs` are small regular files that hold the target name, so a lookup of
   `libgcrypt.so.20` or `libatomic.so.1` fails with `file too short`. That is what killed
   `Xvfb` (`error while loading shared libraries: .../libgcrypt.so.20: file too short`) and
   `WebKitWebDriver` (`.../libatomic.so.1: file too short`). `setup-toolchain.sh` now rewrites
   every such entry back into a symlink, in the sysroot and in `runtime-libs`, before
   `runtime-libs` is copied into the sysroot. A future payload should store real symlinks.
2. **WebKit spawns its helper processes by absolute path.** The app dies with
   `Unable to spawn a new child process: Failed to spawn child process
"/usr/lib/x86_64-linux-gnu/webkit2gtk-4.1/WebKitNetworkProcess"` unless that path exists on
   the host. Linking it to the sysroot copy is enough:
   `sudo ln -sfn /tmp/sysroot/usr/lib/x86_64-linux-gnu/webkit2gtk-4.1 /usr/lib/x86_64-linux-gnu/webkit2gtk-4.1`.
3. **The web process aborts without an EGL vendor config.** With the display up and the helpers
   present the session is created and then deleted with `session deleted because of page crash or
hang`, and the app stderr carries `Could not create default EGL display: EGL_BAD_PARAMETER.
Aborting...`. The host has no `/usr/share/glvnd/egl_vendor.d`, so Mesa is never offered as an
   EGL vendor. Linking the sysroot copy fixes it, and `LIBGL_ALWAYS_SOFTWARE=1` selects llvmpipe:
   `sudo mkdir -p /usr/share/glvnd && sudo ln -sfn /tmp/sysroot/usr/share/glvnd/egl_vendor.d /usr/share/glvnd/egl_vendor.d`.
4. **A `cargo build` binary loads `devUrl`, and two specs navigate to `tauri://localhost/`.**
   `tauri.conf.json` sets `devUrl` to `http://localhost:1420`, so the binary needs the Vite dev
   server, and the spec that calls `browser.url("tauri://localhost/")` then gets an empty
   document, which reads as `static: app boot did not finish` with `rootChildren: 0`. Build the
   frontend and relink with the asset protocol instead:
   `node scripts/run-vite-with-flavor.mjs build`, then
   `TAURI_CONFIG='{"build":{"devUrl":null,"frontendDist":"../dist"},"bundle":{"externalBin":[]}}' cargo rustc --bin mausVoice -- -C "link-arg=-Wl,--disable-new-dtags,-rpath,/tmp/applibs"`.
   That relink took 1m28s here.
5. **`tauri-driver` serves one session at a time.** Two spec files in one invocation both post
   to port 4444, one wins and the other fails with `Maximum number of active sessions`. A
   leftover `WebKitWebDriver` keeps that state across runs and blocks the next invocation the
   same way, so a run starts by killing `WebKitWebDriver` processes and runs one spec file per
   invocation with `--spec`. Root-level `maxInstances: 1` and `maxInstancesPerCapability: 1` did
   not change the worker count in wdio 9 here, so the config does not carry them.
6. **The payload source can come from a copy.** `MAUSVOICE_PAYLOAD_SOURCE` now points
   `setup-toolchain.sh` at an already extracted payload and skips the download, which is what
   makes a rebuilt payload testable without a push.

The verified command, from `apps/desktop`, with `Xvfb :99` running:

```
DISPLAY=:99 LD_LIBRARY_PATH=/tmp/applibs LIBGL_ALWAYS_SOFTWARE=1 \
TAURI_APPLICATION_PATH=/tmp/target/debug/mausVoice \
TAURI_DRIVER_BIN=/tmp/vend/drivers/tauri-driver/tauri-driver \
MAUSVOICE_WEBKIT_WEBDRIVER=/tmp/vend/runtime-libs/bin/WebKitWebDriver \
./node_modules/.bin/wdio run webdriver/wdio.conf.js --spec webdriver/specs/app.render.spec.ts
```

Results on 2026-12-20. `app.render.spec.ts` passed, 1 spec file, 8s. `contracts.spec.ts` ran 5
tests in 28s, 2 passing and 3 failing: `r7.3.0.2 #301 prefetches a sidebar route chunk on hover,
exactly once` and `r7.3.0.2b #301 records before/after route-navigation latency` both fail with
`hover did not prefetch`, and `k5.9.9.1 #299 renders list rows with a stable, press-safe layout`
fails a deep-equality assertion on the row layout. Those three are the open part of this gap. The
candidate causes are the pointer actuation of a W3C action under `Xvfb` with no window manager,
and font metrics that differ from the runner, and neither is measured yet. A local run is now
possible here, so `ts-unit-tests` is no longer the only evidence for a WebDriver change.

## Accepted environment limits

These constraints belong to the sandbox runtime itself and cannot be closed by vendoring files. Report them explicitly when a change depends on them, and verify them on CI or a developer machine.

- **External provider credentials.** A live key and egress are needed only for model output quality. The transport paths run offline: every Groq entry point in `packages/voice-ai/src/groq.utils.ts` takes an `apiRoot` that points it at a local OpenAI-compatible stub, `groq.api-root.test.ts` proves the four paths against one, and `scripts/prompts.py` picks up `GROQ_BASE_URL` through the Python SDK. Tests that assert what a model actually says still need a real key.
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
