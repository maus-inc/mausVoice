---
title: "Native pill architecture"
description: "Understand each platform renderer, IPC boundary, shared geometry, drag/reset events, and render contracts."
sidebar:
  order: 7
---

The recording/Assistant pill is implemented natively three times: Cocoa in `rust_macos_pill`, Direct2D/DirectWrite in `rust_windows_pill`, and GTK/layer-shell in `rust_gtk_pill`. TypeScript `OverlaySyncSideEffects` watches Zustand and invokes Tauri to push assistant/recording payloads (`active`, `input_mode`, `compact`, `messages`, `streaming`, `permissions`).

Waveform values (`LEVEL_SMOOTHING` 0.18, `WAVE_BASE_PHASE_STEP` 0.11, `MAX_AMPLITUDE` 1.3, `STROKE_WIDTH` 1.6) are duplicated matching copies in each platform crate, not shared constants. The drag arms two ways: a hold of ~0.45s, or movement past an 8px slop, whichever happens first. Dictation surface is about 200×86; Assistant compact/expanded sizes are larger (see crate `constants.rs`).

The integration boundary differs by OS. macOS links the pill crate into Tauri and exchanges typed `InMessage`/`OutMessage` values over Rust channels. Windows and Linux spawn packaged pill binaries, wait up to 30 seconds for a ready message, then exchange newline-delimited JSON over stdin/stdout. `apps/desktop/src-tauri/src/pill_process.rs` retries a failed write once and turns pill output into Tauri events.

Inbound state includes sequenced phases, audio levels, visibility, style information, window size, Assistant UI state, and reset-position strategy. Sequence numbers prevent a late phase update from regressing Loading back to stale Recording. Outbound actions include click-to-dictate, pause/resume/cancel, style switching, Assistant talk/type/close, conversation opening, permission decisions, and position changes.

`rust_pill_shared` does not define this whole protocol. It owns rounded-rectangle path geometry and the long-press ring's constants, easing and per-frame policy so renderers trace, shade and fade consistently. Message/state implementations remain platform-specific.

