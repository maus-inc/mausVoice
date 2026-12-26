# Vendored sandbox toolchain

The orphan branch `vendor/sandbox-toolchain` on `maus-inc/mausVoice` supplies the compilers, crate trees, system libraries, browsers, drivers, scanners, models, and CLI tools that a network-restricted Linux x86-64 sandbox cannot download from upstream hosts.

Use this page as the lookup index whenever a required tool, browser, scanner, driver, model, or crate registry is missing on the host. Check `vendor/sandbox-toolchain` before reporting any repository gate as unavailable, whether the task touches Rust, TypeScript, UI, or security workflows.

On a host that reaches upstream package mirrors, crate registries, and release hosts directly, install tooling the normal way and ignore the vendored payload. Probe the host before assuming either case.

The current delivery is tip `8a23cfa3`, a single orphan commit with zero parents, 30,494 blobs, and 30,475 `MANIFEST.sha256` rows. It is the sixth delivery plus one correction: `FETCH.md` now states that the manifest lists each split part under its own name and carries no row for the joined file. The sixth delivery It refreshes the cargo vendor tree to 1,166 crate directories, 52 of them the crates the `arena/0.1.6-consolidation` merge added to the desktop crate, and `rust/Cargo.lock.sha256` now records the post-merge lock hashes. It adds G28 to G38, which carry programs a gate executes rather than build inputs: the Debian runtime closure, a static `tauri-driver`, the `x86_64-pc-windows-gnu` toolchain, `playwright-core`, an offline pnpm store, the Parakeet TDT, Parakeet CTC and Canary weights, NSIS with `appimagetool` and `linuxdeploy`, the SonarJS rule set, `lefthook`, lavapipe and PulseAudio. Confirm the tip with `git ls-remote origin refs/heads/vendor/sandbox-toolchain` before trusting a copied SHA.

## Authoritative files on the branch

Exact artifact versions, file sizes, SHA-256 digests, package lists, and shell setup steps live on `vendor/sandbox-toolchain` itself. Read them from the branch rather than relying on copied numbers:

1. `FETCH.md` on `vendor/sandbox-toolchain`. Complete setup procedure from download and verification through every optional tool group.
2. `README.md` on `vendor/sandbox-toolchain`. Directory layout, group index, and measured payload sizes.
3. `MANIFEST.sha256` on `vendor/sandbox-toolchain`. SHA-256 digest for every regular file and every split part. A joined archive has no row of its own, because the joined file is not stored on the branch and its digest follows from the parts that are verified.
4. `system/PKGS.txt` on `vendor/sandbox-toolchain`. Complete list of Debian packages packed into the sysroot and tools tree.

Other repository documents for specific slices:

- `engineering/rust-toolchain.md`. Offline Cargo configuration, per-crate commands, native archive variables, and memory limits.
- `engineering/sandbox-coverage-gaps.md`. Repository gates that the payload still cannot close, accepted environment limits, and the closed-gap index.
- `engineering/sandbox-capability-gaps.md`. General development tools not in the payload and permanent sandbox constraints.
- `docs/sandbox-toolchain-vendor-spec.md` and `engineering/sandbox-vendor-handoff-prompt.md`. Specification and rebuild procedure when lockfiles, pins, or sysroot links change.

## Gate and task lookup

Before marking any gate `not run` in a restricted Linux x86-64 sandbox, locate the required tool in the table below and follow the matching step in `FETCH.md` on `vendor/sandbox-toolchain`.

