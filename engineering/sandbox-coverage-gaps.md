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

### G35 (closed by decision). Local Sonar rule parity

The rule family is now vendored. `sonar/run.mjs` runs `eslint-plugin-sonarjs` recommended
rules over TypeScript with its own `node_modules`, and it is proven to report:
`sonarjs/no-nested-conditional` and `sonarjs/no-all-duplicated-branches` both fire on a
probe file, and `apps/desktop/src/main.tsx` reports 0 findings.

The service half was measured and is not reachable with a credential. `GET
https://sonarcloud.io/api/authentication/validate` with the `SONARQUBE_TOKEN` a session
provides returned `{"valid":false}` over HTTP 200, and `/api/qualityprofiles/search` returned
HTTP 401. Re-validated on 2026-12-19 and again on 2026-12-21 with the same result, so the
token a sandbox receives is not a SonarCloud credential. The token is read from the
environment only, never written to the repository, and no script prints it.

The project key is `maus-inc`, renamed from `maus-inc_voquill` on 2026-12-18 and configured
in `sonar-project.properties` and `.sonarcloud.properties`. Both files must carry the same
key, or the GitHub App analysis lands on no project.

Closed on 2026-12-18 by the repository owner's decision. A scoped SonarCloud token cannot be
issued through the work dashboard, so no agent will ever hold one, and a register entry that
waits on a credential nobody can obtain is worse than a recorded decision. The service half is
still readable, and reading it is the substitute. The project is public, so an agent fetches
the `SonarCloud Code Analysis` check run, its annotations through
`repos/<owner>/<repo>/commits/<sha>/check-runs/<id>/annotations`, the Quality Gate summary the
bot posts on the pull request, and the project page at `sonarcloud.io/project/overview?id=maus-inc`.
Treat every new issue, hotspot and duplication note as work to do. `sonar/run.mjs` stays the
pre-push substitute so a sonarjs rule is caught before the bot posts it, and `G35` is not
reported for a rule the local runner already covers.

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

### G38 (open for accented speech). Stageshow films, `lefthook` and accented speech

`stageshow` needs a `node_modules` tree for `film.mjs`, which `G34` no longer blocks, so a
film gate can run once the store is unpacked. The copied skill resolves `playwright-core`
from its own directory, and Node's ESM loader ignores `NODE_PATH`, so link the payload copy
into the copy you film from before running the gate: `mkdir -p <copy>/node_modules` and
`ln -s <vendor>/ui/node_modules/playwright-core <copy>/node_modules/playwright-core`. Set
`CHROME_PATH` to `<vendor>/system/tools/bin/chromium` as before. `lefthook` 2.2.2 is vendored at
`system/tools/bin/lefthook`, `lefthook validate` reports `All good` against this
repository's `lefthook.yml`, and `lefthook run pre-commit` runs the hook jobs without
`lefthook install`.

Accented English audio is not in the payload. The recipe below was measured on
2026-12-20 in the Arena agent sandbox and replaces the VCTK plan, because VCTK cannot be
redistributed from here. The canonical CSTR host (CC BY 4.0) answered HTTP 403 to the handle
page and to a HEAD on the archive, and the Hugging Face copy `CSTR-Edinburgh/vctk` serves
only `README.md`, `vctk.py` and `.gitattributes`, so it streams the audio from DataShare
rather than hosting it.

MInDS-14 (`PolyAI/minds14`) is the replacement. Its card carries `license:cc-by-4.0`, and its
columns are `path`, `audio`, `transcription`, `english_transcription`, `intent_class` and
`lang_id`, with audio sampled at 8 kHz. The three English locales are separate parquet
files, `en-AU` 37.35 MB, `en-GB` 34.55 MB and `en-US` 34.20 MB, so the whole comparison
costs 106.1 MB against VCTK's 11 GB. Each locale is 563 utterances of the same banking
intent set, which is what makes a per-accent word error rate comparable rather than three
unrelated corpora.

The next delivery does this:

1. Fetch the three locale parquets from
   `https://huggingface.co/datasets/PolyAI/minds14/resolve/main/<locale>/train-00000-of-00001.parquet`
   and verify each against the digest recorded when it was fetched.
2. Decode `audio.bytes` to 16 kHz mono WAV with the payload's `ffmpeg`, and write
   `transcript.txt` beside each `clip-NNNN.wav`, so no parquet reader is needed at run time.
3. Store them under `speech/accented-english/<locale>/`, record the CC BY 4.0 attribution,
   the corpus URL and the row count in the payload `README.md`, and keep
   `MANIFEST.sha256` to digest rows only so `sha256sum -c` still parses it.
4. Add `scripts/verify/accented-speech.mjs`, which runs the sidecar over each clip and
   prints word error rate per locale. It runs by hand rather than as a CI gate, because
   ASR output varies between runs.

The audio is band-limited to 8 kHz, so a number from it is a comparison across accents
under the same handicap, not a claim about 16 kHz accuracy. Say so wherever the number is
quoted.

This item is deferred, not closed: publishing it needs a full payload re-publish, and the
measurement needs a Rust toolchain to build the sidecar. Both were unavailable in the
session that wrote this recipe.

Report `G38` for an accented-speech claim only. Do not report it for a film gate or a hook
run.

### G40 (open). WebKitGTK spins at startup inside a chrooted Debian 12 rootfs

Measured in this Arena agent sandbox on 2026-12-24 against the Debian 12
`minbase` rootfs the acceptance run uses, with the app installed from the
`mausVoice_0.1.6_amd64.deb` built on head `94476d0`. The packaged
`/usr/bin/mausVoice` prints `[startup] Building Tauri application...` and then
stays in state `RNl` with no `WebKitWebProcess` or `WebKitNetworkProcess` child,
creates no database and writes no log record, so `App::setup` never runs. The
same binary reaches that setup hook on the Debian 13 sandbox host, so something
in this rootfs decides whether the app starts. App startup on Debian 12 is
therefore unverified, and nothing here rules out a package defect that only
Debian 12 triggers.

Three later runs narrow where the stall sits. They use a rootfs unpacked from
the `debian:bookworm` image (Debian 12.15), which is not `minbase` and installs
the package's full dependency closure, with `libwebkit2gtk-4.1-0 2.50.6-1~deb12u2`,
`libgtk-3-0 3.24.38-2~deb12u3` and `libglib2.0-0 2.74.6-2+deb12u9`.

- The packaged app spins. `/proc/<pid>/status` reads `State: R (running)` with 6
  threads at 99.9% CPU, the main thread's `/proc/<pid>/task/<tid>/wchan` reads
  `0` and `syscall` reads `running`, which is a userspace loop rather than a
  blocked read. No WebKit child exists. The same result appears under headless
  sway 1.8 with seatd and under `Xvfb :91`, so the display server is not the
  trigger.
- Plain GTK3 works in the same rootfs. `zenity --info` maps its window
  (`0x600008 "Information" 164x120+558+340`) at 1.3% CPU, so GTK, fontconfig and
  the X server all start.
- A minimal WebKitGTK client spins the same way. Twelve lines of Python using
  `python3-gi` and `gir1.2-webkit2-4.1` create a `Gtk.Window` holding a
  `WebKit2.WebView`, load `"<p>hi</p>"`, and quit after 15 seconds. The process
  sits at `State: R (running)` and `timeout 60` kills it with status 124 without
  reaching the quit. Nothing in `maus-voice` is involved.

These three runs make the reproduction, not the cause, the settled fact. Plain
GTK3, fontconfig and the X server all start in the rootfs, and a client that
imports nothing from `maus-voice` stalls the same way the packaged app does. So
the stall is observed without this package, which is enough to keep the
acceptance on a host where WebKitGTK starts. It is not proof that the packaged
app spins in the same loop, so the mechanism remains unproven. Installing
`bubblewrap`, `xdg-dbus-proxy`, `libgl1-mesa-dri`, `fonts-dejavu-core`, `libgl1`
and `libegl1`, then running `fc-cache -f`, changed none of it.

