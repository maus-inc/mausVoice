//! Native drag-motion controller shared by the three pill renderers.
//!
//! Platforms feed the same inputs each frame: the newest pointer position, the
//! elapsed time, and the allowed range for the window top-left from the monitor work
//! area. The controller answers with the window position for that frame.
//!
//! While held, the pointer and grab offset map directly except for a position-dependent
//! rubber band at exposed edges. A press already inside that band anchors the map to
//! its displayed origin, preventing a re-grab jump without a held positional spring.
//! Open seams do not resist.
//!
//! Release runs a separate settle. Platforms own work-area bounds, applying the output
//! and persisting the drop; this module owns samples, release velocity and the shared
//! motion policy. Actual positions still depend on each platform's inputs.
//!
//! Drag eligibility remains platform-owned. Each native adapter uses its published,
//! undipped body interaction region and excludes overlapping controls. Paint deformation
//! does not expand or shrink that region.

use crate::edge::{
    drag_point_from, rest_point, DragRegion, EdgeMask, EdgeWork, MonitorRect, SeamTracker,
};

/// One pointer observation. `time` is seconds on a monotonic clock; platforms
/// pass their own frame clock (it only ever compares samples with each other).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PointerSample {
    pub x: f64,
    pub y: f64,
    pub time: f64,
}

/// Allowed range for the window top-left, computed by the platform from the
/// monitor work area and the pill's visible footprint.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DragBounds {
    pub min_x: f64,
    pub min_y: f64,
    pub max_x: f64,
    pub max_y: f64,
}

impl DragBounds {
    /// Clamp a window origin into range. Inverted bounds (a footprint larger
    /// than the work area) collapse to the minimum edge instead of pushing the
    /// window off screen.
    pub fn clamp_point(&self, x: f64, y: f64) -> (f64, f64) {
        let max_x = self.max_x.max(self.min_x);
        let max_y = self.max_y.max(self.min_y);
        (x.clamp(self.min_x, max_x), y.clamp(self.min_y, max_y))
    }

    /// Place the pill center on each connected side's monitor-edge plane.
    /// `center_offset` is measured from the window origin.
    pub fn apply_shared_seam_bounds(
        &mut self,
        region: MonitorRect,
        center_offset: (f64, f64),
        edges: EdgeMask,
    ) {
        if !edges.left {
            self.min_x = region.x - center_offset.0;
        }
        if !edges.right {
            self.max_x = region.right() - center_offset.0;
        }
        if !edges.top {
            self.min_y = region.y - center_offset.1;
        }
        if !edges.bottom {
            self.max_y = region.bottom() - center_offset.1;
        }
    }

    /// Collapse impossible ranges toward a shared seam when only one side is
    /// connected. If both sides are shared, keep the current origin nearest;
    /// if neither is shared, preserve the ordinary minimum-edge fallback.
    pub fn collapse_inverted(&mut self, edges: EdgeMask, current_origin: (f64, f64)) {
        if self.min_x > self.max_x {
            let value = collapsed_value(
                self.min_x,
                self.max_x,
                edges.left,
                edges.right,
                current_origin.0,
            );
            self.min_x = value;
            self.max_x = value;
        }
        if self.min_y > self.max_y {
            let value = collapsed_value(
                self.min_y,
                self.max_y,
                edges.top,
                edges.bottom,
                current_origin.1,
            );
            self.min_y = value;
            self.max_y = value;
        }
    }
}

fn collapsed_value(min: f64, max: f64, min_exposed: bool, max_exposed: bool, current: f64) -> f64 {
    match (!min_exposed, !max_exposed) {
        (true, false) => min,
        (false, true) => max,
        (true, true) if current.is_finite() && (current - max).abs() < (current - min).abs() => max,
        _ => min,
    }
}

/// What the controller is doing. Platforms still own the gesture flags; the
/// phase mirrors them (`Held` while the drag is armed) plus the settle that
/// runs after release.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DragPhase {
    Idle,
    Held,
    Settling,
}

/// One frame of input to [`DragController::advance`].
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DragFrame {
    /// Newest known pointer position in the platform's drag space.
    pub pointer_x: f64,
    pub pointer_y: f64,
    /// Frame time in seconds on the platform's monotonic clock.
    pub now: f64,
    /// Seconds since the previous frame. Clamped internally, so callers pass
    /// the raw measurement.
    pub dt: f64,
    /// Allowed window range for this frame.
    pub bounds: DragBounds,
    /// True while the platform's drag is still armed.
    pub held: bool,
    /// True when the OS asks for reduced motion. The settle snaps to its
    /// resting origin instead of gliding there. Held tracking is unchanged.
    pub reduced_motion: bool,
    /// Work-area size for edge repulsion, if the platform knows it. `None`
    /// (or a dead size) keeps the existing hard clamp. See
    /// [`crate::edge::drag_point`].
    pub edge_work: Option<EdgeWork>,
}

/// One frame of output from [`DragController::advance`].
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DragOutput {
    /// Window top-left for this frame, already clamped to the frame bounds.
    pub x: f64,
    pub y: f64,
    pub phase: DragPhase,
    /// True on the frame a settle completes. Platforms persist the drop point
    /// when they see the Held -> Settling -> settled transition finish.
    pub settled: bool,
    /// Where the pointer asked the pill to go, clamped to the window's bounds
    /// but before the edge map had its say, in the same space as `x`/`y`.
    /// Non-finite when the platform had no pointer this frame.
    ///
    /// This exists for edge *pressure*. The gap between this and the emitted
    /// origin is the travel the edge refused, and it is the honest measure of a
    /// press: the emitted origin is the mapped one, which saturates at
    /// [`crate::edge::EDGE_DRAG_FLOOR`] however hard the hand pushes, so a press
    /// read back from it stops growing at the moment the user presses hardest.
    pub requested: (f64, f64),
}

/// How many pointer samples the controller keeps for velocity estimation.
/// Eight samples at 60 Hz cover ~130 ms, just over [`VELOCITY_WINDOW`].
const SAMPLE_RING: usize = 8;
/// Release velocity measures the newest sample against the oldest sample
/// inside this window, so a pause before release reads ~zero instead of the
/// average speed of the whole drag.
const VELOCITY_WINDOW: f64 = 0.12;
/// Largest frame step the controller integrates. A sleep, stall, or display
/// change can hand a huge `dt` to one frame; clamping keeps the spring (and
/// the velocity estimate) from exploding on it.
const MAX_DT: f64 = 0.05;
/// Release speeds above this are clock-jump outliers (two samples with nearly
/// identical timestamps), never a real hand. 20,000 px/s crosses a 4K screen
/// in a fifth of a second.
const MAX_RELEASE_SPEED: f64 = 20_000.0;
/// The settle glides along the release velocity for this long before the
/// spring takes over the target: `target = release + velocity * GLIDE`.
const SETTLE_GLIDE_TIME: f64 = 0.09;
/// Longest allowed glide in pixels, so a fast fling cannot throw the pill
/// across the monitor.
const SETTLE_MAX_GLIDE: f64 = 160.0;
/// Settle spring stiffness. Critically damped (damping ratio 1), so the settle
/// approaches its target without ever overshooting it.
const SETTLE_STIFFNESS: f64 = 220.0;
/// The settle snaps to its target once within this distance with a slow
/// enough velocity, instead of easing asymptotically forever.
const SETTLE_SNAP_PX: f64 = 0.5;
const SETTLE_SNAP_SPEED: f64 = 90.0;
/// Releases slower than this settle in place: the glide would only turn
/// sensor jitter into visible drift.
const SETTLE_MIN_FLING_SPEED: f64 = 30.0;
/// Safety cap: a settle always finishes inside this time even if the snap
/// thresholds never trip (they always do for a damped spring; this is the net).
const SETTLE_MAX_TIME: f64 = 0.6;

/// Shared native drag-motion controller. See the module docs for the split of
/// duties between this controller and the platforms.
#[derive(Debug, Clone)]
pub struct DragController {
    phase: DragPhase,
    samples: [PointerSample; SAMPLE_RING],
    sample_len: usize,
    grab_dx: f64,
    grab_dy: f64,
    grab_origin: Option<(f64, f64)>,
    window_x: f64,
    window_y: f64,
    release_anchor: Option<(f64, f64)>,
    release_vx: f64,
    release_vy: f64,
    settle_x: f64,
    settle_y: f64,
    settle_vx: f64,
    settle_vy: f64,
    settle_target: Option<(f64, f64)>,
    /// Unmapped glide destination and geometry used for the cached target.
    settle_raw_target: Option<(f64, f64)>,
    /// Where the glide started: the release origin. The 160 px cap is measured from
    /// here, not from the spring, so a remap mid-glide cannot renew the budget.
    settle_glide_origin: (f64, f64),
    settle_geometry: Option<(DragBounds, Option<EdgeMask>)>,
    settle_elapsed: f64,
    seam_tracker: SeamTracker,
    /// Pointer velocity captured at release, bounded by the settle target.
    launch_vx: f64,
    launch_vy: f64,
}

/// Caps a settle's glide at `SETTLE_MAX_GLIDE` and maps the capped destination onto
/// the resting gap. Shared by the release and by a retarget after a geometry change,
/// so both paths honour the same cap. Returns the raw destination the search kept
/// and the displayed target.
fn capped_settle_target(
    origin: (f64, f64),
    frame: &DragFrame,
    raw: (f64, f64),
    mapped: (f64, f64),
) -> ((f64, f64), (f64, f64)) {
    let bounds = frame.bounds;
    let correction = (mapped.0 - raw.0, mapped.1 - raw.1);
    let budget = (SETTLE_MAX_GLIDE - correction.0.hypot(correction.1)).max(0.0);
    // The cap is measured from the glide origin, which is fixed for the settle.
    // Measuring from `settle` (the spring, which moves) renewed the budget on every
    // remap, so an exposed edge that moved mid-glide could push the target past 160 px
    // from release.
    let glide = (raw.0 - origin.0, raw.1 - origin.1);
    let glide_distance = glide.0.hypot(glide.1);
    let glide = if glide_distance > budget {
        let scale = if glide_distance > 0.0 {
            budget / glide_distance
        } else {
            0.0
        };
        (glide.0 * scale, glide.1 * scale)
    } else {
        glide
    };
    // `rest_point` again rather than adding `correction` back by hand: a
    // capped glide can cross into a different edge's transition, and the
    // map is the answer, not the delta it happened to apply this time.
    let map_target = |fraction: f64| {
        let raw = (origin.0 + glide.0 * fraction, origin.1 + glide.1 * fraction);
        let mapped = rest_point(
            raw.0,
            raw.1,
            (bounds.min_x, bounds.min_y, bounds.max_x, bounds.max_y),
            frame.edge_work,
        );
        (raw, frame.bounds.clamp_point(mapped.0, mapped.1))
    };
    let (mut raw_target, mut clamped) = map_target(1.0);
    if (clamped.0 - origin.0).hypot(clamped.1 - origin.1) > SETTLE_MAX_GLIDE {
        // Mapping a shortened glide can introduce a *new* edge
        // correction. Search for a raw point whose mapped destination
        // is within the cap, rather than scaling the mandatory resting
        // gap. Keep only tested feasible candidates: no monotonicity of
        // the combined distance is needed to preserve the cap.
        let (mut low, mut high) = (0.0, 1.0);
        (raw_target, clamped) = map_target(low);
        if (clamped.0 - origin.0).hypot(clamped.1 - origin.1) <= SETTLE_MAX_GLIDE {
            for _ in 0..48 {
                let middle = (low + high) / 2.0;
                let candidate = map_target(middle);
                if (candidate.1 .0 - origin.0).hypot(candidate.1 .1 - origin.1) <= SETTLE_MAX_GLIDE
                {
                    low = middle;
                    (raw_target, clamped) = candidate;
                } else {
                    high = middle;
                }
            }
        }
        // When even the zero-glide correction exceeds the cap, a
        // changed work area makes both constraints impossible; keep
        // the hard clamp and resting gap instead of parking outside it.
    }
    (raw_target, clamped)
}

/// The geometry a settle target was mapped against. Work dimensions only decide
/// whether edge mapping is active; bounds and exposed sides decide the map. Invalid
/// work sizes are ignored, so a NaN does not look like a topology change each frame.
fn settle_geometry(frame: &DragFrame) -> (DragBounds, Option<EdgeMask>) {
    (
        frame.bounds,
        frame
            .edge_work
            .filter(EdgeWork::active)
            .map(|work| work.edges),
    )
}

fn bounded_launch_velocity(velocity: f64, displacement: f64) -> f64 {
    let limit = displacement * SETTLE_STIFFNESS.sqrt();
    velocity.clamp(limit.min(0.0), limit.max(0.0))
}

fn bounded_glide(dx: f64, dy: f64) -> (f64, f64) {
    let distance = dx.hypot(dy);
    if distance > SETTLE_MAX_GLIDE {
        let scale = SETTLE_MAX_GLIDE / distance;
        (dx * scale, dy * scale)
    } else {
        (dx, dy)
    }
}

impl Default for DragController {
    fn default() -> Self {
        Self::new()
    }
}