| Gate or task                                                                                                                                                           | Required tooling                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Branch path                                                                                                                                      | Wiring notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Live secret-scan self-test (`pnpm run test:secret-scan`) and commit-range scan                                                                                         | `gitleaks`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | `system/tools/bin/gitleaks`                                                                                                                      | Standalone static binary. `scripts/ci/test-secret-history-scan.mjs` checks `/usr/local/bin/gitleaks`, `/usr/bin/gitleaks`, and `/opt/homebrew/bin/gitleaks` rather than `PATH`. It also accepts `MAUSVOICE_GITLEAKS_BIN` when that file's SHA-256 matches the pin in `scripts/ci/gitleaks-resolver.mjs`, so no root copy is needed. `setup-toolchain.sh` installs to `/usr/local/bin` when writable and sets the variable otherwise.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Headless browser screenshots and visual verification (`docs/visual-verification/README.md`, `scripts/verify/`, `stageshow`)                                            | `chromium`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | `system/tools/bin/chromium` (`system/tools/lib/chromium/chromium.part-*`)                                                                        | Reassemble `.part-*` files with executable mode preserved. `node scripts/verify/install-chromium.mjs --dir /tmp/chr` is a smaller standalone alternative when npm is reachable and no other vendored tools are needed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| UI video/GIF capture and OCR checks (`.agents/skills/ui-capture/SKILL.md`)                                                                                             | `ffmpeg`, `ffprobe`, `gifsicle`, `tesseract`, `chromium`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | `system/tools/bin/` and `system/tools/share/tessdata/`                                                                                           | Put `system/tools/bin` on `PATH` and set `TESSDATA_PREFIX=<vendor>/system/tools/share/tessdata`. Since G31 the payload carries `playwright-core` 1.66.1 at `ui/node_modules`, so set `NODE_PATH=<vendor>/ui/node_modules` and `PLAYWRIGHT_CHROMIUM_PATH=<vendor>/system/tools/bin/chromium` and no registry install is needed. `setup-toolchain.sh` exports both, and also `UI_CAPTURE_DEPS_DIR=<vendor>/ui`, which is the variable `scripts/verify/ui-harness.mjs` reads for the module it loads. Without that export the harness looks under `/tmp/ui-capture-deps` and reports playwright-core missing even though the payload carries it. `encode.mjs` and `validate.mjs` need only the tree above.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Desktop WebDriver suite (`pnpm --filter desktop test:webdriver`)                                                                                                       | `tauri-driver`, `chromedriver`, `WebKitWebDriver`, debug desktop binary                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | `drivers/tauri-driver/`, `drivers/chromedriver-*/`, sysroot `usr/lib/x86_64-linux-gnu/webkit2gtk-4.1/WebKitWebDriver`                            | Add `drivers/tauri-driver` and `drivers/chromedriver-*` to `PATH`, extract the Debian sysroot, build the desktop debug binary with the vendored Rust toolchain, and run under `xvfb-run`. Since G29 the driver is a static musl build with no glibc floor, and since G28 `runtime-libs/bin/WebKitWebDriver` starts the sysroot driver on the bundled loader. `setup-toolchain.sh` exports `TAURI_DRIVER_BIN` and `MAUSVOICE_WEBKIT_WEBDRIVER`, and `webdriver/driver-paths.js` turns them into the driver path and the `--native-driver` argument, so the wrapper starts the sysroot driver without a PATH edit. It also follows `CARGO_TARGET_DIR` when looking for the built binary, and `TAURI_APPLICATION_PATH` skips the rebuild inside the run so a binary built beforehand is used as is. A session still needs a debug build of the desktop binary and a display, so run the suite under `xvfb-run -a`. Neither `Xvfb` nor `xvfb-run` is on the host in an Arena agent sandbox; both come from the sysroot, and the sysroot `Xvfb` needs `libaudit1` and `libcap-ng0`, which the payload does not carry yet. `G39` in `engineering/sandbox-coverage-gaps.md` records the three measured blockers and the fix for the next delivery. |
| Rust fmt, clippy, and unit tests (`apps/desktop/src-tauri`, `packages/rust_*`)                                                                                         | Rust 1.88.0 (`rustc`, `cargo`, `clippy`, `rustfmt`), which the 1.97.0 pin now refuses until the payload is rebuilt, vendored crates (1,166 crate directories covering all seven Cargo workspaces), Debian 12 dev sysroot, `pkg-config`, `cmake`, `patchelf`, `file`, `xvfb-run`                                                                                                                                                                                                                                                                                                      | `rust/toolchain/`, `rust/cargo-vendor.tar.xz.part-*`, `rust/cargo-config.toml`, `system/debian12-dev-sysroot.tar.xz.part-*`, `system/tools/bin/` | Set `CARGO_HOME` outside the repo, `CARGO_NET_OFFLINE=true`, `CARGO_BUILD_JOBS=1` for `cargo test`, `TAURI_CONFIG='{"bundle":{"externalBin":[]}}'`, and `PKG_CONFIG_*` plus `LIBCLANG_PATH` per `FETCH.md`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Cross-target Rust `cargo check` for `#[cfg(windows)]` and `#[cfg(target_os = "macos")]`                                                                                | `rust-std` for `x86_64-pc-windows-msvc`, `aarch64-apple-darwin` and `x86_64-pc-windows-gnu`, plus the MinGW-w64 cross toolchain for the gnu target                                                                                                                                                                                                                                                                                                                                                                                                                                   | `rust/targets/`                                                                                                                                  | Unpack into `$RUST_PREFIX/lib/rustlib/` per `FETCH.md`. `setup-toolchain.sh` installs all three targets. For gnu, put `rust/targets/x86_64-pc-windows-gnu/mingw/bin` on `PATH` and `cargo test --no-run --target x86_64-pc-windows-gnu` links a real `.exe` with no `RUSTFLAGS`. MSVC and Apple linking stay on CI runners.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Transcription native `build.rs` archives (`packages/rust_transcription`)                                                                                               | ONNX Runtime dylib, sherpa-onnx static archive                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `native/onnxruntime/`, `native/sherpa-onnx/`                                                                                                     | Set `MAUSVOICE_ORT_DYLIB_PATH` to the extracted `libonnxruntime.so` file and `SHERPA_ONNX_ARCHIVE_DIR` to the archive directory so digest verification remains active.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Real-model sidecar tests (`packages/rust_transcription/tests/sidecar_integration.rs`)                                                                                  | Whisper `ggml-tiny.bin`, `ggml-base.bin`, SenseVoice ONNX                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | `models/whisper/`, `models/onnx/sense-voice/`, `models/onnx/parakeet/`, `models/onnx/canary/`                                                    | Copy to a `/tmp` models root and set `RUST_TRANSCRIPTION_MODELS_DIR`. Since G36 the Parakeet TDT and Canary 1B bundles ship too, and Parakeet CTC is vendored under `models/onnx/parakeet-ctc/`. Point `RUST_TRANSCRIPTION_TEST_MODELS_DIR` at a root holding one directory per model slug, because the harness gives each sidecar a private `RUST_TRANSCRIPTION_MODELS_DIR` and copies `<root>/<slug>` into it. Whisper `small`, `medium`, `large` and `turbo` stay unvendored (gap G10).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Offline JavaScript install (`pnpm install --frozen-lockfile`)                                                                                                          | pnpm 10.34.5 store archive                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | `node/store.tar.xz.part-*`                                                                                                                       | Reassemble, extract to a `/tmp` store directory, then `pnpm install --frozen-lockfile --offline --store-dir <dir>`. `setup-toolchain.sh` does this and exports `NODE_PATH` from `ui/node_modules`. The store is pinned to the lockfile of the delivery date, so a dependency change needs a refill.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Windows installer and Linux AppImage build on Linux, Vulkan device, audio device (`makensis`, `appimagetool`, `linuxdeploy`, `mksquashfs`, `vulkaninfo`, `pulseaudio`) | Debian 12 runtime closure with its own loader                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | `runtime-libs/`                                                                                                                                  | Run every binary through `runtime-libs/bin/run-with-runtime`, which uses the bundle's `ld-linux-x86-64.so.2`. `bin/makensis`, `bin/WebKitWebDriver`, `bin/appimagetool`, `bin/linuxdeploy`, `bin/mksquashfs` and `bin/unsquashfs` wrap it. The AppImage wrappers also set `APPIMAGE_EXTRACT_AND_RUN=1` because a sandbox has no FUSE. `setup-toolchain.sh` copies the closure into `/tmp/sysroot`, sets `VK_ICD_FILENAMES` at the relative-path lavapipe manifest, and records the null-sink recipe. Never put `runtime-libs` on `LD_LIBRARY_PATH`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| SonarCloud rule parity (`G35`)                                                                                                                                         | none, a token is required                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | none                                                                                                                                             | Run the scanner with `SONAR_TOKEN` on the pull request head. The payload must not hold the credential, so this stays a recipe and the annotation on the PR is the evidence.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| General CLI, build, debugging, database, shell, cross-compile, supply-chain, runtime, and doc tools                                                                    | `clang-14`, GNU binutils, `gdb`, `lldb`, `strace`, `ltrace`, `valgrind`, `perf`, `hyperfine`, `heaptrack`, `ninja`, `meson`, autotools, `sqlite3`, `psql`, `mariadb`, `redis-cli`, `shellcheck`, `shfmt`, `gpg`, `git-lfs`, `zstd`, `brotli`, `7z`, `dig`, `tcpdump`, `mtr`, `x86_64-w64-mingw32-gcc`, `aarch64-linux-gnu-gcc`, `qemu-aarch64-static`, `trivy`, `syft`, `grype`, `osv-scanner`, `fontconfig` and fonts, `tzdata`, `locales`, OpenJDK, Ruby, CPython, Perl, `pandoc`, `asciidoctor`, `plantuml`, `potrace`, `exiftool`, `binwalk`, `xdotool`, `scrot`, `osslsigncode` | `system/tools/`                                                                                                                                  | Self-locating binaries and `$ORIGIN/../lib` rpaths live under `system/tools/bin`. Follow `FETCH.md` for tools that need explicit variables or FHS support files (`gdb --data-directory`, `VALGRIND_LIB` and `libc6-dbg`, `TESSDATA_PREFIX`, `TZDIR`, `LOCPATH`, `aarch64-linux-gnu-gcc --sysroot`, and root-copied autotools support trees).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

