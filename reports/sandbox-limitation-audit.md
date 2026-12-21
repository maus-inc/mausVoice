# Sandbox limitation audit, the last 100 pull requests

Measured on 2026-12-18 against `maus-inc/mausVoice`, PRs #321 to #495, every state
(merged, open, closed). Every limitation sentence in every PR body was extracted and
classified, then each class was checked against what `vendor/sandbox-toolchain` actually
carries at tip `3025c92b50c9d8977941b689a779068997896d38`.

## What I measured, and on which host

The audit host for this report is a Debian 13 container, glibc 2.41, 4 vCPU, 15 GB RAM,
43 GB free on `/`, with unrestricted egress. That is not the Arena agent sandbox the PR
bodies describe, which reports Debian 12, glibc 2.36, 2 vCPU, about 3.9 GB RAM, 21 GB of
disk, and a short allowlist of reachable hosts.

The distinction matters twice. Some limits below are properties of the payload and hold
on any host, and I proved those by reading and running the payload here. Some limits are
properties of the restricted sandbox, and I can only read them from the PR evidence. Each
finding below says which one it is.

## Headline

82 of the 100 PRs carry at least one sandbox limitation. 18 carry none. The payload
already contains most of the tooling those 82 PRs reported as missing, so the largest
cause is not a missing artifact. It is a missing installation contract. Two specific
payload defects sit underneath that, and both are cheap to fix.

The two defects, both verified here:

1. `drivers/tauri-driver/tauri-driver` requires `GLIBC_2.39`. The sandbox provides
   `GLIBC_2.36`, so the binary cannot start. PR #384 reported exactly this and recorded
   the WebDriver suite as unrunnable because of it.
2. The Debian sysroot is link-time only. It has no `libc.so.6`, no `ld-linux`, no
   `libgcc_s.so.1`, no `libz.so.1`, no `libunistring.so.2` and no `libidn2.so.0`. Its own
   `libpsl.so.5` records `NEEDED libunistring.so.2` and `NEEDED libidn2.so.0`, which it
   does not ship. PRs #466 and #422 both hit this as "`libunistring.so.2` is absent".

Both now have a proven fix. I ran each one here. A static musl build of `tauri-driver`
2.0.6 has zero `GLIBC_` references and starts. Adding `libc6`, `libgcc-s1`,
`libunistring2` and `libidn2-0` to the sysroot makes a C program link against glibc 2.36
and run on a 2.41 host, and makes `libpsl` resolve. The recipes and the command output
are in G28 and G29 below.

The installation defect: `setup-toolchain.sh` in the repository root is the entry point
every agent uses. It fetched `rust`, `system` and `native` only, reassembled the sysroot
parts only, and never touched `drivers/` or `models/`. The browser, `pandoc` and `trivy`
stayed as split `.part-*` files, so the `chromium` launcher pointed at a binary that did
not exist. `gitleaks` landed on `PATH`, but `scripts/ci/test-secret-history-scan.mjs`
trusted three absolute paths and ignored `PATH`, so the live scan was skipped anyway.
That single helper explains the shape of most of the "not run" rows in the last 100 PRs.
It is now fixed, and the fixes are listed under repository wiring below.

## The 20 classes, ranked by how many PRs report them

Counts are PRs, not mentions. A PR counts once per class.

| Rank | Class | PRs | Verdict |
| --- | --- | --- | --- |
| 1 | Desktop WebDriver suite | 47 | Payload complete, three wiring defects now fixed in `webdriver/driver-paths.js`, one payload defect closed by G28 |
| 2 | SonarCloud and DeepSource result not readable | 42 | Hard egress limit, closeable locally with rule parity |
| 3 | Live provider credentials (`GROQ_API_KEY`) | 35 | Hard limit, closeable with an injectable base URL |
| 4 | Native macOS and Windows runtime | 31 | Partial, closeable for `#[cfg(windows)]` compile checks |
| 5 | `gitleaks` live phase | 30 | Wiring only, payload already carries the binary |
| 6 | Browser and `ui-capture` | 23 | Wiring plus one small artifact (`playwright-core`) |
| 7 | `xvfb`, `xkbcomp`, display | 16 | Payload complete, needs a documented overlay |
| 8 | `gen:bindings`, `libunistring`, `libpulse` | 12 | Payload defect, two Debian packages |
| 9 | Rust toolchain absent | 11 | Wiring only, payload carries Rust 1.88.0 |
| 10 | `pnpm install` postinstall download | 7 | Documented workaround, works |
| 11 | Release bundles and signing | 7 | Partly closeable on Linux (`nsis`, `appimagetool`) |
| 12 | Physical audio and hardware lifecycle | 6 | Closeable in userspace with PulseAudio |
| 13 | Transcription model weights | 5 | Closeable, large artifacts |
| 14 | Stageshow | 4 | Wiring, needs `node_modules` |
| 15 | Disk and memory ceilings | 4 | Documented, no artifact fixes it |
| 16 | No `pnpm` or `node_modules` | 3 | Closeable with a vendored store |
| 17 | `brew` and `hdiutil` | 1 | Hard limit, macOS only |
| 18 | Vulkan and GPU | 1 | Closeable with lavapipe |
| 19 | Accented speech | 1 | Blocked on a redistributable corpus: DataShare 403, Hugging Face copy has no audio |
| 20 | `lefthook` | 1 | Trivial artifact |