Why WebKitGTK spins is still unproven, because the two facilities that would
settle it are denied to the sandbox:

- `unshare -U -r true` fails with `unshare failed: Operation not permitted`, so
  a user namespace is unavailable. WebKitGTK's own sandbox needs one, which makes
  this the leading candidate for the stall, and the failed launch is not proof of
  it.
- `gdb -p <pid>` fails with `ptrace: Operation not permitted`, so the spin
  cannot be attributed to a frame.

`WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS=1`, `WEBKIT_FORCE_SANDBOX=0`,
`WEBKIT_DISABLE_COMPOSITING_MODE=1`, `WEBKIT_DISABLE_DMABUF_RENDERER=1`,
`LIBGL_ALWAYS_SOFTWARE=1`, `NO_AT_BRIDGE=1`, `GTK_A11Y=none`, a `dbus-run-session`
bus, `Xvfb`, headless `sway`, and bind mounts of `/sys`, `/dev/shm` and
`/dev/dri` each left the behaviour unchanged.

Report `G40` only when a change needs the installed package to execute its setup
hook inside a Debian 12 rootfs, and leave that acceptance open until somebody
runs it. A package acceptance needs the file the package installed,
`/usr/bin/mausVoice` from the deb or the AppImage payload, in a Debian 12
userland with a desktop session. Two routes measure less than that and must not
be recorded as the acceptance. The WebDriver route `G39` records builds a debug
binary from the vendored payload and relinks it, so it proves the source tree
and not the package. The twelve-line client above proves that WebKitGTK can
stall in this rootfs, so a stall in the app does not on its own implicate the
package, and it does not clear the package either, because the client never
loads the installed files. Both results leave a Debian 12-only package defect
open.

### G39 (closed). A local WebDriver run needs a display, host paths and an embedded frontend

Measured in this Arena agent sandbox on 2026-12-20 and 2026-12-21. The suite runs here end to
end through `tauri-driver` and `WebKitWebDriver` against a binary built from the vendored
payload. `app.render.spec.ts` passes 1 of 1 and `contracts.spec.ts` passes 5 of 5, so a
WebDriver change no longer waits for CI to prove itself.

Three of the nine inputs below were already known. The run added the other six. The script and
the caller split the work like this.

- `setup-toolchain.sh` performs items 1, 2, 3, 7, 8 and 9. It repairs the soname links, links the
  WebKit helpers, links the EGL vendor config, restores the Chromium executable bit, installs
  `xkbcomp` with `sudo -n`, and publishes the library farm.
- The caller still supplies three inputs the script cannot decide. Item 3 also needs
  `LIBGL_ALWAYS_SOFTWARE=1` in the environment that runs the app. Item 6 needs
  `MAUSVOICE_PAYLOAD_SOURCE` set to the extracted payload. Items 4 and 5 are not automated at
  all: the script does not build the frontend, relink the binary, kill a leftover
  `WebKitWebDriver`, or split a run per spec file.

1. **The payload stores soname symlinks as text files.** Thirty-three entries in the sysroot and
   more in `runtime-libs` are small regular files that hold the target name, so a lookup of
   `libgcrypt.so.20` or `libatomic.so.1` fails with `file too short`. That is what killed
   `Xvfb` (`error while loading shared libraries: .../libgcrypt.so.20: file too short`) and
   `WebKitWebDriver` (`.../libatomic.so.1: file too short`). `setup-toolchain.sh` rewrites every
   such entry back into a symlink, in the sysroot and in `runtime-libs`, before `runtime-libs`
   is copied into the sysroot. A future payload should store real symlinks.
2. **WebKit spawns its helper processes by absolute path.** The app dies with
   `Unable to spawn a new child process: Failed to spawn child process
"/usr/lib/x86_64-linux-gnu/webkit2gtk-4.1/WebKitNetworkProcess"` unless that path exists on
   the host. `setup-toolchain.sh` links it to the sysroot copy.
