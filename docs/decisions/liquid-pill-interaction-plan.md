# Research and Implementation Plan: Liquid Pill Interaction & Environmental Boundaries

## 1. Context & Scope
- **Issues**: #302 (Redesign interaction/animation) + #428 (Liquid deformation & environmental boundaries)
- **Branch**: `arena/7e593ec3-mausvoice`
- **Base**: `3f3d7bc45aa03da68085925b0dd9372c3395bfae` of `arena/0.1.6-consolidation`
- **Scope**:
  - Shared Rust logic (`rust_pill_shared`): drag, edge, deform, placement
  - Native renderers: Windows (`rust_windows_pill`), macOS (`rust_macos_pill`), Linux (`rust_gtk_pill`)
  - Coordinate systems, multi-monitor correctness, application-window boundaries
  - Reduced-motion preferences
  - Tests and edge cases

## 2. Current Architecture Audit
### Shared Rust Logic
- **drag.rs**: Direct 1:1 tracking, velocity estimation, release settling, monitor-region resolution, seam tracking, grab-offset rebasing.
- **edge.rs**: 5% activation band, 12px resting gap, velocity-sensitive resistance, seam detection, hysteresis.
- **deform.rs**: Speed-dependent deformation, spring restoration, reduced-motion suppression (currently X/Y paint scaling).
- **placement.rs**: Adaptive placement, tooltip/selector positioning.

### Native Renderers
- **Windows** (`rust_windows_pill/src/pill.rs`):
  - `window_clamp_bounds_for_size` (creation) and `window_clamp_bounds` (idle/drag)
  - `enumerate_monitor_topology`, `enumerate_work_areas_with_identity`
  - `drag_monitor_neighbors`, `tick_drag_frame`
  - Coordinate space: physical pixels, top-left origin, y downward
  - Application window: `DICTATION_WINDOW_WIDTH` (200) x `DICTATION_WINDOW_HEIGHT` (86)
- **macOS** (`rust_macos_pill/src/app.rs`):
  - `clamp_bounds` (idle/drag)
  - `pill_center_monitor`, `screen_for_drop`, `screen_for_frame_at`
  - `display_areas`, `enumerate_monitor_topology`
  - Coordinate space: Cocoa top-down points, converted to screen-absolute
  - Application window: `DICTATION_WINDOW_WIDTH` (200) x `DICTATION_WINDOW_HEIGHT` (86)
- **Linux** (`rust_gtk_pill/src/pill.rs`, `x11.rs`):
  - `footprint_bounds_for` (creation/idle/drag)
  - `monitor_areas`, `work_area_rect`
  - Coordinate space: GDK application pixels, scaled to X11 root pixels (X11) or Wayland compositor layout (Wayland)
  - Application window: `DICTATION_WINDOW_WIDTH` (200) x `DICTATION_WINDOW_HEIGHT` (86)
  - Tooltip height: 24.0 (GTK) vs 32.0 (Windows/macOS)

### Constants Comparison
| Constant | Windows | macOS | Linux (GTK) |
|----------|---------|-------|-------------|
| DICTATION_WINDOW_WIDTH | 200 | 200 | 200 |
| DICTATION_WINDOW_HEIGHT | 86 | 86 | 86 |
| COLLAPSED_BOTTOM_INSET | 4.0 | 6.0 | 8.0 (MARGIN_BOTTOM) |
| TOOLTIP_HEIGHT | 32.0 | 32.0 | 24.0 |
| PILL_AREA_HEIGHT | 48.0 | 48.0 | (not explicitly defined in constants, derived) |
| MIN_PILL_WIDTH | 48.0 | 48.0 | 48.0 |
| MIN_PILL_HEIGHT | 6.0 | 6.0 | 6.0 |

## 3. Implementation Plan

### Phase 1: Shared Geometry & Deformation Extension (rust_pill_shared) — as shipped

Two candidate designs were rejected before writing code, because both would have
broken what already works:

- **Adding fields to `DragBounds`, `CrossingFrame` or `PlacementFrame`.** Every
  platform constructor would have had to grow a required field, so the change would
  have rippled through three crates and every test that builds a frame to express
  something none of them needed.
