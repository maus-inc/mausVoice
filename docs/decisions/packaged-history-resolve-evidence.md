# Capturing the History resolve in the packaged desktop app

Date: 2026-12-31. Applies to issue #591 and PR #593.

## Problem

The pending History row and the resolve that replaces it were only captured in
the simulated browser preview on port 1420. A reviewer asked for evidence from
the packaged desktop app under Xvfb, because the browser surface cannot show
native window compositing, WebKitGTK font rendering or the real theme.

## What was missing from the sandbox

The Arena agent sandbox started without Rust, WebKit development headers, Xvfb
or WebKitWebDriver. `cargo` reported `WebKitWebDriver: not found` and
`pkg-config --modversion webkit2gtk-4.1` returned nothing.

## Recipe

1. `apt-get install` the Tauri v2 Linux dependency set plus `xvfb`, `xdotool`
   and `webkit2gtk-driver`. `webkit2gtk-driver` provides `WebKitWebDriver`,
   which is the driver `tauri-driver` spawns on Linux.
2. Install Rust 1.97.0 into `/tmp` with `RUSTUP_HOME` and `CARGO_HOME`
   redirected, then `cargo build --locked` for `apps/desktop/src-tauri`. The
   cached `target/` directory makes this an incremental link, not a cold build.
3. Build the preview entry with `vite build --mode preview`, copy its
   `preview.html` over `dist/index.html`, and rebuild the crate so the binary
   embeds it. This keeps the app process, window, webview and theme real while
   letting a save be simulated without a provider key. The bridge is the
   preview runtime; every History component, the store and the transition are
   the shipped ones.
4. Run the binary on `Xvfb :99` with `WEBKIT_DISABLE_COMPOSITING_MODE=1`, since
   the sandbox has no compositor.
5. Drive it with `xdotool` pointer events and record the window region with
   `ffmpeg -f x11grab`, then encode with `palettegen`/`paletteuse`.
6. `gsettings set org.gnome.desktop.interface color-scheme prefer-dark` switches
   the packaged app to dark, so both themes come from the same binary.

## What the capture confirmed

- The header count held at the persisted number while the placeholder was on
  screen and rose only when the row was written.
- The placeholder sat under the day group the record belonged to, and the
  resolved row replaced it without moving the rows below.

## What future work should reuse

The `dist/` directory is gitignored, so the preview entry swap leaves no diff.
Do not commit the swap or the rebuilt binary. Rebuild `dist` from the normal
entry after a capture, or the next packaged build will boot into the preview.