3. **The web process aborts without an EGL vendor config.** With the display up and the helpers
   present the session is created and then deleted with `session deleted because of page crash or
hang`, and the app stderr carries `Could not create default EGL display: EGL_BAD_PARAMETER.
Aborting...`. The host has no `/usr/share/glvnd/egl_vendor.d`, so Mesa is never offered as an
   EGL vendor. `setup-toolchain.sh` links the sysroot copy, and `LIBGL_ALWAYS_SOFTWARE=1`
   selects llvmpipe.
4. **A `cargo build` binary loads `devUrl`, and two specs navigate to `tauri://localhost/`.**
   `tauri.conf.json` sets `devUrl` to `http://localhost:1420`, so the binary needs the Vite dev
   server, and the spec that calls `browser.url("tauri://localhost/")` then gets an empty
   document, which reads as `static: app boot did not finish` with `rootChildren: 0`. Build the
   frontend and relink with the asset protocol instead:
   `node scripts/run-vite-with-flavor.mjs build`, then
   `TAURI_CONFIG='{"build":{"devUrl":null,"frontendDist":"../dist"},"bundle":{"externalBin":[]}}' cargo rustc --bin mausVoice -- -C "link-arg=-Wl,--disable-new-dtags,-rpath,/tmp/applibs"`.
   The relink took 1m28s here.
5. **`tauri-driver` serves one session at a time.** Two spec files in one invocation both post
   to port 4444, one wins and the other fails with `Maximum number of active sessions`. A
   leftover `WebKitWebDriver` keeps that state across runs and blocks the next invocation the
   same way, so a run starts by killing `WebKitWebDriver` processes and runs one spec file per
   invocation with `--spec`. Root-level `maxInstances: 1` and `maxInstancesPerCapability: 1` did
   not change the worker count in wdio 9 here, so the config does not carry them.
6. **The payload source can come from a copy.** `MAUSVOICE_PAYLOAD_SOURCE` points
   `setup-toolchain.sh` at an already extracted payload and skips the download, which is what
   makes a rebuilt payload testable without a push.
7. **The joined Chromium lost its executable bit.** The parts are committed `100644`, so
   `chmod --reference` on the first part produced a 296 MB browser that every launcher refused to
   run, and the readiness check reported it as `chromium parts not joined`. The join now restores
   `0755` for that one binary, and `system/tools/bin/chromium --version` prints
   `Chromium 156.0.8078.79`. This is also what G31 and the G38 film gate need.
8. **`Xvfb` needs `xkbcomp` in `/usr/bin`, and the install needs root.** The script copied it
   only when `/usr/bin` was writable by the current user, so as `openhands` the copy failed
   silently and every GTK test died with `Failed to activate virtual core keyboard`. The script
   now installs it with `sudo -n` when the directory is not writable, and links the two absolute
   host paths the same way.
9. **The app needs a library farm that excludes glibc, and one library hides in a subdirectory.**
   The binary needs `GLIBC_2.39` from the host, so the sysroot lib directory cannot go on
   `LD_LIBRARY_PATH`. `/tmp/applibs` holds the sysroot closure minus the glibc family, flattened
   one level so `libpulsecommon-16.1.so` is found, which `libpulse.so.0` names and which the
   loader otherwise looks for in `/usr/lib/x86_64-linux-gnu/pulseaudio/`. The script publishes
   the farm and exports `MAUSVOICE_APP_LIBS`.

Two of the three recorded failures were a product defect, not an environment limit.

- **`#301` was a real bug on every platform.** `useIntentWarmup` returns `onPointerEnter`,
  `onPointerLeave`, `onFocus` and `onBlur`, `SidebarTile` spreads them into `ListTile`, and
  `ListTile` dropped all four because its props type never declared them and its render passed an
  explicit handler list to `ListItem`. TypeScript accepts a spread into a narrower props type, so
  the sidebar route warmup never ran anywhere, and only an end-to-end hover could see it. Fixed in
  `apps/desktop/src/components/common/ListTile.tsx` by declaring the four handlers and forwarding
  them, with a unit regression test in `ListTile.interaction.test.tsx` that fails when the
  forwarding is removed.