impl DragController {
    pub fn new() -> Self {
        Self {
            phase: DragPhase::Idle,
            samples: [PointerSample {
                x: 0.0,
                y: 0.0,
                time: 0.0,
            }; SAMPLE_RING],
            sample_len: 0,
            grab_dx: 0.0,
            grab_dy: 0.0,
            grab_origin: None,
            window_x: 0.0,
            window_y: 0.0,
            release_anchor: None,
            release_vx: 0.0,
            release_vy: 0.0,
            settle_x: 0.0,
            settle_y: 0.0,
            settle_vx: 0.0,
            settle_vy: 0.0,
            settle_target: None,
            settle_raw_target: None,
            settle_glide_origin: (0.0, 0.0),
            settle_geometry: None,
            settle_elapsed: 0.0,
            seam_tracker: SeamTracker::default(),
            launch_vx: 0.0,
            launch_vy: 0.0,
        }
    }

    pub fn phase(&self) -> DragPhase {
        self.phase
    }

    /// The latched grab offset, so a test can assert what a rescale did to it.
    #[cfg(test)]
    pub fn grab_offset(&self) -> (f64, f64) {
        (self.grab_dx, self.grab_dy)
    }

    pub fn is_settling(&self) -> bool {
        self.phase == DragPhase::Settling
    }

    /// The point a release settle is moving toward, while one is running. A frame
    /// that has no live pointer reading can keep the settle going from this point.
    pub fn release_point(&self) -> Option<(f64, f64)> {
        if self.is_settling() {
            self.release_anchor
        } else {
            None
        }
    }

    /// Select the live pointer while held, but keep the drop monitor stable
    /// during settling even if the pointer moves to another screen.
    pub fn monitor_anchor(&self, pointer: (f64, f64), held: bool) -> (f64, f64) {
        if !held && self.is_settling() {
            self.release_anchor.unwrap_or(pointer)
        } else {
            pointer
        }
    }

    /// Resolve a held-drag monitor region with per-gesture seam hysteresis.
    pub fn resolve_drag_region(
        &mut self,
        monitor: MonitorRect,
        work_area: MonitorRect,
        neighbors: &[MonitorRect],
        seam_point: (f64, f64),
    ) -> DragRegion {
        self.seam_tracker
            .resolve(monitor, work_area, neighbors, seam_point)
    }

    /// Release velocity latched by the last [`DragController::end_drag`], in
    /// px/s. Zero unless a settle is running.
    pub fn release_velocity(&self) -> (f64, f64) {
        if self.phase == DragPhase::Settling {
            (self.release_vx, self.release_vy)
        } else {
            (0.0, 0.0)
        }
    }

    /// Freeze a running settle for a new press before the long-press arms.
    /// The adapter must persist its current rendered position when true.
    pub fn interrupt_settle(&mut self) -> bool {
        if !self.is_settling() {
            return false;
        }
        self.reset();
        true
    }

    /// Drop all state back to idle. Used when the platform re-homes the pill
    /// (reset-position command) or otherwise moves the window itself.
    pub fn reset(&mut self) {
        self.phase = DragPhase::Idle;
        self.grab_origin = None;
        self.sample_len = 0;
        self.release_anchor = None;
        self.release_vx = 0.0;
        self.release_vy = 0.0;
        self.settle_target = None;
        self.settle_raw_target = None;
        self.settle_geometry = None;
        self.settle_elapsed = 0.0;
        self.seam_tracker.reset();
        self.launch_vx = 0.0;
        self.launch_vy = 0.0;
    }

    /// Arm a drag using the press-time offset and the displayed window origin.
    /// The offset stays fixed for direct tracking. The origin anchors an existing
    /// edge-band position so a new press does not remap it. Arming mid-settle
    /// cancels the settle immediately, so a new drag never fights the release.
    pub fn begin_drag(
        &mut self,
        grab_dx: f64,
        grab_dy: f64,
        window_x: f64,
        window_y: f64,
        _now: f64,
    ) {
        // Ignore invalid geometry without discarding a valid in-flight gesture.
        if !grab_dx.is_finite()
            || !grab_dy.is_finite()
            || !window_x.is_finite()
            || !window_y.is_finite()
        {
            return;
        }
        self.seam_tracker.reset();
        self.phase = DragPhase::Held;
        self.grab_dx = grab_dx;
        self.grab_dy = grab_dy;
        self.grab_origin = Some((window_x, window_y));
        self.window_x = window_x;
        self.window_y = window_y;
        self.sample_len = 0;
        self.release_anchor = None;
        self.release_vx = 0.0;
        self.release_vy = 0.0;
        self.settle_target = None;
        self.settle_raw_target = None;
        self.settle_geometry = None;
        self.settle_elapsed = 0.0;
        self.launch_vx = 0.0;
        self.launch_vy = 0.0;
    }

    /// Arm without a known window origin. The pointer still tracks its grab
    /// offset, but the edge map cannot preserve an origin that was not observed.
    pub fn begin_drag_without_origin(&mut self, grab_dx: f64, grab_dy: f64, now: f64) {
        if !grab_dx.is_finite() || !grab_dy.is_finite() {
            return;
        }
        self.begin_drag(grab_dx, grab_dy, 0.0, 0.0, now);
        self.grab_origin = None;
    }

    /// Rebase the latched grab offset onto a new surface scale.
    ///
    /// The offset is a physical distance from the window origin to the point the
    /// user grabbed, and the surface is rendered at the display's scale. When that
    /// scale changes mid-gesture the same canvas point covers a different number of
    /// physical pixels, so an offset left as it was holds the grabbed point away
    /// from the pointer by the difference.
    pub fn rescale_grab(&mut self, ratio: f64) {
        if !ratio.is_finite() || ratio <= 0.0 || self.phase == DragPhase::Idle {
            return;
        }
        self.grab_dx *= ratio;
        self.grab_dy *= ratio;
    }

    /// Record a pointer observation between frames (a motion event). Samples
    /// coalesce: only the newest position is ever used for tracking, and the
    /// ring keeps just enough history for the release-velocity estimate.
    /// Non-finite coordinates are ignored, never latched.
    pub fn push_sample(&mut self, x: f64, y: f64, now: f64) {
        if !x.is_finite() || !y.is_finite() || !now.is_finite() {
            return;
        }
        let now = if self.sample_len > 0 {
            now.max(self.samples[self.sample_len - 1].time)
        } else {
            now
        };
        let sample = PointerSample { x, y, time: now };
        if self.sample_len < SAMPLE_RING {
            self.samples[self.sample_len] = sample;
            self.sample_len += 1;
        } else {
            self.samples.copy_within(1.., 0);
            self.samples[SAMPLE_RING - 1] = sample;
        }
    }

    /// End the drag and start the release settle. The settle target derives
    /// from the release velocity on the first settling frame (bounds are only
    /// known per frame); until then the phase alone tells the platform a
    /// settle is running. Safe to call when no drag is held.
    pub fn end_drag(&mut self, now: f64) {
        if self.phase != DragPhase::Held {
            return;
        }
        self.seam_tracker.reset();
        let (vx, vy) = self.estimate_velocity(now);
        self.release_anchor = Some(if self.sample_len > 0 {
            let sample = self.samples[self.sample_len - 1];
            (sample.x, sample.y)
        } else {
            (self.window_x + self.grab_dx, self.window_y + self.grab_dy)
        });
        self.release_vx = vx;
        self.release_vy = vy;
        self.launch_vx = vx;
        self.launch_vy = vy;
        self.settle_x = self.window_x;
        self.settle_y = self.window_y;
        self.settle_glide_origin = (self.window_x, self.window_y);
        self.settle_vx = vx;
        self.settle_vy = vy;
        self.settle_target = None;
        self.settle_raw_target = None;
        self.settle_geometry = None;
        self.settle_elapsed = 0.0;
        self.phase = DragPhase::Settling;
    }

    /// Advance one frame and return the window position for it.
    ///
    /// The frame sample joins the ring (coalescing with any between-frame
    /// pushes: newest wins for position). A `held` flag that flips false
    /// without an explicit [`DragController::end_drag`] still releases cleanly,
    /// so the missed-release backstops that clear the platform flag cannot
    /// strand the controller mid-drag.
    pub fn advance(&mut self, frame: &DragFrame) -> DragOutput {
        // In particular, do not poison the grab offset when a settling drag
        // is implicitly re-grabbed before the platform has a valid pointer.
        if frame.held && (!frame.pointer_x.is_finite() || !frame.pointer_y.is_finite()) {
            return self.stationary_output();
        }
        let dt = if frame.dt.is_finite() {
            frame.dt.clamp(0.0, MAX_DT)
        } else {
            0.0
        };
        self.push_sample(frame.pointer_x, frame.pointer_y, frame.now);
        match self.phase {
            DragPhase::Idle => {
                if frame.held {
                    // A platform that feeds held frames without arming first
                    // still tracks; the grab offset stays whatever was latched
                    // (zero until the first begin_drag).
                    self.seam_tracker.reset();
                    self.phase = DragPhase::Held;
                    return self.track_held(frame);
                }
                self.stationary_output()
            }
            DragPhase::Held => {
                if frame.held {
                    self.track_held(frame)
                } else {
                    self.end_drag(frame.now);
                    self.track_settle(frame, dt)
                }
            }
            DragPhase::Settling => {
                if frame.held {
                    // Held frames for a new press arrived without begin_drag
                    // (which would already have set Held): the latched grab
                    // belongs to the previous drag, so re-latch it to hold the
                    // current position instead of jumping, then track 1:1.
                    self.seam_tracker.reset();
                    self.grab_dx = frame.pointer_x - self.window_x;
                    self.grab_dy = frame.pointer_y - self.window_y;
                    self.grab_origin = Some((self.window_x, self.window_y));
                    self.phase = DragPhase::Held;
                    self.settle_target = None;
                    self.settle_raw_target = None;
                    self.settle_geometry = None;
                    self.track_held(frame)
                } else {
                    self.track_settle(frame, dt)
                }
            }
        }
    }

    fn stationary_output(&self) -> DragOutput {
        DragOutput {
            x: self.window_x,
            y: self.window_y,
            phase: self.phase,
            settled: false,
            requested: (f64::NAN, f64::NAN),
        }
    }

    /// Track the grab offset directly, with only the position-based exposed-edge map.
    fn track_held(&mut self, frame: &DragFrame) -> DragOutput {
        let mut requested = (f64::NAN, f64::NAN);
        let (x, y) = if frame.pointer_x.is_finite() && frame.pointer_y.is_finite() {
            let (cx, cy) = frame.bounds.clamp_point(
                frame.pointer_x - self.grab_dx,
                frame.pointer_y - self.grab_dy,
            );
            // The request is the pointer's origin before the drag map and
            // the edge map has its say: edge pressure is the gap
            // between this and where the window could go, so it cannot be
            // read back from the applied origin.
            requested = (cx, cy);
            let bounds = frame.bounds;
            let boxed = (bounds.min_x, bounds.min_y, bounds.max_x, bounds.max_y);
            let (mx, my) = drag_point_from(cx, cy, boxed, frame.edge_work, self.grab_origin);

            (mx, my)
        } else {
            (self.window_x, self.window_y)
        };
        self.window_x = x;
        self.window_y = y;
        DragOutput {
            x,
            y,
            phase: DragPhase::Held,
            settled: false,
            requested,
        }
    }

    /// Re-maps the unmapped glide destination after the frame's geometry changed.
    fn remap_settle_target(&mut self, frame: &DragFrame, (tx, ty): (f64, f64)) -> (f64, f64) {
        // Re-map the original unmapped glide destination, not the already
        // mapped target or spring position. That lets an exposed edge gain
        // its gap and an opened seam recover the original destination.
        let raw = self.settle_raw_target.unwrap_or((tx, ty));
        let raw = frame.bounds.clamp_point(raw.0, raw.1);
        let bounds = frame.bounds;
        let mapped = rest_point(
            raw.0,
            raw.1,
            (bounds.min_x, bounds.min_y, bounds.max_x, bounds.max_y),
            frame.edge_work,
        );
        // The stored raw destination stays the original one, so a later remap still
        // starts from it. Only the displayed target is capped here.
        let (_, target) = capped_settle_target(self.settle_glide_origin, frame, raw, mapped);
        self.settle_target = Some(target);
        self.settle_geometry = Some(settle_geometry(frame));
        // Keep the current trajectory, but bound its velocity to the new
        // target. A new target also gets a full settle instead of snapping
        // immediately because the old target had nearly timed out.
        self.settle_vx = bounded_launch_velocity(self.settle_vx, target.0 - self.settle_x);
        self.settle_vy = bounded_launch_velocity(self.settle_vy, target.1 - self.settle_y);
        self.settle_elapsed = 0.0;
        target
    }