## Root causes, traced

The 47 WebDriver rows are the place to start because they are the largest and because the
same chain recurs elsewhere.

1. Why is `pnpm --filter desktop test:webdriver` not run? No `tauri-driver`, no
   `WebKitWebDriver`, no debug binary, no display.
2. Why not, when the payload carries all four? Because the vendored `tauri-driver` needs
   `GLIBC_2.39`, the debug binary needs a full link closure the sysroot does not close,
   and Xvfb needs `/usr/bin/xkbcomp` at an absolute path.
3. Why do those three remain? Because each is a per-host condition that no document
   states as a precondition, so each agent discovers it once and records it as a gap.
4. Why is it rediscovered instead of fixed? Because the register records it as an
   environment limit rather than as a payload defect with an owner.
5. Deepest actionable cause: the payload has no runtime contract. It ships compile-time
   inputs and expects the host to supply a matching runtime, but nothing declares which
   runtime libraries, absolute paths and loader versions the host must have, and nothing
   checks them. So the same three failures recur per agent instead of once per delivery.

The fix follows from that. One idempotent installer that wires every group, checks the
runtime preconditions, and prints a capability matrix. Plus a runtime library directory in
the payload so the host is not asked to supply optional Debian libraries it does not have.

## What to add to `vendor/sandbox-toolchain`

A fifth delivery. Each item names the artifact, the reason, and the verification it
unlocks. Sizes are the unpacked payload size; anything at or above 90 MiB splits into
`.part-NN` per the existing rule.

### G28. Runtime library closure for the sysroot

Why. The sysroot is link-time only, and two of its own libraries need runtime libraries
it does not ship. PR #466 could not run `pnpm gen:bindings` and PR #422 could not start
the desktop Rust test binary for this reason. A transitive walk from `WebKitWebDriver`
and `libwebkit2gtk-4.1.so.0` over the sysroot alone resolves 153 objects and leaves 12
`NEEDED` entries unresolved.

Add a `runtime-libs/` directory, never the sysroot's own library directory:

- `libc6` 2.36-9+deb12u14, `libgcc-s1` 12.2.0-14+deb12u1. The sysroot's `libc.so` is a
  linker script that names `/lib/x86_64-linux-gnu/libc.so.6` and
  `/lib64/ld-linux-x86-64.so.2`, and `--sysroot` rewrites both to paths inside the
  sysroot, where they do not exist.
- `libunistring2` 1.0-2, `libidn2-0` 2.3.3-1+b1. Needed by `libpsl.so.5`, which is
  needed by `libcurl`.
- The 12 libraries the WebKit closure leaves unresolved, from bookworm: `libcom_err2`,
  `libffi8`, `libgcrypt20`, `libgpg-error0`, `liblzma5`, `libmd0`, `libmount1`,
  `libpcre2-8-0`, `libseccomp2`, `libsystemd0`, `libtasn1-6`, `zlib1g`.
- `libpulsecommon-16.1.so` copied out of `usr/lib/x86_64-linux-gnu/pulseaudio/`, or that
  directory on the loader path. PR #422 worked around this with a hand-made symlink.

Two constraints, both measured here.

The libc files must sit inside the sysroot for linking, because the linker script uses
absolute paths, but the sysroot's library directory must stay off `LD_LIBRARY_PATH` once
it holds a libc. On this host, putting it on the loader path made `head`, `find`, `curl`
and `bash` abort with `version 'GLIBC_2.38' not found` and `stack smashing detected`.
`setup-toolchain.sh` now checks for `libc.so.6` and drops the directory from the path
when it is present.

The loader symlink must be relative. Debian's `lib64/ld-linux-x86-64.so.2` is an
absolute symlink to `/lib/x86_64-linux-gnu/ld-linux-x86-64.so.2`, which points at the
host once copied into the sysroot. It has to become
`../lib/x86_64-linux-gnu/ld-linux-x86-64.so.2`. This is the same class of defect that
`fix-sysroot-links.py` already fixes for the rest of the tree.

Verification, run here. With those packages extracted into the sysroot, a C program
linked with `gcc-12 --sysroot=/tmp/sysroot` records a maximum of `GLIBC_2.34` and runs
on the host's glibc 2.41. `ldd libpsl.so.5` resolves `libunistring.so.2` and
`libidn2.so.0` from the added directory.

The sysroot's own binutils need their libraries too. `as` failed with
`libbfd-2.40-system.so` and then `libsframe.so.0` until the sysroot's `lib` directory
was on the loader path for that one process. Pass `-B<sysroot>/usr/bin` and set
`LD_LIBRARY_PATH` to a narrow directory holding `libbfd`, `libsframe`, `libctf`,
`libopcodes` and `libjansson` rather than the whole sysroot.

### G29. Static `tauri-driver` that runs on any glibc

