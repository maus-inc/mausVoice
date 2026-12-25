# Linux ships the GTK pill as a sidecar and declares the native libraries its binaries load

Date: 2026-12-23
Status: accepted

## Context

Every Linux installer built by `Build Desktop` shipped without
`mausvoice-gtk-pill`. `apps/desktop/scripts/prepare-sidecars.mjs` built a pill
binary only for Windows, so `apps/desktop/src-tauri/resources/` never held the
file that `bundle.resources` ships, and `platform::linux::overlay` logged
`GTK pill binary not found` and fell back to the Tauri overlay.

Two facts about the packaging decide how the fix has to be written.

Tauri 2.10.3 composes the dependency lists in
`crates/tauri-cli/src/interface/rust.rs:1368-1437`. It seeds `depends_deb` and
`depends_rpm` from `bundle.linux.deb.depends` and `bundle.linux.rpm.depends`,
then appends the tray library, `libwebkit2gtk-4.1-0` and `libgtk-3-0` on a
Linux build. The configured list therefore extends the defaults and does not
replace them, so only the new entry belongs in `tauri.conf.json`.

The rpm path appends the `()(64bit)` marker only when
`target_triple.starts_with("x86_64")`, which is false for the aarch64 package.
Values the config supplies are written unchanged, so a config entry has to be
the string rpm itself generates.

rpm's `tools/elfdeps.c` (`addDep` and `mkmarker`, 4.19.1) emits one provide per
soname and adds `(64bit)` for any `ELFCLASS64` object except alpha. A 64-bit
`libgtk-layer-shell.so.0` therefore provides
`libgtk-layer-shell.so.0()(64bit)` and not the bare soname, on aarch64 as well
as x86_64. `lib/rpmds.c` (`rpmdsCompareIndex`) compares those names as strings,
so the bare form does not match the provide rpm generates. The marker is the
form to write.

Runtime package names differ per distribution: `libgtk-layer-shell0` on Debian
bookworm (0.8.0-1) and Ubuntu jammy (0.7.0-1), `gtk-layer-shell` on Fedora. The
AppImage has no dependency metadata at all.

The same gap hides a second library. enigo 0.1, which the app uses for X11
input, links `libxdo.so.3` into the app binary. Tauri's deb bundler does not
bundle it and does not derive a dependency from the ELF, so a clean Debian 12
install of the package died at the loader with
`libxdo.so.3: cannot open shared object file`. linuxdeploy does bundle the
library into the AppImage, which is why only the deb and the rpm were affected.

## Decision

`prepare-sidecars.mjs` selects pill binaries through
`apps/desktop/scripts/pill-targets.mjs`, which returns the Windows pill for
Windows targets and the GTK pill for Linux targets. macOS returns nothing
because it links its pill into the app.

The step fails closed. A missing manifest, a build that reports success without
producing the binary, or a copied file without an execute bit ends the packaging
run instead of leaving the bundle short a file. A failed pill build is fatal for
release and CI builds, which are the two cases a shipped installer comes from.
Two ways out exist. A debug build outside CI continues with the previously built
binary, which is what a developer without the platform toolchain needs. Setting
`MAUSVOICE_ALLOW_PILL_BUILD_FAILURE=true` lets any build, release or CI
included, continue the same way. Both paths still fail when no previous binary
exists, and a successful build that produces no binary always fails. The rule
covers every pill binary the target builds, the Windows one and the GTK one.

The deb declares `libgtk-layer-shell0`. The rpm requires
`libgtk-layer-shell.so.0()(64bit)` rather than a package name, matching how
Tauri declares every other rpm dependency and staying valid on distributions
that name the package differently. Both shipped Linux targets are 64-bit, so
one entry covers both.

The deb declares `libxdo3` and the rpm requires `libxdo.so.3()(64bit)` for the
same reason: the app binary loads the library, and the package metadata is the
only place that can promise it exists. Declaring it is the fix, not removing
enigo, because enigo 0.1 is what simulates the keystrokes that insert a
transcript on X11.

For layer-shell the AppImage is documented, not bundled. It ships the binary and
relies on the host for the library, so `apps/docs` names the package per
distribution. Copying a distribution `.so` into the AppImage was rejected: it
would need an rpath on the pill binary and would pin one GTK build into every
AppImage. linuxdeploy already bundles `libxdo.so.3`, which is why the AppImage
never showed the loader failure.