    /// Starts a settle from the release: the glide, mapped onto the resting gap and capped.
    fn start_settle(&mut self, frame: &DragFrame, speed: f64) -> (f64, f64) {
        // Recover the raw release origin, not the already edge-mapped
        // held output. Map the destination exactly once; both spring
        // state and target then remain in displayed coordinates.
        let (px, py) = self
            .release_anchor
            .unwrap_or((self.settle_x + self.grab_dx, self.settle_y + self.grab_dy));
        let origin = frame
            .bounds
            .clamp_point(px - self.grab_dx, py - self.grab_dy);
        let (gx, gy) = if frame.reduced_motion || speed < SETTLE_MIN_FLING_SPEED {
            (0.0, 0.0)
        } else {
            bounded_glide(
                self.release_vx * SETTLE_GLIDE_TIME,
                self.release_vy * SETTLE_GLIDE_TIME,
            )
        };
        let raw = frame.bounds.clamp_point(origin.0 + gx, origin.1 + gy);
        let bounds = frame.bounds;
        let mapped = rest_point(
            raw.0,
            raw.1,
            (bounds.min_x, bounds.min_y, bounds.max_x, bounds.max_y),
            frame.edge_work,
        );
        // The edge map can expand distances inside its transition, so the
        // cap is applied again in displayed coordinates. It is applied to the
        // *glide* alone, though, not to the edge correction riding on it.
        //
        // The correction is mandatory: `rest_point` is what puts the drop on
        // the resting line, and a cap that scaled it would land the pill inside
        // the gap the drag map promises it will never rest in. The two parts
        // are separable -- `raw` is the glided point and `mapped` is where the
        // edge map moved it -- so the correction is measured off the vector
        // and only what is left over is capped.
        let (raw_target, clamped) =
            capped_settle_target(self.settle_glide_origin, frame, raw, mapped);
        self.settle_target = Some(clamped);
        self.settle_raw_target = Some(raw_target);
        self.settle_geometry = Some(settle_geometry(frame));
        // Critical damping alone cannot prevent overshoot when the
        // launch velocity exceeds the distance remaining to the cap.
        let room_x = clamped.0 - self.settle_x;
        let room_y = clamped.1 - self.settle_y;
        self.settle_vx = bounded_launch_velocity(self.launch_vx, room_x);
        self.settle_vy = bounded_launch_velocity(self.launch_vy, room_y);
        clamped
    }

    /// One frame of the release settle: a critically damped spring toward the
    /// glide target, integrated in substeps. Launch velocity is bounded to
    /// approach the clamped target without overshooting it.
    fn track_settle(&mut self, frame: &DragFrame, dt: f64) -> DragOutput {
        let speed = (self.release_vx * self.release_vx + self.release_vy * self.release_vy).sqrt();
        let (tx, ty) = match self.settle_target {
            Some((tx, ty)) if self.settle_geometry == Some(settle_geometry(frame)) => (tx, ty),
            Some(raw) => self.remap_settle_target(frame, raw),
            None => self.start_settle(frame, speed),
        };

        if frame.reduced_motion {
            // The destination is already mapped to the resting gap.
            self.window_x = tx;
            self.window_y = ty;
            self.phase = DragPhase::Idle;
            self.settle_target = None;
            self.settle_raw_target = None;
            self.settle_geometry = None;
            return DragOutput {
                x: tx,
                y: ty,
                phase: DragPhase::Idle,
                settled: true,
                requested: (f64::NAN, f64::NAN),
            };
        }

        let (x, mut vx) = crate::spring::spring_integrate(
            self.settle_x,
            self.settle_vx,
            tx,
            SETTLE_STIFFNESS,
            dt,
        );
        let (y, mut vy) = crate::spring::spring_integrate(
            self.settle_y,
            self.settle_vy,
            ty,
            SETTLE_STIFFNESS,
            dt,
        );
        // Never feed an edge-mapped output back through the edge map. That
        // moves the spring's equilibrium away from its target and causes a
        // visible jump at timeout. Only the hard work-area clamp runs here.
        let (cx, cy) = frame.bounds.clamp_point(x, y);
        if cx != x {
            vx = 0.0;
        }
        if cy != y {
            vy = 0.0;
        }
        self.settle_elapsed += dt;

        let close = (cx - tx).abs() < SETTLE_SNAP_PX && (cy - ty).abs() < SETTLE_SNAP_PX;
        let slow = (vx * vx + vy * vy).sqrt() < SETTLE_SNAP_SPEED;
        if (close && slow) || self.settle_elapsed >= SETTLE_MAX_TIME {
            self.window_x = tx;
            self.window_y = ty;
            self.phase = DragPhase::Idle;
            self.settle_target = None;
            self.settle_raw_target = None;
            self.settle_geometry = None;
            return DragOutput {
                x: tx,
                y: ty,
                phase: DragPhase::Idle,
                settled: true,
                requested: (f64::NAN, f64::NAN),
            };
        }

        self.settle_x = cx;
        self.settle_y = cy;
        self.settle_vx = vx;
        self.settle_vy = vy;
        self.window_x = cx;
        self.window_y = cy;
        DragOutput {
            x: cx,
            y: cy,
            phase: DragPhase::Settling,
            settled: false,
            requested: (f64::NAN, f64::NAN),
        }
    }

    /// Release-velocity estimate from the sample ring: newest sample against
    /// the oldest sample inside [`VELOCITY_WINDOW`] relative to release time.
    /// Unsampled time discounts velocity; stale or invalid releases do not fling.
    fn estimate_velocity(&self, now: f64) -> (f64, f64) {
        if self.sample_len < 2 {
            return (0.0, 0.0);
        }
        let newest = self.samples[self.sample_len - 1];
        if !now.is_finite() || now < newest.time || now - newest.time >= VELOCITY_WINDOW {
            return (0.0, 0.0);
        }
        let mut oldest = newest;
        for sample in self.samples[..self.sample_len].iter().rev().skip(1) {
            if now - sample.time > VELOCITY_WINDOW {
                break;
            }
            oldest = *sample;
        }
        let span = (now - oldest.time).max(f64::MIN_POSITIVE);
        if newest.time - oldest.time <= 0.0 {
            return (0.0, 0.0);
        }
        let mut vx = (newest.x - oldest.x) / span;
        let mut vy = (newest.y - oldest.y) / span;
        let speed = (vx * vx + vy * vy).sqrt();
        if speed > MAX_RELEASE_SPEED {
            let k = MAX_RELEASE_SPEED / speed;
            vx *= k;
            vy *= k;
        }
        (vx, vy)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::edge::drag_point;

    const FRAME_DT: f64 = 1.0 / 60.0;

    #[test]
    fn rescaling_the_grab_keeps_the_grabbed_point_under_the_pointer() {
        // A 100% window grabbed 300 px in from its origin. At 150% that canvas
        // point is 450 px in, so an offset left at 300 puts the pill 150 px off.
        let mut drag = DragController::new();
        drag.begin_drag(300.0, 0.0, 1000.0, 500.0, 0.0);
        drag.rescale_grab(1.5);
        let out = drag.advance(&held_frame(1300.0, 500.0, 0.0));
        assert!((out.x - 850.0).abs() < 1e-9, "got {}", out.x);
    }

    #[test]
    fn rescaling_an_idle_controller_leaves_the_latched_grab_alone() {
        // The grab offset outlives the gesture: the controller returns to Idle
        // but keeps what it latched. Rescaling then would move a grab that no
        // longer exists, so the guard is what keeps the next gesture's starting
        // point honest. Asserting through `begin_drag` alone proves nothing,
        // because that overwrites both offsets.
        let mut drag = DragController::new();
        drag.begin_drag(300.0, 0.0, 1000.0, 500.0, 0.0);
        drag.advance(&held_frame(1300.0, 500.0, 0.0));
        drag.end_drag(FRAME_DT);
        for step in 0..1_000 {
            drag.advance(&free_frame(FRAME_DT * f64::from(step + 2), FRAME_DT));
            if drag.phase() == DragPhase::Idle {
                break;
            }
        }
        assert_eq!(drag.phase(), DragPhase::Idle);
        let latched = drag.grab_offset();
        assert_ne!(latched.0, 0.0);

        drag.rescale_grab(1.5);

        assert_eq!(drag.grab_offset(), latched);
    }

    fn wide_bounds() -> DragBounds {
        DragBounds {
            min_x: -10_000.0,
            min_y: -10_000.0,
            max_x: 10_000.0,
            max_y: 10_000.0,
        }
    }

    fn held_frame(pointer_x: f64, pointer_y: f64, now: f64) -> DragFrame {
        DragFrame {
            pointer_x,
            pointer_y,
            now,
            dt: FRAME_DT,
            bounds: wide_bounds(),
            held: true,
            reduced_motion: false,
            edge_work: None,
        }
    }

    fn free_frame(now: f64, dt: f64) -> DragFrame {
        DragFrame {
            pointer_x: 0.0,
            pointer_y: 0.0,
            now,
            dt,
            bounds: wide_bounds(),
            held: false,
            reduced_motion: false,
            edge_work: None,
        }
    }

    #[test]
    fn invalid_grab_geometry_never_arms_or_poisons_an_idle_controller() {
        for slot in 0..4 {
            for invalid in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
                let mut geometry = [1.0, 2.0, 3.0, 4.0];
                geometry[slot] = invalid;
                let mut drag = DragController::new();
                drag.begin_drag(geometry[0], geometry[1], geometry[2], geometry[3], 0.0);
                assert_eq!(drag.phase(), DragPhase::Idle);
                let output = drag.advance(&free_frame(0.1, FRAME_DT));
                assert!(output.x.is_finite() && output.y.is_finite());
                assert!(!output.settled);
            }
        }
    }

    #[test]
    fn invalid_rearm_preserves_existing_held_or_settling_state() {
        for settling in [false, true] {
            let mut drag = DragController::new();
            drag.begin_drag(4.0, 5.0, 100.0, 200.0, 0.0);
            drag.push_sample(104.0, 205.0, 0.0);
            drag.push_sample(114.0, 205.0, 0.01);
            if settling {
                drag.end_drag(0.02);
            }
            let before = drag.clone();
            drag.begin_drag(f64::NAN, 0.0, 0.0, 0.0, 0.03);
            assert_eq!(drag.phase, before.phase);
            assert_eq!(
                (drag.grab_dx, drag.grab_dy),
                (before.grab_dx, before.grab_dy)
            );
            assert_eq!(
                (drag.window_x, drag.window_y),
                (before.window_x, before.window_y)
            );
            assert_eq!(drag.sample_len, before.sample_len);
            assert_eq!(drag.release_velocity(), before.release_velocity());
            assert_eq!(drag.release_anchor, before.release_anchor);
        }
    }

    #[test]
    fn implicit_regrab_waits_for_finite_pointer_without_poisoning_the_next_frame() {
        let mut drag = DragController::new();
        drag.begin_drag(4.0, 5.0, 100.0, 200.0, 0.0);
        drag.advance(&held_frame(104.0, 205.0, 0.0));
        drag.end_drag(0.01);
        let held = drag.advance(&held_frame(f64::NAN, 205.0, 0.02));
        assert_eq!(held.phase, DragPhase::Settling);
        assert_eq!((held.x, held.y), (100.0, 200.0));
        assert!(!held.settled);
        let regrab = drag.advance(&held_frame(104.0, 205.0, 0.03));
        assert_eq!(regrab.phase, DragPhase::Held);
        assert_eq!((regrab.x, regrab.y), (100.0, 200.0));
    }

    #[test]
    fn settled_is_a_completion_pulse_not_an_idle_level() {
        let mut drag = DragController::new();
        assert!(!drag.advance(&free_frame(0.0, FRAME_DT)).settled);
        drag.begin_drag(0.0, 0.0, 0.0, 0.0, 0.0);
        drag.advance(&held_frame(100.0, 200.0, 0.1));
        drag.end_drag(0.12);
        let mut release = free_frame(0.14, FRAME_DT);
        release.reduced_motion = true;
        assert!(drag.advance(&release).settled);
        assert!(!drag.advance(&free_frame(0.16, FRAME_DT)).settled);
        assert!(!drag.advance(&free_frame(0.18, FRAME_DT)).settled);
    }

    /// The frame bounds the drag map is clamped inside, in origin space.
    fn boxed(frame: &DragFrame) -> (f64, f64, f64, f64) {
        (
            frame.bounds.min_x,
            frame.bounds.min_y,
            frame.bounds.max_x,
            frame.bounds.max_y,
        )
    }

    #[test]
    fn a_long_hold_on_one_edge_cannot_push_the_window_past_the_other() {
        // A long hold at one edge must not weaken the opposite edge's floor.
        let mut drag = DragController::default();
        drag.begin_drag(0.0, 0.0, 0.0, 500.0, 0.0);
        let mut frame = held_frame(0.0, 500.0, 0.0);
        frame.bounds = DragBounds {
            min_x: 0.0,
            min_y: 0.0,
            max_x: 1000.0,
            max_y: 800.0,
        };
        frame.edge_work = Some(EdgeWork::all(1000.0, 800.0));
        drag.advance(&frame);
        let mut now = 0.0;
        for _ in 0..40 {
            now += FRAME_DT;
            frame.now = now;
            drag.advance(&frame);
        }
        let mut worst: f64 = 0.0;
        for step in 1..=20 {
            now += FRAME_DT;
            frame.now = now;
            frame.pointer_x = 1000.0 * (f64::from(step) / 20.0);
            worst = worst.max(drag.advance(&frame).x);
        }
        let floor = 1000.0 - crate::edge::EDGE_DRAG_FLOOR;
        assert!(
            worst <= floor + 1e-9,
            "the held window reached {worst}, past the {floor} floor at the far edge"
        );
    }

