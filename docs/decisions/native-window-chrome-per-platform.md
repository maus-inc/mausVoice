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
stroke, a 12px minus, a 16 by 12 maximize outline and a cross that paints
11.4px. The cross is deliberately narrower than the maximize outline, which is
what makes the cluster read as three different targets rather than three
identical squares.

Whole-pixel edges matter more than exact ratios here. The previous glyphs came
from icon components whose 2-unit stroke on a 24-unit grid paints 1.33px at
16px, which is the blur the issue reported. Every number in `CaptionGlyphs.tsx`
is a whole CSS pixel, and `CaptionGlyphs.test.tsx` asserts that so the property
cannot be lost in a later restyle.

## Verification

- `cargo clippy --all-targets -- -D warnings` on the `rust-windows-gated` job
  compiles the Windows-only module and its `cfg(test)` cases, and the same job
  now runs `cargo test --lib -- platform::window_chrome::` against a provisioned
  WebView2 runtime. That filter is the only place the hit-rect arithmetic and
  the overlay-ownership rule execute natively.
- `scripts/ci/tauri-window-config.test.mjs` asserts the three configurations,
  reads `TITLE_BAR_HEIGHT` and the traffic-light inset out of the renderer, and
  fails when the pairing drifts. Changing the bar height to 44 fails it.
- `apps/preview` renders the real bar in its layout demo at the preview's own
  width, and it reports macOS unless the capture harness overrides the
  platform, so the default page shows the reserved traffic-light inset and the
  harness is what reaches the Windows caption cells and their hover and press
  colours.
- The Snap Layouts flyout itself needs a Windows 11 desktop with a pointer. No
  runner in this repository drives one, so the flyout is unverified by CI and
  has to be checked by hand on that machine.

## Where the pointer colour comes from

A cell's pointer colour must be read from the colour the pseudo-class uses, not
from the state prop. The close cell's state is always `rest` because its hover
is pure CSS, so a rule that reused the prop's colour painted a near-black cross
on the red fill in the light theme. jsdom never applies a pseudo-class, so only
the rendered surface showed it, and `TitleBar.test.tsx` now asserts the close
cell's hover glyph is white.

## Close glyph optical review under #590

Date: 2026-12-30, updated 2026-12-31

Issue #590 reports the Close cross as too small and heavy, and the red as not
native enough. The geometry matched the #451 reference, but the packaged render
read smaller than the native Fluent close, whose Dismiss glyph fills about
three quarters of its box. The cross moved to the upper end of the approved
smaller band; the maximize keeps its custom landscape box.

The shipped markup is a 16px box with a 2px stroke, path
`M3 3L13 13M13 3L3 13` for the cross and a 14 by 10 maximize rectangle. A
headless Chromium render at 1x and 2x, with the 40px cell and the `#C42B1C`
light and `#A20905` dark hover fills, shows the cross painting 11.4px, which is
0.285 of the 40px cell and inside the approved 0.21 to 0.38 band recorded
above. The 2px stroke paints 0.05 of the bar height, also inside the band, and
uses whole-pixel path endpoints, so the straight runs stay sharp at 2x; the
diagonal stroke boundaries are fractional and the renderer antialiases them. `CaptionGlyphs.test`
still asserts the whole-pixel edges, the centred cluster, and that the cross
stays inside the maximize outline.

Only the glyph geometry was compared against the design board. The hover fills
`#C42B1C` and `#A20905` are the measured native Windows caption reds recorded
in `palette.ts`, not a fresh comparison against the board, and the 40px bar
height is accepted by the board rather than re-measured here. Comparing the
palette and bar height against a live Windows 11 caption needs a Windows
desktop; the rendered capture and the geometry tests are the evidence available
in this sandbox.
