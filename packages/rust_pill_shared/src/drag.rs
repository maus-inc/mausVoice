//! Native drag-motion controller shared by the three pill renderers.
//!
//! Platforms feed the same inputs each frame: the newest pointer position, the
//! elapsed time, and the allowed range for the window top-left from the monitor work
//! area. The controller answers with the window position for that frame.
//!
//! While held, the window tracks the pointer 1:1, so the pill cannot trail the cursor.
//! Two things can still move it off that track, and both are stated as maps or curtains
//! rather than as trailing motion:
//!
//! * The drag map in [`crate::edge::drag_point`] is position-only -- a function of the
//!   pointer, the bounds and the work area. The same pointer position therefore resolves
//!   to the same origin however the pointer got there, and it never runs ahead of or
//!   behind the map.
//! * After a dwell against an exposed edge, the window eases from the drag map out to the
//!   resting map. That is the one time-dependent term inside a held drag, and it is a
//!   spring: it continues while the button is down, against a target that only becomes
//!   non-zero once the pointer has been still for [`EDGE_DWELL`]. It gives the edge back
//!   rather than tracking the pointer, so it is not a lag in the pointer's path: the
//!   moment the hand moves the target returns to zero and the displacement decays.
//!
//! Spring motion proper -- the release settle -- starts on release. Platforms own the
//! work-area bounds, applying the output and persisting the drop; this module owns
//! samples, release velocity and settle physics, so all three pills move identically and
//! stay testable without a display.
//!
//! Where a drag may *start* is not shared and the three disagree. GTK gates on the
//! painted rect, whose height is 6 px when collapsed. Windows and macOS gate on
//! `PILL_AREA_HEIGHT`, 48.0, measured up from the bottom of an 86 px window, so about
//! 36 px of transparent window above the pill arms a long-press drag. Neither is
//! obviously wrong, and the difference predates this branch, but they cannot both be
//! the intent. Unifying it is a UX decision rather than a refactor -- shrinking the band
//! makes Windows and macOS harder to grab, widening GTK's makes clicks on empty space
//! start a drag -- and it is left open here because this is the file a reader opens to
//! find out whether the three are meant to match.