### The capture harness runs from the payload alone

Measured on 2026-12-20 in the Arena agent sandbox. Three static binaries were fetched one at a
time from the branch and their SHA-256 compared with `MANIFEST.sha256` before use:
`system/tools/bin/ffmpeg` (`e7e7fb30...`), `system/tools/bin/ffprobe` (`4f231a19...`) and
`system/tools/bin/gifsicle` (`22890f58...`). The payload's
`ui/node_modules/playwright-core/package.json` hashes to `c3cc0e3f...`, the same digest the npm
install produces here, so the vendored copy is the version the harness expects.

Four things have to be in place. `setup-toolchain.sh` exports the first three when the payload
carries them, and the fourth is the caller's to start:

- `PATH` includes `<vendor>/system/tools/bin`, for `ffmpeg`, `ffprobe`, `gifsicle` and
  `tesseract`.
- `UI_CAPTURE_DEPS_DIR` is `<vendor>/ui`, which is the directory `ui-harness.mjs` reads the
  module from. `NODE_PATH` alone does not reach it, and Node's ESM loader ignores `NODE_PATH`
  for a script run from another directory.
- `UI_CAPTURE_CHROMIUM_DIR` is `<vendor>/system/tools/bin`, the directory holding the payload's
  launcher. The harness derives its library path from a sibling `lib` when the named directory
  has none, which is the payload's `system/tools/lib`.