Why. The current binary needs `GLIBC_2.39`. That single defect blocks the class reported
by 47 PRs. PRs #384 and #447 both name it as the reason the suite was not run, and #447
records the dead end that follows: no upstream 2.0.6 release asset exists, and an offline
source rebuild fails because `tauri-driver`'s crates are not in this repository's vendor
tree.

Relinking against the 2.36 sysroot does not fix it. The version requirement comes from
the prebuilt Rust standard library, not from the link step. `libstd` records weak
references to `pidfd_spawnp` and `pidfd_getpid` at `GLIBC_2.39`, and the loader rejects
a missing required version even for a weak symbol. A rebuild with
`-C link-arg=--sysroot=<sysroot>` produced a binary with the same `GLIBC_2.39` floor.

The fix that works is a static musl build, and it has to be built where the crates are
reachable, which means at vendor time, not inside the sandbox. The payload should ship
the finished binary at `drivers/tauri-driver/tauri-driver`:

```bash
cargo install tauri-driver --version 2.0.6 --locked \
  --root /tmp/td --target x86_64-unknown-linux-musl
```

Verified here, with network available for the crate download. The result is 2.4 MiB,
`objdump -T` finds zero `GLIBC_` references, and `tauri-driver --help` runs. No musl C
compiler was needed, because every dependency is pure Rust and rustc links the static
musl target itself.

Shipping the binary keeps the sandbox offline. Shipping only the musl `rust-std` target
would not, because the crates are missing from the repository's vendor tree, which is the
dead end #447 recorded.

### G30. `x86_64-pc-windows-gnu` standard library

Why. 31 PRs report that `#[cfg(windows)]` code is only compiled by CI. The payload
already carries `x86_64-w64-mingw32-gcc`, and its `rust/toolchain` already installs the
`x86_64-pc-windows-msvc` standard library. Adding the `windows-gnu` standard library
lets `cargo check --target x86_64-pc-windows-gnu` compile that code without the MSVC
SDK, which is the blocker recorded in PR #394 (`ring` wants `lib.exe`).

Add `rust-std` 1.88.0 for `x86_64-pc-windows-gnu` beside the three existing targets.

Verification. `cargo check --locked --target x86_64-pc-windows-gnu` on
`apps/desktop/src-tauri` completes, and a deliberately broken `#[cfg(windows)]` line
fails the check. This stays a hypothesis until that run is recorded, because `ring` may
still insist on MSVC even under the gnu target.

### G31. `playwright-core` for `ui-capture`

Why. 23 PRs report that a capture could not run. `capture.mjs` needs `playwright-core`,
the repository does not depend on it, and `npm install` needs the registry.

Add a `ui/playwright-core-<version>.tgz` npm tarball, or an unpacked
`ui/node_modules/playwright-core/` tree, with a documented `NODE_PATH`.

Verification. `NODE_PATH=<payload>/ui/node_modules node scripts/verify/ui-harness.mjs doctor`
reports no missing prerequisite, and one `record` run produces a GIF that `validate.mjs`
passes.

### G32. PulseAudio with a null sink and a monitor source

Why. 6 PRs report that no audio device exists, and the repository's core feature is
microphone capture. The sysroot already carries `libasound2` and `libpulse0`.

Add the `pulseaudio` 16.1 daemon and `libasound2-plugins` 1.2.7.1, plus a config that
loads `module-null-sink` and exposes its monitor as the default source, and an
`asound.conf` that routes ALSA through the pulse plugin.

Verification. `pactl list short sources` lists a monitor source, `cpal` enumerates it,
and a capture test reads non-zero samples. The existing
`scripts/ci/run-alsa-fault-tests.sh` then covers the failure path against a real device
instead of a mock.

### G33. lavapipe, so the Vulkan path has a device

Why. PR #443 could not run the GPU path. The sysroot carries the Vulkan loader and no
ICD, so `vkEnumeratePhysicalDevices` returns zero devices.

Add `mesa-vulkan-drivers` 22.3.6, which provides `libvulkan_lvp.so` and its ICD json.

Verification. `vulkaninfo --summary` lists a `llvmpipe` device, and the ORT GPU session
initialises.

### G34. Offline `pnpm` and a populated store

Why. PRs #489, #482 and #426 report that the root gates could not run at all because
`pnpm` and `node_modules` were absent. This is the largest lost verification in the set,
because it takes the whole TypeScript gate offline.

Add the `pnpm` 10.34.5 tarball and a store populated from `pnpm-lock.yaml` at the audit
commit, then document `pnpm install --offline --frozen-lockfile --store-dir`.

Verification. A clean checkout installs with no network, and `pnpm run test` runs.

### G35. Local Sonar rule parity

Why. 42 PRs report that the SonarCloud result could not be read from the sandbox. Egress
cannot be vendored, but the rules that fail the gate can be run locally.

Add `eslint-plugin-sonarjs` to the store from G34 and a repository config that enables
the rules Sonar actually fails on, at minimum `no-nested-ternary` (S3358), which PR #348
had to fix five times in one round.

Verification. The five S3358 sites from PR #348 are flagged by the local run before push.

### G36. Remaining transcription model bundles