## Consequences

A Linux release now ships a pill the app can spawn, and a packaging run that
loses it fails instead of producing a quietly degraded installer.

Linux developers who run the sidecar wrapper (`pnpm dev:linux` routes through
`run-tauri-with-sidecars.mjs dev`) now need `libgtk-layer-shell-dev`, because the
wrapper builds the pill. `install-desktop-linux-deps.sh` already installs it and
`apps/docs` lists layer-shell in the Linux prerequisites.

An AppImage user on a distribution without layer-shell still gets the Tauri
overlay. That gap is visible in `apps/docs` and in the log line, not silent in
the packaging step.

A packaged install now installs and resolves its libraries on a clean Debian 12.
Before the `libxdo3` entry it did not: the loader refused the app binary before
any of the app's own code ran, which no amount of pill packaging could have
fixed. That run stopped at WebKitGTK startup, as the acceptance section records,
so this claims the loader, not a completed app start.

## Verification

Measured on the `mausvoice-linux-x64` artifact of `Build Desktop (Linux (x64))`
for head `aae7a6a` and again for `2977320`, not on a local build.

- `dpkg-deb -f mausVoice_0.1.6_amd64.deb Depends` prints
  `libgtk-layer-shell0, libayatana-appindicator3-1, libwebkit2gtk-4.1-0, libgtk-3-0`.
  The configured entry extends the defaults, as the Context section predicts.
- `dpkg-deb -c` lists `usr/lib/mausVoice/resources/mausvoice-gtk-pill` with mode
  `-rwxr-xr-x` and size 1505128.
- The rpm header holds the string `libgtk-layer-shell.so.0()(64bit)`.
- The AppImage squashfs starts at byte 944632, uses zstd compression, and its
  tree holds `/usr/lib/mausVoice/resources/mausvoice-gtk-pill`.
- `readelf -d` lists `libgtk-layer-shell.so.0` among `NEEDED` in both payload
  copies, so the declared dependency names the library the binary loads.
- Each copy ran under `Xvfb :99` at 1280x800x24 with `GDK_BACKEND=x11`. It mapped
  a 600x396 window at +340+430 with `Map State: IsViewable`, printed
  `{"type":"ready"}` and a `position_changed` rect, and exited 0 after
  `{"type":"quit"}`. The `2977320` payload repeated the run on `Xvfb :97` and
  reported the same geometry and the same two messages.

The two payload copies are not byte identical (sha256 `7e20228b...` in the deb,
`6ef0bf1e...` in the AppImage). The AppImage copy carries
`RUNPATH: $ORIGIN`, which the deb copy lacks, because linuxdeploy patches the
AppImage payload so it resolves libraries from the bundle. Neither copy bundles
`libgtk-layer-shell`, which is the behaviour the Decision section records.

### Debian 12 packaged-install acceptance

Run on `debootstrap bookworm --variant=minbase`, which produced Debian 12.15
with no extra packages, so the package manager had to satisfy every dependency
itself.

- The deb from head `a8c6a31` installed with `Status: install ok installed`, and
  `ldd /usr/bin/mausVoice` reported `libxdo.so.3` as not found. Running the
  binary printed `/usr/bin/mausVoice: error while loading shared libraries:
  libxdo.so.3: cannot open shared object file`. A separate bookworm rootfs that
  already carried sway, grim and the GTK stack showed the same failure, so a
  desktop install does not supply the library either.
- The deb from head `429cb16` lists `libxdo3` in `Depends`, and
  `apt-get install` pulled `libxdo3 1:3.20160805.1-5` from bookworm on its own
  before it configured `maus-voice 0.1.6`. `ldd` then reported no unresolved
  library for the app binary or for the pill, and `libxdo.so.3` resolved to
  `/lib/x86_64-linux-gnu/libxdo.so.3`.
- `dpkg -V maus-voice` reported no modified file, and `dpkg -s` reported
  `Status: install ok installed` for version 0.1.6.
- The app ran under `Xvfb :91` at 1280x800x24 and stayed alive until the 18
  second timeout killed it, logging `=== mausVoice Startup ===`,
  `[startup] Version: 0.1.6`, `[startup] OS: linux` and
  `[startup] Building Tauri application...`.