- A simulated desktop is listening on port 1420. The script does not start it. `doctor` checks
  it, because a recording drives the app and not a static page.

With those in place, `node scripts/verify/ui-harness.mjs doctor` reports every prerequisite in
place, and `record docs/visual-verification/storyboards/desktop-home-history.json` produced a
200-frame, 17.7 second GIF with 4 of 4 clicks on target. Two negative controls: pointing
`UI_CAPTURE_DEPS_DIR` at an empty directory while `NODE_PATH` names the payload fails both
playwright-core checks, which is why the script exports the deps directory rather than only
`NODE_PATH`; and naming a Chromium directory with no `lib` beside it still launches once the
sibling fallback is in place.

## Sysroot loader rules

Three rules, each measured on a Debian 13 host with the payload at `3025c92b`. They matter because the sysroot is a link-time tree and the loader is a runtime one.

1. Do not put `/tmp/sysroot/usr/lib/x86_64-linux-gnu` on `LD_LIBRARY_PATH` once the sysroot carries a libc. Every host binary then loads the older libc and aborts with `version 'GLIBC_2.38' not found` or `stack smashing detected`. `setup-toolchain.sh` drops the directory when `libc.so.6` is present. Runtime libraries the host lacks belong in `$SV/runtime-libs`.
2. `libpulsecommon-16.1.so` sits in `usr/lib/x86_64-linux-gnu/pulseaudio/`. Add that directory or a test binary that links libpulse fails to start.
3. Xvfb needs `/usr/bin/xkbcomp` and `/usr/share/X11/xkb` at those absolute paths. The sysroot copies are invisible to it, and without them every GTK test dies with `Failed to activate virtual core keyboard`. `setup-toolchain.sh` copies both when `/usr` is writable and provides an `xvfb-run` wrapper that resolves `Xvfb` and `xauth` from the sysroot.