- **Adding application-window edges to `EdgeWork`.** That struct drives drag
  *clamping*: the pointer stops against the edge. A window is not a clamp — the user
  must still be able to drag a pill over one — so routing window geometry through
  `edge.rs` would have constrained the pill instead of deforming it.

What shipped instead is one self-contained module, `boundary.rs`, on the same
paint-only terms `deform.rs` already uses:

1. **`window_contact(pill, window, monitor, reduced_motion) -> WindowContact`**
   - Pure. Answers the integrated per-axis *depth* the pill has reached into a
     window's left/right and top/bottom bands, or `WindowContact::NONE`.
   - Refuses, all answering `NONE`: reduced motion; no window; a non-finite or
     zero-area rectangle; a window entirely off the pill's monitor; a window
     covering the monitor on both axes (the desktop shell).
2. **`BoundaryInfluence`** — derived from the depths every frame
   (`scale_x`, `scale_y`, `lift`, `contact`). No summed state, so the two axes
   cannot become lossy reconstructions of each other.
3. **`BoundaryRig`** — two independent `spring_01` axes, from rest toward a target.
   `set_target` is separate from `advance` because the *measurement* is throttled
   (`WINDOW_POLL_SECONDS`) while the shape springs every frame.
4. **`pill_transform(crossing, window) -> PillTransform`** — the composition point.
   A pill crossing a monitor seam while straddling a window edge gets one shape, not
   two multiplied ones: the scales multiply and clamp, the lift and contact take the
   window's.

`edge.rs`, `drag.rs` and `placement.rs` are untouched. Monitor-edge clamping and 1:1
tracking keep the code paths they already had.

### Phase 2: Platform Integration — as shipped

All three renderers gained the same three things and nothing else: a
`boundary: RefCell<BoundaryRig>` beside the existing `crossing` field, one
`pill_paint_transform(state)` helper folded into the existing `paint_pill_attached`,
and a query at the end of the tick that already advances `crossing`. Clamping,
drag tracking, saved positions and hit regions are untouched, because the transform
is pushed around the painted body and popped again.

- **Windows** — `WindowFromPoint` + `GetWindowThreadProcessId` + `IsWindowVisible` +
  `GetWindowRect`. Rejects a null handle, the pill's own `HWND`, a zero owner (a
  destroyed handle) and an invisible window.
- **macOS** — `CGWindowListCopyWindowInfo` with `kCGWindowListOptionOnScreenOnly |
  kCGWindowListExcludeDesktopElements`, walking front to back. Rejects any layer but
  0, an unattributable entry, and the pill's own pid.
- **Linux** — `XQueryTree` over the root's children back to front, with
  `XGetWindowAttributes` for viewability and `XTranslateCoordinates` for root-space
  corners (correct under a reparenting window manager). **Wayland answers
  `WindowContact::NONE`**: a client is not told where its own surface is, let alone
  another application's window, so there is no boundary to meet. That is the
  documented fallback, not a gap.

The three coordinate spaces were the real risk, and each is pinned:
Windows is already physical pixels; macOS goes through `to_top_down` (pinned by
`the_pill_screen_rect_agrees_with_the_crossing_probe` against the independent
crossing probe); X11 reuses `x11_pill_center` so the boundary and the crossing can
never describe the pill differently.

### Phase 3: Research & Verification
1. **Apple Liquid Glass Reference**
   - Study dynamic response, gel-like flexibility, environmental adaptation
   - Translate principles to mausVoice architecture (no direct copying)
2. **Platform Capabilities**
   - Windows: Direct2D/DirectWrite window enumeration, DPI awareness
   - macOS: CGWindowListCopyWindowInfo, CoreGraphics window metadata
   - Linux: X11 window introspection, Wayland limitations
3. **Coordinate Transformations**
   - Audit all three implementations for normalization
   - Ensure negative virtual-screen coordinates, partial overlaps, gaps handled
   - Verify display scaling and monitor transition correctness

### Phase 4: Testing & Edge Cases
1. **Drag Behavior**
   - Slow/fast movement, sudden direction changes, release velocity
   - Re-grabbing during settling, invalid/missing pointer samples
2. **Monitor Boundaries**
   - Approaching/moving along/crossing edges, partial overlaps, different scales
   - Negative origins, display removal, reduced-motion mode
