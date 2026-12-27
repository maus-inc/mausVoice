# Native window chrome per platform, with Snap Layouts through an overlay window

Date: 2026-12-27
Issue: #575, under #451, folding in #543

## Decision

Windows keeps the custom caption cluster and gains Windows 11 Snap Layouts
through a transparent native child window over the maximize cell. macOS stops
painting its own traffic lights and lets AppKit draw the real ones over a
reserved leading inset. Linux stops drawing a frame and lets the desktop
environment draw one.

The three behaviours are configuration, not branches in the renderer:
`tauri.macos.conf.json` sets `titleBarStyle: "Overlay"` with
`trafficLightPosition`, `tauri.linux.conf.json` sets `decorations: true`, and
the base `tauri.conf.json` stays frameless for Windows.

## Why the overlay, and not a WebView2 answer

`WM_NCHITTEST` is answered by the child window under the pointer. WebView2
covers the whole client area and answers `HTCLIENT` for its own pixels, so the
main window never sees a hit test over the maximize cell. A caption drawn in
HTML therefore cannot produce `HTMAXBUTTON`, and without `HTMAXBUTTON` Windows
11 does not open the Snap Layouts flyout.

A small `WS_CHILD | WS_VISIBLE` window, parented to the top-level window, sitting
over the cell and answering `HTMAXBUTTON`, is the only way to get the flyout
while keeping the HTML caption. It exists for as long as the bar reports a
maximize cell and is destroyed when the bar reports `None`, which is what the
renderer sends on unmount. Creating it lazily on the first hit test was
considered and rejected: the overlay has to be present to receive
`WM_NCMOUSEMOVE`, so a lazily created one would never learn that the pointer
arrived, and the cell would stay unpainted until something else moved it.

Consequences that the code has to carry:

- The overlay owns the pointer while it is over the cell, so hover, press and
  click arrive as window messages rather than DOM events. They are re-emitted as
  `caption-maximize-hover`, `caption-maximize-press` and `caption-maximize-click`
  and the renderer drives the cell's visual state from them.
- The renderer reports the cell's rectangle in CSS pixels, which are logical
  pixels on every platform this app runs. Rust keeps that rect and converts it
  with `GetDpiForWindow` at each `SetWindowPos`, so a DPI change repositions the
  overlay from the same stored rect and needs no re-report. The parent window is
  subclassed for `WM_SIZE` and `WM_DPICHANGED` for exactly that reason.
- The overlay is placed at `HWND_TOP` among its siblings, which puts it above
  the WebView2 child in z-order. That is what makes the system ask it for the
  hit test instead of the web content, and it is why `WS_CLIPSIBLINGS` is on the
  child.

## Why the caption geometry moved into the reference

The approved reference is a design board. Measured against one board cell, the
glyphs are 0.21 to 0.38 of the cell wide and the stroke is 0.05 to 0.06 of the
bar height. At `TITLE_BAR_HEIGHT` of 40 that lands on a 16px glyph box with a 2px
stroke, a 12px minus, a 16 by 12 maximize outline and a cross that paints 9.4px.
The cross is deliberately smaller than the maximize outline, which is what makes
the cluster read as three different targets rather than three identical
squares.

Whole-pixel edges matter more than exact ratios here. The previous glyphs came
from icon components whose 2-unit stroke on a 24-unit grid paints 1.33px at
16px, which is the blur the issue reported. Every number in `CaptionGlyphs.tsx`
is a whole CSS pixel, and `CaptionGlyphs.test.tsx` asserts that so the property
cannot be lost in a later restyle.

## Verification

- `cargo clippy --locked --target x86_64-pc-windows-msvc -- -D warnings` passes
  from a Linux sandbox against the vendored Windows std, which is the only local
  check that compiles the Windows-only module. It was not run on Windows itself,
  so the runtime behaviour of the overlay is unverified here and needs a Windows
  machine. `cargo clippy --all-targets` on the `rust-windows-gated` job is what
  compiles the module's `cfg(test)` code.
- `scripts/ci/tauri-window-config.test.mjs` asserts the three configurations,
  reads `TITLE_BAR_HEIGHT` and the traffic-light inset out of the renderer, and
  fails when the pairing drifts. Changing the bar height to 44 fails it.
- Rendered chrome was inspected in `apps/preview` at 550 by 40 for all three
  platforms in both themes, including hover and press states.

## What the rendered capture caught

The first implementation computed the cell's pointer colour from the state prop
and reused that value inside the `:hover` rule. The close cell's state is always
`rest`, because its hover is pure CSS, so the rule resolved to the resting glyph
colour. On the dark bar that is near-white and looked correct. On the light bar
it painted a near-black cross on the red fill. Only the screenshot showed it,
because jsdom never applies a pseudo-class and the test asserted the fill and not
the glyph colour. The rule now reads the hover colour directly, and
`TitleBar.test.tsx` asserts the close cell's hover glyph is white.