`setup-toolchain.sh` prints a capability matrix at the end of every run. It names each gate, whether it can run, and what is missing when it cannot. Read it before reporting a gate as not run.

## Fetching without bloating the workspace

Keep every download, extracted archive, `CARGO_HOME`, and `CARGO_TARGET_DIR` under `/tmp`. The repository workspace is snapshotted against a size and file cap, so extracting the payload or fetching the branch's git objects into `/home/user/mausVoice/.git` can exceed that cap.

### Inspect files or package lists with no download

Read branch metadata through the GitHub API before downloading gigabytes of payload:

```bash
gh api "repos/maus-inc/mausVoice/contents/FETCH.md?ref=vendor/sandbox-toolchain" \
  --jq '.content' | base64 -d
gh api "repos/maus-inc/mausVoice/contents/system/PKGS.txt?ref=vendor/sandbox-toolchain" \
  --jq '.content' | base64 -d | grep -i <package>
```

### Fetch a standalone static binary directly

Static binaries with no shared-library dependency in `system/tools/lib` (such as `gitleaks`, `ffmpeg`, and `ffprobe`) can be fetched individually without downloading the full tarball. Verify the downloaded file's SHA-256 against `MANIFEST.sha256` on the branch before executing it.

Example for live secret-scan verification (`pnpm run test:secret-scan` and commit-range `gitleaks detect`):

```bash
SV_SHA="$(gh api repos/maus-inc/mausVoice/git/ref/heads/vendor/sandbox-toolchain --jq '.object.sha')"
mkdir -p /tmp/gitleaks-fetch
gh api -H "Accept: application/vnd.github.raw" \
  "repos/maus-inc/mausVoice/contents/system/tools/bin/gitleaks?ref=${SV_SHA}" \
  > /tmp/gitleaks-fetch/gitleaks
EXPECTED="$(gh api "repos/maus-inc/mausVoice/contents/system/tools/GITLEAKS.txt?ref=${SV_SHA}" \
  --jq '.content' | base64 -d | awk '/^Binary sha256/ { print $NF }')"
echo "${EXPECTED}  /tmp/gitleaks-fetch/gitleaks" | sha256sum -c -
sudo install -m 0755 /tmp/gitleaks-fetch/gitleaks /usr/local/bin/gitleaks
gitleaks version
node scripts/ci/test-secret-history-scan.mjs --require-live
```

To run the same commit-range scan that `.github/workflows/secret-scan.yml` executes, write the trusted base commit's `gitleaks.toml` to a `.toml` file under `/tmp` (gitleaks dispatches config parsing on the filename extension):

