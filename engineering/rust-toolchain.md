# Rust toolchain in agent sandboxes

This guide applies when a Linux x86-64 sandbox cannot reach upstream Rust, crate, Debian, or GitHub Release hosts. It is not a property of the repository, CI, or an unrestricted developer machine. On a host that reaches upstream hosts directly, install `rustup` normally and run the gates directly; read this file only for the `$CARGO_HOME` and `CARGO_BUILD_JOBS` notes.

Probe before assuming the environment is restricted: run `command -v cargo`, `cargo --version`, and `curl -m 8 -o /dev/null -w '%{http_code}'` against `https://sh.rustup.rs`, `https://static.rust-lang.org`, and `https://index.crates.io`. Three `200` responses mean upstream installation works directly.

When a sandbox blocks `sh.rustup.rs`, `static.rust-lang.org`, `crates.io`, `huggingface.co`, Debian mirrors, or GitHub Release redirects (`objects.githubusercontent.com` and `release-assets.githubusercontent.com`), `apt-get update` fails and any `build.rs` that downloads a release tarball fails at link time. Use `vendor/sandbox-toolchain` instead.

This repository has seven Rust workspaces:

| Workspace                          | Cargo.lock | Notes                                       |
| ---------------------------------- | ---------- | ------------------------------------------- |
| `apps/desktop/src-tauri`           | yes        | main Tauri app                              |
| `apps/windows-installer/src-tauri` | yes        | Windows installer, not gated on Linux       |
| `packages/rust_transcription`      | yes        | whisper.cpp plus ONNX transcription sidecar |
| `packages/rust_gtk_pill`           | yes        | Linux pill overlay, requires a display      |
| `packages/rust_macos_pill`         | yes        | macOS pill overlay, fmt only on Linux       |
| `packages/rust_windows_pill`       | yes        | Windows pill overlay, fmt only on Linux     |
| `packages/rust_pill_shared`        | yes        | shared pill logic                           |

`rust-toolchain.toml` is the single source of truth for the compiler channel, and the
vendored payload must carry that same channel. `setup-toolchain.sh` reads the channel from
the payload's `rust/toolchain/rustc-<version>-*.tar.xz` and compares it with the pin before
it installs anything. A cached payload that carries another channel is a reason to refresh
rather than a reason to stop, so the script warns, fetches or copies a matching payload,
and only then compares again. A delivery that still carries the wrong channel stops the
script with both versions named and the rebuild instruction, because the alternative is a
host that installs an older compiler and then fails every crate with `requires rustc 1.NN`,
or an offline host where rustup cannot fetch the pinned channel at all. The install writes
`/tmp/.payload-rust-stamp`, and the retry check requires that stamp to equal the pin, so an
install of an earlier channel is never mistaken for a ready toolchain.

`rust-toolchain.toml` pins `channel = "1.97.0"` with the `clippy` and `rustfmt` components.
The pin is a floor, not a preference. The Tauri 2.13 line carries the tao 0.38 Windows
event-loop fix, and its crates declare `rust-version` floors that Cargo enforces:
`tao` 0.38.0, `wry` 0.58.2, `tauri` 2.13.1, `tauri-build` 2.8.1, `tauri-runtime-wry`
2.13.0, `rfd` 0.18.0, `gtk` 0.19.0 and `webkit2gtk` 3.0.0 declare 1.92,
`tauri-plugin-dialog` 2.9.0 and `tauri-plugin-fs` 2.8.0 declare 1.94, and
`cargo-platform` 0.3.5, reached through `cargo_metadata` 0.23, declares 1.97. That last
one sets the floor. Never pass `--ignore-rust-version` here, because Cargo would then
build crates that do not compile on the chosen compiler, and the failure arrives hundreds
of lines into the build instead of at resolve time.

Before the Tauri 2.13 migration the pin was 1.88.0, chosen because newer stable toolchains
failed `cargo clippy -- -D warnings` on the desktop crate. That is no longer the reason for
a pin and no longer a valid choice, because the migrated graph cannot build below 1.97.0.
The migration and its evidence are in `docs/decisions/windows-dispatch-stall-tauri-2-13.md`.

## Source 1, the vendor branch