- **`#299` measured a page that was still settling.** The assertion compared the switch row's
  viewport `y` across a Space press while asynchronous rows above it (the pill loading indicator
  among them) change height as the save resolves. The row's size and transform were stable
  throughout. The assertion now covers size and transform, which is what the press contract owns,
  and contract 2 still compares the full viewport rect under a real held press.

The verified command, from `apps/desktop`, with `Xvfb :99` running and one spec file per
invocation:

```
DISPLAY=:99 LD_LIBRARY_PATH=/tmp/applibs LIBGL_ALWAYS_SOFTWARE=1 \
TAURI_APPLICATION_PATH=/tmp/target/debug/mausVoice \
TAURI_DRIVER_BIN=/tmp/vend/drivers/tauri-driver/tauri-driver \
MAUSVOICE_WEBKIT_WEBDRIVER=/tmp/vend/runtime-libs/bin/WebKitWebDriver \
./node_modules/.bin/wdio run webdriver/wdio.conf.js --spec webdriver/specs/contracts.spec.ts
```

Results on 2026-12-21. `app.render.spec.ts` passed 1 of 1 in 1.2s. `contracts.spec.ts` passed 5
of 5 in 14s, and the hover probe that located the `#301` cause reported `pointerover` on the tile
and `maus:route-prefetch ["/dashboard/settings"]` after the fix.

### G28. `libpulsecommon` off the link path and `libunistring2` absent from the sysroot

Measured 2026-12-14 on the vendored Debian 12 sysroot. `cargo test --locked --lib`
failed to link with `libpulse.so: undefined reference to pa_hashmap_new` and about
thirty sibling symbols. `libpulse.so.0` carries
`DT_NEEDED libpulsecommon-16.1.so`, and the sysroot keeps that file only in
`usr/lib/x86_64-linux-gnu/pulseaudio/`, so the linker cannot follow the chain.
After the link is fixed, the test binary then fails at startup with
`libunistring.so.2: cannot open shared object file`, because the sysroot's
`libpsl.so.5` needs that soname and neither the sysroot nor the Debian 13 host
carries it.

Both steps stay under `/tmp` and outside the repository:

```
ln -sfn pulseaudio/libpulsecommon-16.1.so /tmp/sysroot/usr/lib/x86_64-linux-gnu/libpulsecommon-16.1.so
# The test binary loads this library at startup, so verify the download against
# the digest Debian publishes in its signed bookworm index before unpacking it.
( cd /tmp && curl -fsSLO https://deb.debian.org/debian/pool/main/libu/libunistring/libunistring2_1.0-2_amd64.deb \
  && echo 'd466bbfe011d764d793c1d9d777cad9c7cf65b938e11598f27408171ad95a951  libunistring2_1.0-2_amd64.deb' | sha256sum -c - \
  && dpkg-deb -x /tmp/libunistring2_1.0-2_amd64.deb /tmp/unistring \
  && cp -a /tmp/unistring/usr/lib/x86_64-linux-gnu/libunistring.so.2* /tmp/sysroot/usr/lib/x86_64-linux-gnu/ )
```

After both steps, on head `035f618e`, run `cargo test --locked --lib` from
`apps/desktop/src-tauri` and the ALSA runner from the repository root:

```
$ cargo test --locked --lib
test result: ok. 1152 passed; 0 failed; 55 ignored; 0 measured; 0 filtered out; finished in 36.29s

$ bash scripts/ci/run-alsa-fault-tests.sh
run-alsa-fault-tests: 52 passed, 0 failed, 0 filtered out
```

Closing the gap in the payload means adding `libunistring2` to the sysroot and
placing `libpulsecommon-16.1.so` beside `libpulse.so.0`, so the linker resolves
the `DT_NEEDED` chain without the symlink.