The long-press ring is driven by a single progress value rather than separate "filling" and "armed" renderers, so completion is continuous instead of a cut. Per point on the perimeter its brightness is `ring_envelope()` (a comet falloff behind the leading head) multiplied by `ring_glimmer()` (a travelling sine synced to the pill's waveform phase). Because the path is closed, distance `0` and distance `total_len` are the same point, so the envelope crossfades to a uniform outline through `ring_seal()` as the hold completes; without that, the two ends meet at different brightnesses and leave a visible lump at the seam. For the same reason `RING_GLIMMER_CYCLES` must stay a whole number. The comet head dissolves and blooms out before completion, and inflation starts partway through the hold via `inflate_target()` so arming continues the motion instead of starting it.

Neither Cairo nor Direct2D can stroke a gradient along a path, so the shading is applied per segment to an evenly-spaced resampling of the perimeter (`resample_perimeter()`); uniform spacing matters because the raw path puts most of its vertices in the corner arcs. The resample buffer lives on the pill state and is reused every frame.

Dragging splits the same way. `rust_pill_shared::drag::DragController` owns the grab offset captured on press, the held position map and the release settle. Each platform owns what only it can answer: which pointer the OS reports, which work area and scale apply, the hard clamp, persistence of the dropped monitor and position, and the tray reset strategies. Windows drives it from `drag_placement` and `tick_drag_frame`, macOS from the per-frame placement in `app.rs`, GTK from `placement_on_monitor` in `x11.rs` on X11 and from its own path in `pill.rs` on Wayland.

The held drag map tracks the pointer 1:1 except in the last twelve pixels before an edge. After an edge dwell, the separate returning displacement can briefly trail the pointer outside that band while it decays. `EDGE_REST_GAP` is 12px, the resting line where a pill belongs; `EDGE_DRAG_FLOOR` is 6px, the closest a held drag may travel, because the pointer can reach the screen boundary. Between them `edge::drag_point` maps the distance past the resting line through a rubber band, so the window leaves the line with unit slope, gives back more of each pixel and approaches the floor without touching it. A pointer on the boundary lands the window at 6.22px.

`DragController` carries an `edge_x`/`edge_y` displacement between the drag map and the resting line, driven by the critically damped `spring_integrate`. Its target is zero until the pointer remains inside the stillness disc for `EDGE_DWELL` 0.16s; then the target becomes the distance to the resting line and the window eases inward. Leaving the disc returns the target to zero so the displacement decays rather than snapping. Stiffness 140 is deliberate: the travel is under six pixels and a stiffer spring reads as a correction. Stillness is `EDGE_STILL_RADIUS`, a 1px disc around the point the pointer came to rest at, not a speed, so a rattling hand cannot toggle the return. Release runs a critically damped settle at `SETTLE_STIFFNESS` 220 to `rest_point` from the window's own velocity, so a release inside the give glides out and a release mid-return continues it.

A press becomes a drag two ways, whichever comes first: movement past `DRAG_SLOP`, 8px, or the hold reaching `LONG_PRESS_DURATION`, 0.45s. Both run through one `arm_drag` per crate. A press that cannot become a drag, because the pill is typing, reviewing a transcript or talking to the assistant, is refused on both paths that can discover it: movement past `DRAG_SLOP` finding the pill undraggable, and the frame tick finding it became undraggable while the hand was still. Either way the hold is dropped and the release is not a click on the body. GTK also flashes the cancel ring; Windows and macOS have no ring, so the release decision is the whole of the refusal there. `packages/rust_pill_shared/src/drag.rs` and `edge.rs` hold the model; `docs/decisions/` records why the alternatives were rejected.

The body says it is a drag handle before the first press. GTK names `grab`/`grabbing` on the window's `GdkWindow` from the pointer's position, because the input shape is padded past the body and a cursor set once would show a hand over that margin. Windows answers `WM_SETCURSOR` and the move with `IDC_SIZEALL` and keeps it for the whole held drag. macOS uses two tracking areas, because no single area can ask for both motion and `NSTrackingCursorUpdate`; there is deliberately no `[NSApp isActive]` guard, since the panel is nonactivating and the app is normally inactive for the whole gesture.

Seams belong to the same map: `SeamTracker` replaces the work-area bound of a connected side with the plane where two monitors meet while a drag is held, with hysteresis so the mask cannot flap, and a release drops the exception.

The per-frame drag path allocates nothing once the buffers hold their first arrangement; `rust_pill_shared/tests/frame_path_allocations.rs` asserts it, and the first drag of a session is the exception because it grows the empty buffers. Wayland passes `edge_work: None`, because the compositor owns placement there and no work area reaches the pill.

Verify a drag by hand on a display: pull toward each edge and into each corner at low and high speed, release near a corner, and watch for a jump on press, a lost grab offset, a settle that snaps, or a return that starts while the pointer is *outside* the stillness disc -- a returning pill whose hand is drifting slowly inside the 1px disc is correct, because stillness is the disc and the 0.16s dwell rather than a speed, and flagging that as a fault sends reviewers after behaviour the model means to have. The 12px resting gap and the 6px drag floor need room: an axis with less than one gap per exposed side has no line to rest on, and the code falls back to the hard clamp there, so a pill that reaches the edge of a short work area is behaving correctly. Check the gaps on a display with room to spare. `node scripts/verify/pill-harness.mjs record docs/visual-verification/pill-scenarios/drag-to-edge.json` records that drag on a headless display. That recording proves the shared geometry and the painted shape; it does not prove anything about the display hardware, so the following still need a real display and a person:

- **Two or more monitors.** The seam mask, the drag region across a shared edge, and the composed contact are all arrangement-dependent.
- **Non-100% scaling.** The footprint, the clamp and the offsets are converted between logical and physical pixels; a headless display runs at one scale, so a unit error there is invisible to the harness. The harness's own `scale` field is not this: it shrinks the frames on the way into the GIF and says nothing about the display.
- **Unplugging a display mid-drag.** The layout poll defers and reconciles against the next arrangement, and only a real removal exercises that path.

A locate request (`{"type":"locate"}`) replays the same outline without touching pointer, hover or drag state. `rust_pill_shared::locate_progress`, `locate_held`, `locate_active` and `advance_locate` own the timeline, and each platform feeds those values into `advance_ring` with a zero hold delay. The request arrives through the existing `sync_native_pill_assistant` channel, so the message does not need a command of its own. `LocateGestureSideEffects` watches the held-key snapshots the listener already publishes, detects two taps of one modifier family with explicit tap and window limits, and calls that channel. The shared visibility policy takes the locate state as a fourth argument, which lets a hidden pill appear for the animation and return to its saved preference afterwards.

## Application-window boundaries

The pill used to respond to the display it sat on and to the seam it crossed, and to nothing else: dragging it across an application window's edge produced no reaction, because no renderer ever asked where that window was. `rust_pill_shared::boundary` is that model now, and the three renderers feed it rather than each answering the question their own way.

The distinction the model keeps is the one issue #428 draws. A **monitor** edge is hard: the pill cannot be dragged through it, and `edge::EDGE_REST_GAP` holds a resting line 12px inside it. An **application window** edge is soft: it never moves the window, never takes the pointer out of the user's hand, and never blocks a drag. What it does is shape and shade the paint. None of it moves the native window or changes the saved position. The boundary and monitor-crossing deformations are paint-only: the body interaction rectangle stays at the undipped layout footprint rather than following the moving silhouette. The brief press-anticipation dip likewise does not shrink the release target. The native window and saved position are untouched.

### What a boundary query is

A renderer asks one question per poll, not per frame: *what window can the pill engage at this probe?* `window_probe` widens the pill on both axes, and the platform adapter returns a covering window as a `WindowCover`, or `None`. `window_contact` turns that into a `WindowContact`: an engagement depth and a side per axis. Depth can be positive before geometric contact, then grows as the pill crosses the line.

The band is `WINDOW_BAND_FRACTION`, 5% of the window's shorter side, floored at `WINDOW_MIN_BAND` 24px so a small utility window still has a usable range, then capped at the pill's extent **on the axis that band governs** so full engagement is reachable at all - a 120x32 pill facing a tall window gets 40px of horizontal band (5% of 800, under its 120px width) and 32px of vertical band (capped by its 32px height). Capping both axes at the pill's smaller side was a defect this document used to describe: it gave the horizontal axis the vertical axis's budget, so a side crossing reached full pressure 8px inside the band it is meant to have. It is measured against the *window* rather than in the edge system's fixed pixels, because a window is usually much smaller than a display.

A window that only reaches the probe is not a boundary. `reaches_pill` asks whether the window overlaps the pill on *either* axis **and** is within its own approach reach on each axis it is separated on, so a window sitting in one of the probe's corner squares - outside the pill on both axes - answers zero and the walk keeps looking at the windows behind it. A window that shares one axis is kept when it is close enough on the separated axis, and it is not a bug that it is: that is what an approach looks like from the side, and it is the window that will be pressed. The reach belongs to the *window*, from its own shorter side, and can be smaller than the pill's probe - which is why the probe alone cannot be the test.

### Approach before contact

The engagement depth includes a small approach response before the pill touches the line. `WINDOW_PROXIMITY_FRACTION` is the half of the band in front of the line over which the far edge starts to feel the pill, worth at most `WINDOW_PROXIMITY_CEIL`, 6% of a full press, at the moment of contact. At first touch that is below the threshold where the silhouette changes shape: the border and ring brighten and the shape only gives way as the pill crosses. That is the line between "aware of the window" and "behaving like a hard edge".

`WINDOW_BORDER_LIFT` (0.6) and `WINDOW_CONTACT_RING_PX` (1.5 px at `CONTACT_RING_ALPHA` 0.62) are the two channels that carry the approach, and they are exactly the channels reduced motion keeps - see below.

### One interaction, not two

A pill near a monitor edge and inside a window is subject to both, so `compose_contact` resolves them per axis rather than blending them: **deeper wins, and an exact tie keeps the window** because it is the boundary the user is looking at and the one that moves when they do. Per-axis rather than whole-contact, so a window edge on x and a screen edge on y both survive instead of one overwriting the other. There is deliberately no second spring and no second influence system; two effects fighting over one silhouette is the incoherence the issue asks to avoid.

### The spring, and why the sides are held

`BoundaryRig` integrates the pure contact toward the shape actually painted, with the same critically damped spring the pill's other transitions use. Without it a drag across an edge would step between two silhouettes on consecutive frames. It also owns a **lean**: movement along a boundary shears the silhouette in the direction of travel, sprung like a depth so it recovers on its own when the hand stops.

The lean is deliberately small, and its size is the reason it needs measuring rather than eyeballing. `CONTOUR_MAX_LEAN` is 0.09 of the body's short side, which is 2.9px at the collapsed 32px pill and about 1px at the 480px/s a deliberate drag actually reaches. `lean_for_motion` also holds it at zero below `LEAN_DEADZONE_PX` (40px/s) so a hand at rest does not shiver, and saturates at `LEAN_FULL_SPEED_PX` (1200px/s) so a fling cannot tilt past what a capsule can carry. The consequence is that a contact sheet looks almost unchanged: the shear moves the top and bottom quarters of the ink apart by around 1.5px, which the bounding box does not see at all. `scripts/verify/pill-capture-sheet.mjs` measures that displacement on the frame it is about to draw and prints it on the plate, and `painted_deformation_tests::record_the_lean` asserts it, so "the lean is there" is a number rather than a reviewer's impression of a small image.

A side is a choice rather than a distance, so it is not sprung - but it cannot be read straight off the target either. When a contact switches ends, the depth spring has barely moved while the sign flipped, and pairing the current depth with the new sign throws almost the whole dent across the pill in one frame. The painted side is therefore held until its depth decays to `SIDE_CROSSOVER_RELEASE` (0.02, just under the shape threshold) and only then does the new side take over. The shape crosses; it does not step.

### Polling, and what is not polled

`BoundaryRig::is_due` gates the query because it is the expensive half - a window-server round trip that would be discarded 29 frames out of 30. `WINDOW_POLL_SECONDS` is the slow interval for a parked pill; `WINDOW_POLL_SECONDS_ANIMATING`, 0.1s, is used while the shape is still moving, because answering from a measurement half a second old is exactly the lag that reads as a dropped frame. A gesture start calls `invalidate` so the first frame of a drag queries immediately, and `stale_since_poll` catches the case the interval cannot: the renderer re-homed the pill without asking (a display change, a clamp after a drag), so a plausibly fresh measurement describes a window the pill has left.

The screen edge is read every frame and never gated. It is local arithmetic with no round trip behind it, and during a drag the pill moves at frame rate, so a shape that updated only on the poll would freeze while the pill slid along the edge and then jump.

### Platform capability, and falling back

| Platform | Query | What it cannot tell you |
|---|---|---|
| Windows | `EnumWindows`, preferring DWM extended frame bounds and falling back to `GetWindowRect`, walked front to back so the first cover wins | Occlusion is not certain below the topmost cover |
| macOS | `CGWindowListCopyWindowInfo`, on-screen only, `kCGWindowListExcludeDesktopElements`, layer 0 | A window wholly outside the pill's monitor is not a boundary, so a geometry snapshot in another coordinate space contributes nothing |
| X11 | root-children walk with `_NET_CLIENT_LIST_STACKING`, client resolution and read-back verification | A failed property read is treated as "not a boundary", never as "an application" |
| Wayland | none | No protocol exposes another client's geometry |

The fallback is a `NONE` contact, not an error: dragging, monitor-edge behaviour and every other animation carry on unchanged. Two backends take it for different reasons - Wayland has no such protocol, and the X11 walk reaches Xlib through `gdk_x11_display_get_xdisplay`, which does not exist on a Wayland session - so `window_introspection_available` checks the backend, and also rejects a scale that is not positive and finite, which would otherwise measure a contact against a degenerate probe.

Nothing here reads a window's title or contents, and nothing captures the screen. Geometry and visibility are the whole input, with one exception worth naming: the macOS query reads `kCGWindowOwnerName` to exclude `Window Server` entries while retaining ordinary Finder windows. It reads the owner *name*, never the window title, and it uses it only to exclude the desktop from consideration.

### Reduced motion

`BoundaryInfluence::calm()` drops the deformation and keeps the approach channels. That split is the point: the earlier code returned `NONE` outright, which disabled window detection entirely for anyone who had asked for less motion, so a GTK user with the preference got no indication at all from a window edge. Reduced motion is a preference about elasticity, not a reason to stop measuring. Direct pointer tracking and the monitor-edge constraints are untouched either way.

### Verifying it

`rust_pill_shared` holds the model and its tests; run those first after any change here. The three adapters are checked by building for their own targets, and the window-walk fixtures on GTK and macOS are unit tests that run without a display. What a recording cannot prove, and what the displayed-only list below this section covers, applies to window boundaries as well: a headless display has one scale, one monitor and no other application's windows, so the arrangement cases and the cross-platform comparison still want a real desktop.

After changing shared geometry, run its Cargo tests and all platform crates that compile on the host/CI. After changing a message, update the Tauri adapter plus all three consumers. Animation regressions often come from event-loop repaint behavior, so verify that held alpha stays pinned, release fades monotonically, and the zero-alpha transition forces a final clean frame. The arm-confirmation pulse outlives the ring's own alpha, so on Windows it needs its own liveness check in `needs_redraw()` and its own dirty flag when it retires, or it is culled mid-flight.