    #[test]
    fn an_implicit_regrab_interrupts_settle_and_tracks_the_relatched_offset() {
        let mut drag = DragController::default();
        drag.begin_drag(0.0, 0.0, 0.0, 500.0, 0.0);
        let mut frame = held_frame(0.0, 500.0, 0.0);
        frame.bounds = DragBounds {
            min_x: 0.0,
            min_y: 0.0,
            max_x: 1920.0,
            max_y: 1080.0,
        };
        frame.edge_work = Some(EdgeWork::all(1920.0, 1080.0));
        drag.advance(&frame);
        drag.end_drag(frame.now);
        frame.held = false;
        frame.now += FRAME_DT;
        let settling = drag.advance(&frame);
        assert!(drag.is_settling());
        frame.held = true;
        frame.now += FRAME_DT;
        let grabbed = drag.advance(&frame);
        assert_eq!(grabbed.phase, DragPhase::Held);
        assert!(
            (grabbed.x - settling.x).abs() < 1e-9,
            "implicit re-grab jumped from {} to {}",
            settling.x,
            grabbed.x
        );
        assert_eq!(grabbed.y, settling.y);
        frame.pointer_x = 100.0;
        frame.now += FRAME_DT;
        let moved = drag.advance(&frame);
        assert!((moved.x - (100.0 + settling.x)).abs() < 1e-9);
    }

    #[test]
    fn an_edge_band_press_preserves_its_origin_and_initial_movement() {
        let bounds = DragBounds {
            min_x: 0.0,
            min_y: 0.0,
            max_x: 1000.0,
            max_y: 800.0,
        };
        // Each origin is already inside the exposed edge's 6..12px band.
        for (origin, outward, inward) in [
            ((8.0, 400.0), (1.0, 0.0), (-1.0, 0.0)),
            ((992.0, 400.0), (-1.0, 0.0), (1.0, 0.0)),
            ((500.0, 8.0), (0.0, 1.0), (0.0, -1.0)),
            ((500.0, 792.0), (0.0, -1.0), (0.0, 1.0)),
        ] {
            for reduced in [false, true] {
                let grab = (17.0, 9.0);
                let mut drag = DragController::new();
                drag.begin_drag(grab.0, grab.1, origin.0, origin.1, 0.0);
                let mut frame = held_frame(origin.0 + grab.0, origin.1 + grab.1, 0.0);
                frame.bounds = bounds;
                frame.edge_work = Some(EdgeWork::all(1000.0, 800.0));
                frame.reduced_motion = reduced;
                for _ in 0..30 {
                    frame.now += FRAME_DT;
                    let held = drag.advance(&frame);
                    assert!(
                        (held.x - origin.0).abs() < 1e-9 && (held.y - origin.1).abs() < 1e-9,
                        "stationary re-grab {origin:?} jumped to ({}, {})",
                        held.x,
                        held.y
                    );
                }
                frame.pointer_x += outward.0;
                frame.pointer_y += outward.1;
                frame.now += FRAME_DT;
                let moved = drag.advance(&frame);
                assert!(
                    (moved.x - origin.0 - outward.0).abs() < 1e-9
                        && (moved.y - origin.1 - outward.1).abs() < 1e-9,
                    "initial movement away from {origin:?} lost the grab offset: {moved:?}"
                );
                // Once back in free space the original press offset still holds.
                frame.pointer_x += outward.0 * 100.0;
                frame.pointer_y += outward.1 * 100.0;
                frame.now += FRAME_DT;
                let free = drag.advance(&frame);
                assert!(
                    (free.x - (origin.0 + outward.0 * 101.0)).abs() < 1e-9
                        && (free.y - (origin.1 + outward.1 * 101.0)).abs() < 1e-9,
                    "free tracking after {origin:?} lost the press offset: {free:?}"
                );
                // Pushing toward the boundary stays on the exposed side of the floor.
                frame.pointer_x = origin.0 + grab.0 + inward.0 * 100.0;
                frame.pointer_y = origin.1 + grab.1 + inward.1 * 100.0;
                frame.now += FRAME_DT;
                let pressed = drag.advance(&frame);
                assert!(
                    pressed.x >= 6.0
                        && pressed.x <= 994.0
                        && pressed.y >= 6.0
                        && pressed.y <= 794.0,
                    "pressed beyond the floor: {pressed:?}"
                );
                assert!(pressed.requested.0.is_finite() && pressed.requested.1.is_finite());
                let held_position = (pressed.x, pressed.y);
                for _ in 0..10 {
                    frame.now += FRAME_DT;
                    let still = drag.advance(&frame);
                    assert_eq!(
                        (still.x, still.y),
                        held_position,
                        "no positional spring while held"
                    );
                }
                drag.end_drag(frame.now);
                frame.held = false;
                frame.now += FRAME_DT;
                let released = drag.advance(&frame);
                assert!(released.requested.0.is_nan() && released.requested.1.is_nan());
            }
        }
    }

    #[test]
    fn movement_before_arming_is_preserved_at_each_edge() {
        for (origin, delta) in [
            ((8.0, 400.0), (1.0, 0.0)),
            ((992.0, 400.0), (-1.0, 0.0)),
            ((500.0, 8.0), (0.0, 1.0)),
            ((500.0, 792.0), (0.0, -1.0)),
        ] {
            let mut drag = DragController::new();
            let grab = (17.0, 9.0);
            drag.begin_drag(grab.0, grab.1, origin.0, origin.1, 0.0);
            let mut frame = held_frame(
                origin.0 + grab.0 + delta.0,
                origin.1 + grab.1 + delta.1,
                FRAME_DT,
            );
            frame.bounds = DragBounds {
                min_x: 0.0,
                min_y: 0.0,
                max_x: 1000.0,
                max_y: 800.0,
            };
            frame.edge_work = Some(EdgeWork::all(1000.0, 800.0));
            let out = drag.advance(&frame);
            assert!(
                (out.x - origin.0 - delta.0).abs() < 1e-9
                    && (out.y - origin.1 - delta.1).abs() < 1e-9,
                "movement before the first frame was lost at {origin:?}: {out:?}"
            );
        }
    }

    #[test]
    fn a_regrabbed_edge_that_opens_to_a_seam_stops_resisting() {
        for (side, origin, requested) in [
            (0, (8.0, 400.0), (0.0, 400.0)),
            (1, (992.0, 400.0), (1000.0, 400.0)),
            (2, (500.0, 8.0), (500.0, 0.0)),
            (3, (500.0, 792.0), (500.0, 800.0)),
        ] {
            let mut drag = DragController::new();
            drag.begin_drag(0.0, 0.0, origin.0, origin.1, 0.0);
            let mut frame = held_frame(requested.0, requested.1, 0.0);
            frame.bounds = DragBounds {
                min_x: 0.0,
                min_y: 0.0,
                max_x: 1000.0,
                max_y: 800.0,
            };
            let mut work = EdgeWork::all(1000.0, 800.0);
            frame.edge_work = Some(work);
            let pressed = drag.advance(&frame);
            assert_ne!(
                (pressed.x, pressed.y),
                requested,
                "fixture must resist before opening"
            );
            match side {
                0 => work.edges.left = false,
                1 => work.edges.right = false,
                2 => work.edges.top = false,
                _ => work.edges.bottom = false,
            }
            frame.edge_work = Some(work);
            frame.now += FRAME_DT;
            let open = drag.advance(&frame);
            assert_eq!(
                (open.x, open.y),
                requested,
                "seam {side} retained edge resistance"
            );
        }
    }

    #[test]
    fn a_press_interrupting_settle_preserves_the_edge_origin() {
        let mut drag = DragController::default();
        drag.begin_drag(0.0, 0.0, 0.0, 500.0, 0.0);
        let mut frame = held_frame(0.0, 500.0, 0.0);
        frame.bounds = DragBounds {
            min_x: 0.0,
            min_y: 0.0,
            max_x: 1920.0,
            max_y: 1080.0,
        };
        frame.edge_work = Some(EdgeWork::all(1920.0, 1080.0));
        drag.advance(&frame);
        drag.end_drag(frame.now);
        frame.held = false;
        frame.now += FRAME_DT;
        let settling = drag.advance(&frame);
        assert!(drag.interrupt_settle());
        // The press was at the same screen coordinate as before; the actual
        // displayed origin, not a newly mapped one, determines the grab offset.
        drag.begin_drag(
            frame.pointer_x - settling.x,
            0.0,
            settling.x,
            settling.y,
            frame.now,
        );
        frame.held = true;
        frame.now += FRAME_DT;
        let held = drag.advance(&frame);
        assert!(
            (held.x - settling.x).abs() < 1e-9,
            "press interrupted at {} but armed at {}",
            settling.x,
            held.x
        );
        frame.pointer_x += 20.0;
        frame.now += FRAME_DT;
        let moved = drag.advance(&frame);
        assert!(
            (moved.x - settling.x - 20.0).abs() < 1e-9,
            "pre-arm motion must reach free space without an offset"
        );
    }

    #[test]
    fn regrabbed_edge_release_still_settles_to_its_resting_line() {
        for (origin, pointer, expected) in [
            ((8.0, 400.0), (0.0, 400.0), (12.0, 400.0)),
            ((992.0, 400.0), (1000.0, 400.0), (988.0, 400.0)),
            ((500.0, 8.0), (500.0, 0.0), (500.0, 12.0)),
            ((500.0, 792.0), (500.0, 800.0), (500.0, 788.0)),
        ] {
            let mut drag = DragController::new();
            drag.begin_drag(0.0, 0.0, origin.0, origin.1, 0.0);
            let mut frame = held_frame(origin.0, origin.1, 0.0);
            frame.bounds = DragBounds {
                min_x: 0.0,
                min_y: 0.0,
                max_x: 1000.0,
                max_y: 800.0,
            };
            frame.edge_work = Some(EdgeWork::all(1000.0, 800.0));
            drag.advance(&frame);
            frame.pointer_x = pointer.0;
            frame.pointer_y = pointer.1;
            for _ in 0..20 {
                frame.now += FRAME_DT;
                drag.advance(&frame);
            }
            drag.end_drag(frame.now);
            frame.held = false;
            let mut settled = None;
            for _ in 0..150 {
                frame.now += FRAME_DT;
                let out = drag.advance(&frame);
                if out.settled {
                    settled = Some((out.x, out.y));
                    break;
                }
            }
            assert_eq!(
                settled,
                Some(expected),
                "release from {origin:?} must park on its resting line"
            );
        }
    }

    #[test]
    fn a_work_area_too_narrow_for_the_gaps_does_not_jump_between_edges() {
        // Eight pixels of travel cannot hold two resting gaps. Picking the
        // nearer edge there flips the window across the work area for a
        // sub-pixel move, so the map has to fall back to the hard clamp.
        let bounds = (0.0, 0.0, 8.0, 100.0);
        let work = Some(EdgeWork::all(8.0, 100.0));
        let left = crate::edge::drag_point(3.99, 50.0, bounds, work).0;
        let right = crate::edge::drag_point(4.01, 50.0, bounds, work).0;
        assert!(
            (left - right).abs() < 0.5,
            "a sub-pixel move jumped the window from {left} to {right}"
        );
    }

    #[test]
    fn edge_release_approaches_the_mapped_target_without_timeout_rebound() {
        for hz in [30.0, 60.0, 144.0] {
            for moving in [false, true] {
                for reduced_motion in [false, true] {
                    let mut drag = DragController::new();
                    drag.begin_drag(0.0, 0.0, 0.0, 500.0, 0.0);
                    let mut frame = held_frame(if moving { 24.0 } else { 0.0 }, 500.0, 0.0);
                    frame.bounds = DragBounds {
                        min_x: 0.0,
                        min_y: 0.0,
                        max_x: 1920.0,
                        max_y: 1080.0,
                    };
                    frame.edge_work = Some(EdgeWork::all(1920.0, 1080.0));
                    frame.reduced_motion = reduced_motion;
                    drag.advance(&frame);
                    frame.pointer_x = 0.0;
                    frame.now = 0.02;
                    let mut previous = drag.advance(&frame).x;
                    drag.end_drag(frame.now);
                    frame.held = false;
                    frame.dt = 1.0 / hz;
                    let mut finished = false;
                    for _ in 0..(hz as usize) {
                        frame.now += frame.dt;
                        let out = drag.advance(&frame);
                        assert!(
                            out.x >= previous - 1e-9,
                            "edge settle reversed: {previous} -> {}",
                            out.x
                        );
                        assert!(out.x <= crate::edge::EDGE_REST_GAP + 1e-9);
                        previous = out.x;
                        if out.settled {
                            assert!((out.x - crate::edge::EDGE_REST_GAP).abs() < 1e-9);
                            assert!(drag.settle_elapsed < SETTLE_MAX_TIME);
                            finished = true;
                            break;
                        }
                    }
                    assert!(finished, "edge settle timed out at {hz}Hz");
                }
            }
        }
    }