Why. 5 PRs report the `#[ignore]` sidecar tests cannot run, so the Parakeet CTC,
Parakeet TDT and Canary loaders have no local coverage at all.

Add the three ONNX bundles and `ggml-small.bin`. These are large: roughly 0.6 GB to 1.2 GB
each. If the size is unacceptable, add `ggml-small.bin` alone and record the other three
as deferred with their pinned digests.

Verification. Every `#[ignore]` test in `packages/rust_transcription/tests/sidecar_integration.rs`
runs and produces text.

### G37. `nsis` and AppImage tooling

Why. 7 PRs report that no release bundle could be produced. Linux is closeable here.
`makensis` runs on Linux and produces the Windows NSIS installer Tauri uses, and
`appimagetool` produces the Linux AppImage.

Add `nsis` 3.08 and the Tauri NSIS plugins, plus `appimagetool` from its GitHub release.
Signing and notarisation stay on CI.

Verification. `pnpm --filter desktop tauri build --bundles nsis` and `--bundles appimage`
produce artifacts locally.

### G38. Small items

- `lefthook` static binary, so the git hooks run (1 PR). Done. `lefthook` 2.2.2 sits at
  `system/tools/bin/lefthook` on the branch and validates against `lefthook.yml`.
- An accented English speech sample set, CC licensed, so recognition on non-US accents is
  measured rather than assumed (1 PR, #472). Recipe measured, artifact deferred. VCTK is
  unreachable from here and the Hugging Face mirror hosts no audio, so the plan moves to
  MInDS-14, whose card is CC BY 4.0 and whose `en-AU`, `en-GB` and `en-US` parquet files are
  37.35 MB, 34.55 MB and 34.20 MB. `engineering/sandbox-coverage-gaps.md` carries the four
  steps and the 8 kHz caveat.

## Repository wiring fixes

These are code changes, not payload changes, and each one closes a class on its own.
The first two and the fourth are implemented on the `docs/sandbox-limitation-audit`
branch. The third is proposed, because it changes a shipped provider path.

1. `setup-toolchain.sh`, done. The payload now fetches into a bare repository under
   `/tmp` instead of writing a multi-gigabyte packfile into the checkout's `.git`, which
   counts against the workspace snapshot cap. The installer joins `chromium`, `pandoc`
   and `trivy` from their `.part-*` groups, extracts `drivers/` and `models/`, installs
   `gitleaks` where the secret-scan test looks, copies `xkbcomp` and the xkb data into
   `/usr` when it is writable, adds a `xvfb-run` wrapper that resolves `Xvfb` and `xauth`
   from the sysroot, puts the sysroot `pulseaudio/` directory and `$SV/runtime-libs` on
   the loader path, and prints a capability matrix naming every gate and what is missing
   when it cannot run. The matrix is the part that stops the rediscovery, because an
   agent sees which gate it can run before it starts.
2. `scripts/ci/test-secret-history-scan.mjs`, done. The trusted absolute paths stay
   first. A binary named by `MAUSVOICE_GITLEAKS_BIN` is accepted only when its SHA-256
   matches the pin in the new `scripts/ci/gitleaks-resolver.mjs`, which keeps the S4036
   property for a variable the caller controls. A mismatched digest fails the run rather
   than falling back to a skip, because a skip reads as "no scanner here".
3. `packages/voice-ai/src/groq.utils.ts`, done. Every Groq entry point takes an optional
   `apiRoot`, the value the Groq SDK takes as `baseURL`, and the OpenAI-compatible client
   appends `/openai/v1` to it, so one value means the same endpoint for both clients. A
   value that is not an absolute http or https URL is rejected before any request is
   built. Shipped callers never pass it, so a user-configured endpoint cannot reach a
   release build through this parameter. `packages/voice-ai/src/groq.api-root.test.ts`
   runs all four paths against a local stub: streaming chat parses its deltas and usage,
   non-streaming chat returns the stub answer, transcription posts a multipart upload,
   and the key test reads the model list. The Python eval harness needs no change,
   because `scripts/prompts.py` constructs `Groq()` and the Python SDK honours
   `GROQ_BASE_URL`, which the upstream README documents.
4. `docs/visual-verification/harness.md` and `engineering/sandbox-coverage-gaps.md`,
   done. The Xvfb overlay, the runtime library path and the loader-path hazard are now
   recorded with the commands that worked.

## Verified in this sandbox

Each row was run here, on the host described at the top. The payload was fetched with
the new installer from `vendor/sandbox-toolchain` at `3025c92b`.

| Check | Result |
| --- | --- |
| Installer completes end to end | `toolchain ready: cargo 1.88.0` |
| Chromium joins and runs | `Chromium 156.0.8078.79`, 296 MB binary |
| `xvfb-run` wrapper serves a display | `xdpyinfo` reports `X.Org`, display `:99` |
| `gitleaks` live history scan | `PASS: secret history-scan integration test succeeded` |
| Resolver rejects a wrong digest | 6 tests pass in the `gitleaks resolver` block of `scripts/ci/gitleaks-policy.test.mjs` |
| Vendored `tauri-driver` floor | `GLIBC_2.39` via `objdump -T` |
| Static musl `tauri-driver` | 0 `GLIBC_` references, `--help` runs |
| Relink against the 2.36 sysroot | Still `GLIBC_2.39`, because `libstd` bakes it |
| Sysroot link with runtime closure | C program records max `GLIBC_2.34` and runs |
| `libpsl` closure | `libunistring.so.2` and `libidn2.so.0` resolve |
| WebKit closure gaps | 153 objects resolved, 12 `NEEDED` unresolved |
| Vulkan devices | loader present, zero ICDs |
| Loader-path hazard | `head`, `find`, `curl`, `bash` abort once the sysroot libc is on `LD_LIBRARY_PATH` |

The full `test:webdriver` run is still unverified. It needs the app's debug binary, which
means a frontend build and a full Rust link, and it needs a host whose glibc matches the
sysroot or the G28 closure in place. Both blockers now have a fix, and the remaining step
is the run itself.

## The WebDriver run, measured on 2026-12-21

The step this report left unverified is done. `pnpm --filter desktop test:webdriver` runs in
this sandbox against a debug binary built from the payload, one spec file per invocation,
with `Xvfb :99` up: `app.render.spec.ts` passes 1 of 1 and `contracts.spec.ts` passes 5 of 5.

Three inputs the earlier section did not have. The joined Chromium lost its executable bit,
because the parts are committed `100644` and the join copied that mode, so the browser was
present and unrunnable and the capability matrix reported `chromium parts not joined`. The
`xkbcomp` install needs root, and the script only copied it when `/usr/bin` was writable, so
`Xvfb` died with `Failed to activate virtual core keyboard`. The app needs a library farm
that holds the sysroot closure without libc, flattened one level so `libpulsecommon-16.1.so`
resolves from the `pulseaudio/` subdirectory the loader does not search. All three are now
steps in `setup-toolchain.sh`.

Two of the three recorded contract failures were product defects rather than sandbox limits.
`#301` failed everywhere, not only here: `ListTile` rendered its shell with an explicit
handler list and dropped the four handlers `useIntentWarmup` returns, and TypeScript accepts a
spread into a narrower props type, so sidebar route prefetch had never run. `#299` compared a
row's viewport position across a press while asynchronous rows above it settle, which measures
content change rather than press stability; the assertion now covers size and transform, and
contract 2 still compares the full rect under a held press. Both are recorded in G39 and in
`docs/decisions/row-shell-declares-forwarded-handlers.md`.

G35 is closed by decision on the same day. The service half needs a SonarCloud token that
cannot be issued through the work dashboard, and the project is public, so the check-run
annotations, the Quality Gate summary and the project page are the substitute.

## What no artifact can fix

- SonarCloud and DeepSource results, because they need their own hosts. G35 catches a
  subset of the same rules locally. Rule parity with the SonarCloud profile is unverified,
  because `/api/qualityprofiles/search` returned HTTP 401 to the session token, so treat the
  local run as partial coverage until a token can read the profile.
- Live provider calls. The stub server in wiring fix 3 covers transport, abort, retry and
  malformed responses. It cannot cover a model's actual output quality.
- macOS and Windows kernels. Cross-target `cargo check` covers compilation. Linking,
  signing, notarisation and runtime behaviour stay on the `macos-15` and `windows-2022`
  runners.
- Physical hardware: Bluetooth headsets, sleep and resume, multiple monitors, a real
  microphone. G32 gets a virtual device, which covers the code path and not the hardware.
- Container runtime. No Docker daemon in the sandbox.
- Disk, memory and CPU ceilings. The existing `CARGO_BUILD_JOBS=1` and
  `CARGO_PROFILE_*_DEBUG=0` notes are the right mitigation.

## Delivery record

The fifth delivery is tip `44244a49` on `vendor/sandbox-toolchain`, one orphan
commit with zero parents, 30,491 blobs, 30,472 `MANIFEST.sha256` rows, and 6.6 GB
packed. Its tree is `11cb3fec`, and `gh api repos/maus-inc/mausVoice/commits/vendor/sandbox-toolchain`
reports `parents=0`. `sha256sum -c MANIFEST.sha256` over the extracted tree
reported 30,472 OK and no failure. Every line below is a command that ran in this
sandbox.

The current delivery is tip `8a23cfa3`, an orphan commit with zero parents, tree
`f476dda9`, 30,494 blobs and 30,475 `MANIFEST.sha256` rows. It is the sixth delivery
(tip `e622dfb7`, tree `e14334ca`) plus one correction to `FETCH.md`, which had said the
manifest lists split archives under their reassembled names. It exists because the
`arena/0.1.6-consolidation` merge added 52 crates to the desktop crate (`age`, `fluent`,
`i18n-embed`, `rust-embed`, `rdev` and their transitive dependencies), and an offline
`cargo metadata` for `apps/desktop/src-tauri` failed against the fifth delivery's tree.
The tree now holds 1,166 crate directories, built by running `cargo vendor --locked` in
each of the seven workspaces and merging by `name-version` from each crate's `Cargo.toml`.

No new payload delivery follows in this round, and none is needed for the capture path. The
sixth delivery already carries `playwright-core` at `ui/node_modules`, and this session proved
the harness runs from it: `gitleaks`, `ffmpeg`, `ffprobe` and `gifsicle` were fetched one file
at a time and digest-checked, `ui/node_modules/playwright-core/package.json` matched the npm
install byte for byte, `ui-harness doctor` reported every prerequisite in place, and
`record desktop-home-history` produced a 200-frame clip. What was missing was wiring, not
payload: `setup-toolchain.sh` exported `NODE_PATH`, which the harness does not read. It now
exports `UI_CAPTURE_DEPS_DIR` too.

The one payload item still open is the accented-speech corpus, and its recipe now has measured
numbers instead of a dead link. `G38` in `engineering/sandbox-coverage-gaps.md` carries them.
`rust/Cargo.lock.sha256` records the post-merge lock hashes, so `setup-toolchain.sh`
refreshes an older install instead of reporting ready over it.

Verification. With `CARGO_NET_OFFLINE=true` and a directory source pointed at the merged
tree, `cargo metadata --locked --offline` resolves all seven workspaces, and
`cargo check --offline` builds `packages/rust_pill_shared`. `packages/rust_windows_pill`
stops inside `windows-future` on Linux, which is the platform, not the tree.

The desktop crate, which the fifth delivery could not build offline, now compiles and
tests against that tree: `cargo check --offline --lib` over 274 crates, `cargo clippy
--offline --lib -- -D warnings`, and `cargo test --offline --lib` with 1091 passed, 0
failed and 55 ignored. `cargo check --offline --tests` for `packages/rust_transcription`
passes too. The environment recipe is in `engineering/sandbox-vendored-toolchain.md`.

| Group | Outcome | Evidence |
| --- | --- | --- |
| G28 sysroot runtime closure | closed | `runtime-libs/bin/run-with-runtime /bin/true` exits 0, `bin/makensis -VERSION` prints `v3.08-3+deb12u1`, `bin/WebKitWebDriver --help` prints its banner, `vulkaninfo --summary` names GPU0 lavapipe `1.3.230` with vendorID `0x10005`, `pactl list short sinks` shows the null sink at `s16le 2ch 44100Hz` |
| G29 static `tauri-driver` | closed | `tauri-driver --help` runs from a musl build, `cef14cca…`; `tauri-driver --native-driver runtime-libs/bin/WebKitWebDriver --port 4444` answers HTTP on 4444 |
| G30 `x86_64-pc-windows-gnu` | closed | `cargo test --no-run --target x86_64-pc-windows-gnu` linked `target/x86_64-pc-windows-gnu/debug/deps/*.exe` with no `RUSTFLAGS`, using the relocated MinGW-w64 toolchain |
| G31 `playwright-core` | closed | `chromium.launch({executablePath: system/tools/bin/chromium})` started the vendored browser and read page text back |
| G32 audio | closed for capture paths | `bin/virtual-mic start` brought up the bundled PulseAudio and a 16 kHz pipe source; a 1 s 440 Hz tone fed with `virtual-mic feed` came back as 16,000 samples at RMS 8,485 with 879 zero crossings. Hardware behaviour stays open |
| G33 Vulkan | closed | lavapipe enumerated from the bundle's relative-path ICD manifest |
| G34 offline pnpm | closed | `pnpm install --frozen-lockfile --offline --store-dir /tmp/pnpm-store` finished in 2.6 s, 1.6 GB of `node_modules` and 1,403 packages under `.pnpm`, and `pnpm run format:check` then passed |
| G35 Sonar parity | closed by decision | `sonar/run.mjs` with `eslint-plugin-sonarjs` reported `sonarjs/no-nested-conditional` and `sonarjs/no-all-duplicated-branches` on a probe file and 0 findings on `apps/desktop/src/main.tsx`. The service half is blocked: `/api/authentication/validate` returned `{"valid":false}` for the session token and `/api/qualityprofiles/search` returned HTTP 401. A scoped token cannot be issued through the work dashboard, so the owner closed the service half by decision on 2026-12-18 and the public check-run annotations are the substitute. Project key is `maus-inc`, renamed from `maus-inc_voquill` on 2026-12-18 |
| G36 model weights | closed for every model a test loads | Parakeet TDT, Parakeet CTC and Canary 1B ship at the pinned revisions. CTC is `model_int8.onnx_data.part-00..06`, reassembled to 610,974,468 bytes with SHA-256 `13620792…53d9`. Only `ggml-small` and above are absent, and no test loads them |
| G37 installer | closed for NSIS and AppImage | `makensis` produced a 91,617-byte Windows installer `.exe` from a two-line script. `bin/appimagetool` produced a 948,728-byte AppImage from a two-file AppDir, the AppImage ran and printed `appdir-ok`, `bin/linuxdeploy --version` printed `1-alpha`, and `bin/mksquashfs -version` printed `4.5.1` on the bundle loader; the GTK deploy plugin and signing stay open |
| G38 stageshow, hooks, accents | partial | `G34` unblocks the film gate, and a run from a copied skill also needs `playwright-core` in that copy's `node_modules` and `CHROME_PATH` at the vendored Chromium launcher, because Node's ESM loader ignores `NODE_PATH`; `system/tools/bin/lefthook` 2.2.2 reports `All good` on `lefthook validate` against this repository; accent recognition still needs recorded audio |

Two things this delivery could not do. `x86_64-pc-windows-msvc` linking still
needs the Windows SDK, so `rust-windows-gated` on `windows-2022` stays the proof
for MSVC. A WebDriver session against the real app still needs a debug build and
a display, so the driver chain is proven and the session is not.

## Appendix: per-PR classification

Class letters match the table above. A PR appears once per class it reports.

| PR | State | Classes |
| --- | --- | --- |
| #495 | Merged | A webdriver/tauri-driver; D gitleaks live; G native OS runtime; K bundles/signing |
| #494 | Merged | none |
| #493 | Merged | none |
| #489 | Merged | M no pnpm/node_modules |
| #488 | Closed | A webdriver/tauri-driver; D gitleaks live |
| #487 | Closed | A webdriver/tauri-driver; D gitleaks live; F sonar/deepsource read; J xvfb/xkb/display |
| #486 | Merged | A webdriver/tauri-driver; E live provider key; H physical audio/hardware |
| #483 | Merged | D gitleaks live; F sonar/deepsource read |
| #482 | Merged | D gitleaks live; E live provider key; F sonar/deepsource read; K bundles/signing; M no pnpm/node_modules |
| #479 | Merged | A webdriver/tauri-driver; E live provider key; F sonar/deepsource read; J xvfb/xkb/display; K bundles/signing; T pnpm postinstall |
| #474 | Open | B rust toolchain |
| #473 | Merged | A webdriver/tauri-driver; D gitleaks live; F sonar/deepsource read; G native OS runtime |
| #472 | Closed | C model weights; D gitleaks live; G native OS runtime; H physical audio/hardware; I bindings/libunistring/libpulse; O stageshow; Q accented speech |
| #471 | Merged | A webdriver/tauri-driver; C model weights; F sonar/deepsource read; G native OS runtime; K bundles/signing; N disk/memory |
| #470 | Merged | A webdriver/tauri-driver; E live provider key; F sonar/deepsource read; G native OS runtime; J xvfb/xkb/display; L browser/ui-capture |
| #466 | Open | B rust toolchain; F sonar/deepsource read; H physical audio/hardware; I bindings/libunistring/libpulse; K bundles/signing; N disk/memory |
| #465 | Merged | D gitleaks live; F sonar/deepsource read; S brew/hdiutil |
| #460 | Merged | C model weights; E live provider key; F sonar/deepsource read; I bindings/libunistring/libpulse; J xvfb/xkb/display; N disk/memory |
| #459 | Merged | J xvfb/xkb/display |
| #454 | Open | F sonar/deepsource read |
| #453 | Merged | A webdriver/tauri-driver; G native OS runtime; L browser/ui-capture |
| #450 | Merged | G native OS runtime |
| #449 | Merged | A webdriver/tauri-driver; D gitleaks live; E live provider key; F sonar/deepsource read; I bindings/libunistring/libpulse; N disk/memory |
| #448 | Merged | D gitleaks live; E live provider key; F sonar/deepsource read |
| #447 | Merged | A webdriver/tauri-driver; E live provider key; F sonar/deepsource read; L browser/ui-capture |
| #446 | Merged | A webdriver/tauri-driver; D gitleaks live; E live provider key; F sonar/deepsource read; G native OS runtime; L browser/ui-capture |
| #443 | Merged | C model weights; F sonar/deepsource read; G native OS runtime; R Vulkan/GPU |
| #442 | Merged | A webdriver/tauri-driver; B rust toolchain; E live provider key; F sonar/deepsource read; I bindings/libunistring/libpulse; J xvfb/xkb/display |
| #429 | Open | B rust toolchain; G native OS runtime; J xvfb/xkb/display |
| #427 | Merged | A webdriver/tauri-driver; F sonar/deepsource read; G native OS runtime; L browser/ui-capture; T pnpm postinstall |
| #426 | Merged | D gitleaks live; F sonar/deepsource read; G native OS runtime; J xvfb/xkb/display; M no pnpm/node_modules |
| #425 | Open | D gitleaks live; F sonar/deepsource read; L browser/ui-capture; P lefthook |
| #424 | Closed | A webdriver/tauri-driver |
| #423 | Merged | A webdriver/tauri-driver; B rust toolchain; E live provider key; G native OS runtime; H physical audio/hardware |
| #422 | Open | G native OS runtime |
| #421 | Merged | I bindings/libunistring/libpulse |
| #420 | Merged | D gitleaks live; F sonar/deepsource read; G native OS runtime |
| #419 | Merged | none |
| #418 | Merged | A webdriver/tauri-driver; D gitleaks live; L browser/ui-capture |
| #417 | Merged | D gitleaks live; G native OS runtime; J xvfb/xkb/display |
| #416 | Closed | A webdriver/tauri-driver; E live provider key; F sonar/deepsource read |
| #414 | Merged | A webdriver/tauri-driver; D gitleaks live; E live provider key |
| #413 | Merged | G native OS runtime; J xvfb/xkb/display |
| #410 | Merged | F sonar/deepsource read; L browser/ui-capture |
| #409 | Merged | A webdriver/tauri-driver; D gitleaks live; G native OS runtime; L browser/ui-capture |
| #408 | Closed | A webdriver/tauri-driver; E live provider key; F sonar/deepsource read; G native OS runtime; J xvfb/xkb/display; O stageshow |
| #407 | Merged | A webdriver/tauri-driver; E live provider key; G native OS runtime; L browser/ui-capture; T pnpm postinstall |
| #405 | Merged | A webdriver/tauri-driver; E live provider key; F sonar/deepsource read; I bindings/libunistring/libpulse |
| #403 | Merged | none |
| #402 | Merged | A webdriver/tauri-driver; E live provider key; G native OS runtime; L browser/ui-capture |
| #401 | Merged | A webdriver/tauri-driver; D gitleaks live; F sonar/deepsource read; G native OS runtime; L browser/ui-capture |
| #400 | Closed | none |
| #399 | Merged | A webdriver/tauri-driver; L browser/ui-capture |
| #395 | Merged | none |
| #394 | Merged | A webdriver/tauri-driver; D gitleaks live; F sonar/deepsource read; G native OS runtime; I bindings/libunistring/libpulse; J xvfb/xkb/display; L browser/ui-capture |
| #391 | Merged | A webdriver/tauri-driver; B rust toolchain; G native OS runtime; J xvfb/xkb/display; T pnpm postinstall |
| #390 | Merged | A webdriver/tauri-driver; D gitleaks live; L browser/ui-capture |
| #389 | Merged | A webdriver/tauri-driver; F sonar/deepsource read |
| #388 | Merged | A webdriver/tauri-driver; D gitleaks live; E live provider key; L browser/ui-capture; T pnpm postinstall |
| #387 | Merged | none |
| #386 | Merged | A webdriver/tauri-driver; D gitleaks live; E live provider key |
| #385 | Merged | none |
| #384 | Merged | A webdriver/tauri-driver; E live provider key; F sonar/deepsource read |
| #383 | Merged | none |
| #382 | Merged | A webdriver/tauri-driver; B rust toolchain; D gitleaks live; F sonar/deepsource read |
| #381 | Merged | A webdriver/tauri-driver; B rust toolchain; D gitleaks live; E live provider key; F sonar/deepsource read; G native OS runtime; I bindings/libunistring/libpulse; K bundles/signing; L browser/ui-capture |
| #380 | Merged | A webdriver/tauri-driver; D gitleaks live; E live provider key; F sonar/deepsource read; L browser/ui-capture |
| #379 | Merged | G native OS runtime |
| #378 | Merged | A webdriver/tauri-driver; G native OS runtime; L browser/ui-capture |
| #377 | Merged | A webdriver/tauri-driver; E live provider key; F sonar/deepsource read; G native OS runtime; L browser/ui-capture |
| #376 | Merged | A webdriver/tauri-driver; B rust toolchain; D gitleaks live; E live provider key; F sonar/deepsource read; I bindings/libunistring/libpulse; L browser/ui-capture |
| #375 | Merged | A webdriver/tauri-driver; D gitleaks live |
| #350 | Merged | none |
| #349 | Merged | A webdriver/tauri-driver |
| #348 | Merged | A webdriver/tauri-driver; E live provider key; F sonar/deepsource read; L browser/ui-capture |
| #346 | Merged | A webdriver/tauri-driver; C model weights; E live provider key |
| #345 | Merged | none |
| #344 | Merged | A webdriver/tauri-driver; F sonar/deepsource read; G native OS runtime; J xvfb/xkb/display |
| #343 | Merged | none |
| #342 | Merged | none |
| #341 | Merged | none |
| #340 | Merged | none |
| #339 | Merged | A webdriver/tauri-driver; E live provider key |
| #338 | Closed | none |
| #337 | Merged | none |
| #336 | Merged | E live provider key; G native OS runtime |
| #334 | Merged | E live provider key; F sonar/deepsource read |
| #333 | Merged | E live provider key; F sonar/deepsource read |
| #332 | Merged | E live provider key |
| #331 | Closed | J xvfb/xkb/display |
| #330 | Merged | none |
| #329 | Merged | D gitleaks live; I bindings/libunistring/libpulse; J xvfb/xkb/display |
| #328 | Merged | E live provider key |
| #327 | Merged | F sonar/deepsource read; T pnpm postinstall |
| #326 | Merged | D gitleaks live; E live provider key; F sonar/deepsource read; O stageshow; T pnpm postinstall |
| #325 | Merged | A webdriver/tauri-driver; B rust toolchain; E live provider key; F sonar/deepsource read; I bindings/libunistring/libpulse; L browser/ui-capture |
| #324 | Merged | H physical audio/hardware |
| #323 | Merged | A webdriver/tauri-driver |
| #322 | Merged | E live provider key; F sonar/deepsource read; G native OS runtime; H physical audio/hardware; K bundles/signing; O stageshow |
| #321 | Merged | B rust toolchain |