```bash
POLICY_DIR="$(mktemp -d)"
git show "<base-sha>:gitleaks.toml" > "${POLICY_DIR}/gitleaks.toml"
gitleaks detect --log-opts="<base-sha>..<head-sha>" \
  -c "${POLICY_DIR}/gitleaks.toml" --redact --no-banner
rm -rf "${POLICY_DIR}"
```

### Fetch the full payload into `/tmp`

Use the `codeload.github.com` tarball when you need the Rust toolchain, Debian sysroot, Chromium, WebDriver drivers, models, or any dynamically linked binary in `system/tools/bin`:

```bash
set -euo pipefail
SV_SHA="$(gh api repos/maus-inc/mausVoice/git/ref/heads/vendor/sandbox-toolchain --jq '.object.sha')"
SV="$(mktemp -d /tmp/sandbox-vendor.XXXXXX)"
curl -sSL -o "${SV}.tar.gz" "https://codeload.github.com/maus-inc/mausVoice/tar.gz/${SV_SHA}"
tar xzf "${SV}.tar.gz" -C "${SV}" --strip-components=1
rm -f "${SV}.tar.gz"
cd "${SV}"
for f in $(grep -o '^[a-f0-9]\{64\}  .*\.part-00$' MANIFEST.sha256 | sed 's/.*  //; s/\.part-00$//'); do
  cat "${f}".part-* > "${f}"
  chmod --reference="${f}.part-00" "${f}"
done
sha256sum -c MANIFEST.sha256
```

## Offline Rust build recipe

The refreshed cargo vendor tree builds the desktop crate with no network. Measured on
2026-12-19 against tip `8a23cfa3`, from a clean `CARGO_TARGET_DIR`. The toolchain, sysroot and
vendor tree are byte-identical to `e622dfb7`, which differs only in `FETCH.md` and its
manifest row:

```bash
export PATH="$SV/system/tools/bin:/tmp/sysroot/usr/bin:$PATH"
export LD_LIBRARY_PATH="$SV/system/tools/lib"
export PKG_CONFIG=/tmp/sysroot/usr/bin/pkg-config
export PKG_CONFIG_SYSROOT_DIR=/tmp/sysroot
export PKG_CONFIG_PATH=/tmp/sysroot/usr/lib/x86_64-linux-gnu/pkgconfig:/tmp/sysroot/usr/share/pkgconfig
export LIBCLANG_PATH=/tmp/sysroot/usr/lib/llvm-14/lib
export CFLAGS="--sysroot=/tmp/sysroot" CXXFLAGS="--sysroot=/tmp/sysroot" CPPFLAGS="--sysroot=/tmp/sysroot"
export CARGO_HOME=<home with cargo-config.toml> CARGO_NET_OFFLINE=true
export TAURI_CONFIG='{"bundle":{"externalBin":[]}}'
```

The sysroot directories stay off that loader path. Once setup copies the runtime closure
into `/tmp/sysroot` the sysroot carries its own libc, and a host loader that loads it aborts
with `GLIBC_2.38 not found`. Anything that needs the sysroot runs through
`runtime-libs/bin/run-with-runtime`, which pairs the bundled loader with both trees.

One narrow directory is the exception. `bindgen` loads `libclang` in the host process, and
`libclang-14.0.6.so` links `libLLVM-14.so.1`, which Debian keeps in the multiarch directory
that also holds libc. `setup-toolchain.sh` copies `libLLVM-14.so.1` beside `libclang` and puts
only `/tmp/sysroot/usr/lib/llvm-14/lib` on `LD_LIBRARY_PATH`, so `whisper-rs-sys` can run
bindgen without the directory that would shadow the host libc. Without that copy bindgen
fails with `libLLVM-14.so.1: cannot open shared object file`.

`openssl-sys` needs the same kind of wiring. Debian keeps the generated `opensslconf.h` in
`/tmp/sysroot/usr/include/x86_64-linux-gnu/openssl`, which `--sysroot` alone does not reach,
so `setup-toolchain.sh` copies the multiarch headers into `/tmp/sysroot/usr/include/openssl`
and exports `OPENSSL_DIR=/tmp/openssl`, a prefix that links the sysroot include and lib trees.
Without it the crate fails in `build.rs` with `openssl/opensslconf.h: No such file or
directory`, before any of the workspace's own code compiles.