The orphan branch `vendor/sandbox-toolchain` on `maus-inc/mausVoice` carries a Rust toolchain, cross-target `rust-std` archives (`x86_64-pc-windows-msvc`, `x86_64-pc-windows-gnu` and `aarch64-apple-darwin`), the vendored Cargo crate tree for all seven workspaces, a Debian 12 development sysroot for Tauri and GTK, required CLI tools (`pkg-config`, `cmake`, `patchelf`, `file`), native `build.rs` archives, and non-Rust sandbox tooling. See `engineering/sandbox-vendored-toolchain.md` for the full lookup table and safe `/tmp` fetch commands.

The payload carries Rust 1.88.0 and its vendor tree was resolved against the pre-2.13
lockfiles, so it no longer matches this repository. `setup-toolchain.sh` reads that
channel from the payload and refuses to install it while `rust-toolchain.toml` pins a
different one, naming both versions and the rebuild instruction, and it selects the
compiler and `rust-std` archives by the payload channel rather than by a fixed name. So a
1.97.0 payload installs without a script change, and the 1.88.0 one stops at setup instead
of failing on the first crate whose `rust-version` is higher. G41 in
`engineering/sandbox-coverage-gaps.md` stays open until the payload is rebuilt at the
pinned channel. A host with direct network access uses rustup and the crates.io registry
instead and does not need the payload.

Download the tarball via `codeload.github.com` into `/tmp`, reassemble `.part-*` files preserving executable bits, verify `sha256sum -c MANIFEST.sha256`, and follow `FETCH.md` on the branch. Exact versions, digests, and gate verification records live in `README.md` and `FETCH.md` on `vendor/sandbox-toolchain`.

Standard Rust gates supported by the vendored payload:

| Gate                | Command                                                                                                                      |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Toolchain           | `rustc --version`, `cargo --version`, `cargo clippy --version`, `cargo fmt --version`                                        |
| Offline resolve     | `CARGO_NET_OFFLINE=true cargo metadata --locked` across all seven manifests                                                  |
| Path patches        | `cargo tree -i block`, `-i sherpa-onnx-sys`, `-i rdev` resolve from `patches/`                                               |
| Format              | `cargo fmt --check` in the six Linux-formatted crates                                                                        |
| Clippy              | `cargo clippy --locked -- -D warnings` in `apps/desktop/src-tauri` and `packages/rust_pill_shared`                           |
| Desktop tests       | `CARGO_BUILD_JOBS=1 cargo test --locked --lib` in `apps/desktop/src-tauri`                                                   |
| Transcription tests | `CARGO_BUILD_JOBS=1 cargo test --locked --manifest-path packages/rust_transcription/Cargo.toml --lib`                        |
| Pill shared tests   | `cargo test --locked --manifest-path packages/rust_pill_shared/Cargo.toml`                                                   |
| GTK pill tests      | `xvfb-run -a cargo test --locked --manifest-path packages/rust_gtk_pill/Cargo.toml`                                          |
| Sidecar integration | `cargo test --locked --manifest-path packages/rust_transcription/Cargo.toml --test sidecar_integration`                      |
| Cross-target check  | `cargo check --locked --target x86_64-pc-windows-gnu`, `--target x86_64-pc-windows-msvc` and `--target aarch64-apple-darwin` |

The six formatted crates are `apps/desktop/src-tauri`, `packages/rust_pill_shared`, `packages/rust_gtk_pill`, `packages/rust_macos_pill`, `packages/rust_windows_pill`, and `packages/rust_transcription`. `apps/windows-installer/src-tauri` is excluded from that loop. `cargo fmt --check` does not resolve dependencies, so it can run with only a `rustfmt` binary.

## Windows-gated code on a restricted host

`cargo clippy` on Linux never compiles `#[cfg(windows)]`, so a Windows change needs a
cross-target check before it ships. The gnu target is the one that runs here, because the
payload carries everything it needs except the C headers:

```bash
SV=/tmp/sandbox-vendor            # wherever setup-toolchain.sh unpacked the payload
M=$SV/rust/targets/x86_64-pc-windows-gnu/mingw
# The payload ships the compiler, linker, import libraries and windres under
# mingw/usr/bin, but no headers. Debian's gcc 12 packages restore the ones the
# payload's compiler expects. These headers are build inputs for a local check,
# so the fetch stays on https and refuses an http redirect. The download and the unpack
# both stay under /tmp, so a reader who starts at the repository root never writes into
# the checkout.
mkdir -p /tmp/mingw-hdr && cd /tmp/mingw-hdr
curl -fsSLO --proto '=https' --proto-redir '=https' \
  https://deb.debian.org/debian/pool/main/m/mingw-w64/mingw-w64-x86-64-dev_12.0.0-5_all.deb
curl -fsSLO --proto '=https' --proto-redir '=https' \
  https://deb.debian.org/debian/pool/main/m/mingw-w64/mingw-w64-common_14.0.0-1_all.deb
dpkg-deb -x mingw-w64-x86-64-dev_12.0.0-5_all.deb /tmp/mingw-hdr
dpkg-deb -x mingw-w64-common_14.0.0-1_all.deb /tmp/mingw-hdr
cd -
mkdir -p "$M/usr/share" && cp -r /tmp/mingw-hdr/usr/share/mingw-w64 "$M/usr/share/"
cp -rf /tmp/mingw-hdr/usr/share/mingw-w64/include/. "$M/usr/x86_64-w64-mingw32/include/"
# No mirror access? The payload carries no headers either, so skip the gnu check and
# treat `rust-windows-gated` (which also runs the Windows-gated tests) as the proof,
# and say in the PR body that the local gnu check did not run.

export CARGO_TARGET_DIR=/tmp/target-win CARGO_BUILD_JOBS=1
export PATH="$M/usr/bin:$M/bin:$PATH"
export CC_x86_64_pc_windows_gnu="$M/usr/bin/x86_64-w64-mingw32-gcc"
export AR_x86_64_pc_windows_gnu="$M/usr/bin/x86_64-w64-mingw32-ar"
export CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER="$M/usr/bin/x86_64-w64-mingw32-gcc"
cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml --all-targets \
  --target x86_64-pc-windows-gnu
```

The header copy is not optional. Without it the first C dependency (`ring`) fails on
`stddef.h`, and `mingw/usr/x86_64-w64-mingw32/include` is a symlink farm whose targets
live in `mingw/usr/share/mingw-w64/include`, so copying only one of the two leaves
`corecrt_wctype.h` unreachable. `windres` has to be on `PATH` under its prefixed name
because `tauri-build` looks it up there to compile the Windows resource file.

`--all-targets` is not optional either. A plain `cargo check` skips the test and bench
targets, so a `#[cfg(windows)]` test that only fails to compile in a test harness passes
locally and fails `rust-windows-gated`, which runs `clippy --all-targets`. That is how
`dispatch_probe.rs` reached CI: `windows` 0.62 wraps the window handle in a raw pointer,
so `HWND` is not `Send`, and only the test scaffolding sends it across a thread. The
handle now crosses as its address and is rebuilt with `HWND(raw as *mut c_void)`.

`cargo check --target x86_64-pc-windows-msvc` needs the MSVC CRT and Windows SDK headers
and import libraries, which the payload does not carry. Either run it through
`cargo-xwin`, which downloads them, or treat `rust-windows-gated` on `windows-2022` as the
msvc proof and say so in the PR body. That job lints with `--all-targets` and also
executes the Windows-gated tests, `platform::windows::` and `system::dispatch_health::`,
after provisioning the WebView2 runtime the test binary links against.
`docs/decisions/windows-gated-tests-run-on-windows.md` records why. The gnu check above type-checks the same
`cfg(windows)` modules under the same compiler version, so it catches version-mismatch and
missing-feature errors before CI sees them, and it is what found the duplicate `windows`
crate that the Tauri 2.13 upgrade left behind.

## Source 2, rustup, when the sandbox can reach the Rust hosts

Measured on an Arena agent sandbox on 2026-12-26: `static.rust-lang.org` answers 200,
`index.crates.io` answers 200, and `static.crates.io` serves a crate archive, so rustup can
install the pinned channel and cargo can resolve and download. This contradicts the older
note that said a restricted sandbox cannot reach `crates.io`; measure before repeating it,
because the block is a property of one host and not of the repository. The `@rustbin/*`
packages this section used to name are gone from `registry.npmjs.org` (404), so there is no
npm path any more.

```bash
export RUSTUP_HOME=/tmp/rustup CARGO_HOME=/tmp/cargo-home-tmp
curl -sSf https://sh.rustup.rs -o /tmp/rustup-init.sh
sh /tmp/rustup-init.sh -y --profile minimal --no-modify-path \
  --default-toolchain "$(sed -n 's/^channel = "\(.*\)"$/\1/p' rust-toolchain.toml)" \
  --component rustfmt --component clippy
export PATH=/tmp/cargo-home-tmp/bin:$PATH
```