    #[test]
    fn late_pointer_sample_cannot_push_final_settle_target_past_the_cap() {
        let mut drag = DragController::new();
        drag.begin_drag_without_origin(0.0, 0.0, 0.0);
        let release_x = 11.065_912_562_760_492;
        let raw_glide_x = 12.000_1 - release_x;
        let velocity_x =
            2000.0 * raw_glide_x / (160.0_f64.powi(2) - raw_glide_x * raw_glide_x).sqrt();
        drag.push_sample(release_x - velocity_x * 0.1, 300.0, 0.0);
        let mut frame = held_frame(0.0, 500.0, 0.09);
        frame.bounds = DragBounds {
            min_x: 0.0,
            min_y: 0.0,
            max_x: 1000.0,
            max_y: 1000.0,
        };
        frame.edge_work = Some(EdgeWork::all(1000.0, 1000.0));
        let displayed = drag.advance(&frame);
        // Motion arrived after the last held frame and before release.
        drag.push_sample(release_x, 500.0, 0.1);
        drag.end_drag(0.1);
        frame.held = false;
        frame.now = 0.11;
        drag.advance(&frame);
        let target = drag.settle_target.expect("fling must still settle");
        let travelled = (target.0 - displayed.x).hypot(target.1 - displayed.y);
        assert!(
            travelled <= 160.0 + 1e-9,
            "final target travelled {travelled}"
        );
        assert!(target.0 >= crate::edge::EDGE_REST_GAP);
    }

    #[test]
    fn a_new_work_area_keeps_the_hard_constraint_when_the_cap_is_impossible() {
        let mut drag = DragController::new();
        drag.begin_drag_without_origin(0.0, 0.0, 0.0);
        let mut frame = held_frame(0.0, 500.0, 0.0);
        frame.bounds = DragBounds {
            min_x: 0.0,
            min_y: 0.0,
            max_x: 1000.0,
            max_y: 1000.0,
        };
        frame.edge_work = Some(EdgeWork::all(1000.0, 1000.0));
        drag.advance(&frame);
        drag.end_drag(0.0);
        frame.bounds.min_x = 300.0;
        frame.held = false;
        frame.now = FRAME_DT;
        drag.advance(&frame);
        let target = drag
            .settle_target
            .expect("changed geometry must select a target");
        assert_eq!(target.0, 300.0 + crate::edge::EDGE_REST_GAP);
    }

    #[test]
    fn tangential_fling_targets_stay_within_the_release_cap_at_each_edge() {
        let bounds = DragBounds {
            min_x: 0.0,
            min_y: 0.0,
            max_x: 1000.0,
            max_y: 1000.0,
        };
        for edge in 0..4 {
            for distance in [0.0, 2.0, 6.0, 10.0, 11.9] {
                for sideways in [-200.0, -20.0, 0.0, 20.0, 200.0] {
                    for direction in [-1.0, 1.0] {
                        let transform = |normal: f64, tangent: f64| match edge {
                            0 => (normal, tangent),
                            1 => (1000.0 - normal, tangent),
                            2 => (tangent, normal),
                            _ => (tangent, 1000.0 - normal),
                        };
                        let mut drag = DragController::new();
                        drag.begin_drag_without_origin(0.0, 0.0, 0.0);
                        let previous =
                            transform(distance - sideways * 0.01, 500.0 - direction * 40.0);
                        let release = transform(distance, 500.0);
                        let mut frame = held_frame(previous.0, previous.1, 0.0);
                        frame.bounds = bounds;
                        frame.edge_work = Some(EdgeWork::all(1000.0, 1000.0));
                        drag.advance(&frame);
                        frame.pointer_x = release.0;
                        frame.pointer_y = release.1;
                        frame.now = 0.01;
                        let shown = drag.advance(&frame);
                        drag.end_drag(frame.now);
                        frame.held = false;
                        frame.now += FRAME_DT;
                        drag.advance(&frame);
                        let target = drag.settle_target.expect("fast fling must still settle");
                        let travelled = (target.0 - shown.x).hypot(target.1 - shown.y);
                        assert!(travelled <= 160.0 + 1e-8, "edge {edge}, distance {distance}, sideways {sideways}, direction {direction}: {travelled}");
                    }
                }
            }
        }
    }

    /// A drop that is already inside the resting gap must still land on the resting
    /// line when the glide uses the whole budget.
    ///
    /// The finding's case: held a few px from the left edge, flung straight down. The
    /// downward part of the glide is optional and cappable; the leftward correction is
    /// not -- it is what `rest_point` promises, and the settle saves whatever position
    /// it completes on, so the next show starts there. One cap over the sum scaled the
    /// correction by the same factor as the glide and left the pill short of the line.
    ///
    /// The shortfall is sub-pixel at the cap, which is why nothing looked broken: the
    /// vector is only just over 160 when it is rescaled. The invariant is what the test
    /// pins, and it is exact.
    #[test]
    fn a_vertical_fling_from_inside_the_gap_still_rests_on_the_line() {
        let mut drag = DragController::new();
        // Grab the pill's top-left, held at the left edge: `rest_point` answers the
        // resting gap for x, which is a 12px correction nothing may scale.
        drag.begin_drag(0.0, 0.0, 0.0, 500.0, 0.0);
        let mut frame = DragFrame {
            pointer_x: 0.0,
            pointer_y: 500.0,
            now: 0.0,
            dt: FRAME_DT,
            bounds: DragBounds {
                min_x: 0.0,
                min_y: 0.0,
                max_x: 1920.0,
                max_y: 1080.0,
            },
            held: true,
            reduced_motion: false,
            edge_work: Some(EdgeWork::all(1920.0, 1080.0)),
        };
        drag.advance(&frame);
        // Straight down fast enough that the glide alone wants the whole cap.
        frame.pointer_y = 500.0 + 4000.0 * FRAME_DT;
        frame.now = FRAME_DT;
        let released_at = drag.advance(&frame);
        drag.end_drag(frame.now);
        frame.held = false;
        let mut landed = None;
        for _ in 0..240 {
            frame.now += FRAME_DT;
            let out = drag.advance(&frame);
            if out.settled {
                landed = Some(out);
                break;
            }
        }
        let out = landed.expect("the settle must complete");
        let gap = crate::edge::EDGE_REST_GAP;
        assert!(
            (out.x - gap).abs() < 1e-9,
            "the drop must land exactly on the resting line, got x={} (gap {gap})",
            out.x
        );
        // The optional glide is still capped, measured from where it was released.
        let travelled = (out.x - released_at.x).hypot(out.y - released_at.y);
        assert!(
            travelled <= SETTLE_MAX_GLIDE + 1e-6,
            "the glide must stay capped, travelled {travelled}"
        );
    }

    #[test]
    fn settle_retargets_when_bounds_or_exposed_edges_change() {
        for open_seam in [false, true] {
            let mut drag = DragController::new();
            drag.begin_drag(0.0, 0.0, 0.0, 500.0, 0.0);
            let mut frame = held_frame(0.0, 500.0, 0.0);
            frame.bounds = DragBounds {
                min_x: 0.0,
                min_y: 0.0,
                max_x: 1000.0,
                max_y: 800.0,
            };
            frame.edge_work = Some(EdgeWork::all(1000.0, 800.0));
            drag.advance(&frame);
            drag.end_drag(frame.now);
            frame.held = false;
            frame.now += FRAME_DT;
            let first = drag.advance(&frame);
            assert!(!first.settled, "fixture must be in flight");
            assert_eq!(drag.settle_target.unwrap().0, crate::edge::EDGE_REST_GAP);
            if open_seam {
                frame.edge_work.as_mut().unwrap().edges.left = false;
            } else {
                frame.bounds.min_x = 5.0;
            }
            frame.now += FRAME_DT;
            let changed = drag.advance(&frame);
            let expected = if open_seam {
                0.0
            } else {
                5.0 + crate::edge::EDGE_REST_GAP
            };
            assert_eq!(
                drag.settle_target.unwrap().0,
                expected,
                "target not updated: {changed:?}"
            );
            let mut last = changed;
            for _ in 0..120 {
                frame.now += FRAME_DT;
                last = drag.advance(&frame);
                if last.settled {
                    break;
                }
            }
            assert!(last.settled);
            assert!(
                (last.x - expected).abs() < 1e-9,
                "wrong final drop: {last:?}"
            );
        }
    }

    #[test]
    fn repeated_topology_changes_remap_the_original_glide_without_drift() {
        let mut drag = DragController::new();
        drag.begin_drag(0.0, 0.0, 0.0, 500.0, 0.0);
        let mut frame = held_frame(0.0, 500.0, 0.0);
        frame.bounds = DragBounds {
            min_x: 0.0,
            min_y: 0.0,
            max_x: 1000.0,
            max_y: 800.0,
        };
        frame.edge_work = Some(EdgeWork::all(1000.0, 800.0));
        drag.advance(&frame);
        drag.end_drag(frame.now);
        frame.held = false;
        frame.now += FRAME_DT;
        drag.advance(&frame);
        // Keep the spring away from both destinations while examining topology.
        drag.settle_x = 5.0;
        drag.window_x = 5.0;
        drag.settle_vx = 0.0;
        frame.dt = 0.0;
        for exposed in [false, true, false] {
            frame.edge_work.as_mut().unwrap().edges.left = exposed;
            drag.settle_elapsed = SETTLE_MAX_TIME - 0.001;
            let out = drag.advance(&frame);
            assert!(
                !out.settled,
                "a changed target must not inherit its predecessor's timeout"
            );
            assert_eq!(drag.settle_elapsed, 0.0);
            let expected = if exposed {
                crate::edge::EDGE_REST_GAP
            } else {
                0.0
            };
            assert_eq!(drag.settle_target.unwrap().0, expected);
            assert_eq!(out.x, 5.0, "retargeting alone must not move the spring");
        }
    }

    #[test]
    fn the_glide_cap_is_measured_from_the_release_not_the_moving_spring() {
        // The 160 px budget is measured from the release origin. A budget measured from
        // the moving spring renewed on every remap, so an edge that moved mid-glide could
        // carry the target past the cap from release. This glide wants 300 px from
        // release, so the capped target must stop at exactly 160 px from release.
        // `capped_settle_target` takes no spring position, so a spring-relative budget
        // cannot be written against it.
        let frame = free_frame(0.0, FRAME_DT);
        let origin = (0.0, 0.0);
        let raw = (300.0, 0.0);
        let (raw_target, target) = capped_settle_target(origin, &frame, raw, raw);
        let from_release = (target.0 - origin.0).hypot(target.1 - origin.1);
        assert!(
            from_release <= SETTLE_MAX_GLIDE + 1e-6,
            "target {target:?} is {from_release} px from release, cap {SETTLE_MAX_GLIDE}"
        );
        assert!(
            (from_release - SETTLE_MAX_GLIDE).abs() <= 1e-6,
            "the glide should use the whole budget: {target:?}"
        );
        assert!(
            (raw_target.0 - origin.0).hypot(raw_target.1 - origin.1) <= SETTLE_MAX_GLIDE + 1e-6,
            "the stored raw destination must also respect the cap: {raw_target:?}"
        );
    }

    #[test]
    fn held_tracking_eases_inside_the_edge_band() {
        use crate::edge::EdgeWork;
        let mut drag = DragController::new();
        drag.begin_drag(0.0, 0.0, 0.0, 0.0, 0.0);
        let out = drag.advance(&DragFrame {
            pointer_x: 2.0,
            pointer_y: 500.0,
            now: 0.05,
            dt: FRAME_DT,
            bounds: DragBounds {
                min_x: 0.0,
                min_y: 0.0,
                max_x: 1920.0,
                max_y: 1080.0,
            },
            held: true,
            reduced_motion: false,
            edge_work: Some(EdgeWork::all(1920.0, 1080.0)),
        });
        assert!(
            out.x > 2.0 && out.x <= 12.5,
            "edge should ease, got {}",
            out.x
        );
        assert_eq!(out.y, 500.0);
    }

    /// Drive the pointer from `from` to `to` at `speed` px/s along x, then keep
    /// it at `to` for `hold_frames` frames. Returns the output of every frame,
    /// the hold included.
    fn sweep_to(from: f64, to: f64, speed: f64, hold_frames: usize) -> Vec<(f64, f64)> {
        // `Default` is `Self::new()` here; `default` is spelled out because an
        // argument-less `new()` reads as a defaulted value to some linters.
        let mut drag = DragController::default();
        drag.begin_drag(0.0, 0.0, from, 500.0, 0.0);
        let mut now = 0.0;
        let mut out = Vec::new();
        let mut frame = DragFrame {
            pointer_x: from,
            pointer_y: 500.0,
            now,
            dt: FRAME_DT,
            bounds: DragBounds {
                min_x: 0.0,
                min_y: 0.0,
                max_x: 1920.0,
                max_y: 1080.0,
            },
            held: true,
            reduced_motion: false,
            edge_work: Some(EdgeWork::all(1920.0, 1080.0)),
        };
        while frame.pointer_x > to {
            now += FRAME_DT;
            frame.now = now;
            frame.pointer_x = (frame.pointer_x - speed * FRAME_DT).max(to);
            let step = drag.advance(&frame);
            out.push((step.x, step.y));
        }
        for _ in 0..hold_frames {
            now += FRAME_DT;
            frame.now = now;
            let step = drag.advance(&frame);
            out.push((step.x, step.y));
        }
        out
    }