Staging the sidecars writes two 237 MB binaries into `apps/desktop/src-tauri/binaries`, which
sits inside the workspace snapshot. In an Arena agent sandbox on 2026-12-20 that took the
workspace from 1.6 GB to 2.1 GB and the sandbox restarted, which wiped `/tmp` and every build
in it. A WebDriver run does not need those files, because its specs do not transcribe: build
with `TAURI_CONFIG='{"bundle":{"externalBin":[]}}'`, the same override the checks use, and
delete anything `prepare-sidecars.mjs` wrote before the turn ends.

With both wired, `cargo build --bins` in `packages/rust_transcription` finished clean on
2026-12-19 in this sandbox, and `node scripts/prepare-sidecars.mjs` then staged
`rust-transcription-cpu-x86_64-unknown-linux-gnu`, the GPU alias and
`binaries/onnxruntime/libonnxruntime.so` for `apps/desktop/src-tauri`, which is what a
`cargo build` of the desktop crate needs before `tauri-build` accepts its `externalBin`
entries.

Four details decide whether it works. `system/tools/bin` must come before the sysroot on
`PATH`, because the payload's `cmake` is the one whose `libunistring` sits in
`system/tools/lib`. That directory must be on `LD_LIBRARY_PATH` for the same reason. The
sysroot headers need `--sysroot` in `CFLAGS`, or `openssl-sys` fails its header expansion
against host `bits/` headers. `SHERPA_ONNX_ARCHIVE_DIR` must hold the archive under the name
`sherpa-onnx-v1.13.5-linux-x64-static-lib.tar.bz2`, which is the name `build.rs` checks.

Results on that tree: `cargo check --offline --lib` compiles 274 crates and finishes clean,
`cargo clippy --offline --lib -- -D warnings` is clean, and `cargo test --offline --lib`
reports 1091 passed, 0 failed and 55 ignored. `cargo check --offline --tests` for
`packages/rust_transcription` also passes.

Follow `FETCH.md` inside `${SV}` to wire the groups your task needs. Remove the tarball right after extraction so `/tmp` keeps enough free space for build outputs.

Do not run `git fetch origin vendor/sandbox-toolchain` inside the repository checkout. That writes multi-gigabyte packfiles into the checkout's `.git/objects/pack/` directory and risks exceeding the workspace snapshot limit. Note that the root `setup-toolchain.sh` helper fetches into a bare repository under `/tmp` and unpacks every group, reassembles the split files, installs `gitleaks` at `/usr/local/bin` when that directory is writable and otherwise exports `MAUSVOICE_GITLEAKS_BIN`; the `/tmp` tarball procedure above stays the way to get a tree you can inspect by hand.

## Trust and maintenance rules

- **Never merge `vendor/sandbox-toolchain`.** Keep it as a single orphan commit with zero parents, no pull requests, and no application imports.
- **Verify digests before use.** Run `sha256sum -c MANIFEST.sha256` on a full fetch or verify the file's expected SHA-256 on a single-file fetch.
- **Keep `/tmp` out of the repo.** Never commit `.cargo/config.toml` or extracted vendor files into the repository tree.
- **Rebuild when pins move.** Rebuild the branch using `engineering/sandbox-vendor-handoff-prompt.md` and `docs/sandbox-toolchain-vendor-spec.md` whenever any of the seven `Cargo.lock` files, `rust-toolchain.toml`, native `build.rs` archive pins, or Debian sysroot link dependencies change.
- **Check freshness before trusting a Cargo build.** Compare the seven repository `Cargo.lock` hashes against `rust/Cargo.lock.sha256` on the branch; a mismatch means the vendored crate tree needs a rebuild before offline `cargo --locked` builds can succeed.