3. **Application Windows**
   - Approaching/moving parallel/crossing boundaries
   - Overlapping windows, moving windows, minimization/closure
   - Multiple nearby boundaries, cross-monitor with window boundary
   - Geometry query failures, unsupported Wayland introspection
4. **Rendering**
   - Shape continuity, stable recovery, consistent shared output
   - No hit-testing mismatch, no unnecessary redraw
5. **Accessibility**
   - Reduced motion disables elastic deformation, preserves tracking/constraints
   - Simple non-elastic indication, no second preference

## 4. Acceptance Criteria Mapping
1. [x] **Direct tracking preserved**: `drag.rs` untouched; the transform is paint-only.
2. [x] **Organic deformation**: `BoundaryRig` springs two axes independently.
3. [x] **Monitor-edge interaction**: `edge.rs` untouched.
4. [x] **Application-window influence**: Windows, macOS and X11 all answer.
5. [x] **Unsupported environments**: Wayland and every failed query answer `NONE`.
6. [x] **Scaling/transitions**: each platform converts in one place, pinned by tests.
7. [x] **Reduced motion**: `window_contact` and `advance` both refuse to deform.
8. [x] **Consistent renderers**: one `pill_paint_transform` per crate, one shared model.
9. [x] **Tests**: 36 in `boundary.rs` plus per-platform filter and coordinate tests.
10. [x] **Quality gates**: 498 tests in `rust_pill_shared`, 44 in `rust_gtk_pill`, clippy
    and fmt clean on all four crates against all three targets, plus the repository
    contract suites.
11. [~] **Visual inspection**: the GTK pill's own draw pass was rendered to an image and
    inspected — see `docs/assets/pill-window-boundary-deformation.png` and
    `painted_deformation_tests`. macOS and Windows were **not** seen running: this sandbox
    has no Mach-O or COFF linker, so neither binary can be produced here. Their queries are
    type-checked and linted, and CI runs their test suites on native runners.

## 5. Implementation Sequence
1. Research Apple Liquid Glass principles and platform capabilities
2. Audit existing code
3. Define shared boundary representation and platform adapters
4. Design interaction model for monitor + application-window influences
5. Extend deformation system for organic contour changes
6. Integrate shared output into native renderers
7. Add unit tests for all edge cases
8. Run existing tests and quality gates
9. Visual inspection and verification (GTK only; see the note below)

### Reproducing the figure

The pill's draw pass runs against a cairo image surface, so the deformation can be
captured without a compositor, a window manager or a desktop session:

```bash
PILL_CAPTURE_DIR=/tmp/pill-capture xvfb-run -a cargo test --locked \
  --manifest-path packages/rust_gtk_pill/Cargo.toml dump_the_deformation_states
```

That writes one raw ARGB frame per state. Compositing each over a flat plate and
scaling them is a presentation step, not a measurement: the numbers in
`painted_deformation_tests` come from the same pixels, measured in the test.

## 6. Risks & Mitigations
- **Platform capability differences**: Handle gracefully with fallbacks
- **Coordinate system mismatches**: Normalize at platform boundary
- **Performance impact**: Profile sustained recording/rapid transitions
- **Regression risk**: Run existing tests, add new edge-case tests
- **Accessibility**: Preserve reduced-motion behavior

## 7. Next Steps
1. Watch the macOS and Windows suites on their native CI runners. Both are
   type-checked here but neither has ever run, so the queries have not been
   exercised against a real window server.
2. Inspect the deformation running on macOS and Windows by hand. The geometry is
   pinned by tests on macOS (the flip) and by the shared model on both, but nobody
   has seen either pill deform.
3. Decide whether the polling interval holds up. `WINDOW_POLL_SECONDS` is 0.5s, which
   trades staleness on the first frame of a fast drag for two queries a second. If
   the lag is visible, the fix is to poll immediately on a drag start rather than to
   shorten the interval, which would put the window server back on the frame path.
4. Consider the X11 walk against a real session. It reads the root's children, so it
   sees top-level windows rather than the deepest window under the pointer. A
   reparenting window manager is handled by `XTranslateCoordinates`, but a client
   that draws inside a shared frame may report the frame's extent rather than its
   own.