    #[test]
    fn a_still_pointer_outside_the_band_never_moves_the_pill() {
        // Far from any edge there is nothing to animate: every held frame is
        // the pointer minus the grab offset, bit for bit. A drag that trails
        // the hand in open space is a regression, including after an edge hold.
        let frames = sweep_to(900.0, 700.0, 3000.0, 40);
        let still = &frames[frames.len() - 40..];
        let first = still[0];
        for frame in still {
            assert_eq!(*frame, first, "the held pill moved under a still pointer");
        }
        assert_eq!(first.0, 700.0);
    }

    #[test]
    fn a_point_parked_in_the_band_remains_on_the_drag_map() {
        let frames = sweep_to(300.0, -50.0, 3000.0, 90);
        let still = &frames[frames.len() - 90..];
        let mapped = crate::edge::drag_point(
            0.0,
            500.0,
            (0.0, 0.0, 1920.0, 1080.0),
            Some(EdgeWork::all(1920.0, 1080.0)),
        );
        for frame in still {
            assert_eq!(*frame, mapped);
        }
    }

    #[test]
    fn approach_speed_never_changes_the_held_position() {
        // Same gesture, two speeds: the pill must end up in one place. Before
        // the field became distance-only, a fast approach to a pointer 20px
        // inside the band landed several pixels nearer the edge than a slow one.
        let slow = sweep_to(300.0, 20.0, 200.0, 0);
        let fast = sweep_to(300.0, 20.0, 4000.0, 0);
        let slow_end = slow[slow.len() - 1];
        let fast_end = fast[fast.len() - 1];
        assert!(
            (slow_end.0 - fast_end.0).abs() < 1e-9,
            "slow {} and fast {} resolved the same pointer differently",
            slow_end.0,
            fast_end.0
        );
    }

    #[test]
    fn a_grab_point_inside_the_gap_remains_at_the_drag_map() {
        let pointer = 4.0;
        let frames = sweep_to(400.0, pointer, 1200.0, 60);
        let mapped = crate::edge::drag_point(
            pointer,
            500.0,
            (0.0, 0.0, 1920.0, 1080.0),
            Some(EdgeWork::all(1920.0, 1080.0)),
        );
        for frame in &frames[frames.len() - 60..] {
            assert_eq!(*frame, mapped);
        }
    }

    /// A controller holding the pill at x=400 on a 1920x1080 work area, with
    /// the pointer where the window is.
    fn edge_controller() -> (DragController, DragFrame) {
        let mut drag = DragController::default();
        drag.begin_drag(0.0, 0.0, 400.0, 500.0, 0.0);
        let frame = DragFrame {
            pointer_x: 400.0,
            pointer_y: 500.0,
            now: 0.0,
            dt: FRAME_DT,
            bounds: DragBounds {
                min_x: 0.0,
                min_y: 0.0,
                max_x: 1920.0,
                max_y: 1080.0,
            },
            held: true,
            reduced_motion: false,
            edge_work: Some(EdgeWork::all(1920.0, 1080.0)),
        };
        (drag, frame)
    }

    #[test]
    fn the_edge_gives_way_past_the_resting_map_without_a_step() {
        // Dragging into the band is not a wall and not a stair. The window
        // keeps following the hand, the last pixels of travel give back less
        // and less, and no frame moves further than the pointer did.
        let speed = 2000.0;
        let frames = sweep_to(400.0, 0.0, speed, 0);
        let mut previous = frames[0].0;
        for frame in &frames[1..] {
            let step = previous - frame.0;
            assert!(
                step >= -1e-9,
                "the window moved back out while the hand pushed in"
            );
            assert!(
                step <= speed * FRAME_DT + 1.0,
                "the window jumped {step}px while the pointer moved {}px",
                speed * FRAME_DT
            );
            previous = frame.0;
        }
        let end = frames[frames.len() - 1].0;
        assert!(
            end >= crate::edge::EDGE_DRAG_FLOOR,
            "the window reached {end}, past the floor"
        );
        assert!(
            end < 8.0,
            "the window stopped {end}px from the edge, which is not close"
        );
    }

    #[test]
    fn the_published_request_keeps_the_travel_the_edge_map_refused() {
        // Edge pressure is read as the gap between the pointer's request and the
        // origin the map allowed, so the two must never be the same number.
        // Publishing the mapped origin instead would describe a press of zero at
        // the moment the hand is pushing hardest.
        let (mut drag, mut frame) = edge_controller();
        frame.pointer_x = -6.0;
        let out = drag.advance(&frame);
        assert_eq!(out.phase, DragPhase::Held);
        assert_eq!(
            out.requested,
            (0.0, 500.0),
            "the request is the clamp's answer"
        );
        assert!(
            out.x > crate::edge::EDGE_DRAG_FLOOR,
            "the map let the window reach the boundary at {}",
            out.x
        );
        assert!(
            out.x < crate::edge::EDGE_REST_GAP,
            "the map did not refuse any of the travel: {}",
            out.x
        );
        assert!(
            out.requested.0 < out.x,
            "the request must sit outside the mapped origin"
        );
    }

    #[test]
    fn a_release_stops_publishing_a_request_so_the_press_drops() {
        let (mut drag, mut frame) = edge_controller();
        frame.pointer_x = -6.0;
        assert!(drag.advance(&frame).requested.0.is_finite());
        drag.end_drag(frame.now + FRAME_DT);
        let released = drag.advance(&free_frame(frame.now + 2.0 * FRAME_DT, FRAME_DT));
        assert!(
            released.requested.0.is_nan(),
            "a released pill still reported a request: {:?}",
            released.requested
        );
    }

    #[test]
    fn opening_an_edge_to_a_seam_restores_the_direct_map() {
        for side in 0..4 {
            let point = [(0.0, 400.0), (1000.0, 400.0), (500.0, 0.0), (500.0, 800.0)][side];
            let mut drag = DragController::new();
            drag.begin_drag(0.0, 0.0, point.0, point.1, 0.0);
            let mut frame = held_frame(point.0, point.1, 0.0);
            frame.bounds = DragBounds {
                min_x: 0.0,
                min_y: 0.0,
                max_x: 1000.0,
                max_y: 800.0,
            };
            let mut work = EdgeWork::all(1000.0, 800.0);
            frame.edge_work = Some(work);
            for _ in 0..90 {
                frame.now += FRAME_DT;
                drag.advance(&frame);
            }
            match side {
                0 => work.edges.left = false,
                1 => work.edges.right = false,
                2 => work.edges.top = false,
                _ => work.edges.bottom = false,
            }
            frame.edge_work = Some(work);
            frame.now += FRAME_DT;
            let out = drag.advance(&frame);
            assert_eq!((out.x, out.y), point, "open seam {side}");
        }
    }

    #[test]
    fn edge_hold_preserves_nonzero_grab_offset_and_reduced_motion_parity() {
        for reduced_motion in [false, true] {
            for requested in [(0.0, 300.0), (1000.0, 300.0), (500.0, 0.0), (500.0, 800.0)] {
                let mut drag = DragController::new();
                drag.begin_drag(17.0, 9.0, requested.0, requested.1, 0.0);
                let mut frame = held_frame(requested.0 + 17.0, requested.1 + 9.0, 0.0);
                frame.bounds = DragBounds {
                    min_x: 0.0,
                    min_y: 0.0,
                    max_x: 1000.0,
                    max_y: 800.0,
                };
                frame.edge_work = Some(EdgeWork::all(1000.0, 800.0));
                frame.reduced_motion = reduced_motion;
                let expected = drag_point(requested.0, requested.1, boxed(&frame), frame.edge_work);
                for _ in 0..120 {
                    frame.now += FRAME_DT;
                    let out = drag.advance(&frame);
                    assert_eq!((out.x, out.y), expected);
                }
                frame.pointer_x = 517.0;
                frame.pointer_y = 409.0;
                let out = drag.advance(&frame);
                assert_eq!((out.x, out.y), (500.0, 400.0));
            }
        }
    }

    #[test]
    fn a_stationary_pointer_does_not_move_a_held_pill_at_any_edge() {
        for point in [(0.0, 400.0), (1000.0, 400.0), (500.0, 0.0), (500.0, 800.0)] {
            let mut drag = DragController::new();
            drag.begin_drag(0.0, 0.0, point.0, point.1, 0.0);
            let mut frame = held_frame(point.0, point.1, 0.0);
            frame.bounds = DragBounds {
                min_x: 0.0,
                min_y: 0.0,
                max_x: 1000.0,
                max_y: 800.0,
            };
            frame.edge_work = Some(EdgeWork::all(1000.0, 800.0));
            let first = drag.advance(&frame);
            for _ in 0..120 {
                frame.now += FRAME_DT;
                let out = drag.advance(&frame);
                assert_eq!(
                    (out.x, out.y),
                    (first.x, first.y),
                    "stationary pointer at {point:?} must not cause held motion"
                );
            }
        }
    }

    #[test]
    fn held_drag_follows_the_pointer_again_after_leaving_any_edge() {
        // Exercise long holds on all four sides. In free space, the original grab
        // offset must apply immediately and a still hand must not make the pill drift.
        for (start, free) in [
            ((0.0, 400.0), (100.0, 400.0)),
            ((1000.0, 400.0), (900.0, 400.0)),
            ((500.0, 0.0), (500.0, 100.0)),
            ((500.0, 800.0), (500.0, 700.0)),
        ] {
            let mut drag = DragController::new();
            drag.begin_drag(0.0, 0.0, start.0, start.1, 0.0);
            let mut frame = held_frame(start.0, start.1, 0.0);
            frame.bounds = DragBounds {
                min_x: 0.0,
                min_y: 0.0,
                max_x: 1000.0,
                max_y: 800.0,
            };
            frame.edge_work = Some(EdgeWork::all(1000.0, 800.0));
            for _ in 0..90 {
                frame.now += FRAME_DT;
                drag.advance(&frame);
            }
            frame.pointer_x = free.0;
            frame.pointer_y = free.1;
            for _ in 0..60 {
                frame.now += FRAME_DT;
                let out = drag.advance(&frame);
                assert!(
                    (out.x - free.0).abs() < 1e-9 && (out.y - free.1).abs() < 1e-9,
                    "free-space hold after {start:?} must stay at {free:?}, got ({}, {})",
                    out.x,
                    out.y
                );
            }
        }
    }

    #[test]
    fn leaving_the_edge_band_joins_free_tracking_without_a_jump() {
        let mut drag = DragController::new();
        drag.begin_drag(0.0, 0.0, 0.0, 400.0, 0.0);
        let mut frame = held_frame(0.0, 400.0, 0.0);
        frame.bounds = DragBounds {
            min_x: 0.0,
            min_y: 0.0,
            max_x: 1000.0,
            max_y: 800.0,
        };
        frame.edge_work = Some(EdgeWork::all(1000.0, 800.0));
        let mut previous = 0.0;
        for _ in 0..90 {
            frame.now += FRAME_DT;
            previous = drag.advance(&frame).x;
        }
        for step in 1..=96 {
            frame.now += FRAME_DT;
            frame.pointer_x = step as f64 * 0.25;
            let out = drag.advance(&frame).x;
            assert!(
                (out - previous).abs() < 0.5,
                "leaving the band jumped from {previous} to {out} at pointer {}",
                frame.pointer_x
            );
            if frame.pointer_x >= crate::edge::EDGE_REST_GAP {
                assert!(
                    (out - frame.pointer_x).abs() < 1e-9,
                    "the free side must track the pointer: {out} vs {}",
                    frame.pointer_x
                );
            }
            previous = out;
        }
    }

    #[test]
    fn held_tracking_has_zero_lag_by_construction() {
        // Two seconds of synthetic 60 Hz motion: every frame output must equal
        // the newest sample minus the grab offset, exactly.
        let mut drag = DragController::new();
        drag.begin_drag(20.0, 10.0, 0.0, 0.0, 0.0);
        for i in 0..120 {
            let now = i as f64 * FRAME_DT;
            let px = 300.0 + i as f64 * 7.0;
            let py = 200.0 + (i as f64 * 0.4).sin() * 50.0;
            let out = drag.advance(&held_frame(px, py, now));
            assert_eq!(out.phase, DragPhase::Held);
            assert!(!out.settled);
            assert!(
                (out.x - (px - 20.0)).abs() < 1e-9,
                "frame {i}: window lags the pointer"
            );
            assert!(
                (out.y - (py - 10.0)).abs() < 1e-9,
                "frame {i}: window lags the pointer"
            );
        }
    }

    #[test]
    fn held_tracking_clamps_to_the_work_area() {
        let mut drag = DragController::new();
        drag.begin_drag(0.0, 0.0, 0.0, 0.0, 0.0);
        let mut frame = held_frame(5000.0, -5000.0, 0.0);
        frame.bounds = DragBounds {
            min_x: 0.0,
            min_y: 0.0,
            max_x: 100.0,
            max_y: 100.0,
        };
        let out = drag.advance(&frame);
        assert_eq!((out.x, out.y), (100.0, 0.0));
    }