- sway 1.7 ran headless (`WLR_BACKENDS=headless`, `WLR_RENDERER=pixman`,
  `LIBSEAT_BACKEND=builtin`) as uid 1000, and the installed
  `/usr/lib/mausVoice/resources/mausvoice-gtk-pill` ran with
  `GDK_BACKEND=wayland`.
- The compositor logged `new layer surface: namespace mausvoice-pill layer 3
  anchor 2 size 600x362 margin 0,0,8,0` at 6.055 s, destroyed it at 6.072 s
  while the pill sat idle, mapped it again at 8.000 s when a `recording` phase
  arrived, and destroyed it at 14.108 s on `quit`. Layer 3 is the overlay layer
  and anchor 2 is the bottom edge, which is what the code sets.
- A `grim` capture of the output shows the capsule and its waveform at the
  bottom centre over the compositor background, so the surface renders rather
  than only registering.
- The pill printed `{"type":"ready"}` and exited 0.
- The final-head artifacts declare the same libraries on both architectures.
  The amd64 and arm64 debs print
  `libgtk-layer-shell0, libxdo3, libayatana-appindicator3-1, libwebkit2gtk-4.1-0, libgtk-3-0`
  from `dpkg-deb -f`, and the `x86_64` and `aarch64` rpm headers hold
  `libxdo.so.3()(64bit)`. Both debs carry
  `usr/lib/mausVoice/resources/mausvoice-gtk-pill`.

### App-level overlay spawn acceptance

The runs below use the binaries from the final-head deb
(`mausVoice_0.1.6_amd64.deb`, `mausvoice-linux-x64` artifact of run 51533357602,
head `94476d0`), extracted with `dpkg-deb -x` to `/` so the resource path is the
installed one.

The Debian 12 minbase rootfs does not start WebKitGTK in this sandbox, so the
app there stops after `[startup] Building Tauri application...` and never
reaches its setup hook. These runs therefore use the Debian 13 sandbox host, which
carries WebKitGTK 2.50 and the appindicator, GTK and layer-shell libraries the
deb declares. A second Debian 12.15 rootfs, unpacked from `debian:bookworm` with
the dependency closure and fonts installed, reproduces a WebKitGTK stall without
this package: plain GTK3 maps a window there while a twelve-line `Gtk.Window`
plus `WebKit2.WebView` client from `python3-gi` spins the way the app does. That
reproduction is the reason the acceptance runs elsewhere. It does not prove the
queue the packaged app spins in is the same one, so the mechanism stays unproven
and `engineering/sandbox-coverage-gaps.md` G40 holds both the measurements and
that limit.

- X11 under `Xvfb :111` at 1280x800x24 with `GDK_BACKEND=x11`: the app logged
  `Spawning pill overlay from: /usr/lib/mausVoice/resources/mausvoice-gtk-pill`,
  `Native pill overlay is active (initialized in 0.0s)` and
  `Using native overlays via GTK layer-shell`, then `App fully initialized`.
  `GTK pill binary not found` appears zero times in that log.
- Wayland under headless sway (`WLR_BACKENDS=headless`, `WLR_RENDERER=pixman`)
  with `GDK_BACKEND=wayland`: the same three lines appeared at 08:52:39,
  followed by `App fully initialized`, and sway logged
  `new layer surface: namespace mausvoice-pill layer 3` twice. Layer 3 is the
  overlay layer.
- Both runs set `WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS=1`, because the
  sandbox denies the user namespaces WebKit's own sandbox needs: `unshare -U -r
  true` prints `unshare failed: Operation not permitted`.

### What these runs do not cover

The sway run uses the headless backend and pixman, so it exercises the
layer-shell protocol path without a GPU or a desktop session. It also does not
cover the XWayland fallback that the pill takes on a compositor without
layer-shell, which needs a compositor that lacks the protocol. A real
distribution install was only run on Debian 12 x86_64; the aarch64 packages were
inspected, not installed.

The app-level overlay spawn was not observed on Debian 12. There the packaged
app prints `[startup] Building Tauri application...` and then stays in state
`RNl` with no `WebKitWebProcess` child, no database and no log record, so
`App::setup` never runs. `ptrace` is denied in the sandbox (`gdb -p` reports
`Operation not permitted`), so the spin cannot be attributed to a frame and the
mechanism stays unproven. The gap is recorded as `G40` in
`engineering/sandbox-coverage-gaps.md`.