### G41 (open). The payload carries Rust 1.88.0, and the repository pins 1.97.0

`rust-toolchain.toml` pins `channel = "1.97.0"`, the floor the Tauri 2.13 line enforces
through `cargo-platform` 0.3.5. `vendor/sandbox-toolchain` still ships the 1.88.0
components and a crate vendor tree resolved against the pre-2.13 lockfiles, so it cannot
build this tree at all: 1.88.0 refuses every crate that declares a `rust-version` above
it, and the vendor tree does not contain `tauri` 2.13.1, `tao` 0.38 or the other crates the
migrated lockfiles resolve.

`setup-toolchain.sh` now reads the payload's channel and names both versions before it
installs anything, and it selects the compiler and `rust-std` archives by that payload
channel rather than by a fixed `1.88.0` name. Both landed with PR #546, so setup stops at
the first line with a rebuild instruction instead of failing hundreds of lines into a
build. The payload itself is still 1.88.0, so a restricted Linux sandbox cannot run
`cargo fmt`, `cargo clippy`, `cargo test` or `cargo check --target` for any of the seven
workspaces, and must report those gates as not run with this gap number.

Measured on 2026-12-26 in an Arena agent sandbox that reaches `static.rust-lang.org` and
`crates.io`: the gates do run there, without the payload's Rust. Install the pinned channel
from the upstream dist into `/tmp`, unpack the `vendor/sandbox-toolchain` branch tarball into
`/tmp/vend` as `engineering/sandbox-vendored-toolchain.md` describes, extract the payload's
`/tmp/vend/system/debian12-dev-sysroot.tar.xz.part-*` into `/tmp/sysroot`, and point the C
dependencies at it.

```bash
# Toolchain. The download and the unpacked archive stay under /tmp, because `--prefix`
# moves only the installation destination and a reader who starts at the repository root
# would otherwise write both into the checkout.
mkdir -p /tmp/rust-dist && cd /tmp/rust-dist
curl -fsSLO https://static.rust-lang.org/dist/rust-1.97.0-x86_64-unknown-linux-gnu.tar.xz
tar -xf rust-1.97.0-x86_64-unknown-linux-gnu.tar.xz
./rust-1.97.0-x86_64-unknown-linux-gnu/install.sh --prefix=/tmp/rust197 \
  --components=rustc,cargo,rust-std-x86_64-unknown-linux-gnu,rustfmt-preview,clippy-preview
cd -

# GTK, WebKit and PulseAudio headers and libraries. The payload is unpacked at /tmp/vend,
# never inside the checkout, so every path below reads from there: V names the payload root
# and `system/` is relative to it. A recipe run from the repository root with a bare
# `system/` path finds nothing and the extraction fails.
V=/tmp/vend
cat "$V"/system/debian12-dev-sysroot.tar.xz.part-* > /tmp/sysroot.tar.xz
# The destination must exist before the extraction, or tar fails on a fresh sandbox.
mkdir -p /tmp/sysroot
tar -xf /tmp/sysroot.tar.xz -C /tmp/sysroot

S=/tmp/sysroot
export PATH=/tmp/vend/system/tools/bin:/tmp/rust197/bin:$PATH
export PKG_CONFIG_SYSROOT_DIR=$S PKG_CONFIG_LIBDIR=$S/usr/lib/x86_64-linux-gnu/pkgconfig:$S/usr/share/pkgconfig
export CC=clang-14 CXX=clang++-14 CFLAGS="--sysroot=$S" CXXFLAGS="--sysroot=$S"
export LIBRARY_PATH=$S/usr/lib/x86_64-linux-gnu:$S/usr/lib CARGO_BUILD_JOBS=1
export CARGO_TARGET_DIR=/tmp/target-1.97 CARGO_HOME=/tmp/cargo-1.97
```

