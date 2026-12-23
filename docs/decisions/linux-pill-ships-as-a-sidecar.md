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
Values the config supplies are written unchanged. A bare soname such as
`libgtk-layer-shell.so.0` resolves on both architectures, because rpm's ELF
provides include the plain soname beside the arch-marked one.

Runtime package names differ per distribution: `libgtk-layer-shell0` on Debian
bookworm (0.8.0-1) and Ubuntu jammy (0.7.0-1), `gtk-layer-shell` on Fedora,
which provides `libgtk-layer-shell.so.0()(64bit)` and
`libgtk-layer-shell.so.0`. The AppImage has no dependency metadata at all.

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

The deb declares `libgtk-layer-shell0`. The rpm requires the soname
`libgtk-layer-shell.so.0` rather than a package name, matching how Tauri
declares every other rpm dependency and staying valid on distributions that
name the package differently.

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