Read the channel from `rust-toolchain.toml` rather than copying the number, so a pin move
needs no edit here. `cargo fmt --check` needs nothing beyond the toolchain and is the gate
this source proves; `cargo clippy` and `cargo test` additionally need the system libraries
the desktop crate links, so treat them as CI's job unless the host has them.

Keep this prefix and the vendor payload's `/tmp/rust-tools` apart. The vendor branch runs
each component's own `install.sh`, which puts binaries flat in `$PREFIX/bin`, while rustup
puts them in `$CARGO_HOME/bin`. Point one source's environment at the other's directory and
the tools are simply not found. Pick one source per shell.

## Offline cargo environment

```bash
export SV=/tmp/mausvoice-toolchain        # the payload root FETCH.md prints
export CARGO_HOME="$SV/cargo-home"        # holds the config.toml with the source replacement
export CARGO_NET_OFFLINE=true
export CARGO_TARGET_DIR="$SV/cargo-target" # keeps a multi-gigabyte target dir out of the workspace
export PKG_CONFIG="$SV/tools/bin/pkg-config"
export PKG_CONFIG_PATH="$SV/gtk-sysroot/usr/lib/x86_64-linux-gnu/pkgconfig"
export LIBCLANG_PATH="$SV/gtk-sysroot/usr/lib/llvm-14/lib"
# The desktop crate's build script resolves the sidecar binaries named in
# tauri.conf.json, which a fresh checkout has not built. Scope the override to
# each command, because an exported empty list would make a later desktop build
# in the same shell skip copying the sidecars.

cd apps/desktop/src-tauri && TAURI_CONFIG='{"bundle":{"externalBin":[]}}' cargo clippy --locked -- -D warnings
TAURI_CONFIG='{"bundle":{"externalBin":[]}}' CARGO_BUILD_JOBS=1 cargo test --locked --lib
```

Read the real paths out of `FETCH.md` rather than trusting the names above. The branch
ships its own `rust/cargo-config.toml` with three stanzas, including the replacement
for the `ferrous-focus` git dependency, and `directory = "/tmp/cargo-vendor"`.

- `CARGO_BUILD_JOBS=1` is required for `cargo test` in the Arena agent sandbox. Parallel
  linking peaks above the 3,939 MB it has, and the linker dies with `signal 9`. CI does
  not set it, and the hosted runners have the memory to link in parallel.
- The desktop lib test link fails with `undefined reference to gst_*`, `icu*`,
  `avif*`, `secret_item*` and `manette_*` from `libwebkit2gtk-4.1.so` when the linker
  cannot find that library's own dependencies. Rust invokes `/tmp/vend/system/tools/bin/ld`
  directly, so `LIBRARY_PATH` has no effect because gcc alone reads it. Pass the
  directories to the linker instead, and expect a full rebuild because `RUSTFLAGS` is
  part of the fingerprint:

  ```bash
  export RUSTFLAGS="-C link-arg=-Wl,-rpath-link,/tmp/sysroot/usr/lib/x86_64-linux-gnu \
    -C link-arg=-Wl,-rpath-link,/tmp/vend/system/tools/lib"
  ```

  Measured in the Arena agent sandbox on 2026-12-22 after `/tmp` had been wiped and
  re-provisioned. Two more things follow from the same run. The link succeeds, then the
  binary requires `GLIBC_2.39` because the host `/lib` wins the `-L` order, so the
  payload's Debian 12 loader refuses it with `version GLIBC_2.39 not found`. Putting the
  whole sysroot on `LD_LIBRARY_PATH` instead swaps the host `libc` for Debian's and the
  test binary dies with `*** stack smashing detected ***`. Run it on the host loader with
  only the libraries the host lacks:

  ```bash
  unset CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_RUNNER   # cargo rejects an empty value
  mkdir -p /tmp/runlibs
  # Symlink, from /tmp/sysroot/usr/lib/x86_64-linux-gnu, each name `ldd` reports as not
  # found on the binary and on every lib already linked into /tmp/runlibs, until nothing
  # is missing. 69 names for this crate on 2026-12-22, starting with `libwebkit2gtk-4.1`,
  # `libjavascriptcoregtk-4.1`, `libsoup-3.0` and `libxdo`, and pulling in Debian's
  # `libicu72`, `libgst*`, `libavif` and `libsecret`.
  export LD_LIBRARY_PATH=/tmp/runlibs
  ```

  With that, `cargo test --locked --lib` ran 1299 tests with 0 failures in this sandbox.
  CI needs none of it, because the Ubuntu runner has the system packages.