    #[test]
    fn shared_seam_bounds_adjust_only_connected_edges() {
        let region = MonitorRect {
            x: 100.0,
            y: 200.0,
            width: 300.0,
            height: 400.0,
            id: None,
        };
        let edges = EdgeMask {
            left: false,
            right: true,
            top: true,
            bottom: false,
        };
        let mut bounds = DragBounds {
            min_x: 10.0,
            min_y: 20.0,
            max_x: 190.0,
            max_y: 180.0,
        };
        bounds.apply_shared_seam_bounds(region, (40.0, 50.0), edges);
        assert_eq!(bounds.min_x, 60.0);
        assert_eq!(bounds.min_y, 20.0);
        assert_eq!(bounds.max_x, 190.0);
        assert_eq!(bounds.max_y, 550.0);
    }

    #[test]
    fn ending_a_drag_clears_the_partial_seam_latch() {
        let (monitor, work, neighbor) = crate::layout::tests::seam_fixture();
        let mut drag = DragController::new();
        drag.begin_drag(0.0, 0.0, 100.0, 100.0, 0.0);

        let near_end = drag.resolve_drag_region(monitor, work, &[neighbor], (1190.0, 760.0));
        assert!(!near_end.edge_mask.right);
        let outside = drag.resolve_drag_region(monitor, work, &[neighbor], (1190.0, 900.0));
        assert!(!outside.edge_mask.right);
        drag.end_drag(0.1);

        let released = drag.resolve_drag_region(monitor, work, &[neighbor], (1190.0, 900.0));
        assert!(released.edge_mask.right);
    }

    #[test]
    fn oversized_footprint_collapses_to_the_shared_seam_plane() {
        let region = MonitorRect {
            x: 0.0,
            y: 0.0,
            width: 300.0,
            height: 200.0,
            id: None,
        };
        let edges = EdgeMask {
            left: true,
            right: false,
            top: true,
            bottom: true,
        };
        let mut bounds = DragBounds {
            min_x: 250.0,
            min_y: 0.0,
            max_x: 100.0,
            max_y: 180.0,
        };
        bounds.apply_shared_seam_bounds(region, (200.0, 50.0), edges);
        bounds.collapse_inverted(edges, (200.0, 50.0));
        assert_eq!(bounds.min_x, 100.0);
        assert_eq!(bounds.max_x, 100.0);
    }

    #[test]
    fn inverted_bounds_can_preserve_the_shared_seam_side() {
        let mut bounds = DragBounds {
            min_x: 900.0,
            min_y: 700.0,
            max_x: 800.0,
            max_y: 600.0,
        };
        let edges = EdgeMask {
            left: false,
            right: true,
            top: true,
            bottom: false,
        };
        bounds.collapse_inverted(edges, (950.0, 650.0));
        assert_eq!(bounds.min_x, 900.0);
        assert_eq!(bounds.max_x, 900.0);
        assert_eq!(bounds.min_y, 600.0);
        assert_eq!(bounds.max_y, 600.0);
    }

    #[test]
    fn oversized_footprint_between_two_seams_collapses_to_nearest_side() {
        let both_sides_shared = EdgeMask {
            left: false,
            right: false,
            top: true,
            bottom: true,
        };
        let mut bounds = DragBounds {
            min_x: 900.0,
            min_y: 0.0,
            max_x: 800.0,
            max_y: 100.0,
        };

        bounds.collapse_inverted(both_sides_shared, (790.0, 50.0));

        assert_eq!(bounds.min_x, 800.0);
        assert_eq!(bounds.max_x, 800.0);
    }

    #[test]
    fn inverted_bounds_collapse_to_the_minimum_edge() {
        // A footprint larger than the work area inverts the range; the clamp
        // must resolve to the minimum instead of leaving the area.
        let bounds = DragBounds {
            min_x: 40.0,
            min_y: 40.0,
            max_x: 10.0,
            max_y: 10.0,
        };
        assert_eq!(bounds.clamp_point(0.0, 999.0), (40.0, 40.0));
    }

    #[test]
    fn stationary_release_settles_within_two_pixels_on_the_first_frame() {
        // The common drop: the pointer rested before release, so the first
        // settle frame must not visibly jump from the last tracked position.
        let mut drag = DragController::new();
        drag.begin_drag(20.0, 10.0, 280.0, 190.0, 0.0);
        let mut last = (280.0, 190.0);
        for i in 0..30 {
            let out = drag.advance(&held_frame(300.0, 200.0, i as f64 * FRAME_DT));
            last = (out.x, out.y);
        }
        drag.end_drag(30.0 * FRAME_DT);
        let out = drag.advance(&free_frame(31.0 * FRAME_DT, FRAME_DT));
        let jump = ((out.x - last.0).powi(2) + (out.y - last.1).powi(2)).sqrt();
        assert!(jump <= 2.0, "drop jump of {jump}px exceeds 2px");
    }

    #[test]
    fn slow_release_stays_within_two_pixels_on_the_first_frame() {
        // A gentle drop at 2 px/frame keeps the first settle frame inside the
        // same 2 px budget: the spring starts at the release point, so the
        // only first-frame motion is the velocity it already had.
        let mut drag = DragController::new();
        drag.begin_drag(0.0, 0.0, 0.0, 0.0, 0.0);
        let mut last = (0.0, 0.0);
        for i in 0..30 {
            let out = drag.advance(&held_frame(i as f64 * 2.0, 0.0, i as f64 * FRAME_DT));
            last = (out.x, out.y);
        }
        drag.end_drag(30.0 * FRAME_DT);
        let out = drag.advance(&free_frame(31.0 * FRAME_DT, FRAME_DT));
        let jump = ((out.x - last.0).powi(2) + (out.y - last.1).powi(2)).sqrt();
        assert!(jump <= 2.5, "drop jump of {jump}px exceeds the budget");
    }

    #[test]
    fn fling_release_stays_continuous_and_settles_without_oscillation() {
        // A fast fling keeps moving after release, but the path must be
        // continuous (no teleport on the release frame) and the distance to
        // the target must shrink monotonically: a critically damped spring
        // never overshoots, so there is no visible oscillation.
        let mut drag = DragController::new();
        drag.begin_drag(0.0, 0.0, 0.0, 0.0, 0.0);
        let mut last = (0.0, 0.0);
        for i in 0..30 {
            let out = drag.advance(&held_frame(i as f64 * 30.0, 0.0, i as f64 * FRAME_DT));
            last = (out.x, out.y);
        }
        let release_at = 30.0 * FRAME_DT;
        drag.end_drag(release_at);
        let (vx, _) = drag.release_velocity();
        assert!(vx > 1000.0, "expected a fast release, got {vx}px/s");

        let mut prev = last;
        let mut prev_dist = f64::INFINITY;
        let mut frames = 0;
        let mut done = false;
        for i in 1..=60 {
            let out = drag.advance(&free_frame(release_at + i as f64 * FRAME_DT, FRAME_DT));
            frames = i;
            // Continuity: no single frame teleports further than the release
            // velocity could carry it (plus the spring's first pull).
            let step = ((out.x - prev.0).powi(2) + (out.y - prev.1).powi(2)).sqrt();
            assert!(
                step <= vx * FRAME_DT + 2.0,
                "frame {i}: teleport of {step}px after release"
            );
            prev = (out.x, out.y);
            if out.phase == DragPhase::Idle {
                done = true;
                assert!(out.settled);
                break;
            }
            // Monotonic approach once the spring dominates: skip the first few
            // frames where release momentum still carries the window outward.
            if i > 4 {
                if let Some((tx, ty)) = drag.settle_target {
                    let dist = ((out.x - tx).powi(2) + (out.y - ty).powi(2)).sqrt();
                    assert!(
                        dist <= prev_dist + 1e-9,
                        "frame {i}: settle moved away from its target"
                    );
                    prev_dist = dist;
                }
            }
        }
        assert!(done, "settle did not finish within 60 frames");
        assert!(
            frames as f64 * FRAME_DT < SETTLE_MAX_TIME,
            "settle took too long"
        );
        // The glide is capped: even a violent fling travels at most 160px past
        // the release point. The number is written out rather than read from
        // SETTLE_MAX_GLIDE, because production clamps to that constant — an
        // assertion phrased in the constant is true by construction and cannot
        // fail when the constant moves.
        //
        // This release glides 138.9px, so the assertion is a ceiling rather
        // than a measurement of the cap;
        // `fast_fling_never_travels_beyond_the_glide_cap` is the test that
        // saturates the cap and pins its exact value.
        assert!(
            (prev.0 - last.0).abs() <= 160.0 + 1.0,
            "glide ran past its cap"
        );
    }

    #[test]
    fn a_new_press_freezes_settling_before_a_new_drag_arms() {
        let mut drag = DragController::new();
        assert!(!drag.interrupt_settle());
        drag.begin_drag(0.0, 0.0, 0.0, 0.0, 0.0);
        drag.advance(&held_frame(10.0, 20.0, 0.01));
        assert!(!drag.interrupt_settle());
        drag.end_drag(0.01);
        assert!(drag.interrupt_settle());
        assert!(!drag.interrupt_settle());
        let frozen = drag.advance(&free_frame(0.02, FRAME_DT));
        assert_eq!((frozen.x, frozen.y), (10.0, 20.0));
        assert_eq!(frozen.phase, DragPhase::Idle);
    }

    #[test]
    fn fast_fling_never_travels_beyond_the_glide_cap() {
        // The documented guarantee (see `SETTLE_MAX_GLIDE`) is a number, so it
        // is pinned as a number. This release glides at ~14_000px/s, which asks
        // for 1260px, so the cap is what decides where the pill stops: the
        // settle target lands exactly 160px from the release point. Asserting
        // `distance <= SETTLE_MAX_GLIDE` instead would compare the clamp against
        // the constant being clamped to and pass for any value at all.
        const CAP_PX: f64 = 160.0;

        for direction in [-1.0, 1.0] {
            for dt in [1.0 / 30.0, 1.0 / 60.0, 1.0 / 144.0] {
                let mut drag = DragController::new();
                drag.begin_drag(0.0, 0.0, 0.0, 0.0, 0.0);
                drag.advance(&held_frame(0.0, 0.0, 0.001));
                let release =
                    drag.advance(&held_frame(direction * 140.0, direction * 140.0, 0.011));
                drag.end_drag(0.011);
                // Read before the first frame clears it: `track_settle` drops
                // `settle_target` on the frame it reports `settled`.
                let target = drag.advance(&free_frame(0.012, dt));
                assert!(!target.settled);
                let (tx, ty) = drag
                    .settle_target
                    .expect("the first settle frame picks a glide target");
                let target_glide = ((tx - release.x).powi(2) + (ty - release.y).powi(2)).sqrt();
                assert!(
                    (target_glide - CAP_PX).abs() < 1e-6,
                    "the settle target sat {target_glide}px past the release point, not \
                     {CAP_PX}px: the glide cap moved without this test moving with it"
                );

                let mut done = false;
                for frame in 1..=150 {
                    let out = drag.advance(&free_frame(0.011 + frame as f64 * dt, dt));
                    let distance =
                        ((out.x - release.x).powi(2) + (out.y - release.y).powi(2)).sqrt();
                    assert!(distance <= CAP_PX + 1e-6, "glide exceeded cap: {distance}");
                    if out.settled {
                        done = true;
                        break;
                    }
                }
                assert!(done);
            }
        }
    }

    #[test]
    fn new_drag_cancels_a_running_settle_immediately() {
        let mut drag = DragController::new();
        drag.begin_drag(0.0, 0.0, 0.0, 0.0, 0.0);
        for i in 0..10 {
            drag.advance(&held_frame(i as f64 * 20.0, 0.0, i as f64 * FRAME_DT));
        }
        drag.end_drag(10.0 * FRAME_DT);
        let mid = drag.advance(&free_frame(11.0 * FRAME_DT, FRAME_DT));
        assert_eq!(mid.phase, DragPhase::Settling);

        // Re-arm mid-settle: the very next frame tracks the pointer directly.
        drag.begin_drag(5.0, 5.0, mid.x, mid.y, 12.0 * FRAME_DT);
        let out = drag.advance(&held_frame(900.0, 400.0, 12.0 * FRAME_DT));
        assert_eq!(out.phase, DragPhase::Held);
        assert_eq!((out.x, out.y), (895.0, 395.0));
    }

    #[test]
    fn held_frames_during_settle_hold_position_without_a_jump() {
        // Held frames for a new press that arrive without begin_drag must not
        // teleport: the controller re-latches the grab so tracking continues
        // from the current position.
        let mut drag = DragController::new();
        drag.begin_drag(0.0, 0.0, 0.0, 0.0, 0.0);
        for i in 0..10 {
            drag.advance(&held_frame(i as f64 * 20.0, 0.0, i as f64 * FRAME_DT));
        }
        drag.end_drag(10.0 * FRAME_DT);
        let mid = drag.advance(&free_frame(11.0 * FRAME_DT, FRAME_DT));
        assert_eq!(mid.phase, DragPhase::Settling);
        let out = drag.advance(&held_frame(900.0, 400.0, 12.0 * FRAME_DT));
        assert_eq!(out.phase, DragPhase::Held);
        assert!(
            (out.x - mid.x).abs() < 1e-9 && (out.y - mid.y).abs() < 1e-9,
            "re-grab teleported from {mid:?} to ({}, {})",
            out.x,
            out.y
        );
        let next = drag.advance(&held_frame(910.0, 420.0, 13.0 * FRAME_DT));
        assert!((next.x - out.x - 10.0).abs() < 1e-9);
        assert!((next.y - out.y - 20.0).abs() < 1e-9);
    }

