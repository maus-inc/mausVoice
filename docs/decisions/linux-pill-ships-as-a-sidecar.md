# Linux ships the GTK pill as a sidecar and declares layer-shell as a package dependency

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

## Decision

`prepare-sidecars.mjs` selects pill binaries through
`apps/desktop/scripts/pill-targets.mjs`, which returns the Windows pill for
Windows targets and the GTK pill for Linux targets. macOS returns nothing
because it links its pill into the app.

The step fails closed. A missing manifest, a build that reports success without
producing the binary, or a copied file without an execute bit ends the packaging
run instead of leaving the bundle short a file. `MAUSVOICE_ALLOW_PILL_BUILD_FAILURE`
still allows a debug run to continue with a previously built binary, which is
the existing Windows behaviour.

The deb declares `libgtk-layer-shell0`. The rpm requires
`libgtk-layer-shell.so.0()(64bit)` rather than a package name, matching how
Tauri declares every other rpm dependency and staying valid on distributions
that name the package differently. Both shipped Linux targets are 64-bit, so
one entry covers both.

The AppImage is documented, not bundled. It ships the binary and relies on the
host for the library, so `apps/docs` names the package per distribution. Copying
a distribution `.so` into the AppImage was rejected: it would need an rpath on
the pill binary and would pin one GTK build into every AppImage.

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

Wayland with layer-shell support was not exercised. This sandbox has no
compositor, so only the X11 window path ran.