- `cargo --config <path> clippy` does not work. Cargo does not forward the global
  `--config` flag to external subcommands, so clippy resolves against crates.io and
  fails. Built-in commands such as `metadata` and `check` do honour the flag. Put the
  replacement in `$CARGO_HOME/config.toml` instead.
- `packages/rust_gtk_pill` opens a display. Run it under `xvfb-run -a`; the sysroot
  group ships `xvfb`, `xauth` and `xserver-common`.
- `cmake` must be on `PATH` before any build of `packages/rust_transcription`, because
  its `build.rs` shells out to it. The tools group ships `cmake` 3.25.1.

## Native payloads

Two `build.rs` scripts download release archives that the Arena agent sandbox cannot
reach. The vendor branch pre-seeds both under `native/`, and the digests in its
`MANIFEST.sha256` match the pins in the build scripts byte for byte.

| Payload             | File                                               | Env var that selects it                                                                  |
| ------------------- | -------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| ONNX Runtime 1.23.2 | `onnxruntime-linux-x64-1.23.2.tgz`                 | `MAUSVOICE_ORT_DYLIB_PATH`, then `ORT_DYLIB_PATH`. Must point at a file, not a directory |
| sherpa-onnx 1.13.5  | `sherpa-onnx-v1.13.5-linux-x64-static-lib.tar.bz2` | `SHERPA_ONNX_ARCHIVE_DIR`                                                                |

For sherpa the precedence is `DOCS_RS=1`, then `SHERPA_ONNX_LIB_DIR`, then
`SHERPA_ONNX_ARCHIVE_DIR`. Do not use `DOCS_RS=1`, it skips linking and produces a
crate that cannot run. `SHERPA_ONNX_LIB_DIR` bypasses the digest check. Use
`SHERPA_ONNX_ARCHIVE_DIR` and let the build script verify the archive it expects.
Pre-seeding only the extracted directory does not work, so pre-seed the archive.

The `#[ignore]` tests in `packages/rust_transcription/tests/sidecar_integration.rs` load real models. `vendor/sandbox-toolchain` ships Whisper `ggml-tiny.bin`, Whisper `ggml-base.bin`, and the SenseVoice ONNX bundle under `models/`. Copy them to a `/tmp` directory and export `RUST_TRANSCRIPTION_MODELS_DIR` (following `FETCH.md` on the branch) to run those tests offline. Whisper weights also honor `RUST_TRANSCRIPTION_MODEL_URL_<UPPERCASE_ID>`. Only the Parakeet CTC, Parakeet TDT, and Canary 1B bundles remain unvendored (gap G10 in `engineering/sandbox-coverage-gaps.md`); report G10 for those unvendored bundles rather than claiming all ignored sidecar tests are blocked.

## Do not repeat these mistakes

- Do not add a Rust toolchain as a project dependency. It edits `package.json` and `pnpm-lock.yaml` for no reason. This repo has no root `test:rust` script and does not need one.
- Do not run rustfmt across every `**/*.rs` file in one pass. The tree is already formatted, and a repo-wide reformat is an unrelated change that needs a decision.
- Do not treat `echo "Exit code: $?"` after a pipe as the cargo result. A pipe such as `cargo ... | head` hides the real exit code. Redirect to a file and check `$?`.
- Do not run `git fetch origin vendor/sandbox-toolchain` inside the repository checkout, and do not set `CARGO_HOME`, `CARGO_TARGET_DIR`, `RUSTUP_HOME`, or the extracted payload inside `/home/user`. Everything under the workspace root is snapshotted against a cap. Fetch via `codeload.github.com` and keep all of it in `/tmp`.
- Do not commit a `.cargo/config.toml` into the repo. The vendored replacement is sandbox plumbing and would break a normal `cargo build` for every other contributor.
- Do not copy `cargo-fmt` into the cargo bin directory. Both `cargo-fmt` and `cargo-clippy` are already on `PATH` once the toolchain `bin/` is.
- Do not claim any Rust gate is unrunnable before checking `engineering/sandbox-vendored-toolchain.md` and `vendor/sandbox-toolchain`.

Detail, provenance, and setup steps live on `vendor/sandbox-toolchain` in `README.md` and `FETCH.md`. The build specification for that payload is `docs/sandbox-toolchain-vendor-spec.md`.