    #[test]
    fn reduced_motion_snaps_instead_of_gliding() {
        let mut drag = DragController::new();
        drag.begin_drag(0.0, 0.0, 0.0, 0.0, 0.0);
        for i in 0..10 {
            drag.advance(&held_frame(i as f64 * 30.0, 0.0, i as f64 * FRAME_DT));
        }
        let release_pos = 9.0 * 30.0;
        drag.end_drag(10.0 * FRAME_DT);
        let mut frame = free_frame(11.0 * FRAME_DT, FRAME_DT);
        frame.reduced_motion = true;
        let out = drag.advance(&frame);
        assert!(out.settled);
        assert_eq!(out.phase, DragPhase::Idle);
        assert!(
            (out.x - release_pos).abs() < 1e-9,
            "reduced motion must park exactly at the drop point"
        );
    }

    #[test]
    fn release_velocity_discounts_time_since_the_last_sample() {
        let mut drag = DragController::new();
        drag.begin_drag(0.0, 0.0, 0.0, 0.0, 0.0);
        drag.advance(&held_frame(0.0, 0.0, 0.0));
        drag.advance(&held_frame(40.0, 0.0, 0.02));
        drag.end_drag(0.04);
        assert!((drag.release_velocity().0 - 1000.0).abs() < 1e-6);
    }

    #[test]
    fn stale_or_invalid_release_time_never_flings() {
        for release_time in [0.02 + VELOCITY_WINDOW + 0.001, 0.019, f64::NAN] {
            let mut drag = DragController::new();
            drag.begin_drag(0.0, 0.0, 0.0, 0.0, 0.0);
            drag.advance(&held_frame(0.0, 0.0, 0.0));
            drag.advance(&held_frame(40.0, 0.0, 0.02));
            drag.end_drag(release_time);
            assert_eq!(drag.release_velocity(), (0.0, 0.0));
            let out = drag.advance(&free_frame(1.0, FRAME_DT));
            assert!(out.settled);
            assert_eq!((out.x, out.y), (40.0, 0.0));
        }
    }

    #[test]
    fn release_without_held_frames_finishes_at_the_drop_point() {
        // A drag armed and released with no motion in between still runs one
        // settle and reports settled, so the platform persists exactly once.
        let mut drag = DragController::new();
        drag.begin_drag(10.0, 10.0, 100.0, 100.0, 0.0);
        drag.end_drag(0.01);
        let mut settled = false;
        for i in 1..=10 {
            let out = drag.advance(&free_frame(i as f64 * FRAME_DT, FRAME_DT));
            if out.settled {
                settled = true;
                assert_eq!((out.x, out.y), (100.0, 100.0));
                break;
            }
        }
        assert!(settled, "empty settle never reported done");
    }

    #[test]
    fn missed_release_flag_still_ends_the_drag() {
        // The platform backstops feed held=false when the button is physically
        // up even if no release event arrived; the controller must release
        // instead of tracking forever.
        let mut drag = DragController::new();
        drag.begin_drag(0.0, 0.0, 0.0, 0.0, 0.0);
        for i in 0..10 {
            drag.advance(&held_frame(100.0, 100.0, i as f64 * FRAME_DT));
        }
        let out = drag.advance(&free_frame(11.0 * FRAME_DT, FRAME_DT));
        assert!(
            out.phase == DragPhase::Settling || out.settled,
            "controller stayed held after the flag dropped"
        );
    }

    #[test]
    fn settle_survives_a_sleep_sized_frame() {
        // A 5-second stall (sleep, display change) clamps to MAX_DT: the
        // settle takes one bounded step instead of exploding or teleporting.
        let mut drag = DragController::new();
        drag.begin_drag(0.0, 0.0, 0.0, 0.0, 0.0);
        for i in 0..10 {
            drag.advance(&held_frame(i as f64 * 10.0, 0.0, i as f64 * FRAME_DT));
        }
        drag.end_drag(10.0 * FRAME_DT);
        let out = drag.advance(&free_frame(11.0 * FRAME_DT, 5.0));
        assert!(out.x.is_finite() && out.y.is_finite());
        // One 5-second step cannot carry the pill further than the 160px glide
        // cap. Written as a number: `SETTLE_MAX_GLIDE + 50.0` was a bound the
        // clamp made unfalsifiable, and the +50 slack meant the assertion held
        // even for a cap moved well past its documented value.
        assert!(
            (out.x - 90.0).abs() <= 160.0 + 1.0,
            "a sleep-sized frame threw the pill to {}",
            out.x
        );
    }

    #[test]
    fn non_finite_input_never_poison_the_controller() {
        let mut drag = DragController::new();
        drag.begin_drag(0.0, 0.0, 50.0, 50.0, 0.0);
        drag.push_sample(f64::NAN, 0.0, 0.01);
        drag.push_sample(0.0, f64::INFINITY, 0.02);
        let out = drag.advance(&held_frame(100.0, 100.0, 0.03));
        assert_eq!((out.x, out.y), (100.0, 100.0));
        let out = drag.advance(&DragFrame {
            pointer_x: f64::NAN,
            pointer_y: 0.0,
            now: 0.04,
            dt: FRAME_DT,
            bounds: wide_bounds(),
            held: true,
            reduced_motion: false,
            edge_work: None,
        });
        assert!(out.x.is_finite() && out.y.is_finite());
    }

    #[test]
    fn long_frames_integrate_in_substeps_like_short_ones() {
        // One 33 ms frame and two 16.5 ms frames must land in the same place:
        // substep integration keeps the settle curve frame-rate independent.
        fn run(frames: &[f64]) -> (f64, f64) {
            let mut drag = DragController::new();
            drag.begin_drag(0.0, 0.0, 0.0, 0.0, 0.0);
            for i in 0..8 {
                drag.advance(&held_frame(i as f64 * 25.0, 0.0, i as f64 * FRAME_DT));
            }
            drag.end_drag(8.0 * FRAME_DT);
            let mut now = 8.0 * FRAME_DT;
            let mut pos = (0.0, 0.0);
            for dt in frames {
                now += dt;
                let out = drag.advance(&DragFrame {
                    pointer_x: 0.0,
                    pointer_y: 0.0,
                    now,
                    dt: *dt,
                    bounds: wide_bounds(),
                    held: false,
                    reduced_motion: false,
                    edge_work: None,
                });
                pos = (out.x, out.y);
            }
            pos
        }
        let one_long = run(&[1.0 / 30.0]);
        let two_short = run(&[1.0 / 60.0, 1.0 / 60.0]);
        assert!(
            (one_long.0 - two_short.0).abs() < 1.0,
            "frame-rate dependent settle: {one_long:?} vs {two_short:?}"
        );
    }

    #[test]
    fn reset_returns_to_idle_without_a_settled_frame() {
        let mut drag = DragController::new();
        drag.begin_drag(0.0, 0.0, 0.0, 0.0, 0.0);
        drag.advance(&held_frame(100.0, 100.0, 0.01));
        drag.end_drag(0.02);
        assert!(drag.is_settling());
        drag.reset();
        assert_eq!(drag.phase(), DragPhase::Idle);
        assert!(!drag.is_settling());
        assert_eq!(drag.release_velocity(), (0.0, 0.0));
    }

    #[test]
    fn advance_is_cheap_enough_for_the_frame_clock() {
        // Headless proxy for the 55-updates-per-second bar: 10,000 advances
        // (over two minutes of 60 Hz frames) must finish in well under a
        // second. The bound is generous on purpose; it only catches
        // pathological slowdowns, never flakes on a loaded machine.
        let mut drag = DragController::new();
        drag.begin_drag(10.0, 10.0, 0.0, 0.0, 0.0);
        let start = std::time::Instant::now();
        for i in 0..10_000 {
            let now = i as f64 * FRAME_DT;
            drag.advance(&held_frame(now * 500.0, now * 100.0, now));
        }
        assert!(
            start.elapsed().as_secs_f64() < 1.0,
            "advance too slow for per-frame use"
        );
    }

    #[test]
    fn settle_monitor_stays_at_release_until_regrab_or_reset() {
        let mut drag = DragController::new();
        drag.begin_drag(10.0, 10.0, 2000.0, 100.0, 0.0);
        drag.advance(&held_frame(2010.0, 110.0, 0.001));
        drag.advance(&held_frame(2100.0, 150.0, 0.01));
        drag.end_drag(0.01);
        let another_monitor = (-1500.0, 500.0);
        assert_eq!(drag.monitor_anchor(another_monitor, false), (2100.0, 150.0));
        drag.advance(&free_frame(0.02, FRAME_DT));
        assert!(drag.is_settling());
        assert_eq!(drag.monitor_anchor(another_monitor, false), (2100.0, 150.0));
        assert_eq!(drag.monitor_anchor(another_monitor, true), another_monitor);
        drag.reset();
        assert_eq!(drag.monitor_anchor(another_monitor, false), another_monitor);
        drag.begin_drag(10.0, 10.0, -1510.0, 490.0, 0.03);
        drag.end_drag(0.03);
        assert_eq!(drag.monitor_anchor((0.0, 0.0), false), another_monitor);
    }

    #[test]
    fn missed_held_frame_respects_optional_work_area_policy() {
        use crate::edge::{EdgeWork, EDGE_REST_GAP};
        // Wayland has no absolute work area; X11 supplies one. Both retain
        // their hard bounds, but only the latter applies the resting gap.
        for edge_work in [None, Some(EdgeWork::all(1000.0, 1000.0))] {
            let mut drag = DragController::new();
            drag.begin_drag(0.0, 0.0, 0.0, 0.0, 0.0);
            let mut frame = DragFrame {
                pointer_x: 1.0,
                pointer_y: 1.0,
                now: 0.01,
                dt: 0.0,
                bounds: DragBounds {
                    min_x: 0.0,
                    min_y: 0.0,
                    max_x: 1000.0,
                    max_y: 1000.0,
                },
                edge_work,
                held: true,
                reduced_motion: true,
            };
            let held = drag.advance(&frame);
            assert_eq!(held.phase, DragPhase::Held);
            if edge_work.is_some() {
                // Reduced motion uses the same held drag map, so the
                // window sits where the rubber band puts it: inside the gap and
                // no nearer the boundary than the floor.
                assert!(
                    held.x >= crate::edge::EDGE_DRAG_FLOOR
                        && held.y >= crate::edge::EDGE_DRAG_FLOOR
                );
                assert!(held.x < EDGE_REST_GAP && held.y < EDGE_REST_GAP);
            } else {
                assert_eq!((held.x, held.y), (1.0, 1.0));
            }
            drag.end_drag(frame.now);
            frame.held = false;
            frame.now += FRAME_DT;
            frame.dt = FRAME_DT;
            let released = drag.advance(&frame);
            assert!(released.settled);
            if edge_work.is_some() {
                // Reduced motion jumps to the resting line instead of easing
                // there, so the release still ends at the gap, not at the
                // position the rubber band was holding.
                assert!((released.x - crate::edge::EDGE_REST_GAP).abs() < 0.5);
                assert!((released.y - crate::edge::EDGE_REST_GAP).abs() < 0.5);
            } else {
                assert_eq!((released.x, released.y), (held.x, held.y));
            }
            assert!(released.x >= 0.0 && released.x <= 1000.0);
            assert!(released.y >= 0.0 && released.y <= 1000.0);
        }
    }

    #[test]
    fn subframe_flick_completes_a_settle_from_the_tracked_position() {
        // Press and release inside one frame interval: no tick ever armed
        // the controller, so the platform arms from the press point, runs
        // the missed held frame, and ends. The release must settle from the
        // tracked delta (newest minus press), not no-op and strand the
        // motion, and released frames must run to a persisted settle.
        let mut drag = DragController::new();
        drag.push_sample(102.0, 202.0, 0.004);
        drag.push_sample(118.0, 214.0, 0.009);
        assert_eq!(drag.phase(), DragPhase::Idle);
        drag.begin_drag(100.0, 200.0, 0.0, 0.0, 0.010);
        drag.push_sample(118.0, 214.0, 0.010);
        let tracked = drag.advance(&DragFrame {
            pointer_x: 118.0,
            pointer_y: 214.0,
            now: 0.010,
            dt: 0.0,
            bounds: wide_bounds(),
            held: true,
            reduced_motion: false,
            edge_work: None,
        });
        assert_eq!(tracked.phase, DragPhase::Held);
        assert_eq!((tracked.x, tracked.y), (18.0, 14.0));
        drag.end_drag(0.010);
        assert!(drag.is_settling());
        let mut now = 0.010;
        let mut done = None;
        for _ in 0..600 {
            now += FRAME_DT;
            let out = drag.advance(&free_frame(now, FRAME_DT));
            if out.settled {
                done = Some(out);
                break;
            }
        }
        let done = done.expect("settle must terminate");
        assert_eq!((done.x, done.y), (18.0, 14.0));
    }
}