The Tauri build script also refuses to start until the two sidecar resource paths exist, so
create empty executables at `apps/desktop/src-tauri/binaries/rust-transcription-{cpu,gpu}-x86_64-unknown-linux-gnu`
(the directory is ignored by git) before the first `cargo` invocation. With that,
`cargo fmt -- --check`, `cargo clippy --locked -- -D warnings` and
`cargo test --locked --lib` all ran on this tree: clippy exit 0 and 229 `system::` tests
passed. On a host with no egress the gap stands as written and the gates are reported not
run.

Closing the gap now takes one change: rebuild the branch per
`docs/sandbox-toolchain-vendor-spec.md` at the pinned channel, with the crate vendor tree
re-resolved against the migrated lockfiles and the `x86_64-pc-windows-gnu` standard
library added. A host with direct network access runs rustup and the crates.io registry
instead and is not affected.

## Accepted environment limits

These constraints belong to the sandbox runtime itself and cannot be closed by vendoring files. Report them explicitly when a change depends on them, and verify them on CI or a developer machine.

- **External provider credentials.** A live key and egress are needed only for model output quality. The transport paths run offline: every Groq entry point in `packages/voice-ai/src/groq.utils.ts` takes an `apiRoot` that points it at a local OpenAI-compatible stub, `groq.api-root.test.ts` proves the four paths against one, and `scripts/prompts.py` picks up `GROQ_BASE_URL` through the Python SDK. Tests that assert what a model actually says still need a real key.
- **Physical audio devices.** Real microphone capture and playback require OS audio hardware. Use unit mocks and `scripts/ci/run-alsa-fault-tests.sh` for Linux fault-path coverage.
- **Native macOS and Windows linking and execution.** Cross-target `rust-std` in `vendor/sandbox-toolchain` supports `cargo check --target` for `x86_64-pc-windows-msvc` and `aarch64-apple-darwin`, but linking and executing platform-specific code (`#[cfg(windows)]`, `#[cfg(target_os = "macos")]`, `apps/windows-installer`, `packages/rust_macos_pill`, `packages/rust_windows_pill`) runs on CI runners (`windows-2022` and macOS). Windows does execute, not only compile: `rust-windows-gated` runs `cargo test --lib` under the `platform::windows::`, `platform::window_chrome::` and `system::dispatch_health::` filters and a standalone WASAPI adapter, which on `ea4f9af` was 31, 3, 11 and 1 tests. macOS only compiles: `Build Desktop (macOS)` bundles, and the darwin branch of `apps/desktop/webdriver/wdio.conf.js` drives Chrome against the Vite preview rather than the app. A native macOS run needs the WebdriverIO embedded WebDriver server, because Tauri's own WebDriver page states that `tauri-driver` supports Windows and Linux only since `macOS has no WKWebView driver tool available`. Adding `tauri-plugin-wdio-webdriver` is the one route, and it is a product dependency decision rather than a test harness change.
- **Container runtime.** The sandbox has no Docker daemon, so the `config/` compose stack cannot run inside it.
- **Interactive desktop windowing.** Real compositor rendering and manual hardware interaction require a desktop session outside headless `xvfb` and preview harnesses, so the WebDriver suite does not run inside an agent sandbox. It does run on CI for Windows: `Test Desktop WebDriver` (`.github/workflows/test-desktop-webdriver.yml`) builds the app on `windows-2022`, installs `tauri-driver` and `msedgedriver`, launches once so the migrations run, seeds an onboarded profile with `apps/desktop/webdriver/seed-profile.mjs`, and drives `webdriver/specs/window-chrome.spec.ts`. The fresh-install obstacle is therefore handled on that job, because a seeded profile is what makes the bar and the profile dialog reachable. Two limits remain. macOS has no native run: the darwin branch of `apps/desktop/webdriver/wdio.conf.js` drives Chrome against the Vite preview rather than the app, and a native run needs `tauri-plugin-wdio-webdriver`, which is a product dependency decision. Linux runs locally through the vendored `tauri-driver` and `WebKitWebDriver` per `G39`, and no workflow runs it.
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