use crate::edge::{
    drag_point, rest_point, DragRegion, EdgeMask, EdgeWork, MonitorRect, SeamTracker,
    EDGE_DRAG_FLOOR,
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

/// Discard a spring contribution when its originating side becomes an open seam.
fn clear_open_edge(value: &mut f64, velocity: &mut f64, min_exposed: bool, max_exposed: bool) {
    let side = if *value == 0.0 { *velocity } else { *value };
    if (side > 0.0 && !min_exposed) || (side < 0.0 && !max_exposed) {
        *value = 0.0;
        *velocity = 0.0;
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
    /// resting origin instead of gliding there, and a held drag places the
    /// window on the drag map without the edge spring.
    pub reduced_motion: bool,
    /// Work-area size for edge repulsion, if the platform knows it. `None`
    /// (or a dead size) keeps the existing hard clamp. See
    /// [`crate::edge::drag_point`].
    pub edge_work: Option<EdgeWork>,
}

/// Keep a held origin [`EDGE_DRAG_FLOOR`] off every exposed edge.
///
/// [`drag_point`] already does that, but only for a displacement *inside* the
/// map. The edge displacement is added after the map, so a value left over from
/// the opposite side of the work area arrives at the far edge with the wrong
/// sign and carries the window past the floor the map promised. That is a
/// transient -- the spring is carrying the value to zero -- but it is a
/// transient that visibly clips the pill against a boundary, so it is clamped
/// rather than argued about.
///
/// The clamp gives way when a range cannot hold a floor at both ends: there the
/// bounds clamp is the only answer, the same trade the resting map makes.
fn hold_off_the_boundary(
    x: f64,
    y: f64,
    bounds: (f64, f64, f64, f64),
    work: Option<EdgeWork>,
) -> (f64, f64) {
    let Some(work) = work.filter(EdgeWork::active) else {
        return (x, y);
    };
    let (min_x, min_y, max_x, max_y) = bounds;
    (
        floor_axis(x, min_x, max_x, work.edges.left, work.edges.right),
        floor_axis(y, min_y, max_y, work.edges.top, work.edges.bottom),
    )
}

fn floor_axis(pos: f64, min: f64, max: f64, ease_min: bool, ease_max: bool) -> f64 {
    if !pos.is_finite() || !min.is_finite() || !max.is_finite() || max <= min {
        return pos;
    }
    let lo = if ease_min { min + EDGE_DRAG_FLOOR } else { min };
    let hi = if ease_max { max - EDGE_DRAG_FLOOR } else { max };
    if lo > hi {
        return pos;
    }
    pos.clamp(lo, hi)
}

/// Keeps a displacement on the side of zero that its target is on, so the
/// spring can overshoot the resting line but never the drag map.
///
/// Signed at zero rather than floored there: a residue left from the left edge and a
/// residue left from the right need opposite signs, and the target says which side this
/// frame belongs to.
fn hold_outside_the_map(value: f64, target: f64) -> f64 {
    if target > 0.0 {
        value.max(0.0)
    } else if target < 0.0 {
        value.min(0.0)
    } else if value.is_finite() {
        // A zero target is the hand moving, not a side of the map. The
        // displacement keeps the sign it already has and the spring carries it
        // to zero from there, instead of snapping across on right and bottom
        // edges, where the give is negative.
        value
    } else {
        0.0
    }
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
/// How far the pointer may wander from where it stopped, in logical pixels, and still
/// count as resting there.
///
/// Stillness is containment, not speed. A hand on a mouse rattles by a pixel when it is
/// holding still, and a speed test has to choose between firing on that rattle and
/// ignoring a slow deliberate creep. A disc needs no history window and is frame-rate
/// independent because it is a distance.
///
/// One pixel is the measured compromise: a rattle stays inside it, so the return runs
/// instead of toggling every frame; a deliberate move leaves it in a couple of frames,
/// so the return cannot fire under a moving hand. A creep slower than about 6 px/s
/// cannot be told from a resting hand by any threshold, which is why the return is
/// cancellable.
const EDGE_STILL_RADIUS: f64 = 1.0;
/// How long the pointer has to rest inside [`EDGE_STILL_RADIUS`] before the
/// window eases back to the resting line. Long enough to read as intent rather
/// than lag, short enough that a drag parked against an edge settles before
/// the hand lets go.
const EDGE_DWELL: f64 = 0.16;
/// Stiffness of the spring that carries the edge displacement. It runs on the
/// displacement, not on the window position, so free tracking stays exactly
/// 1:1 and only the boundary has any give.
///
/// 140 is deliberately slower than Material 3's expressive springs. The travel
/// is six pixels, and a critically damped spring leaves its start at zero
/// velocity and peaks in the middle, so on this stiffness the window moves
/// 0.16px in the first frame, at most 0.43px in any frame, and lands 0.77s
/// after the dwell expires. Anything stiffer covered the same distance in
/// under half a second and read as a correction rather than as motion.
const EDGE_SPRING_STIFFNESS: f64 = 140.0;
/// The displacement spring snaps once it is this close to its target with this
/// little motion left, so it cannot ease asymptotically forever.
const EDGE_SNAP_PX: f64 = 0.05;
const EDGE_SNAP_SPEED: f64 = 0.5;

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
    settle_elapsed: f64,
    seam_tracker: SeamTracker,
    /// Displacement between the drag map and the resting line, in px, and its
    /// velocity. The window is `drag_point(pointer - grab) + edge`, so free
    /// tracking stays exact and the boundary is the only thing with motion in
    /// it. Zero or the sign of the resting line, never across the map.
    edge_x: f64,
    edge_y: f64,
    edge_vx: f64,
    edge_vy: f64,
    /// Frame time of the last pointer movement worth the name.
    last_move: f64,
    /// Where the pointer was resting, the centre of the stillness disc.
    still_x: f64,
    still_y: f64,
    /// Launch velocity the release settle starts from: the pointer's velocity
    /// plus whatever the displacement was doing at the moment of release.
    launch_vx: f64,
    launch_vy: f64,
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
            settle_elapsed: 0.0,
            seam_tracker: SeamTracker::default(),
            edge_x: 0.0,
            edge_y: 0.0,
            edge_vx: 0.0,
            edge_vy: 0.0,
            last_move: 0.0,
            still_x: 0.0,
            still_y: 0.0,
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
        self.sample_len = 0;
        self.release_anchor = None;
        self.release_vx = 0.0;
        self.release_vy = 0.0;
        self.settle_target = None;
        self.settle_elapsed = 0.0;
        self.seam_tracker.reset();
        self.edge_x = 0.0;
        self.edge_y = 0.0;
        self.edge_vx = 0.0;
        self.edge_vy = 0.0;
        self.last_move = 0.0;
        self.still_x = 0.0;
        self.still_y = 0.0;
        self.launch_vx = 0.0;
        self.launch_vy = 0.0;
    }

    /// Arm a drag. The grab offset is the pointer position minus the window
    /// origin at the arm moment; holding it fixed keeps the grabbed point
    /// under the cursor. Arming mid-settle cancels the settle immediately, so
    /// a new drag never fights the previous release.
    pub fn begin_drag(
        &mut self,
        grab_dx: f64,
        grab_dy: f64,
        window_x: f64,
        window_y: f64,
        now: f64,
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
        self.window_x = window_x;
        self.window_y = window_y;
        self.sample_len = 0;
        self.release_anchor = None;
        self.release_vx = 0.0;
        self.release_vy = 0.0;
        self.settle_target = None;
        self.settle_elapsed = 0.0;
        // A new gesture starts with no stored displacement: the window is
        // wherever the grab put it, and the field grows from there.
        self.edge_x = 0.0;
        self.edge_y = 0.0;
        self.edge_vx = 0.0;
        self.edge_vy = 0.0;
        self.last_move = if now.is_finite() { now } else { 0.0 };
        // The stillness disc starts where the press landed, which is the
        // window origin plus the latched grab offset.
        self.still_x = window_x + grab_dx;
        self.still_y = window_y + grab_dy;
        self.launch_vx = 0.0;
        self.launch_vy = 0.0;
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
        // The window's velocity at release is the pointer's plus whatever the
        // displacement was doing. A release that interrupts a return carries
        // the return into the settle; taking only the pointer's velocity stops
        // the window dead on the release frame and starts the same travel again
        // from rest, which reads as a hiccup at the boundary.
        let (launch_vx, launch_vy) = (vx + self.edge_vx, vy + self.edge_vy);
        self.release_anchor = Some(if self.sample_len > 0 {
            let sample = self.samples[self.sample_len - 1];
            (sample.x, sample.y)
        } else {
            (self.window_x + self.grab_dx, self.window_y + self.grab_dy)
        });
        // The displacement itself is dropped, because the settle owns the window
        // from here and keeping both would integrate the same travel twice. Its
        // velocity survives as the settle's launch, above, while the glide below
        // still measures the hand.
        self.edge_x = 0.0;
        self.edge_y = 0.0;
        self.edge_vx = 0.0;
        self.edge_vy = 0.0;
        self.release_vx = vx;
        self.release_vy = vy;
        self.launch_vx = launch_vx;
        self.launch_vy = launch_vy;
        self.settle_x = self.window_x;
        self.settle_y = self.window_y;
        self.settle_vx = launch_vx;
        self.settle_vy = launch_vy;
        self.settle_target = None;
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
        // The hand is still while it stays inside the disc around the point it
        // came to rest at. Anything further re-centres the disc and restarts
        // the dwell, so the return is only ever timed from the last real move.
        if frame.held && frame.pointer_x.is_finite() && frame.pointer_y.is_finite() {
            let drift = (frame.pointer_x - self.still_x).hypot(frame.pointer_y - self.still_y);
            if drift > EDGE_STILL_RADIUS {
                self.still_x = frame.pointer_x;
                self.still_y = frame.pointer_y;
                self.last_move = frame.now;
            }
        }

        match self.phase {
            DragPhase::Idle => {
                if frame.held {
                    // A platform that feeds held frames without arming first
                    // still tracks; the grab offset stays whatever was latched
                    // (zero until the first begin_drag).
                    self.seam_tracker.reset();
                    self.phase = DragPhase::Held;
                    // A fresh press is a fresh stillness clock. The previous
                    // gesture's clock is long expired, so without this the dwell
                    // would already be up on the first held frame and the return
                    // would start before the hand had come to rest.
                    self.last_move = frame.now;
                    if frame.pointer_x.is_finite() && frame.pointer_y.is_finite() {
                        self.still_x = frame.pointer_x;
                        self.still_y = frame.pointer_y;
                    }
                    return self.track_held(frame, dt);
                }
                self.stationary_output()
            }
            DragPhase::Held => {
                if frame.held {
                    self.track_held(frame, dt)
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
                    self.phase = DragPhase::Held;
                    self.settle_target = None;
                    // A fresh press is a fresh stillness clock, or the dwell
                    // would already be expired on the first held frame.
                    self.last_move = frame.now;
                    self.still_x = frame.pointer_x;
                    self.still_y = frame.pointer_y;
                    self.track_held(frame, dt)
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

    /// Direct tracking, a soft edge, and a spring that gives the edge back.
    ///
    /// The window follows the pointer exactly, minus the grab offset, with one
    /// correction: within [`crate::edge::EDGE_REST_GAP`] of an exposed edge the drag map
    /// places it, letting it travel to [`crate::edge::EDGE_DRAG_FLOOR`] and no nearer. The
    /// map is the constraint, so the window cannot cross the floor however fast the hand
    /// moves, and it leaves the resting line with slope one so the handover has no kink.
    ///
    /// `edge_x`/`edge_y` is a spring-carried displacement that only moves the window away
    /// from the boundary. While the hand moves its target is zero, so free dragging stays
    /// frame-exact; after [`EDGE_DWELL`] still it becomes the distance from the drag map to
    /// the resting map and the window eases onto the line. Moving again decays the
    /// displacement rather than snapping it, which is what makes the pull feel magnetic
    /// instead of sticky.
    ///
    /// A work area that changes under the drag moves the window in one step, because a
    /// window that is off-screen cannot be animated and the final clamp outranks any
    /// easing. Monitor handovers widen the bounds rather than narrowing them.
    fn track_held(&mut self, frame: &DragFrame, dt: f64) -> DragOutput {
        let mut requested = (f64::NAN, f64::NAN);
        let (x, y) = if frame.pointer_x.is_finite() && frame.pointer_y.is_finite() {
            let (cx, cy) = frame.bounds.clamp_point(
                frame.pointer_x - self.grab_dx,
                frame.pointer_y - self.grab_dy,
            );
            // The request is the pointer's origin before the drag map and
            // the edge spring have their say: edge pressure is the gap
            // between this and where the window could go, so it cannot be
            // read back from the applied origin.
            requested = (cx, cy);
            let bounds = frame.bounds;
            let boxed = (bounds.min_x, bounds.min_y, bounds.max_x, bounds.max_y);
            let (mx, my) = drag_point(cx, cy, boxed, frame.edge_work);

            // No edge work, no displacement: `drag_point` already returns the
            // hard-clamped request in that case, and the map is the constraint, so
            // a displacement retained from an edge the frame no longer reports
            // would be added on top of a map that never allowed it -- the window
            // trailing the pointer on a frame that asked for hard-clamp tracking
            // only. Cleared here rather than decayed because there is no edge left
            // for it to give back to; ending a dwell against a live edge still
            // eases, which is the decay below.
            if let Some(work) = frame.edge_work.filter(|work| work.active()) {
                // Positive displacement pushes away from a minimum edge, negative
                // from a maximum edge. If that edge has opened into a monitor seam,
                // its spring can no longer move the held pill or seed release speed.
                // A zero value can still have velocity, whose sign names its side.
                clear_open_edge(
                    &mut self.edge_x,
                    &mut self.edge_vx,
                    work.edges.left,
                    work.edges.right,
                );
                clear_open_edge(
                    &mut self.edge_y,
                    &mut self.edge_vy,
                    work.edges.top,
                    work.edges.bottom,
                );
            } else {
                self.edge_x = 0.0;
                self.edge_y = 0.0;
                self.edge_vx = 0.0;
                self.edge_vy = 0.0;
            }
            let (tx, ty) = if frame.reduced_motion {
                (0.0, 0.0)
            } else if frame.now - self.last_move >= EDGE_DWELL {
                let (rx, ry) = rest_point(cx, cy, boxed, frame.edge_work);
                (rx - mx, ry - my)
            } else {
                (0.0, 0.0)
            };
            self.advance_edge_spring((tx, ty), dt, frame.reduced_motion);
            // The displacement may only move the window away from the
            // boundary, so it never crosses zero: zero is the drag map, and the
            // map is the constraint. On the left and top edges that means a
            // floor at zero; on the right and bottom, a ceiling.
            //
            // A zero target is the hand leaving, not a side of the map, and the
            // residue is still added for the frames the spring takes to decay --
            // so the window trails the pointer by a few pixels as it releases.
            // That is the same give the press has on the way in, and removing it
            // would snap the pill's position to the pointer the instant the hand
            // left the edge, which reads as a jump after a deliberate push. It is
            // deliberate here, not an oversight of `hold_outside_the_map`.
            let ex = hold_outside_the_map(self.edge_x, tx);
            let ey = hold_outside_the_map(self.edge_y, ty);
            let (x, y) = frame.bounds.clamp_point(mx + ex, my + ey);
            hold_off_the_boundary(x, y, boxed, frame.edge_work)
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

    /// Ease the edge displacement toward `target`, snapping when it is close.
    ///
    /// Split out of `track_held` so the held-tracking path reads as the sequence
    /// of decisions it is -- where the request points, what displacement it earns,
    /// how far that has eased -- rather than carrying the spring's own arithmetic
    /// inline. The behaviour is unchanged: reduced motion assigns, a displacement
    /// already at rest on its target is left alone rather than re-integrated, and
    /// the snap needs both a small distance and a small speed so a fast pass
    /// through the target does not land as though it had settled.
    fn advance_edge_spring(&mut self, target: (f64, f64), dt: f64, reduced_motion: bool) {
        let (tx, ty) = target;
        if reduced_motion {
            self.edge_x = tx;
            self.edge_y = ty;
            self.edge_vx = 0.0;
            self.edge_vy = 0.0;
            return;
        }
        // Already resting on the target: integrating would move it off for a
        // frame and then back, which is a visible twitch on a pill that is
        // supposed to be still.
        if self.edge_x == tx && self.edge_y == ty && self.edge_vx == 0.0 && self.edge_vy == 0.0 {
            return;
        }
        let (ex, evx) = crate::spring::spring_integrate(
            self.edge_x,
            self.edge_vx,
            tx,
            EDGE_SPRING_STIFFNESS,
            dt,
        );
        let (ey, evy) = crate::spring::spring_integrate(
            self.edge_y,
            self.edge_vy,
            ty,
            EDGE_SPRING_STIFFNESS,
            dt,
        );
        let close_x = (ex - tx).abs() < EDGE_SNAP_PX && evx.abs() < EDGE_SNAP_SPEED;
        let close_y = (ey - ty).abs() < EDGE_SNAP_PX && evy.abs() < EDGE_SNAP_SPEED;
        self.edge_x = if close_x { tx } else { ex };
        self.edge_y = if close_y { ty } else { ey };
        self.edge_vx = if close_x { 0.0 } else { evx };
        self.edge_vy = if close_y { 0.0 } else { evy };
    }

    /// One frame of the release settle: a critically damped spring toward the
    /// glide target, integrated in substeps. Launch velocity is bounded to
    /// approach the clamped target without overshooting it.
    fn track_settle(&mut self, frame: &DragFrame, dt: f64) -> DragOutput {
        let speed = (self.release_vx * self.release_vx + self.release_vy * self.release_vy).sqrt();
        let (tx, ty) = match self.settle_target {
            Some((tx, ty)) => frame.bounds.clamp_point(tx, ty),
            None => {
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
                let correction = (mapped.0 - raw.0, mapped.1 - raw.1);
                let budget = (SETTLE_MAX_GLIDE - correction.0.hypot(correction.1)).max(0.0);
                let glide = (raw.0 - self.settle_x, raw.1 - self.settle_y);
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
                let mapped = rest_point(
                    self.settle_x + glide.0,
                    self.settle_y + glide.1,
                    (bounds.min_x, bounds.min_y, bounds.max_x, bounds.max_y),
                    frame.edge_work,
                );
                let clamped = frame.bounds.clamp_point(mapped.0, mapped.1);
                self.settle_target = Some(clamped);
                // Critical damping alone cannot prevent overshoot when the
                // launch velocity exceeds the distance remaining to the cap.
                let room_x = clamped.0 - self.settle_x;
                let room_y = clamped.1 - self.settle_y;
                self.settle_vx = bounded_launch_velocity(self.launch_vx, room_x);
                self.settle_vy = bounded_launch_velocity(self.launch_vy, room_y);
                clamped
            }
        };

        if frame.reduced_motion {
            // The destination is already mapped to the resting gap.
            self.window_x = tx;
            self.window_y = ty;
            self.phase = DragPhase::Idle;
            self.settle_target = None;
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

    const FRAME_DT: f64 = 1.0 / 60.0;

    /// Reduced motion assigns the displacement rather than easing to it.
    ///
    /// The preference exists to remove the elastic behaviour, so a displacement
    /// that springs into place is the one thing it must not do. Speed goes to
    /// zero with it: a leftover velocity would carry the window past the target
    /// on the next frame even though nothing was integrated.
    #[test]
    fn reduced_motion_assigns_the_edge_displacement_without_springing() {
        let mut drag = DragController::new();
        drag.edge_x = 4.0;
        drag.edge_vx = -12.0;
        drag.advance_edge_spring((9.0, -3.0), FRAME_DT, true);
        assert_eq!((drag.edge_x, drag.edge_y), (9.0, -3.0));
        assert_eq!((drag.edge_vx, drag.edge_vy), (0.0, 0.0));
    }

    /// A displacement already resting on its target is not integrated again.
    ///
    /// The guard is what keeps a stationary pill stationary: integrating a
    /// settled spring moves it a fraction of a pixel off the target and back on
    /// the next frame, which the eye reads as a twitch on a window that is
    /// supposed to be held still against the edge.
    #[test]
    fn a_settled_displacement_is_left_alone() {
        let mut drag = DragController::new();
        drag.edge_x = 5.0;
        drag.edge_y = -2.0;
        drag.edge_vx = 0.0;
        drag.edge_vy = 0.0;
        drag.advance_edge_spring((5.0, -2.0), FRAME_DT, false);
        assert_eq!((drag.edge_x, drag.edge_y), (5.0, -2.0));
        assert_eq!((drag.edge_vx, drag.edge_vy), (0.0, 0.0));
    }

    /// A moving displacement lands exactly on its target and stops.
    ///
    /// The snap needs a small distance *and* a small speed, so this also pins the
    /// half a naive `abs()`-only check would miss: a fast pass through the target
    /// must not be recorded as settled, or the window stops mid-flight and the
    /// displacement is left where the pointer no longer is.
    #[test]
    fn a_displacement_closes_on_its_target_and_stops() {
        let mut drag = DragController::new();
        drag.edge_vx = 0.0;
        drag.edge_vy = 0.0;
        for _ in 0..600 {
            drag.advance_edge_spring((20.0, 0.0), FRAME_DT, false);
        }
        assert_eq!((drag.edge_x, drag.edge_y), (20.0, 0.0));
        assert_eq!((drag.edge_vx, drag.edge_vy), (0.0, 0.0));
    }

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
    fn opening_one_edge_clears_only_its_held_displacement() {
        // Exercise all four sides through a real dwell, not hand-seeded spring state.
        for (side, pointer) in [
            (0, (0.0, 400.0)),
            (1, (1000.0, 400.0)),
            (2, (500.0, 0.0)),
            (3, (500.0, 800.0)),
        ] {
            let mut drag = DragController::new();
            drag.begin_drag(0.0, 0.0, pointer.0, pointer.1, 0.0);
            let mut frame = held_frame(pointer.0, pointer.1, 0.0);
            frame.bounds = DragBounds {
                min_x: 0.0,
                min_y: 0.0,
                max_x: 1000.0,
                max_y: 800.0,
            };
            frame.edge_work = Some(EdgeWork::all(1000.0, 800.0));
            for _ in 0..60 {
                frame.now += FRAME_DT;
                drag.advance(&frame);
            }
            let displacement = if side < 2 { drag.edge_x } else { drag.edge_y };
            assert!(
                displacement.abs() > 1.0,
                "fixture did not dwell at side {side}"
            );

            // Resuming movement at the still-exposed edge must retain the gradual
            // spring decay, rather than resetting every time the pointer moves.
            let mut still_exposed = drag.clone();
            let mut moving = frame;
            if side < 2 {
                moving.pointer_x += if side == 0 { 2.0 } else { -2.0 };
            } else {
                moving.pointer_y += if side == 2 { 2.0 } else { -2.0 };
            }
            moving.now += FRAME_DT;
            still_exposed.advance(&moving);
            let retained = if side < 2 {
                still_exposed.edge_x
            } else {
                still_exposed.edge_y
            };
            assert!(
                retained.abs() > 0.1,
                "an exposed edge should decay gradually"
            );

            let mut work = frame.edge_work.unwrap();
            match side {
                0 => work.edges.left = false,
                1 => work.edges.right = false,
                2 => work.edges.top = false,
                _ => work.edges.bottom = false,
            }
            frame.edge_work = Some(work);
            frame.now += FRAME_DT;
            let mapped =
                crate::edge::drag_point(pointer.0, pointer.1, boxed(&frame), frame.edge_work);
            let out = drag.advance(&frame);
            let actual = if side < 2 { out.x } else { out.y };
            let expected = if side < 2 { mapped.0 } else { mapped.1 };
            assert!(
                (actual - expected).abs() < 1e-9,
                "opening side {side} retained stale displacement: {actual} versus {expected}"
            );
            let (value, velocity) = if side < 2 {
                (drag.edge_x, drag.edge_vx)
            } else {
                (drag.edge_y, drag.edge_vy)
            };
            assert_eq!(
                (value, velocity),
                (0.0, 0.0),
                "the opened side cannot contribute a release velocity"
            );
        }

        // At a corner, opening the left side must not erase the top spring.
        let mut corner = DragController::new();
        corner.begin_drag(0.0, 0.0, 0.0, 0.0, 0.0);
        let mut frame = held_frame(0.0, 0.0, 0.0);
        frame.bounds = DragBounds {
            min_x: 0.0,
            min_y: 0.0,
            max_x: 1000.0,
            max_y: 800.0,
        };
        frame.edge_work = Some(EdgeWork::all(1000.0, 800.0));
        for _ in 0..60 {
            frame.now += FRAME_DT;
            corner.advance(&frame);
        }
        assert!(corner.edge_x > 1.0 && corner.edge_y > 1.0);
        let mut still_closed = corner.clone();
        frame.now += FRAME_DT;
        still_closed.advance(&frame);
        let mut work = frame.edge_work.unwrap();
        work.edges.left = false;
        frame.edge_work = Some(work);
        corner.advance(&frame);
        assert_eq!((corner.edge_x, corner.edge_vx), (0.0, 0.0));
        assert_eq!(
            (corner.edge_y, corner.edge_vy),
            (still_closed.edge_y, still_closed.edge_vy),
            "opening one edge must not discard the perpendicular spring"
        );

        // A spring exactly on the map can still carry release velocity.
        let (mut value, mut velocity) = (0.0, -2.0);
        clear_open_edge(&mut value, &mut velocity, true, false);
        assert_eq!((value, velocity), (0.0, 0.0));
    }

    #[test]
    fn a_dwell_on_one_edge_cannot_push_the_window_past_the_other() {
        // Dwell against the left edge, then take the pointer to the right edge.
        // The displacement the dwell built is positive (it moves the window
        // right, away from the left boundary); if it is carried across the work
        // area it adds to the right edge's map instead of subtracting from it,
        // and the window ends up inside the floor the map promised to keep.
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
    fn an_implicit_regrab_starts_its_own_dwell() {
        // A finished drag leaves the pointer where it stopped. A held frame that
        // arrives without `begin_drag` must time its own dwell; inheriting the
        // previous gesture's clock would start the return on the first frame.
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
        let mut now = 0.0;
        // Long enough for the dwell to start the return, short enough that the return is
        // still travelling when the drag ends. Forty frames let it finish, which put the
        // window exactly on the resting line -- and a settle with nowhere to go snaps on
        // its first frame, so the regrab then arrived at `Idle` rather than `Settling`.
        for _ in 0..14 {
            now += FRAME_DT;
            frame.now = now;
            drag.advance(&frame);
        }
        drag.end_drag(now);
        frame.held = false;
        // One free frame, not ninety. Ninety was 1.5s, so the settle had long finished
        // and the regrab below was reached from `Idle` -- while the reset this test is
        // about lives in the `Settling` arm. One frame leaves the controller mid-glide,
        // and the assert pins that so a tuning change that lets the settle finish first
        // fails here instead of quietly testing the wrong arm.
        //
        // The frame runs the full-motion path on purpose: `held_frame` leaves
        // `reduced_motion` false. Under the preference the settle assigns its destination
        // and is `Idle` on its first frame, which is a different path.
        for _ in 0..1 {
            now += FRAME_DT;
            frame.now = now;
            drag.advance(&frame);
        }
        assert!(
            drag.is_settling(),
            "the settle finished before the regrab, so this no longer reaches the \
             Settling arm it exists for"
        );
        frame.held = true;
        // Six frames is a tenth of a second, well inside the 0.16s dwell, and
        // long enough that an inherited clock has already carried the window a
        // visible distance toward the resting line.
        let mut out = None;
        for _ in 0..6 {
            now += FRAME_DT;
            frame.now = now;
            out = Some(drag.advance(&frame));
        }
        let out = out.expect("six held frames");
        let mapped = crate::edge::drag_point(0.0, 500.0, boxed(&frame), frame.edge_work).0;
        // The regrab now starts mid-glide, so the window is not *on* the map yet -- it
        // has to travel there across the frames it is held, which is the point. What an
        // inherited dwell would do is start the return again immediately: six frames is
        // 0.1s, inside the 0.16s dwell, so a clock that was not reset would already be
        // easing toward the resting line and land near `EDGE_REST_GAP` instead of the
        // map. Assert direction rather than exact equality: every held frame must move
        // the window *toward* the map (or hold it), never away from it.
        let crossed = out.x - mapped;
        assert!(
            crossed.abs() < 3.0,
            "the regrab inherited the old dwell: {mapped} became {} after 0.1s",
            out.x
        );
        assert!(
            out.x > mapped - 0.5,
            "the regrab ran the return again instead of holding the pointer's map: \
             mapped {mapped}, applied {}",
            out.x
        );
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
        // the hand in open space is the one thing a direct manipulation must
        // not do.
        let frames = sweep_to(900.0, 700.0, 3000.0, 40);
        let still = &frames[frames.len() - 40..];
        let first = still[0];
        for frame in still {
            assert_eq!(*frame, first, "the held pill moved under a still pointer");
        }
        assert_eq!(first.0, 700.0);
    }

    #[test]
    fn a_point_parked_in_the_band_eases_back_to_the_resting_line() {
        // The regression this test used to guard was speed-dependent drift:
        // the field compressed its pull by the pointer's speed, so a pill held
        // still slid from 3px to 12px inside the work area with no pointer
        // motion at all. That drift is gone, and the return is now deliberate:
        // a pointer parked inside the band hands the window back to the
        // resting line once it has been still for the dwell, and it arrives
        // there once and stays.
        let frames = sweep_to(300.0, -50.0, 3000.0, 90);
        let still = &frames[frames.len() - 90..];
        let mut previous = still[0].0;
        for frame in still {
            assert!(
                frame.0 >= previous - 1e-9,
                "the return to the resting line reversed: {previous} -> {}",
                frame.0
            );
            previous = frame.0;
        }
        let last = *still.last().unwrap();
        assert!(
            (last.0 - crate::edge::EDGE_REST_GAP).abs() < 0.05,
            "a pointer held past the edge rested at {}, not the resting gap",
            last.0
        );
        assert_eq!(
            still[still.len() - 1],
            still[still.len() - 2],
            "the window was still moving once it had settled"
        );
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
    fn the_grab_point_settles_onto_the_resting_map_without_overshooting() {
        // Inside the gap the drag map holds the pill nearer the edge than it
        // belongs. While the hand keeps moving that is the give; once the hand
        // stops, the displacement eases to zero and the pill lands on the
        // resting line. It must approach from one side: a spring that swings
        // past the line is a wobble under a still pointer.
        let pointer = 4.0;
        let frames = sweep_to(400.0, pointer, 1200.0, 60);
        let resting = crate::edge::rest_point(
            pointer,
            500.0,
            (0.0, 0.0, 1920.0, 1080.0),
            Some(EdgeWork::all(1920.0, 1080.0)),
        )
        .0;
        let offsets: Vec<f64> = frames[frames.len() - 60..]
            .iter()
            .map(|frame| pointer - frame.0)
            .collect();
        let settle = pointer - resting;
        for pair in offsets.windows(2) {
            let before = (pair[0] - settle).abs();
            let after = (pair[1] - settle).abs();
            assert!(
                after <= before + 0.05,
                "the grab offset moved away from the resting map: {} -> {}",
                pair[0],
                pair[1]
            );
        }
        let last = offsets[offsets.len() - 1];
        assert!(
            (last - settle).abs() < 1e-3,
            "the pill settled at an offset of {last}, not the resting map of {settle}"
        );
        assert!(
            (offsets[0] - settle).abs() > 1.0,
            "the sweep should leave a displacement for the dwell to give back"
        );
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
    fn the_edge_settles_near_the_boundary_then_the_dwell_gives_it_back() {
        let (mut drag, mut frame) = edge_controller();
        let mut now = 0.0;
        // A slow drag to the boundary, slow enough that the map is what the
        // window shows at every frame.
        let mut parked = 0.0;
        while frame.pointer_x > 0.0 {
            now += FRAME_DT;
            frame.now = now;
            frame.pointer_x = (frame.pointer_x - 4.0).max(0.0);
            parked = drag.advance(&frame).x;
        }
        assert!(
            parked < crate::edge::EDGE_DRAG_FLOOR + 0.5,
            "the window did not travel to the boundary: {parked}"
        );

        // Short of the dwell it still sits there.
        for _ in 0..((EDGE_DWELL - 0.05) * 60.0) as usize {
            now += FRAME_DT;
            frame.now = now;
            drag.advance(&frame);
        }
        now += FRAME_DT;
        frame.now = now;
        let before = drag.advance(&frame).x;
        assert!(
            (before - parked).abs() < 0.6,
            "the return started before the dwell: {parked} -> {before}"
        );

        // Past the dwell it eases back without reversing, over a length of
        // time a person can see: a jump to the line is not a return, and a
        // return that takes over a second is a stall. At the 140 stiffness
        // this runs on, the travel is 46 frames.
        let mut last = before;
        let mut frames_to_the_line = None;
        for step in 0..120 {
            now += FRAME_DT;
            frame.now = now;
            let x = drag.advance(&frame).x;
            assert!(x >= last - 0.1, "the return reversed at {x}");
            last = x;
            if frames_to_the_line.is_none() && (x - crate::edge::EDGE_REST_GAP).abs() < 0.5 {
                frames_to_the_line = Some(step + 1);
            }
        }
        let frames = frames_to_the_line.expect("the window never reached the resting line");
        assert!(
            (20..=70).contains(&frames),
            "the return took {frames} frames, which is {}",
            if frames < 20 { "a jump" } else { "a stall" }
        );
        assert!(
            (last - crate::edge::EDGE_REST_GAP).abs() < 0.5,
            "the window did not ease back onto the resting line: {parked} -> {last}"
        );
    }

    /// How far the window trails the pointer after a dwell ends and the hand leaves.
    ///
    /// The residue is deliberate -- see the comment on `hold_outside_the_map` in
    /// `track_held` -- but "a few pixels as it releases" is a claim about a number, so
    /// measure it instead of asserting the shape of the code. The dwell parks the
    /// window on the resting line, then one frame moves the request to open space. What
    /// the pointer does not explain is the trail, and this pins it to a bound a person
    /// would not see.
    #[test]
    fn leaving_a_rested_edge_trails_the_pointer_by_a_few_pixels() {
        let (mut drag, mut frame) = edge_controller();
        let mut now = drag_to_the_edge(&mut drag, &mut frame);
        // Let the dwell hand the window back to the resting line.
        for _ in 0..90 {
            now += FRAME_DT;
            frame.now = now;
            drag.advance(&frame);
        }
        let rested = drag.advance(&frame).x;
        // One frame later the request is far into open space, well clear of the band.
        now += FRAME_DT;
        frame.now = now;
        frame.pointer_x = 700.0;
        let first = drag.advance(&frame).x;
        let map = 700.0 - drag.grab_offset().0;
        let trail = (map - first).abs();
        // Measured at this head: 5.6px. The bound is loose enough not to break on a
        // tuning change and tight enough to fail if the residue ever stops decaying and
        // becomes a lasting offset between the window and the pointer.
        assert!(
            (3.0..8.0).contains(&trail),
            "the window trailed the pointer by {trail}px on the first open-space frame \
             (rested {rested}, mapped {map}, applied {first})"
        );
        // And it is gone rather than left behind: a still pointer settles onto the map.
        for _ in 0..90 {
            now += FRAME_DT;
            frame.now = now;
            drag.advance(&frame);
        }
        let settled = drag.advance(&frame).x;
        assert!(
            (settled - map).abs() < 0.5,
            "the trail never decayed: mapped {map}, applied {settled}"
        );
    }

    #[test]
    fn moving_again_takes_the_displacement_back() {
        // The pull is magnetic, not sticky: after the dwell has given the
        // window back, movement hands it to the drag map again, so a drag taken
        // away and back to the boundary is nearer the edge than the resting
        // line alone would allow.
        let (mut drag, mut frame) = edge_controller();
        let mut now = drag_to_the_edge(&mut drag, &mut frame);
        let mut rested = 0.0;
        for _ in 0..60 {
            now += FRAME_DT;
            frame.now = now;
            rested = drag.advance(&frame).x;
        }
        assert!(
            (rested - crate::edge::EDGE_REST_GAP).abs() < 0.5,
            "the dwell did not return the window: {rested}"
        );

        // Away, then back to the boundary with the hand still moving.
        for step in 1..=40 {
            now += FRAME_DT;
            frame.now = now;
            frame.pointer_x = step as f64 * 2.0;
            drag.advance(&frame);
        }
        let mut after = rested;
        while frame.pointer_x > 0.0 {
            now += FRAME_DT;
            frame.now = now;
            frame.pointer_x = (frame.pointer_x - 4.0).max(0.0);
            after = drag.advance(&frame).x;
        }
        assert!(
            after < rested - 2.0,
            "a moving hand left the window parked on the resting line: {rested} -> {after}"
        );
        assert!(
            after >= crate::edge::EDGE_DRAG_FLOOR,
            "the window went past the floor: {after}"
        );
    }

    #[test]
    fn the_dwell_return_does_not_depend_on_the_frame_rate() {
        let run = |hz: f64| -> f64 {
            let (mut drag, mut frame) = edge_controller();
            frame.dt = 1.0 / hz;
            let mut now = 0.0;
            // The same speed in pixels per second, not per frame.
            let speed = 400.0;
            while frame.pointer_x > 0.0 {
                now += frame.dt;
                frame.now = now;
                frame.pointer_x = (frame.pointer_x - speed * frame.dt).max(0.0);
                drag.advance(&frame);
            }
            let mut last = 0.0;
            for _ in 0..(0.4 * hz) as usize {
                now += frame.dt;
                frame.now = now;
                last = drag.advance(&frame).x;
            }
            last
        };
        let sixty = run(60.0);
        let one_twenty = run(120.0);
        assert!(
            (sixty - one_twenty).abs() < 0.5,
            "the same second of gesture landed at {sixty} and {one_twenty}"
        );
    }

    #[test]
    fn a_resting_hand_does_not_twitch_the_return() {
        // A hand holding a mouse still rattles by a fraction of a pixel. Under a
        // per-frame distance test that rattle crosses the threshold every other
        // frame, the target flips between the drag map and the resting line, and
        // the window twitches. Stillness is a disc now, so the return runs once
        // and the rattle never leaves it.
        let (mut drag, mut frame) = edge_controller();
        let mut now = drag_to_the_edge(&mut drag, &mut frame);
        let mut xs = Vec::new();
        for step in 0..180 {
            now += FRAME_DT;
            frame.now = now;
            frame.pointer_x = if step % 2 == 0 { 0.4 } else { 0.0 };
            xs.push(drag.advance(&frame).x);
        }
        let mut low = f64::INFINITY;
        let mut high = f64::NEG_INFINITY;
        for x in &xs[60..] {
            low = low.min(*x);
            high = high.max(*x);
        }
        assert!(
            (high - crate::edge::EDGE_REST_GAP).abs() < 0.25,
            "the rattle stopped the return: the window sat at {high}"
        );
        assert!(
            high - low < 0.25,
            "the window twitched between {low} and {high} under a hand that had not moved"
        );
    }

    #[test]
    fn a_hand_that_keeps_moving_keeps_the_window() {
        // After a return has run, a hand that carries on moving takes the window
        // back out to the drag map. It lags while the displacement decays, which
        // is the magnetic catch-up, and it must end up with the grip rather than
        // parked on the line.
        let (mut drag, mut frame) = edge_controller();
        let mut now = drag_to_the_edge(&mut drag, &mut frame);
        for _ in 0..40 {
            now += FRAME_DT;
            frame.now = now;
            drag.advance(&frame);
        }
        let mut pointer = 0.0;
        let mut xs = Vec::new();
        for _ in 0..30 {
            now += FRAME_DT;
            frame.now = now;
            pointer += 20.0 * FRAME_DT;
            frame.pointer_x = pointer;
            xs.push(drag.advance(&frame).x);
        }
        let b = frame.bounds;
        let bounds = (b.min_x, b.min_y, b.max_x, b.max_y);
        let edges = Some(EdgeWork::all(1920.0, 1080.0));
        let (mapped, _) = crate::edge::drag_point(pointer, frame.pointer_y, bounds, edges);
        let out = *xs.last().expect("half a second of movement");
        assert!(
            (out - mapped).abs() < 1.0,
            "the window trailed the hand by {}px after half a second of movement",
            (out - mapped).abs()
        );
    }

    #[test]
    fn a_release_that_interrupts_the_return_keeps_the_motion() {
        // Releasing while the window is still easing home must continue that
        // motion. The settle takes the pointer's velocity, but the window's
        // velocity at that moment is the pointer plus the displacement, and
        // dropping the displacement stopped the window dead for a frame before
        // starting the same travel again from rest.
        let (mut drag, mut frame) = edge_controller();
        let mut now = drag_to_the_edge(&mut drag, &mut frame);
        // Fifteen frames in, the return is at its fastest and the hand has
        // been still for a quarter of a second, so the pointer's own velocity
        // is empty and only the displacement's can carry the settle.
        let mut before = drag.advance(&frame).x;
        for _ in 0..15 {
            now += FRAME_DT;
            frame.now = now;
            before = drag.advance(&frame).x;
        }
        now += FRAME_DT;
        frame.now = now;
        frame.held = false;
        let after = drag.advance(&frame).x;
        assert!(
            after > before,
            "the release reversed the return: {before} -> {after}"
        );
        // 0.426px with the handoff, 0.154px without it, measured at the
        // 140 stiffness the return now runs on.
        assert!(
            after - before >= 0.3,
            "the release stopped the window dead: {before} -> {after}"
        );
    }

    /// The return has to read as motion and not as a snap. The 700 stiffness
    /// this replaced covered the same distance in about a third of a second
    /// and moved the window 1.5px in a frame at 60Hz.
    #[test]
    fn the_return_is_slow_enough_to_read() {
        let (mut drag, mut frame) = edge_controller();
        let mut now = drag_to_the_edge(&mut drag, &mut frame);
        let mut previous = drag.advance(&frame).x;
        let mut largest: f64 = 0.0;
        let mut frames = 0;
        while frames < 120 {
            now += FRAME_DT;
            frame.now = now;
            let x = drag.advance(&frame).x;
            largest = largest.max((x - previous).abs());
            previous = x;
            frames += 1;
            if x >= crate::edge::EDGE_REST_GAP - 0.05 {
                break;
            }
        }
        // 46 frames and 0.427px on the shipped stiffness. The two bounds are
        // set where the rejected springs fail: 300 finishes in 35 frames and
        // moves 0.627px in one of them, 700 moves 1.5px.
        assert!(
            frames >= 20,
            "the return arrived in {frames} frames, which is too few to read"
        );
        assert!(
            largest <= 0.6,
            "a frame of the return moved {largest}px, more than the give should"
        );
    }

    /// The give on the right and bottom edges is negative, so a zero target
    /// must not flip it to the other side of the map: that is a one-frame snap
    /// instead of the spring easing the window back to the hand.
    #[test]
    fn a_moving_hand_does_not_snap_a_negative_give() {
        assert!(
            hold_outside_the_map(-3.0, 0.0) < -2.9,
            "the give snapped to zero"
        );
        assert!(
            hold_outside_the_map(3.0, 0.0) > 2.9,
            "the give snapped to zero"
        );
        assert!(
            hold_outside_the_map(-3.0, 1.0) > -0.1,
            "the give crossed the map"
        );
        assert!(
            hold_outside_the_map(3.0, -1.0) < 0.1,
            "the give crossed the map"
        );
    }

    /// A displacement that is not a number is dropped rather than carried into
    /// the window position, where every later frame would inherit it.
    #[test]
    fn a_non_finite_give_is_dropped() {
        assert!(
            hold_outside_the_map(f64::NAN, 0.0) == 0.0,
            "a NaN displacement reached the window"
        );
    }

    /// Runs the hand from where the rig starts to the screen boundary at
    /// 400px/s and returns the frame time it stopped at, so every test below
    /// starts its scenario at the same arrival.
    fn drag_to_the_edge(drag: &mut DragController, frame: &mut DragFrame) -> f64 {
        let mut now = 0.0;
        while frame.pointer_x > 0.0 {
            now += FRAME_DT;
            frame.now = now;
            frame.pointer_x = (frame.pointer_x - 4.0).max(0.0);
            drag.advance(frame);
        }
        now
    }

    /// Drags the pointer from `from` to `to` at about 4px a frame, then holds
    /// still for `hold` frames. Returns the window on arrival and at the end.
    fn drag_and_hold(from: (f64, f64), to: (f64, f64), hold: usize) -> ((f64, f64), (f64, f64)) {
        let mut drag = DragController::default();
        drag.begin_drag(0.0, 0.0, from.0, from.1, 0.0);
        let mut now = 0.0;
        let mut frame = DragFrame {
            pointer_x: from.0,
            pointer_y: from.1,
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
        let mut arrived = from;
        while (frame.pointer_x - to.0).hypot(frame.pointer_y - to.1) > 1e-9 {
            now += FRAME_DT;
            frame.now = now;
            let (dx, dy) = (to.0 - frame.pointer_x, to.1 - frame.pointer_y);
            let left = dx.hypot(dy);
            let step = 4.0_f64.min(left);
            frame.pointer_x += dx / left * step;
            frame.pointer_y += dy / left * step;
            let out = drag.advance(&frame);
            arrived = (out.x, out.y);
        }
        let mut end = arrived;
        for _ in 0..hold {
            now += FRAME_DT;
            frame.now = now;
            let out = drag.advance(&frame);
            end = (out.x, out.y);
        }
        (arrived, end)
    }

    /// All four edges give, and all four give back. The left and top edges
    /// move the window in the positive direction and the right and bottom
    /// edges in the negative, so a displacement that assumed "inward is
    /// positive" returned on two edges and did nothing on the other two.
    #[test]
    fn every_edge_gives_and_gives_back() {
        let cases = [
            (
                "left",
                (900.0, 540.0),
                (0.0, 540.0),
                crate::edge::EDGE_REST_GAP,
            ),
            (
                "right",
                (900.0, 540.0),
                (1920.0, 540.0),
                1920.0 - crate::edge::EDGE_REST_GAP,
            ),
            (
                "top",
                (900.0, 540.0),
                (900.0, 0.0),
                crate::edge::EDGE_REST_GAP,
            ),
            (
                "bottom",
                (900.0, 540.0),
                (900.0, 1080.0),
                1080.0 - crate::edge::EDGE_REST_GAP,
            ),
        ];
        for (name, from, to, line) in cases {
            let (arrived, end) = drag_and_hold(from, to, 90);
            let coordinate = |point: (f64, f64)| if to.1 == 540.0 { point.0 } else { point.1 };
            let held = coordinate(arrived);
            let settled = coordinate(end);
            assert!(
                (held - line).abs() > 5.0,
                "{name}: the window did not give way, sitting at {held} against a line at {line}"
            );
            assert!(
                (settled - line).abs() < 0.5,
                "{name}: the window did not give back, sitting at {settled} against a line at {line}"
            );
        }
    }

    #[test]
    fn a_corner_gives_back_on_both_axes() {
        let (arrived, end) = drag_and_hold((900.0, 540.0), (0.0, 0.0), 90);
        assert!(
            arrived.0 < crate::edge::EDGE_REST_GAP - 5.0
                && arrived.1 < crate::edge::EDGE_REST_GAP - 5.0,
            "the corner did not give way: {arrived:?}"
        );
        assert!(
            (end.0 - crate::edge::EDGE_REST_GAP).abs() < 0.5
                && (end.1 - crate::edge::EDGE_REST_GAP).abs() < 0.5,
            "the corner did not give back: {end:?}"
        );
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
                // Reduced motion places the drag map without a spring, so the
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
