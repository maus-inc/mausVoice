//! Environmental boundary influence shared by the three pill renderers.
//!
//! Issue #428 asks for the pill to react to the surfaces it meets, not only to the
//! monitor it sits on. [`crate::edge`] covers the monitor edge and [`crate::deform`]
//! the seam crossing; this module covers the application window underneath the pill.
//!
//! Position never changes here. The drag controller owns that and tracks the pointer
//! 1:1 while held, so the output is a squeeze along the crossed axis, a perpendicular
//! stretch, and two 0..1 emphasis channels the renderer spends on its own layers. The
//! native window and the saved position are untouched, and selection state never sees
//! it.
//!
//! Interaction keeps the undeformed layout rectangle, independently of the painted
//! silhouette. Boundary deformation changes neither hit geometry nor saved placement.
//! Reduced motion keeps static contact indication for borders and rings while removing
//! the elastic silhouette changes.
//!
//! The platforms differ only in where the window rectangle comes from and whether
//! they can supply one. A platform that cannot -- Wayland owns placement and exposes
//! no absolute window geometry -- passes `None` and gets [`WindowContact::NONE`].

use std::cell::Cell;

use crate::edge::MonitorRect;
use crate::spring::{spring_01, spring_signed};

/// Engagement depth that reaches full deformation, as a fraction of the
/// window's shorter side. The window is usually smaller than a display, so the
/// band is measured against the window rather than in the edge system's fixed
/// pixels ([`crate::edge::EDGE_REST_GAP`]).
pub const WINDOW_BAND_FRACTION: f64 = 0.05;

/// Floor for that band, in px, so a small utility window still has a usable
/// engagement range instead of a band that collapses to zero.
pub const WINDOW_MIN_BAND: f64 = 24.0;

/// How much of the band's approach produces a response before contact.
///
/// Issue #428 asks for a window boundary to be "subtle at a distance and more
/// noticeable near the boundary". The depth the contact reports is what has been
/// *crossed*, so by construction it is zero until the pill touches the line and the
/// pill could not react before it arrived. This is the fraction of the band in front of
/// the line over which the far edge starts to feel it, and [`WINDOW_PROXIMITY_CEIL`] is
/// how much of a full press that approach is worth at the moment of contact.
///
/// Six hundredths of a press at first touch ([`WINDOW_PROXIMITY_CEIL`]) is deliberately
/// below the threshold where the silhouette changes shape: the border and ring
/// brighten, and the shape only begins to give way as the pill actually crosses.
/// That keeps a window boundary from behaving like a hard monitor edge, which is the
/// line the issue draws.
pub const WINDOW_PROXIMITY_FRACTION: f64 = 0.5;

/// The most a full-band approach is worth, as a fraction of a full press.
pub const WINDOW_PROXIMITY_CEIL: f64 = 0.06;

/// The depth at which a held dent side is released to the side the contact now names.
///
/// Not exactly zero: the spring approaches its rest asymptotically, so waiting for a
/// literal 0 would keep the old side painted for as long as the new contact stays
/// pressed -- a side-to-side swap would never resolve. At this depth the old dent is a
/// few percent of a press, which is under the threshold where the silhouette visibly
/// changes shape, so handing over here is indistinguishable from a neutral crossing.
pub const SIDE_CROSSOVER_RELEASE: f64 = 0.02;

/// The depth the crossed arm starts from, so contact does not dim on arrival.
///
/// [`WINDOW_PROXIMITY_CEIL`] is what the approach arm reports at the limit, and the
/// crossed arm used to start from zero: a pill 0.1 px short of a window edge glowed at
/// 0.06 and dropped to 0.003 the frame it touched. Both arms meet here now. One
/// definition rather than two so the two axes and the approach ramp cannot drift apart.
fn approach_at_touch() -> f64 {
    WINDOW_PROXIMITY_CEIL
}

/// Peak squeeze along the axis whose edge is being crossed. Deliberately
/// smaller than [`crate::deform::CROSS_SQUEEZE`] (0.14): a monitor crossing is a
/// single impulse that decays, while this one is sustained for as long as the
/// pill straddles the edge, so the same peak would read as a much bigger event.
pub const WINDOW_SQUEEZE: f64 = 0.06;

/// Peak stretch on the perpendicular axis.
///
/// Same relationship to [`crate::deform::CROSS_STRETCH`] as the squeeze above,
/// with one correction measured on the pixels: at 0.04 the perpendicular axis
/// grew less than the pressed axis lost (0.06 x 32 against 0.04 x 120), so the
/// pill got *smaller* overall the harder it pressed. Total painted ink at full
/// contact came out below rest -- the resting pill was the loudest state -- which
/// is the opposite of what a press should say. At 0.07 the bulge on the short axis
/// pays for the squeeze on the long one and the press reads as the pill being
/// pushed rather than eaten.
pub const WINDOW_STRETCH: f64 = 0.07;

/// How much room an axis still has to bulge into, given how pressed it is.
///
/// `1` at rest and `0` at full engagement, continuous in between. The bulge a
/// pressed pill grows comes out of the axis that is *not* pressed; once that axis
/// takes a press of its own there is less room to give, so the taper is what makes
/// the handover read as the pill settling into the corner rather than losing a
/// dimension. Non-finite and negative depths mean no engagement at all, which is
/// the resting case rather than a reason to produce a `NaN` width.
pub(crate) fn free_axis(depth: f64) -> f64 {
    if !depth.is_finite() || depth <= 0.0 {
        1.0
    } else {
        (1.0 - depth).clamp(0.0, 1.0)
    }
}

/// Position a squeezed axis without abruptly moving an existing cross-axis bulge.
///
/// The squeeze is anchored at the far edge even for a small press. The bulge is
/// centred while this axis is free, then its anchor transitions with engagement.
/// Treating the whole rectangle as anchored as soon as `press > 0` jumps the
/// existing bulge by half its size. Derive the effective squeeze from the clamped
/// body extent so the far edge remains anchored even for sub-pixel layouts.
fn body_axis_origin(
    origin: f64,
    extent: f64,
    body: f64,
    bulge: f64,
    press: f64,
    toward: i8,
) -> f64 {
    let squeeze = extent + bulge - body;
    let centre = origin + (extent - body) / 2.0;
    centre + f64::from(toward.signum()) * (bulge * press - squeeze) / 2.0
}

/// How often a renderer re-reads the application window.
///
/// The query is an IPC round-trip to the window server -- on macOS
/// `CGWindowListCopyWindowInfo` walks every on-screen window, and Apple warns against
/// calling it frequently -- so it is deliberately not a per-frame cost. Two reads a
/// second is far slower than a window can be switched and far faster than a user
/// notices, and the shape still animates at frame rate because only the target comes
/// from the query.
///
/// The same value as [`crate::layout::LAYOUT_POLL_SECONDS`]: both answer "how often may
/// this process ask the window server a question it need not answer every frame", and
/// deriving one keeps them equal without a second number to notice. The drag case is
/// handled by [`BoundaryRig::invalidate`], not by a shorter interval.
pub const WINDOW_POLL_SECONDS: f64 = crate::layout::LAYOUT_POLL_SECONDS;

/// How often to re-read the window while the shape is still easing.
///
/// Faster than the parked interval but still not every frame: the query is an IPC
/// round trip, and the spring needs about a third of a second to settle, so a second
/// measurement partway through is enough to keep it fed. Applies only while something
/// is moving -- see [`BoundaryRig::is_due`].
pub const WINDOW_POLL_SECONDS_ANIMATING: f64 = 0.1;

/// How far the pill may move before a measurement is treated as describing somewhere
/// it is no longer. Half a pill: large enough that a clamp or a window manager nudging
/// a toplevel never reads as a re-home.
pub const REHOME_SLOP_PX: f64 = 12.0;

/// Peak brightening of the pill's border at full contact, as a fraction of the
/// border's own alpha.
///
/// The "temporary lift" and "interaction tint" of the design are spent here
/// rather than as geometry: the pill brightens as it meets a window and does not
/// move, so nothing about the lift can become a position change by another name,
/// and all three renderers spend the same amount.
pub const WINDOW_BORDER_LIFT: f64 = 0.6;

/// Peak stroke width of the contact ring, in px, at full contact.
///
/// The ring is drawn inside the pill's own outline. A small dedicated width keeps
/// it reading as a contact highlight instead of as a second border.
pub const WINDOW_CONTACT_RING_PX: f64 = 1.5;

/// Alpha of the contact ring at full contact, multiplied by the depth.
///
/// This lives beside the lift it is coupled to, so the three renderers cannot
/// drift apart. They did: GTK carried 0.62 after the ring was measured, while
/// Windows and macOS still had 0.22 justified as "a softer second highlight".
/// That reasoning is measurably wrong. The ring sits inside a border that
/// brightens with the same contact, so a ring weaker than `BORDER_ALPHA *
/// WINDOW_BORDER_LIFT` -- about 0.48 at full press -- reads as a dark line, and a
/// full press came out with *less* total ink than rest (3353 against 3406): the
/// brighter border did not pay for the body the squeeze took away. A press must
/// never paint less than rest.
pub const CONTACT_RING_ALPHA: f64 = 0.62;

/// How far the pill has crossed the window's edges, each normalised to 0..1.
///
/// Two axes rather than one shape, because the axes are the integrated state:
/// the shape is derived from them every frame, so a change to
/// [`WINDOW_SQUEEZE`] or [`WINDOW_STRETCH`] is a paint decision and never has to
/// be re-tuned in the integrator.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct WindowContact {
    pub depth_x: f64,
    pub depth_y: f64,
    /// The direction the pill is pressed *toward*, as an axis sign: `+1` means
    /// "toward larger x", `-1` "toward smaller x", `0` none.
    ///
    /// It names the push, not the edge, and that is the distinction an earlier
    /// version of this comment got wrong: it called `-1` "the left edge", while
    /// `PRESS_LEFT` is the *right* edge -- meeting a window's right edge presses the
    /// pill leftwards. `horizontal_depth` and `EdgeContact::axes` both assign by
    /// direction, so anything reading this field must too.
    pub toward_x: i8,
    /// The same for the vertical axis: `+1` presses down, `-1` presses up.
    pub toward_y: i8,
}

/// The sign for "pressed toward larger x". This is the window's *left* edge (it
/// pushes the pill rightwards) and a screen's *left* edge, where the clamp refuses
/// further travel to the left.
pub const PRESS_RIGHT: i8 = 1;
/// Pressed toward smaller x: the window's right edge, or a screen's right edge.
pub const PRESS_LEFT: i8 = -1;
/// Pressed downward (toward larger y): the window's top edge.
pub const PRESS_BOTTOM: i8 = 1;
/// Pressed upward (toward smaller y): the window's bottom edge.
pub const PRESS_TOP: i8 = -1;

impl WindowContact {
    /// No engagement at all: the pill is round and nothing is emphasised.
    pub const NONE: Self = Self {
        depth_x: 0.0,
        depth_y: 0.0,
        toward_x: 0,
        toward_y: 0,
    };

    /// A contact with the two depths and no side named.
    ///
    /// Callers build contacts by hand far more often than they query for one, and
    /// the side is a refinement: naming none is the uniform, side-agnostic shape.
    pub const fn on_axes(depth_x: f64, depth_y: f64) -> Self {
        Self {
            depth_x,
            depth_y,
            toward_x: 0,
            toward_y: 0,
        }
    }

    /// Whether the pill has reached any window edge.
    pub fn engaged(&self) -> bool {
        self.depth_x > 0.0 || self.depth_y > 0.0
    }

    /// The paint state these depths produce.
    ///
    /// Squeezing one axis stretches the other by a smaller, paired constant, the
    /// same relationship [`crate::deform`] uses, so the shape reads as one
    /// material being pushed rather than as two independent scales. Both depths
    /// are clamped, so a caller that built a contact by hand cannot drive the
    /// shape outside its documented range.
    pub fn influence(&self) -> BoundaryInfluence {
        let x = self.depth_x.clamp(0.0, 1.0);
        let y = self.depth_y.clamp(0.0, 1.0);
        if x == 0.0 && y == 0.0 {
            // No contact, but the pill may still be leaning out of the last move:
            // `at_rest` is the no-influence identity, and the lean is not influence.
            return BoundaryInfluence::at_rest();
        }
        let (px, py) = (press_engagement(x), press_engagement(y));
        let (sx, sy) = directional_scales(px, py, true);
        BoundaryInfluence {
            scale_x: sx,
            scale_y: sy,
            lift: x.max(y),
            contact: (x + y).clamp(0.0, 1.0),
            toward_x: self.toward_x.clamp(-1, 1),
            toward_y: self.toward_y.clamp(-1, 1),
            depth_x: x,
            depth_y: y,
            press_x: px,
            press_y: py,
        }
    }

    /// The same engagement, spent without moving the silhouette.
    ///
    /// The reduced-motion answer, deliberately not [`BoundaryInfluence::at_rest`]: a
    /// user who asked for less motion still needs to know the pill met a window. What
    /// they asked to be spared is the shape changing while they are not the one moving
    /// it, so the two static emphasis channels carry the indication and the scales stay
    /// at 1.0. Nothing interpolates, so there is no motion to remove.
    pub fn calm(&self) -> BoundaryInfluence {
        let x = self.depth_x.clamp(0.0, 1.0);
        let y = self.depth_y.clamp(0.0, 1.0);
        if x == 0.0 && y == 0.0 {
            return BoundaryInfluence::at_rest();
        }
        let (px, py) = (press_engagement(x), press_engagement(y));
        let (sx, sy) = directional_scales(px, py, false);
        BoundaryInfluence {
            scale_x: sx,
            scale_y: sy,
            lift: x.max(y),
            contact: (x + y).clamp(0.0, 1.0),
            toward_x: self.toward_x.clamp(-1, 1),
            toward_y: self.toward_y.clamp(-1, 1),
            depth_x: x,
            depth_y: y,
            // Reduced motion keeps the cue depths for the border and ring but reports
            // no press, so the contour stays the rest capsule.
            press_x: 0.0,
            press_y: 0.0,
        }
    }
}

/// How much of a contact is a press rather than an approach.
///
/// The two halves of a window boundary answer different questions. Inside the band but
/// outside the window the response is an *approach*: the border lifts and the contact
/// ring draws, and nothing moves. Past the line it is a *press*: the silhouette
/// squeezes, bulges and dents, and the pill is being pushed into something. The old
/// touch value, a twentieth of a press, was documented as below the threshold where the
/// shape changes, yet the same number was handed to the scales, so the body started
/// denting 6 px before the pill touched anything, which is the hard-mirror-edge
/// behaviour the issue draws a line against.
///
/// The engagement below the touch line is [`approach_at_touch`], and everything above
/// it is a press, so the shape starts to give way exactly where the contact becomes an
/// overlap and joins continuously from where the approach left off.
fn press_engagement(depth: f64) -> f64 {
    let floor = approach_at_touch();
    if depth <= floor {
        return 0.0;
    }
    // Rescaled so the press runs 0..1 as the depth runs the floor..1: the touch line
    // is neutral and a full press is still full.
    ((depth - floor) / (1.0 - floor)).clamp(0.0, 1.0)
}

/// The painted scales for a given engagement.
///
/// The squeeze lives in these two numbers rather than in the body rectangle, so a
/// renderer that scales the whole surface, and a renderer that draws a rect, agree on
/// the same shape. The composition with the monitor crossing is in [`pill_transform`].
///
/// The argument is an *engagement*, not the raw contact depth: [`press_engagement`]
/// is applied by every caller, so an approach leaves the shape alone while a press
/// still reaches the full squeeze.
fn directional_scales(x: f64, y: f64, elastic: bool) -> (f64, f64) {
    if !elastic {
        return (1.0, 1.0);
    }
    // The bulge each axis takes from the other uses the same taper the body
    // rectangle and the contour use, so the three agree frame by frame. Without it
    // these scales grew the pill by 1% in a corner -- the one place it should look
    // most squeezed -- while `body_rect` shrank there, so the painted surface and the
    // painted rect disagreed by 1% at exactly the moment the press is most visible.
    //
    // Both depths arrive clamped to the unit square, because every caller reaches
    // this through [`WindowContact::influence`] or [`WindowContact::calm`], so the
    // taper covers the whole domain and the scales stay inside
    // `[1 - WINDOW_SQUEEZE, 1 + WINDOW_STRETCH]` throughout it.
    (
        1.0 - WINDOW_SQUEEZE * x + WINDOW_STRETCH * y * free_axis(x),
        1.0 - WINDOW_SQUEEZE * y + WINDOW_STRETCH * x * free_axis(y),
    )
}

/// How the pill should look for one frame. `at_rest` is the identity.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct BoundaryInfluence {
    /// Paint scale about the pill centre on each axis. Both are exactly 1.0 at
    /// rest, and bounded by [`WINDOW_SQUEEZE`] and [`WINDOW_STRETCH`] otherwise.
    pub scale_x: f64,
    pub scale_y: f64,
    /// 0..1 emphasis for the renderer's raised layer. "Temporary lift" in the
    /// Liquid Glass sense: the pill looks picked up, and it does not move. Spent
    /// through [`PillTransform::border_lift`].
    pub lift: f64,
    /// 0..1 emphasis for the renderer's interaction tint. Spent as a contact ring
    /// inside the outline, not as a colour change, through
    /// [`PillTransform::contact_ring_px`].
    pub contact: f64,
    /// The direction the pill is being pressed *toward*, as an axis sign:
    /// `+1` means "toward larger x", `-1` "toward smaller x", `0` uniform.
    ///
    /// It names the push, not the edge. Meeting a window's left edge pushes the
    /// pill to the right, so that contact is `+1` ([`PRESS_RIGHT`]); meeting its
    /// right edge pushes left, so that one is `-1` ([`PRESS_LEFT`]). The two names
    /// being "left edge" and "presses right" is the one place this reads backwards,
    /// which is why the sign is defined once here and pinned by
    /// `the_contact_names_the_side_it_met`, which checks all four edges.
    ///
    /// The renderer puts the pinch on the side that met the window instead of on
    /// both sides at once.
    pub toward_x: i8,
    /// The same for the vertical axis: `+1` pushes down ([`PRESS_BOTTOM`], the
    /// window's top edge), `-1` pushes up ([`PRESS_TOP`], its bottom edge).
    pub toward_y: i8,
    /// The engagement on each axis, 0..1. Carried alongside `scale_*` because
    /// `contact` is their sum: it saturates at 1.0 for a single axis and would
    /// over-report the other.
    ///
    /// This is the *cue* depth, which is what the border lift and the ring read. It is
    /// non-zero during an approach, when the pill is inside the band but has not
    /// touched anything.
    pub depth_x: f64,
    pub depth_y: f64,
    /// How much of each axis is a **press**, 0..1.
    ///
    /// Zero for an approach and zero at the touch line, then continuous to a full
    /// press. The body rectangle and the contour are built from this rather than from
    /// `depth_*`, which is the difference between a boundary that brightens as the pill
    /// comes near it and one that dents the pill before it has touched anything. See
    /// [`press_engagement`].
    pub press_x: f64,
    pub press_y: f64,
}

impl BoundaryInfluence {
    /// The identity: no window influence at all.
    pub const fn at_rest() -> Self {
        Self {
            scale_x: 1.0,
            scale_y: 1.0,
            lift: 0.0,
            contact: 0.0,
            toward_x: 0,
            toward_y: 0,
            depth_x: 0.0,
            depth_y: 0.0,
            press_x: 0.0,
            press_y: 0.0,
        }
    }

    /// Whether this frame asks the renderer to draw anything different.
    ///
    /// A press counts even when both scales are exactly 1.0: equal presses cancel
    /// in the taper, and the contour still dents (see `engaged_depths`).
    pub fn deformed(&self) -> bool {
        self.scale_x != 1.0 || self.scale_y != 1.0 || self.press_x > 0.0 || self.press_y > 0.0
    }

    /// Whether any emphasis channel is non-zero.
    pub fn emphasised(&self) -> bool {
        self.lift != 0.0 || self.contact != 0.0
    }

    /// Whether two paint states would render identically.
    ///
    /// A renderer's redraw gate needs "would this frame look the same as the last one
    /// I drew?", which is not [`BoundaryRig::animating`]: that reports a live spring and
    /// goes false the moment the shape lands, exactly when the final frame still has to
    /// be painted. Comparing against what was last drawn also covers a shape snapped to
    /// its target by reduced motion, where there is no spring to observe. The tolerance
    /// lets a landed shape read as unchanged despite the spring's last hair of motion.
    pub fn same_shape(&self, other: Self) -> bool {
        const EPSILON: f64 = 1e-3;
        (self.scale_x - other.scale_x).abs() < EPSILON
            && (self.scale_y - other.scale_y).abs() < EPSILON
            && (self.lift - other.lift).abs() < EPSILON
            && (self.contact - other.contact).abs() < EPSILON
            && self.toward_x == other.toward_x
            && self.toward_y == other.toward_y
            && (self.depth_x - other.depth_x).abs() < EPSILON
            && (self.depth_y - other.depth_y).abs() < EPSILON
            && (self.press_x - other.press_x).abs() < EPSILON
            && (self.press_y - other.press_y).abs() < EPSILON
    }
}

impl Default for BoundaryInfluence {
    fn default() -> Self {
        Self::at_rest()
    }
}

/// The application window under the pill, tagged with what the platform knows
/// about it beyond its rectangle.
///
/// The rectangle alone cannot say whether a window is an application or the
/// desktop itself, and the two need opposite answers. The desktop shell is not an
/// edge anyone meets; a fullscreen application is, and is just as large. Extent
/// cannot separate them -- a fullscreen video and a desktop wallpaper are the same
/// rectangle -- so the platform must say which it is.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct WindowCover {
    /// The window's bounds, in the same space as the pill and monitor.
    pub rect: MonitorRect,
    /// Whether the platform identified this window as the desktop shell.
    ///
    /// Answered by identity, not by size: a window class, an owner process, an
    /// `_NET_WM_WINDOW_TYPE`. A platform that cannot tell answers `false` and the
    /// window is treated as an application, because deforming against a wallpaper
    /// the user is not looking at is a smaller error than refusing to deform
    /// against a window they are.
    pub is_shell: bool,
}

impl WindowCover {
    /// An ordinary application window.
    pub fn of(rect: MonitorRect) -> Self {
        Self {
            rect,
            is_shell: false,
        }
    }

    /// The platform identified the desktop shell.
    pub fn shell(rect: MonitorRect) -> Self {
        Self {
            rect,
            is_shell: true,
        }
    }

    /// Whether this describes a surface the pill can meet a boundary at.
    fn meets(&self) -> bool {
        !self.is_shell && usable(self.rect)
    }
}

/// A rectangle with positive, finite extent and a finite far corner.
///
/// The same test [`MonitorRect`] applies internally, written out here because a
/// window rectangle from a platform API arrives with no such guarantee: a
/// minimised window, a hidden one, and a query that failed all produce a
/// zero-sized or non-finite rectangle, and every one of those must read as "no
/// window" instead of as a boundary at the origin.
fn usable(rect: MonitorRect) -> bool {
    rect.x.is_finite()
        && rect.y.is_finite()
        && rect.width.is_finite()
        && rect.height.is_finite()
        && rect.width > 0.0
        && rect.height > 0.0
        && rect.right().is_finite()
        && rect.bottom().is_finite()
}

/// Whether a window that reached the probe can actually shape the pill.
///
/// The platform walk selects candidates with an *overlap* test between the pill's
/// probe rectangle and each window, because a window only has to touch the probe to
/// be the boundary the pill is approaching. That test is deliberately loose: the
/// probe is the pill plus the approach band on both axes, so its four corner squares
/// are inside the probe and outside the pill on *both* axes. A window sitting only in
/// one of those corners -- a panel in the screen corner just past the pill, with both
/// the pill and the window resting against the same screen edges -- qualifies, and a
/// walk that stops on it makes a real answer unreachable: the contact maths below
/// gates each axis on sharing extent on the *other* axis, so this window reports
/// zero on both and a lower window that genuinely crosses the pill's edge is never
/// looked at.
///
/// The walk skips a candidate that overlaps on neither axis. A candidate sharing
/// one axis must also fall within its own approach reach on the separated axis;
/// otherwise it cannot produce contact and must not hide a qualifying window below it.
/// A candidate overlapping on both axes is kept.
pub fn reaches_pill(pill: MonitorRect, window: MonitorRect) -> bool {
    let shares_x = overlaps_horizontally(pill, window);
    let shares_y = overlaps_vertically(pill, window);
    if shares_x && shares_y {
        return true;
    }
    // Sharing *neither* axis used to be the only rejection, and sharing one axis used to
    // be enough. One axis of slack is too little: the probe is the pill widened by the
    // pill's own reach, while the window's band -- and so its approach reach -- comes
    // from the *window's* shorter side and can be smaller. A 100x100 window 14px from a
    // 120x32 pill passes the probe and shares the vertical axis, yet its own reach is
    // 12px, so `window_contact` answers zero for it. Stopping there hides the window
    // behind it, which is the one the pill was actually against.
    //
    // So a candidate that shares an axis has to also be close enough on it. The reach is
    // the same quantity `horizontal_proximity` and `vertical_proximity` apply, so a pair
    // that fails this cannot produce contact and the walk is right to keep looking.
    //
    // An axis that *is* shared contributes a gap of zero and passes, which is why every
    // axis is compared rather than the nearer of the two: the window only has to be
    // close on the axis it is separated on.
    (shares_x || shares_y) && within_its_own_reach(pill, window)
}

/// Whether `window` is close enough to `pill` for that window's own approach response.
///
/// The reach is the window's band times `WINDOW_PROXIMITY_FRACTION`, matching what the
/// proximity arms apply, so this answers only for gaps those arms could actually bridge.
///
/// Both axes are compared, and the window has to be within reach on *each* axis it is
/// separated on -- not the nearer of the two. Taking the minimum looks right and is not:
/// a window sharing the pill's vertical extent has a vertical gap of zero, so the minimum
/// is always zero and the test always passes. That is the case this exists to reject.
fn within_its_own_reach(pill: MonitorRect, window: MonitorRect) -> bool {
    let reach_x = band(window, pill.width) * WINDOW_PROXIMITY_FRACTION;
    let reach_y = band(window, pill.height) * WINDOW_PROXIMITY_FRACTION;
    if !reach_x.is_finite() || !reach_y.is_finite() || reach_x <= 0.0 || reach_y <= 0.0 {
        return false;
    }
    let gap_x = (pill.x - window.right())
        .max(window.x - pill.right())
        .max(0.0);
    let gap_y = (pill.y - window.bottom())
        .max(window.y - pill.bottom())
        .max(0.0);
    gap_x < reach_x && gap_y < reach_y
}

/// Whether two rectangles share any extent on the vertical axis.
fn overlaps_vertically(pill: MonitorRect, window: MonitorRect) -> bool {
    pill.y < window.bottom() && pill.bottom() > window.y
}

/// Whether two rectangles share any extent on the horizontal axis.
fn overlaps_horizontally(pill: MonitorRect, window: MonitorRect) -> bool {
    pill.x < window.right() && pill.right() > window.x
}

/// The engagement band on one axis. Measured against the window's shorter side
/// so the band is a property of the window being crossed, then floored so a
/// small window still has a range, then capped at the pill's own extent **on
/// that axis** so full engagement is reachable at all.
///
/// `pill_extent` must therefore be the pill's extent along the axis this band is
/// used on, not its smaller side: capping both axes at `min(width, height)`
/// capped the horizontal band of a 120 x 32 pill at 32 px, so a horizontal
/// crossing reached full pressure 8 px short of the documented 40 px band while
/// the vertical axis got the band it was described as having.
fn band(window: MonitorRect, pill_extent: f64) -> f64 {
    let reference = window.width.min(window.height);
    // Order matters: the floor comes first and the pill's own extent caps it after,
    // so a pill smaller than `WINDOW_MIN_BAND` still gets a band it fits inside.
    // `clamp` cannot express that -- it panics when the floor exceeds the ceiling --
    // which is why this stays a max-then-min.
    (reference * WINDOW_BAND_FRACTION)
        .max(WINDOW_MIN_BAND)
        .min(pill_extent.max(0.0))
}

/// How far the pill has crossed one edge, normalised to 0..1.
///
/// `depth` is the distance the pill has travelled past the edge line. Negative
/// means it has not reached the edge at all, which is the common case and
/// answers 0.
fn normalised(depth: f64, band: f64) -> f64 {
    if !depth.is_finite() || !band.is_finite() || band <= 0.0 || depth <= 0.0 {
        return 0.0;
    }
    (depth / band).clamp(0.0, 1.0)
}

/// How far the pill has crossed the window's horizontal edges, 0..1.
///
/// Both edges are considered and the larger depth wins. A pill fully inside the
/// window has crossed neither, so this answers 0 and the pill relaxes -- which is
/// what makes the influence feel like a boundary being met rather than a
/// permanent state.
fn horizontal_depth(pill: MonitorRect, window: MonitorRect, band: f64) -> (f64, i8) {
    if !overlaps_vertically(pill, window) {
        return (0.0, 0);
    }
    // Before anything has crossed, the pill may still be close enough for the far edge
    // to feel it. This arm is what makes the response arrive before contact, which the
    // crossed-depth arms below cannot express: they are zero until the pill is past the
    // line, and a pill that only reacts once it has already arrived reads as rigid.
    if let Some((depth, side)) = horizontal_proximity(pill, window, band) {
        return (depth, side);
    }
    // The left arm measures what has crossed the line *behind* the pill's leading
    // edge; the right arm measures the trailing side's overlap, which is a
    // measurement of what has not yet left. They look like different quantities
    // because they are, and both are the correct one for their situation -- see the
    // comment below and `both_horizontal_edges_measure_the_same_way`.
    let past_left_edge = if pill.x < window.x && pill.right() > window.x {
        pill.right() - window.x
    } else {
        0.0
    };
    let past_right_edge = if pill.right() > window.right() && pill.x < window.right() {
        window.right() - pill.x
    } else {
        0.0
    };
    // A pill resting *exactly* on the line has crossed nothing, so both arms above read
    // 0.0 -- the same reading a pill nowhere near the window gives. They are different
    // states, and the difference is the whole point of the continuity below: at exact
    // touch the depth must be the approach ceiling, not zero. These flags name which
    // line the pill has reached so the 0.0 can be told apart from "not here".
    let touching_left = pill.x < window.x && pill.right() >= window.x;
    let touching_right = pill.right() > window.right() && pill.x <= window.right();
    // The deeper crossing wins, and which edge it was sets the direction. Each arm reads
    // exactly 0.0 when the pill is crossing the *other* edge, so at most one is the
    // quantity in question; both are positive together only when the pill is wider than
    // the window and covering it, where both are saturated.
    //
    // The right arm measures the trailing overlap, not `pill.right() - window.right()`,
    // which would match the left arm while the pill was still arriving and pin the
    // contact at full on first touch.
    // Both arms are exactly 0.0 at the touch line, so the comparison alone cannot tell
    // which edge the pill has just reached -- it falls to the right arm and reports
    // nothing. The `touching` flags break that tie, and the depth then starts from
    // [`approach_at_touch`] rather than from zero: a pill 0.1 px outside the line was
    // glowing at 0.06 and went dark the instant it arrived, and reduced motion, which
    // applies the drop immediately instead of springing it, showed that as a flicker.
    let (crossed, side, touching) = if past_left_edge > past_right_edge {
        (normalised(past_left_edge, band), PRESS_RIGHT, touching_left)
    } else if past_right_edge > past_left_edge {
        (
            normalised(past_right_edge, band),
            PRESS_LEFT,
            touching_right,
        )
    } else if past_left_edge > 0.0 {
        // Both crossings are equal and positive: the pill is past both edges at the same
        // distance, which is a real press on both sides rather than a touch. Falling
        // through to the no-press arm reported nothing while the pill was pressed 80 px
        // into a 40 px window, and full depth arrived one pixel later in either
        // direction.
        //
        // This arm has to come *before* the touch flags, not after. A positive crossing
        // always implies its `touching` flag -- `past_left_edge > 0.0` requires
        // `pill.right() > window.x`, which is exactly `touching_left`'s second clause --
        // so an arm placed after them is unreachable, and the tie kept reporting the
        // 0.06 touch depth. Positive is the discriminator: an equal *zero* pair is the
        // touch case the flags below still handle.
        (normalised(past_left_edge, band), PRESS_RIGHT, touching_left)
    } else if touching_left {
        (0.0, PRESS_RIGHT, true)
    } else if touching_right {
        (0.0, PRESS_LEFT, true)
    } else {
        (0.0, 0, false)
    };
    let depth = if touching {
        approach_at_touch() + (1.0 - approach_at_touch()) * crossed
    } else {
        0.0
    };
    // A side is only named when there is engagement to press with. A pill parked
    // exactly on the edge line has crossed nothing, and naming a side there would
    // have the renderer dent a pill that is at rest.
    (depth, if depth > 0.0 { side } else { 0 })
}

/// The approach response on x: how close the pill's near edge is to a window edge it
/// has not reached, 0..1, or `None` when it is crossing (which the crossed arms
/// measure) or too far to matter.
///
/// The answer is capped by [`WINDOW_PROXIMITY_CEIL`] so an approach never looks like a
/// press. The curve is smoothstep, because a linear ramp still has a visible corner at
/// the moment it starts and the moment it reaches the line; that corner is exactly the
/// "sudden contour change when a boundary enters influence" the issue rules out.
fn horizontal_proximity(pill: MonitorRect, window: MonitorRect, band: f64) -> Option<(f64, i8)> {
    if band <= 0.0 || !band.is_finite() {
        return None;
    }
    let reach = band * WINDOW_PROXIMITY_FRACTION;
    if reach <= 0.0 {
        return None;
    }
    // The two approaches are separate: the pill coming from the left sees the window's
    // left edge, and one coming from the right sees its right edge. Both are measured
    // from the pill's *near* edge to the line it is approaching.
    let from_left = window.x - pill.right();
    let from_right = pill.x - window.right();
    let (gap, side) = if from_left > from_right {
        (from_left, PRESS_RIGHT)
    } else {
        (from_right, PRESS_LEFT)
    };
    // `gap <= 0.0` is "not approaching", and a NaN from either rectangle has to
    // read the same way rather than fall through as a comparison that happens to be
    // false: a NaN gap would otherwise pass this guard and mint a contact from it.
    // The touching point belongs to the crossed arms below, not to this one: they
    // measure what has crossed the line, and this arm only knows about the gap
    // before it. Handing `gap == 0.0` to this arm would replace the real crossing
    // with the approach ceiling and pin contact at 0.06 on the frame the pill lands.
    if gap.is_nan() || gap <= 0.0 || gap >= reach {
        return None;
    }
    Some((WINDOW_PROXIMITY_CEIL * smoothstep(1.0 - gap / reach), side))
}

/// The approach response on y, the mirror of [`horizontal_proximity`].
fn vertical_proximity(pill: MonitorRect, window: MonitorRect, band: f64) -> Option<(f64, i8)> {
    if band <= 0.0 || !band.is_finite() {
        return None;
    }
    let reach = band * WINDOW_PROXIMITY_FRACTION;
    if reach <= 0.0 {
        return None;
    }
    let from_top = window.y - pill.bottom();
    let from_bottom = pill.y - window.bottom();
    let (gap, side) = if from_top > from_bottom {
        (from_top, PRESS_BOTTOM)
    } else {
        (from_bottom, PRESS_TOP)
    };
    // `gap <= 0.0` is "not approaching", exactly as on the horizontal axis: the
    // touching point is the crossed arms' to measure. A NaN from either rectangle
    // has to read the same way rather than fall through as a comparison that happens
    // to be false: a NaN gap would otherwise pass this guard and mint a contact.
    if gap.is_nan() || gap <= 0.0 || gap >= reach {
        return None;
    }
    Some((WINDOW_PROXIMITY_CEIL * smoothstep(1.0 - gap / reach), side))
}

/// `0..1` eased so both ends have zero slope.
///
/// Used for the approach ramp. The endpoints are what matter: a discontinuity in slope
/// at the start is a visible snap as a boundary enters influence, and one at the end is
/// a snap as contact begins.
fn smoothstep(t: f64) -> f64 {
    let t = t.clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

/// How far the pill has crossed the window's vertical edges, 0..1. The mirror of
/// [`horizontal_depth`].
fn vertical_depth(pill: MonitorRect, window: MonitorRect, band: f64) -> (f64, i8) {
    if !overlaps_horizontally(pill, window) {
        return (0.0, 0);
    }
    if let Some((depth, side)) = vertical_proximity(pill, window, band) {
        return (depth, side);
    }
    // The same two quantities as [`horizontal_depth`]: penetration past the top
    // line while arriving, trailing overlap past the bottom line while leaving.
    let past_top_edge = if pill.y < window.y && pill.bottom() > window.y {
        pill.bottom() - window.y
    } else {
        0.0
    };
    let past_bottom_edge = if pill.bottom() > window.bottom() && pill.y < window.bottom() {
        window.bottom() - pill.y
    } else {
        0.0
    };
    // The exact-touch flags, for the same reason as the horizontal axis.
    let touching_top = pill.y < window.y && pill.bottom() >= window.y;
    let touching_bottom = pill.bottom() > window.bottom() && pill.y <= window.bottom();
    // Same continuity as the horizontal axis, including the exact-touch case.
    let (crossed, side, touching) = if past_top_edge > past_bottom_edge {
        (normalised(past_top_edge, band), PRESS_BOTTOM, touching_top)
    } else if past_bottom_edge > past_top_edge {
        (
            normalised(past_bottom_edge, band),
            PRESS_TOP,
            touching_bottom,
        )
    } else if past_top_edge > 0.0 {
        // Equal and positive: a real press on both sides. Before the touch flags, and for
        // the reason the horizontal axis gives -- a positive crossing always implies its
        // `touching` flag, so an arm after them can never run.
        (normalised(past_top_edge, band), PRESS_BOTTOM, touching_top)
    } else if touching_top {
        (0.0, PRESS_BOTTOM, true)
    } else if touching_bottom {
        (0.0, PRESS_TOP, true)
    } else {
        (0.0, 0, false)
    };
    let depth = if touching {
        approach_at_touch() + (1.0 - approach_at_touch()) * crossed
    } else {
        0.0
    };
    (depth, if depth > 0.0 { side } else { 0 })
}

/// The rectangle a native picker should ask about, given the painted pill.
///
/// The pickers used to be handed the pill's centre point, which can only ever return a
/// window the pill is already inside. The approach response in [`window_contact`] is
/// defined for the gap *in front of* an edge -- it exists to lift and ring the pill
/// before it touches anything -- so a point probe left that arm of the model
/// unreachable on every platform.
///
/// The probe widens each axis by that axis's pill extent times
/// [`WINDOW_PROXIMITY_FRACTION`]. The window's band is derived from its shorter side
/// but capped independently by the pill's extent on the measured axis. This probe
/// reaches the maximum possible approach on each axis, before the candidate window
/// and its actual band are known.
///
/// The converse does not hold and does not need to: a window the probe returns but
/// that is not within the band reads zero from [`window_contact`] itself, so the cost
/// of a wide probe is one wasted query, never an invented contact. That is why this
/// function does not try to compute each window's band -- it cannot, since it does not
/// know the window yet.
///
/// All three backends call this rather than each building the rectangle, so the pill
/// handed to the picker and the pill handed to [`window_contact`] are the same
/// rectangle by construction, which is what the approach arm needs to join up.
pub fn window_probe(pill: MonitorRect) -> (f64, f64, f64, f64) {
    // The band used by the contact model is capped by width for horizontal
    // contact and height for vertical contact. Using the smaller extent for both
    // loses long-axis approaches before candidate filtering can inspect them.
    let reach_x = pill.width * WINDOW_PROXIMITY_FRACTION;
    let reach_y = pill.height * WINDOW_PROXIMITY_FRACTION;
    (
        pill.x - reach_x,
        pill.y - reach_y,
        pill.width + reach_x * 2.0,
        pill.height + reach_y * 2.0,
    )
}

/// How much the window under the pill is shaping it this frame.
///
/// `pill` is the painted pill rectangle, not the transparent host window it is rendered
/// inside; the host is several times the pill's size, so passing it would have the pill
/// "cross" every edge long before it visibly reached one. `window` is the frontmost
/// application window in the same space, or `None` when the platform cannot supply one.
/// `monitor` is only used to reject a snapshot that is not self-consistent, because a
/// window rectangle from a different space would otherwise read as a boundary somewhere
/// on the desk.
///
/// This answers geometry only and takes no reduced-motion flag: the depths are needed by
/// anyone drawing the shape directly. What the preference removes is the elastic part,
/// and that lives in [`boundary_influence`], which picks [`WindowContact::calm`] over
/// [`WindowContact::influence`].
pub fn window_contact(
    pill: MonitorRect,
    window: Option<WindowCover>,
    monitor: MonitorRect,
) -> WindowContact {
    window_contact_with_edge(pill, window, monitor, None)
}

/// The monitor edge the pill is pressed against, in the pill's own coordinate
/// space.
///
/// The pill cannot cross an exposed monitor edge: [`crate::edge::drag_point`]
/// turns the last of the travel into rubber band, so a fast fling gets closer,
/// never past. So the depth a window edge reports -- how far the pill has
/// travelled *past* the edge -- is structurally zero here, and reusing it would
/// describe a contact that can never happen. What the clamp does produce is a
/// pill sitting on that line with the pointer still pushing into it, and that
/// pressure is the honest measure of an edge being pressed.
///
/// `exposed` names which monitor sides are desktop edges rather than seams
/// between two screens. The distinction matters twice: a seam is something the
/// pill may cross and a desk edge is not, and pressing a seam would fight the
/// monitor-crossing deformation instead of composing with it.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct EdgeContact {
    /// Depth of the `min` (top/left) and `max` (bottom/right) edges, 0..1. The
    /// pill reports one line per axis, so only one of these can be non-zero.
    pub depth_min_x: f64,
    pub depth_max_x: f64,
    pub depth_min_y: f64,
    pub depth_max_y: f64,
}

impl Default for EdgeContact {
    /// The same value as [`EdgeContact::NONE`]. Written through `NONE` so the two
    /// cannot drift; `Cell<EdgeContact>` in a derived `Default` state struct needs
    /// this trait, and rest is the only sane default for a measurement nobody made.
    fn default() -> Self {
        Self::NONE
    }
}

/// The pill's laid-out rectangle.
///
/// `expand_t` is carried alongside it because the background fade is a function of
/// the same animation the rectangle is: passing them separately is how a caller ends
/// up drawing an expanded body at a collapsed opacity.
#[derive(Clone, Copy, Debug)]
pub struct BodyLayout {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    /// Expansion progress, which drives both the rectangle above and the fade below.
    pub expand_t: f64,
}

/// The pill body for this frame, ready to draw, or `None` when the panel replaces it.
///
/// This is the whole prologue of a pill body -- skip the panel case, lay the pill out,
/// apply the deformations once, pick the radius at the deformed size, fade the fill --
/// with the one genuinely per-platform input (`laid_out`, which differs by how each
/// backend moves its toplevel) passed in. It returns `None` for the panel and
/// `Some(BodyPlan)` for a body, so the caller's `?` is the whole branch rather than a
/// bool every backend has to remember to test.
///
/// `typing` is the caller's `is_typing()`: a typing pill is a panel, not a body.
#[allow(clippy::too_many_arguments)]
pub fn body_plan_for(
    transform: PillTransform,
    laid_out: (f64, f64, f64, f64),
    expand_t: f64,
    inflate: f64,
    typing: bool,
) -> Option<BodyPlan> {
    if typing {
        return None;
    }
    let (x, y, width, height) = laid_out;
    // `transform` is `Copy` and is passed by value into `body_plan_for`, so the plan is
    // built from it here and the caller keeps its own copy for the border and the ring.
    // Taking it by reference instead made the renderers clone the plan to read a radius.
    Some(transform.body_plan(
        BodyLayout {
            x,
            y,
            width,
            height,
            expand_t,
        },
        inflate,
    ))
}

/// Body background opacity at rest and when expanded, shared by every renderer.
///
/// These live beside the plan that consumes them rather than in each platform's
/// `constants.rs`: three copies of the same pair is what let one renderer fade a body
/// the other two drew solid.
pub const IDLE_BG_ALPHA: f64 = 0.6;
pub const ACTIVE_BG_ALPHA: f64 = 0.92;

/// The rectangle inside the painted silhouette that content may use.
///
/// Named rather than a bare tuple so a renderer cannot swap it for the body rectangle
/// by accident: they are the same type, and that mistake is invisible in a diff.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct BodyContent {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl BodyContent {
    /// The rectangle as the `(x, y, width, height)` tuple every draw helper takes.
    ///
    /// The three renderers each used to spell this out field by field, which is five
    /// identical lines in three files and one more place for them to disagree.
    pub fn rect(&self) -> (f64, f64, f64, f64) {
        (self.x, self.y, self.width, self.height)
    }
}

/// Where the pill body actually goes, once every deformation has been applied once.
///
/// Not `Copy`: the silhouette is a sampled contour, and a contour is a fixed
/// `[(f64, f64); CONTOUR_SAMPLES]` plus a length, not a heap vector. Building a plan
/// therefore allocates nothing -- `tests/frame_path_allocations.rs` counts allocator
/// calls across a whole gesture and asserts zero -- so taking the plan by value costs a
/// stack copy and borrowing from it afterwards costs nothing more.
#[derive(Clone, Debug, PartialEq)]
pub struct BodyPlan {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub radius: f64,
    /// The silhouette to fill and stroke, in the layout's coordinate space.
    ///
    /// The renderers used to build a rounded rectangle from the four numbers above.
    /// They walk this instead, which is what makes the shape decision one decision
    /// rather than three: a press dents one side and bulges the free axis here, and
    /// every platform paints the same silhouette from the same samples.
    pub outline: crate::contour::Contour,
    /// Bounds of the painted silhouette. Interaction retains the original layout
    /// rectangle rather than tracking this paint-only deformation.
    pub body: (f64, f64, f64, f64),
    /// The rectangle the pill's *content* may occupy: the part of the body rectangle
    /// inside [`Self::outline`]'s axis-aligned bounds. An axis budget, not a
    /// containment guarantee -- the curved outline leaves the rectangle's outer corners
    /// outside itself, so a painter that must not overflow clips to the contour.
    ///
    /// This is not [`Self::body_rect`]. The body rectangle is what the interior used to
    /// be measured by, and the contour now gives way inside it: a press pulls the met
    /// edge in by about 7% of the pill, so a waveform drawn into the rectangle hangs
    /// out of an outline that is no longer there. The contact ring is the visible form
    /// of the same mistake -- it is stroked inside the body, so a pill whose interior
    /// spans the whole rectangle reads as a ring drawn outside a smaller shape.
    ///
    /// It is the body rectangle intersected with the silhouette's bounds, and that is
    /// deliberately all: at rest the two are the same rectangle, so an idle pill lays its
    /// content out exactly where it always did. Only a deformed frame pulls it in, and
    /// only on the axis that gave way. No border inset is subtracted, because the content
    /// already ran to the edge of the capsule before this existed and moving it inward
    /// now would change the resting look in the name of fixing a deformed one.
    ///
    /// It is computed here rather than in each renderer because three platforms deriving
    /// it separately is how the interior and the silhouette drifted apart in the first
    /// place.
    pub content: BodyContent,
    /// The body's fill, faded by the shared ramp. Carried as a colour rather than
    /// as an alpha because the body is black and the three backends pass that black
    /// to three different signatures -- a cairo `rgba`, a `[f64; 4]`, a `COLORREF`
    /// -- so a caller holding only the alpha ends up repeating the three zero
    /// channels at its own call site, which is the one line every renderer already
    /// agreed on.
    pub fill: [f64; 4],
}

impl EdgeContact {
    pub const NONE: Self = Self {
        depth_min_x: 0.0,
        depth_max_x: 0.0,
        depth_min_y: 0.0,
        depth_max_y: 0.0,
    };

    /// Build from the signed distance of the pill *centre* from the resting line
    /// on each side, plus the clamp `gap` and the band depth.
    ///
    /// `offset` is how far the centre already sits, in units of `gap`: 0 means the
    /// pill is at its resting line with nothing pushing it, 1 means the pointer is
    /// pulling it a full gap further into the edge. Anything the ease refuses to
    /// give is exactly the pressure this reads.
    pub fn of_pressure(
        offset_min_x: f64,
        offset_max_x: f64,
        offset_min_y: f64,
        offset_max_y: f64,
    ) -> Self {
        let depth = |o: f64| (o / EDGE_PRESS_SPAN).clamp(0.0, 1.0);
        Self {
            depth_min_x: depth(offset_min_x),
            depth_max_x: depth(offset_max_x),
            depth_min_y: depth(offset_min_y),
            depth_max_y: depth(offset_max_y),
        }
    }

    /// The same contact on a screen whose y axis grows upward.
    ///
    /// The arithmetic here reads `min` as the top or left end of the work area, which
    /// is how the published space and both Windows and X11 describe a rectangle. Cocoa
    /// is the other way up: its origin is the bottom-left of the primary display, so
    /// its minimum y is the *floor* and its maximum y is the ceiling. Feeding Cocoa's
    /// numbers in unmirrored names the wrong end of the pill -- a press into the floor
    /// came out as a press into the ceiling, denting the far end while the end against
    /// the edge stayed round, which is the one end the user is looking at.
    ///
    /// The mirror is on y only. Neither convention disagrees about x, and flipping it
    /// as well would move a press from the left of the screen to the right.
    pub fn in_bottom_up_y(self) -> Self {
        Self {
            depth_min_x: self.depth_min_x,
            depth_max_x: self.depth_max_x,
            depth_min_y: self.depth_max_y,
            depth_max_y: self.depth_min_y,
        }
    }

    /// The dominant side on each axis as `(depth, side)`, matching
    /// [`WindowContact`]'s convention: `+1` presses the far edge inward.
    ///
    /// Public because every adapter's test needs to name the end the contact
    /// describes, and the alternative -- each test re-deriving it from the four depths
    /// -- is a second copy of this rule that can disagree with the one that ships.
    pub fn axes(self) -> ((f64, i8), (f64, i8)) {
        // The two axes name their directions with different constants, because the
        // constants name a *direction* and not a side: `PRESS_RIGHT` is `+1`, which
        // on the x axis is the left edge and on the y axis would be nonsense. Using
        // the x pair for both -- which this did -- made a pill pressed into the
        // floor report `PRESS_RIGHT`, so `compose_contact` handed the renderer a
        // horizontal direction for a vertical press and the pill deformed sideways
        // instead of downward.
        //
        // A screen edge presses the *opposite* way from a window edge, and these are
        // the screen's signs. Meeting a window's left edge dents the window-facing
        // side, which is the *right* end of the pill. A display's left edge is the
        // other case: the boundary is behind the pill and the screen-facing end is the
        // left one, which must dent while the right end stays put. This function used
        // to hand back the window pair -- the min side as `PRESS_RIGHT` -- so a pill
        // pressed against the left of the screen dented its right end and left the end
        // against the edge perfectly round, which is the one end the user is looking at.
        let pick = |min: f64, max: f64, low: i8, high: i8| {
            let (min, max) = (min.clamp(0.0, 1.0), max.clamp(0.0, 1.0));
            if min > max {
                (min, low)
            } else if max > 0.0 {
                (max, high)
            } else {
                (0.0, 0)
            }
        };
        (
            pick(self.depth_min_x, self.depth_max_x, PRESS_LEFT, PRESS_RIGHT),
            pick(self.depth_min_y, self.depth_max_y, PRESS_TOP, PRESS_BOTTOM),
        )
    }
}

/// A live drag sample is authoritative even when its pressure is zero.
/// Only a missing live gesture may fall back to the parked geometry.
pub fn select_edge_contact(
    held: Option<EdgeContact>,
    parked: impl FnOnce() -> EdgeContact,
) -> EdgeContact {
    held.unwrap_or_else(parked)
}

/// Pressure against one axis of a work area, from the pill's centre.
///
/// The arithmetic every adapter needs, kept here so the three platforms cannot
/// drift apart on it and so the horizontal axis is the same code as the vertical
/// one. `half_extent` is half the pill on that axis, `gap` the edge system's own
/// resting gap, and `scale` the logical-pixel ratio of the space the numbers are
/// in.
///
/// Returns `(depth_min, depth_max)` as unclamped ratios of the gap: the caller
/// normally feeds them straight to [`EdgeContact::of_pressure`], which clamps.
pub fn axis_pressure(
    centre: f64,
    half_extent: f64,
    work_start: f64,
    work_extent: f64,
    gap: f64,
) -> (f64, f64) {
    if !centre.is_finite()
        || !half_extent.is_finite()
        || !work_start.is_finite()
        || !work_extent.is_finite()
        || work_extent <= 0.0
        || !gap.is_finite()
        || gap <= 0.0
    {
        return (0.0, 0.0);
    }
    let min_line = work_start + gap + half_extent;
    let max_line = work_start + work_extent - gap - half_extent;
    ((min_line - centre) / gap, (centre - max_line) / gap)
}

/// Both axes of a work area at once, from the pill's centre and size.
///
/// The `min` side of an axis is top/left. The caller passes the pill's centre and
/// half-extents in the same space as the work area.
pub fn work_area_pressure(
    centre: (f64, f64),
    half_extent: (f64, f64),
    work: MonitorRect,
    gap: f64,
) -> EdgeContact {
    let (px_min, px_max) = axis_pressure(centre.0, half_extent.0, work.x, work.width, gap);
    let (py_min, py_max) = axis_pressure(centre.1, half_extent.1, work.y, work.height, gap);
    EdgeContact::of_pressure(px_min, px_max, py_min, py_max)
}

/// Screen-edge pressure for a pill rectangle against a work area.
///
/// Windows and macOS had these three lines each, which is the shape of duplication that
/// lets one platform quietly stop agreeing with the other. GTK keeps its own path
/// because it measures from the pointer's request rather than from where the pill ended
/// up, which is a different question and is documented there.
///
/// Reduced motion is not a parameter: the preference removes the elastic shape and keeps
/// the indication, so answering `NONE` here would silently drop the press.
pub fn screen_edge_pressure(pill: MonitorRect, work: MonitorRect) -> EdgeContact {
    masked_edge_pressure(pill, work, crate::edge::EdgeMask::ALL)
}

/// Screen-edge pressure, counting only the sides the drag resolver left closed.
///
/// A monitor edge is a wall only when there is no display beyond it. Where two
/// displays meet, the resolver opens that side: the pill may be dragged across, and a
/// window contact is composed from the crossing instead. Pressure must honour the same
/// mask or the two halves disagree about whether the side is a boundary at all -- a
/// pill straddling a shared seam is touching a line it is allowed to cross, and
/// measuring that as a press makes the pill dent into a wall that is not there.
pub fn masked_edge_pressure(
    pill: MonitorRect,
    work: MonitorRect,
    edges: crate::edge::EdgeMask,
) -> EdgeContact {
    let (min_x, max_x) = axis_pressure(
        pill.x + pill.width / 2.0,
        pill.width / 2.0,
        work.x,
        work.width,
        crate::edge::EDGE_REST_GAP,
    );
    let (min_y, max_y) = axis_pressure(
        pill.y + pill.height / 2.0,
        pill.height / 2.0,
        work.y,
        work.height,
        crate::edge::EDGE_REST_GAP,
    );
    EdgeContact::of_pressure(
        if edges.left { min_x } else { 0.0 },
        if edges.right { max_x } else { 0.0 },
        if edges.top { min_y } else { 0.0 },
        if edges.bottom { max_y } else { 0.0 },
    )
}

/// Screen-edge pressure measured from the pointer's request rather than from where the
/// window was allowed to go.
///
/// `requested` is the pointer minus the grab offset, clamped to the drag bounds: what
/// the hand asked for, before the edge ease pulled it onto the resting line. Its centre
/// is the centre of a pill that *would* be there, so the offset inside its window and
/// the half-extent are added on the way in, exactly as the window origin would be.
///
/// `offset` is where the painted pill sits inside that window. All three pills park a
/// small pill in a large transparent canvas -- a 600 px window around a 120 px pill,
/// so a resting pill's left edge is 240 px in from the window's -- and the window origin
/// is therefore not the pill's top-left. Leaving it out compares a canvas corner with a
/// rectangle the clamp built *from the pill*, and that rectangle can start out negative:
/// a 270 px canvas around a 240 px pill gives a `min_x` of -30. The request is clamped
/// to those same bounds, so a request the clamp placed on the resting line reads as
/// travel the edge refused when there was none. The error is constant in x and y, which
/// is why it cannot be seen with the pill sitting still -- the press is the *change*.
///
/// This is the only honest measure of a press. The ease is clamped at the resting line,
/// so once the pill is parked against an edge the applied origin stops moving while the
/// hand keeps pushing: measuring the applied rectangle reads zero at the moment the press
/// is strongest, and the previous frame's travel the rest of the time.
///
/// A non-finite request means no drag frame has run this gesture, which is not a press.
pub fn requested_edge_pressure(
    requested: (f64, f64),
    offset: (f64, f64),
    half_extent: (f64, f64),
    work: MonitorRect,
) -> EdgeContact {
    if !requested.0.is_finite() || !requested.1.is_finite() {
        return EdgeContact::NONE;
    }
    if !offset.0.is_finite() || !offset.1.is_finite() {
        return EdgeContact::NONE;
    }
    if !half_extent.0.is_finite() || !half_extent.1.is_finite() {
        return EdgeContact::NONE;
    }
    requested_edge_pressure_masked(
        requested,
        offset,
        half_extent,
        work,
        crate::edge::EdgeMask::ALL,
    )
}

/// [`requested_edge_pressure`] against only the sides the resolver left closed.
///
/// Same measurement, same offset, same reasoning -- with the seam mask applied, so a
/// press that the drag itself is allowed to carry across a shared monitor edge is not
/// reported as travel the edge refused.
pub fn requested_edge_pressure_masked(
    requested: (f64, f64),
    offset: (f64, f64),
    half_extent: (f64, f64),
    work: MonitorRect,
    edges: crate::edge::EdgeMask,
) -> EdgeContact {
    if !requested.0.is_finite() || !requested.1.is_finite() {
        return EdgeContact::NONE;
    }
    if !offset.0.is_finite() || !offset.1.is_finite() {
        return EdgeContact::NONE;
    }
    if !half_extent.0.is_finite() || !half_extent.1.is_finite() {
        return EdgeContact::NONE;
    }
    let gap = crate::edge::EDGE_REST_GAP;
    let (min_x, max_x) = axis_pressure(
        requested.0 + offset.0 + half_extent.0,
        half_extent.0,
        work.x,
        work.width,
        gap,
    );
    let (min_y, max_y) = axis_pressure(
        requested.1 + offset.1 + half_extent.1,
        half_extent.1,
        work.y,
        work.height,
        gap,
    );
    EdgeContact::of_pressure(
        if edges.left { min_x } else { 0.0 },
        if edges.right { max_x } else { 0.0 },
        if edges.top { min_y } else { 0.0 },
        if edges.bottom { max_y } else { 0.0 },
    )
}

/// How much further than the resting line the pointer must pull before the
/// screen edge is at full contact. In units of the edge system's own resting
/// gap, so the indication is a property of the edge rather than of the display.
///
/// One gap is deliberately not "a few pixels": the ease is clamped, so a real
/// pull can travel a whole gap into the edge and still move the pill by nothing.
pub const EDGE_PRESS_SPAN: f64 = 1.0;

/// Combine an application-window contact with a monitor-edge one.
///
/// The two boundaries are one interaction, not two animations: the issue asks
/// for "one understandable interaction model" and warns against two systems
/// fighting over the shape. Whichever boundary is pressed harder on an axis owns
/// that axis, and the two are never summed -- a sum would over-drive a pill
/// caught between a window edge and a desk edge, which is the common case and the
/// exact instability the brief calls out.
pub fn compose_contact(window: WindowContact, edge: EdgeContact) -> WindowContact {
    let (window_x, window_y) = (
        (window.depth_x, window.toward_x),
        (window.depth_y, window.toward_y),
    );
    let ((edge_x_depth, edge_x_side), (edge_y_depth, edge_y_side)) = edge.axes();
    // Deeper wins; an exact tie keeps the window, because it is the boundary the
    // user is looking at and the one that moves when they do.
    let axis = |mine: (f64, i8), theirs: (f64, i8)| {
        if theirs.0 > mine.0 + f64::EPSILON {
            theirs
        } else {
            mine
        }
    };
    let (depth_x, toward_x) = axis(window_x, (edge_x_depth, edge_x_side));
    let (depth_y, toward_y) = axis(window_y, (edge_y_depth, edge_y_side));
    WindowContact {
        depth_x,
        depth_y,
        toward_x,
        toward_y,
    }
}

/// [`window_contact`] with the monitor edge composed in.
pub fn window_contact_with_edge(
    pill: MonitorRect,
    window: Option<WindowCover>,
    monitor: MonitorRect,
    edge: Option<EdgeContact>,
) -> WindowContact {
    let base = window_contact_only(pill, window, monitor);
    match edge {
        Some(edge) => compose_contact(base, edge),
        None => base,
    }
}

/// The window half of [`window_contact`], without the monitor edge.
fn window_contact_only(
    pill: MonitorRect,
    window: Option<WindowCover>,
    monitor: MonitorRect,
) -> WindowContact {
    let Some(window) = window.filter(WindowCover::meets) else {
        return WindowContact::NONE;
    };
    let window = window.rect;
    if !usable(pill) || !usable(monitor) {
        return WindowContact::NONE;
    }
    // A window that shares no extent with the monitor is geometry from another
    // space or from a snapshot that has already been superseded. Either way it
    // describes no boundary the pill could be meeting.
    if window.right() <= monitor.x
        || window.x >= monitor.right()
        || window.bottom() <= monitor.y
        || window.y >= monitor.bottom()
    {
        return WindowContact::NONE;
    }
    // One band per axis, each capped by the pill's extent on the axis it governs.
    // A single band capped at `min(width, height)` gave the horizontal axis the
    // vertical axis's budget: a 120 x 32 pill crossing a tall window on x reached
    // full pressure at 32 px instead of the 40 px band the axis is documented with.
    let band_x = band(window, pill.width);
    let band_y = band(window, pill.height);
    let (depth_x, toward_x) = horizontal_depth(pill, window, band_x);
    let (depth_y, toward_y) = vertical_depth(pill, window, band_y);
    WindowContact {
        depth_x,
        depth_y,
        toward_x,
        toward_y,
    }
}

/// The paint state for one frame, without any smoothing.
///
/// The convenience wrapper most callers want: `window_contact(..).influence()`.
/// A renderer that draws the target directly, with no spring of its own, is
/// still correct -- it just steps between shapes instead of easing between them,
/// which is why [`BoundaryRig`] exists.
pub fn boundary_influence(
    pill: MonitorRect,
    window: Option<WindowCover>,
    monitor: MonitorRect,
    reduced_motion: bool,
) -> BoundaryInfluence {
    let contact = window_contact(pill, window, monitor);
    if reduced_motion {
        contact.calm()
    } else {
        contact.influence()
    }
}

/// Smoothed boundary influence for one renderer.
///
/// The pure [`window_contact`] answers where the pill has reached; this
/// integrates toward that answer so the shape follows with the same critically
/// damped spring the pill's other transitions use. Without it, dragging across a
/// window edge would step the silhouette between two shapes on consecutive
/// frames, which is the one thing a liquid surface must not do.
#[derive(Debug, Clone)]
pub struct BoundaryRig {
    depth_x: Cell<f64>,
    depth_x_vel: Cell<f64>,
    depth_y: Cell<f64>,
    depth_y_vel: Cell<f64>,
    /// The shape's tilt, sprung like a depth so it recovers on its own. Paint only:
    /// nothing here can move the window.
    lean_x: Cell<f64>,
    lean_x_vel: Cell<f64>,
    lean_y: Cell<f64>,
    lean_y_vel: Cell<f64>,
    /// Where [`Self::point_lean`] was last pointed.
    lean_target: Cell<(f64, f64)>,
    /// The origin from the previous frame, and how much time passed, so the rig can
    /// measure its own travel. Kept here rather than in each adapter because the three
    /// of them already disagree about enough without each inventing a velocity.
    travel_from: Cell<(f64, f64)>,
    travel_seconds: Cell<f64>,
    reduced: Cell<bool>,
    target: Cell<WindowContact>,
    /// The ends the dent is currently painted on.
    ///
    /// A side is a choice rather than a distance, so it is not sprung -- but it cannot be
    /// read straight off the target either. When a contact switches ends the depth spring
    /// has barely moved while the sign flipped, so pairing the current depth with the new
    /// sign throws almost the whole dent across the pill in a single frame. The painted
    /// side is therefore held while its depth decays to neutral, and only then does the
    /// new side take over, so the shape crosses rather than steps.
    ///
    /// Written only by [`BoundaryRig::advance`]; `influence` is a pure read of it, so a
    /// renderer asking for the frame cannot itself move the crossover along.
    painted_toward: Cell<(i8, i8)>,
    last_seen: Cell<WindowContact>,
    polled_at: Cell<f64>,
    origin: Cell<(f64, f64)>,
    /// Where the pill was when the window was last read. Compared against
    /// `origin` to decide whether the measurement has been overtaken by a move.
    measured_at: Cell<(f64, f64)>,
    /// The last shape a renderer said it had drawn.
    ///
    /// A redraw gate cannot ask "is the spring moving?", because a spring that has
    /// just landed is not moving and that landing frame is the one nobody painted.
    /// It has to ask "is this different from what is on the screen?".
    ///
    /// The lean is carried beside the influence rather than inside it. An influence
    /// is a boundary measurement and knows nothing about motion; the lean is the
    /// second half of what the renderer draws, and it has to be remembered here for
    /// the gate to see it move.
    painted: Cell<(BoundaryInfluence, (f64, f64))>,
    /// Whether the whole window-boundary feature is switched on.
    ///
    /// The feature is on by default and the user can turn it off, at which point the
    /// pill has to look exactly as it did before the feature existed. That is more
    /// than "draw nothing": every channel has to read as an identity, or the body plan
    /// would still be built from a deformed contour after the user switched it off.
    ///
    /// So the flag is applied at the three reads that carry the feature out of this
    /// rig -- [`Self::influence`], [`Self::lean`] and the redraw gate through
    /// [`Self::leaning`] -- and not at the measurement. Switching it off while the
    /// pill is pressed into an edge leaves the springs where they are, so switching it
    /// back on resumes the shape it already had rather than snapping from rest. The
    /// monitor-crossing deformation is a different, older source and is untouched: it
    /// lives in `CrossingDeform` and never passes through here.
    enabled: Cell<bool>,
}

/// Whether two painted poses would look the same.
///
/// The lean tolerance is looser than the influence's because `CONTOUR_MAX_LEAN` turns
/// a unit of lean into a couple of pixels of outline movement: a thousandth of a
/// unit is a fortieth of a pixel, and a gate that fires on that keeps the pill
/// repainting forever after it has visibly settled.
fn same_pose(a: (BoundaryInfluence, (f64, f64)), b: (BoundaryInfluence, (f64, f64))) -> bool {
    const LEAN_EPSILON: f64 = 1e-3;
    a.0.same_shape(b.0)
        && (a.1 .0 - b.1 .0).abs() < LEAN_EPSILON
        && (a.1 .1 - b.1 .1).abs() < LEAN_EPSILON
}

/// The resting rig: no engagement, nothing painted, never polled.
///
/// This is the single definition of the resting state; `new()` delegates here.
impl Default for BoundaryRig {
    fn default() -> Self {
        Self {
            target: Cell::new(WindowContact::NONE),
            painted_toward: Cell::new((0, 0)),
            depth_x: Cell::new(0.0),
            depth_y: Cell::new(0.0),
            depth_x_vel: Cell::new(0.0),
            depth_y_vel: Cell::new(0.0),
            lean_x: Cell::new(0.0),
            lean_x_vel: Cell::new(0.0),
            lean_y: Cell::new(0.0),
            lean_y_vel: Cell::new(0.0),
            lean_target: Cell::new((0.0, 0.0)),
            travel_from: Cell::new((f64::NAN, f64::NAN)),
            travel_seconds: Cell::new(0.0),
            last_seen: Cell::new(WindowContact::NONE),
            reduced: Cell::new(false),
            polled_at: Cell::new(f64::NEG_INFINITY),
            origin: Cell::new((f64::NAN, f64::NAN)),
            measured_at: Cell::new((f64::NAN, f64::NAN)),
            // `at_rest()` is the painted sentinel, not a claim that the pill is at
            // rest: nothing has been drawn yet, so the first frame must paint
            // whatever the shape is, including a plain rounded pill.
            painted: Cell::new((BoundaryInfluence::at_rest(), (0.0, 0.0))),
            // On. A preference the desktop has not pushed yet leaves the feature at
            // the state every existing user already has.
            enabled: Cell::new(true),
        }
    }
}

impl BoundaryRig {
    /// A rig that has measured nothing and drawn nothing.
    ///
    /// Delegates to `Default`, so the resting state is written once and a field
    /// added to the rig cannot end up initialised twice, differently.
    pub fn new() -> Self {
        Self::default()
    }

    /// Switch the window-boundary feature on or off.
    ///
    /// See the `enabled` field for why this is applied at the reads rather than by
    /// clearing the measurement. This is the only writer.
    pub fn set_enabled(&self, enabled: bool) {
        self.enabled.set(enabled);
    }

    /// Whether the feature is on. Exposed so a renderer can skip work it would only
    /// do to be gated, and so a test can assert the flag round-trips.
    pub fn enabled(&self) -> bool {
        self.enabled.get()
    }

    /// Whether the current shape differs from the last one handed to
    /// [`Self::mark_painted`].
    ///
    /// Cheap enough to call every frame: eight float comparisons. A renderer calls
    /// this instead of [`Self::animating`] to decide whether to ask for a frame,
    /// because the shape can change without a spring moving -- reduced motion snaps
    /// the depths straight to their measurement, and the frame that has to show the
    /// result is exactly the frame no velocity reports.
    pub fn needs_paint(&self) -> bool {
        !same_pose(self.painted.get(), self.pose())
    }

    /// Record that the current shape has reached the screen.
    ///
    /// Call after submitting a frame, never during the tick: marking before the
    /// draw pass consumes the change, and the deformed frame is then considered
    /// painted and never redrawn -- the same stale-shape bug in a new place.
    pub fn mark_painted(&self) {
        self.painted.set(self.pose());
    }

    /// Everything the renderer draws from the boundary, as one value.
    ///
    /// `influence` alone is not the painted shape: the lean bends the contour while
    /// the depths are still, and a nose-to-nose comparison of influences therefore
    /// reads a leaning pill as identical to an upright one at the same contact. Both
    /// are read together here so `needs_paint` and `mark_painted` cannot disagree
    /// about what was on the screen.
    pub fn pose(&self) -> (BoundaryInfluence, (f64, f64)) {
        (self.influence(), self.lean())
    }

    /// True while the shape is still moving. The renderer's redraw gate reads it
    /// to keep painting until the shape reaches its target, the same way
    /// [`crate::deform::CrossingDeform::animating`] is read.
    ///
    /// The test is the velocity, not the depth. A pill resting against a window
    /// edge is fully engaged and stationary -- deformed, but not moving -- and a
    /// gate that watched the depth would keep asking for frames for as long as
    /// the pill sat there. `spring_01` snaps a settled spring to zero velocity,
    /// so this stops on the frame the shape lands.
    pub fn animating(&self) -> bool {
        self.depth_x_vel.get() != 0.0
            || self.depth_y_vel.get() != 0.0
            || self.target.get() != self.last_seen.get()
    }

    /// Whether the pill's shape still needs painting, for a renderer's redraw gate.
    ///
    /// Two answers have to be true together and neither is sufficient, which is why
    /// this exists rather than a renderer reading one of them:
    ///
    /// - [`Self::needs_paint`] says the shape on screen is not the shape the model
    ///   holds. It is false while the shape is stationary, which is the case a
    ///   velocity test misses when reduced motion snaps a depth straight to its
    ///   target.
    /// - [`Self::animating`] says the depth is still moving. It requests frames
    ///   only while enabled: the hidden springs still advance, but cannot change
    ///   the painted pose. Once the shape lands it stops asking for frames.
    ///
    /// Asking for a frame because the shape is wrong, and stopping when it is both
    /// right and still, is the whole of "no unnecessary redraw after deformation
    /// finishes" from issue #428, and it is the same predicate on every platform.
    pub fn needs_frame(&self) -> bool {
        self.needs_paint() || (self.enabled.get() && self.animating()) || self.leaning()
    }

    /// Whether the silhouette is still tilting. Kept apart from [`Self::animating`],
    /// which is about depth: a lean can settle while every depth is already still, and
    /// stopping the redraw there would freeze the shape mid-tilt.
    pub fn leaning(&self) -> bool {
        // The springs keep running while the feature is off -- switching it back on
        // must not restart from rest -- but nothing they do reaches the screen, so a
        // lean must not keep asking for frames. Without this the pill would repaint
        // at frame rate for a shape that is deliberately not drawn.
        if !self.enabled.get() {
            return false;
        }
        self.lean_x_vel.get() != 0.0
            || self.lean_y_vel.get() != 0.0
            || self.lean_x.get() != self.lean_target.get().0
            || self.lean_y.get() != self.lean_target.get().1
    }

    /// Lean along each axis, `-1..1`, and its velocities.
    ///
    /// Issue #428 asks the deformation to respond to "relative movement speed" and to
    /// whether the pill is "entering, leaving, or moving parallel to a window
    /// boundary". A depth alone cannot say any of that: travelling along a window edge
    /// never crosses it, so the depth stays where it was and the pill reads as frozen
    /// against the boundary it is sliding along.
    ///
    /// Lean is displacement of the *silhouette* only. It is spring-driven with the same
    /// stiffness as the depths, so it recovers on its own and cannot lag the pointer:
    /// the window still tracks the hand 1:1, and only the shape tilts.
    pub fn lean(&self) -> (f64, f64) {
        if !self.enabled.get() {
            return (0.0, 0.0);
        }
        (
            self.lean_x.get().clamp(-1.0, 1.0),
            self.lean_y.get().clamp(-1.0, 1.0),
        )
    }

    /// Point the lean at the direction the pill is travelling, `-1..1` per axis.
    ///
    /// Called once per frame by the renderer with the motion it already measures, so no
    /// platform invents its own lean and none of them needs a new input source. The
    /// value is a target, not a position: [`Self::advance`] springs toward it, which is
    /// what makes the shape lean into a move and settle back when the move stops
    /// instead of snapping.
    pub fn point_lean(&self, lean_x: f64, lean_y: f64) {
        self.lean_target.set((
            if lean_x.is_finite() {
                lean_x.clamp(-1.0, 1.0)
            } else {
                0.0
            },
            if lean_y.is_finite() {
                lean_y.clamp(-1.0, 1.0)
            } else {
                0.0
            },
        ));
    }

    /// True when the last advance was under reduced motion. The renderer reads it
    /// to skip the emphasis channels as well as the deformation, so the
    /// preference removes the whole effect rather than half of it.
    pub fn reduced(&self) -> bool {
        self.reduced.get()
    }

    /// Whether it is time to re-read the application window.
    ///
    /// Renderers ask this *before* querying, because the query is the expensive
    /// half; calling it every frame only for the interval to discard the answer
    /// pays for a window-server round trip 29 times out of 30. See
    /// [`WINDOW_POLL_SECONDS`].
    pub fn is_due(&self, now: f64) -> bool {
        self.is_due_while(now, false)
    }

    /// [`Self::is_due`], told whether a gesture is moving the pill right now.
    ///
    /// A drag that has not yet met anything measures no contact, so no spring starts
    /// and `animating()` stays false -- and the parked interval then applies to a pill
    /// travelling across the desk at speed. A window crossed entirely between two
    /// slow polls is never seen: the pill enters it and is fully inside by the next
    /// read, so neither the approach cue nor the dent appears for that pass, and the
    /// screen-edge and lean paths cannot recover a window contact they never measured.
    ///
    /// The caller knows this and the rig does not, because "a hand is moving the pill"
    /// is a property of the gesture, not of the shape: the rig's own `animating()`
    /// deliberately answers about springs so a parked pill stops polling.
    pub fn is_due_while(&self, now: f64, dragging: bool) -> bool {
        if !now.is_finite() {
            return false;
        }
        let then = self.polled_at.get();
        if !then.is_finite() {
            // Never read. A launch has no window to compare against, so the first
            // frame always queries; the sentinel is why this cannot be an elapsed
            // comparison, since subtracting it would be infinite.
            return true;
        }
        // Two clocks, because the two cases want opposite answers. A pill sitting
        // still is the common case and the query buys nothing there, so it is read on
        // the slow interval. A pill whose shape is still moving has a reason to look
        // now, and answering from a measurement made half a second ago is exactly the
        // lag that reads as a dropped frame.
        // A drag is a reason to look now, for the same reason a moving shape is: the
        // pill is somewhere new and the measurement is about to be wrong.
        let interval = if dragging || self.animating() {
            WINDOW_POLL_SECONDS_ANIMATING
        } else {
            WINDOW_POLL_SECONDS
        };
        now - then >= interval
    }

    /// Make the next frame query immediately.
    ///
    /// Called when a gesture starts. Without it the first frame of a drag can read
    /// a measurement up to [`WINDOW_POLL_SECONDS`] old, so a pill picked up across a
    /// window edge would arrive at the edge either already deformed or still round.
    /// One extra query per gesture costs nothing and removes the worst case
    /// entirely, which is cheaper than shortening the interval and putting the
    /// window server back on the frame path.
    pub fn invalidate(&self) {
        self.polled_at.set(f64::NEG_INFINITY);
    }

    /// Whether the pill has moved far enough since the last window read that the
    /// contact measured then no longer describes where it is.
    ///
    /// A renderer re-homes the pill itself -- a display change, a clamp after a drag,
    /// a monitor disappearing -- and the measurement then describes a window the pill
    /// has left. The query cannot notice, because it is plausibly fresh; only the
    /// renderer knows the pill moved without asking.
    ///
    /// The comparison is against the poll, not against the previous frame: the
    /// previous frame is one drag step ago, and every drag step is a move.
    pub fn stale_since_poll(&self) -> bool {
        let (ox, oy) = self.origin.get();
        let (mx, my) = self.measured_at.get();
        if !ox.is_finite() || !oy.is_finite() || !mx.is_finite() || !my.is_finite() {
            return false;
        }
        (ox - mx).abs().max((oy - my).abs()) > REHOME_SLOP_PX
    }

    /// Record where the pill was when the contact was measured.
    ///
    /// The origin is passed rather than read from `self.origin`, because those are two
    /// different moments. `self.origin` is where the pill is on the frame that *calls*
    /// this, and the walk it describes measured a rectangle computed from its own frame's
    /// position. When the two differ -- the pill moved more than `REHOME_SLOP_PX` on the
    /// frame the poll came due, which is exactly the frame the poll exists for -- the
    /// contact was measured at the passed origin and stamped with the newer one. The
    /// next frame then reported `stale_since_poll() == false` for a measurement that was
    /// already a frame behind, and the re-home it should have forced never happened.
    pub fn note_measured_origin(&self, origin_x: f64, origin_y: f64) {
        self.measured_at.set((origin_x, origin_y));
    }

    /// Record where the pill was when this contact was measured.
    pub fn note_origin(&self, origin_x: f64, origin_y: f64) {
        // A renderer that cannot say where the pill is must be able to *clear* the
        // record: keeping the old origin made the next real position look like a move.
        self.origin.set((origin_x, origin_y));
    }

    /// Record where the pill is this frame and how long the frame lasted, and point the
    /// lean at the resulting motion.
    ///
    /// The renderers already call [`Self::note_origin`] every frame; this is the same
    /// fact plus `dt`, which is all the rig needs to measure speed itself. Doing it here
    /// keeps the three adapters from each dividing a displacement their own way, and it
    /// means a platform that stops calling this simply stops leaning rather than
    /// leaning on a stale velocity forever.
    ///
    /// The first sample after a gap (a re-home, a suspended app, a reset) has no
    /// previous point and produces no lean. That is deliberate: the distance across a
    /// re-home is not travel, and leaning into it would tilt the pill on a jump it never
    /// made.
    pub fn note_travel(&self, origin_x: f64, origin_y: f64, dt: f64) {
        let usable = origin_x.is_finite() && origin_y.is_finite() && dt.is_finite() && dt > 0.0;
        if !usable {
            self.travel_from.set((f64::NAN, f64::NAN));
            self.travel_seconds.set(0.0);
            self.point_lean(0.0, 0.0);
            return;
        }
        let (px, py) = self.travel_from.get();
        let seconds = self.travel_seconds.get() + dt;
        // A long frame is a stall, not a slow move: dividing a normal displacement by
        // half a second reads as barely moving, and the shape would go still exactly
        // when the app is struggling. The sample is dropped instead, so the lean holds
        // where it was and resumes on the next real frame.
        if seconds > TRAVEL_MAX_SAMPLE_SECONDS {
            // A stall that reports no movement says the pill is still. The lean it was
            // given describes motion that has ended, so it is cleared rather than held,
            // or repeated slow frames would keep a stationary pill tilted. A stall with a
            // changed origin keeps its lean, as above.
            if px.is_finite() && py.is_finite() && origin_x == px && origin_y == py {
                self.point_lean(0.0, 0.0);
            }
            self.travel_from.set((origin_x, origin_y));
            self.travel_seconds.set(0.0);
            return;
        }
        if px.is_finite() && py.is_finite() {
            let (vx, vy) = ((origin_x - px) / seconds, (origin_y - py) / seconds);
            let (lean_x, lean_y) = lean_for_motion(vx, vy);
            self.point_lean(lean_x, lean_y);
            self.travel_from.set((origin_x, origin_y));
            self.travel_seconds.set(0.0);
        } else {
            // Nothing to compare against yet: this sample becomes the reference.
            self.travel_from.set((origin_x, origin_y));
            self.travel_seconds.set(0.0);
        }
    }

    /// Record that the window was just read, so [`Self::is_due`] measures from
    /// this read rather than the last one.
    pub fn note_poll(&self, now: f64) {
        if now.is_finite() {
            self.polled_at.set(now);
        }
    }

    /// Forget the window. Used when the platform re-homes the pill itself, and
    /// after a display change, so a boundary that no longer exists cannot keep
    /// the pill deformed.
    ///
    /// The poll deadline is left alone: this forgets a window, it does not tell
    /// the renderer when to look for the next one, and re-arming the deadline
    /// here would let a repeated forget turn into a per-frame query.
    pub fn reset(&mut self) {
        self.depth_x.set(0.0);
        self.depth_x_vel.set(0.0);
        self.depth_y.set(0.0);
        self.depth_y_vel.set(0.0);
        self.reduced.set(false);
        // The target goes with the depth. Clearing only the live value left the rig
        // easing back toward the very window it had been told to forget, so the pill
        // re-deformed a third of a second later with nothing under it.
        self.target.set(WindowContact::NONE);
        self.last_seen.set(WindowContact::NONE);
        // The measurement's position belongs to the forgotten contact too. Keeping
        // it makes a failed follow-up read repeatedly look stale and can re-arm the
        // expensive poll on every frame until another measurement succeeds.
        self.measured_at.set((f64::NAN, f64::NAN));
        // The lean goes with it. `reset` is what a re-home calls, and the jump across a
        // re-home is a displacement the next travel sample would otherwise read as
        // movement -- the pill would tilt into a jump it never made. The travel origin
        // is cleared as well, so the first sample after the reset is a reference rather
        // than a comparison.
        self.lean_x.set(0.0);
        self.lean_x_vel.set(0.0);
        self.lean_y.set(0.0);
        self.lean_y_vel.set(0.0);
        self.lean_target.set((0.0, 0.0));
        self.travel_from.set((f64::NAN, f64::NAN));
        self.travel_seconds.set(0.0);
    }

    /// Current paint state, suitable for the renderer whether or not a frame has
    /// been advanced since the last one.
    pub fn influence(&self) -> BoundaryInfluence {
        // Off is the identity, not merely "undrawn": `body_plan_for` builds
        // the painted body from this influence.
        if !self.enabled.get() {
            return BoundaryInfluence::at_rest();
        }
        let target = self.target.get();
        // Reduced motion paints the current measurement directly: the preference asks
        // for no transition, so there is no crossing to pass through.
        if self.reduced.get() {
            return WindowContact {
                depth_x: self.depth_x.get(),
                depth_y: self.depth_y.get(),
                toward_x: target.toward_x,
                toward_y: target.toward_y,
            }
            .calm();
        }
        // The side comes from the latch rather than the measurement: a contact that has
        // just switched ends keeps denting the end it is painted on until its depth has
        // decayed. `advance` owns that decision, so a renderer reading this cannot move
        // the crossover along by asking for a frame twice.
        let (toward_x, toward_y) = self.painted_toward.get();
        WindowContact {
            depth_x: self.depth_x.get(),
            depth_y: self.depth_y.get(),
            toward_x,
            toward_y,
        }
        .influence()
    }

    /// Store the newest window measurement.
    ///
    /// Separate from [`Self::advance`] because application-window measurement is
    /// throttled while screen-edge contact is recomposed on the frame path. The shape
    /// spring advances each frame. Clamping here prevents a measurement from banking
    /// depth that `advance` would then have to spend frames unwinding.
    pub fn set_target(&mut self, target: WindowContact) {
        if !target.depth_x.is_finite() || !target.depth_y.is_finite() {
            self.target.set(WindowContact::NONE);
            return;
        }
        self.target.set(WindowContact {
            depth_x: target.depth_x.clamp(0.0, 1.0),
            depth_y: target.depth_y.clamp(0.0, 1.0),
            toward_x: target.toward_x.clamp(-1, 1),
            toward_y: target.toward_y.clamp(-1, 1),
        });
    }

    /// Advance one frame toward the stored target.
    ///
    /// `stiffness` is the platform's own spring stiffness, so the boundary
    /// follows at the speed the rest of the pill's transitions use. Reduced motion
    /// snaps the contact indication to its target while keeping the silhouette at
    /// rest: the preference switches off the elastic shape transition.
    pub fn advance(&mut self, stiffness: f64, dt: f64, reduced_motion: bool) -> BoundaryInfluence {
        if reduced_motion {
            // The contact is still known, and still worth showing: the preference
            // removes the elastic shape, not the fact that the pill has met a window.
            // The depths are pinned straight to the measurement -- no spring, nothing
            // to ease -- and `calm` spends them on the border and the ring only.
            //
            // Resetting to rest here was the bug: it threw the measurement away, so
            // every renderer painted an untouched pill and the indication `calm`
            // describes could not reach a single frame.
            self.reduced.set(true);
            let target = self.target.get();
            self.last_seen.set(target);
            // The side goes with the depth, but what that costs is worth stating
            // precisely, because it is easy to describe the wrong bug here.
            //
            // Under the preference the contour does not dent at all: `calm` pins both
            // scales to 1.0, and `engaged_depths` refuses to hand out a depth unless a
            // scale actually moved. What the user sees is the border lift and the
            // contact ring. So a stale latch paints no dent on the wrong side -- the
            // cost lands on the *next* full-motion frame, which reads this latch, paints
            // the old side at near-full depth, and then travels to the one on screen.
            // That is the reversal the user sees, and it is one frame of it, not a
            // wrong-side dent while the preference is on.
            self.painted_toward.set((target.toward_x, target.toward_y));
            self.depth_x.set(target.depth_x);
            self.depth_x_vel.set(0.0);
            self.depth_y.set(target.depth_y);
            self.depth_y_vel.set(0.0);
            // The lean is pinned rather than returned from here, because the early
            // return skips the spring that would otherwise settle it. Left alone, a
            // preference flipped on mid-drag holds `leaning()` true forever: the
            // predicate compares these against a target that is never read, so the
            // redraw gate never closes and the pill repaints at rest -- the exact
            // failure issue #428 rules out, from the branch that exists to remove
            // motion.
            self.lean_x.set(0.0);
            self.lean_x_vel.set(0.0);
            self.lean_y.set(0.0);
            self.lean_y_vel.set(0.0);
            self.lean_target.set((0.0, 0.0));
            return self.influence();
        }
        self.reduced.set(false);
        let target = self.target.get();
        // A side change is also a *depth* change: while the dent is moving from one end
        // of an axis to the other, the spring is driven to zero so the shape goes
        // neutral on the old end before it grows on the new one. Without this the depth
        // would spring straight toward the new contact, never fall, and the whole dent
        // would appear on the far end in a single frame -- the step the spring exists to
        // prevent.
        //
        // A side is adopted at once when it is wanted and nothing is painted on the other
        // end (`px == 0`), or when the wanted side is already the painted one. Otherwise
        // the dent decays on the painted end first.
        //
        // A contact that has ended is the case that has to keep its side. `wanted == 0`
        // used to release the latch in the same frame the measurement went to zero, and
        // a zero side is no dent at all: the surviving depth, which takes tens of frames
        // to decay, was spent on nothing, so the contour dropped its whole edge
        // deformation in a single frame. Holding the side while there is depth left to
        // spend makes the depth decay the thing that is seen, which is the release the
        // spring was already computing. Once the depth is below the crossing release
        // threshold there is nothing left for the side to shape, so it goes -- and it
        // has to go, because `influence` builds the contact from this latch and a stale
        // one is a dent that never leaves.
        let (mut px, mut py) = self.painted_toward.get();
        let settle = |painted: i8, wanted: i8, depth: f64| {
            if wanted == painted || painted == 0 || depth <= SIDE_CROSSOVER_RELEASE {
                wanted
            } else {
                painted
            }
        };
        px = settle(px, target.toward_x, self.depth_x.get());
        py = settle(py, target.toward_y, self.depth_y.get());
        self.painted_toward.set((px, py));
        let crossing_x = px != target.toward_x && self.depth_x.get() > SIDE_CROSSOVER_RELEASE;
        let crossing_y = py != target.toward_y && self.depth_y.get() > SIDE_CROSSOVER_RELEASE;
        let goal_x = if crossing_x { 0.0 } else { target.depth_x };
        let goal_y = if crossing_y { 0.0 } else { target.depth_y };
        spring_01(&self.depth_x, &self.depth_x_vel, goal_x, stiffness, dt);
        spring_01(&self.depth_y, &self.depth_y_vel, goal_y, stiffness, dt);
        // The spring ignores non-positive or non-finite time. Do not acknowledge
        // the target on such a frame: otherwise the redraw gate can see neither
        // movement nor an unconsumed target and skip the next visible transition.
        if dt.is_finite() && dt > 0.0 {
            self.last_seen.set(target);
        }
        // The lean recovers whether or not anything is engaged, so a pill that leaves a
        // boundary straightens up instead of keeping the tilt of the last move. Under
        // reduced motion it is pinned at zero: the caller zeroes the depths, and a tilt
        // with no dent behind it would be exactly the motion the preference removes.
        //
        // That pin does *not* happen here. A calmed frame returns from the early arm of
        // `advance` above, which zeroes the lean and its velocities itself; reaching this
        // line means `advance` took the full-motion path and `self.reduced` is false. The
        // branch below is therefore defensive against `reduced` being set by anything
        // else -- it is not the path a calmed frame takes, and describing it as one is
        // what made this comment wrong.
        let (lean_x_target, lean_y_target) = if self.reduced.get() {
            (0.0, 0.0)
        } else {
            self.lean_target.get()
        };
        // Signed, because a lean has two directions: `spring_01` would clamp a
        // leftward or upward target to zero, and the pill could then only lean the
        // way positive runs.
        spring_signed(&self.lean_x, &self.lean_x_vel, lean_x_target, stiffness, dt);
        spring_signed(&self.lean_y, &self.lean_y_vel, lean_y_target, stiffness, dt);
        self.influence()
    }
}

/// Longest gap, in seconds, over which [`BoundaryRig::note_travel`] will average a
/// move.
///
/// Past this the sample is a stall or a re-home rather than a frame, and the
/// displacement does not describe how fast the pill is going.
pub const TRAVEL_MAX_SAMPLE_SECONDS: f64 = 0.25;

/// Below this speed the pill does not lean at all, in px/s.
///
/// A pointer at rest still jitters by a pixel or two, and a lean driven by that is a
/// shape that shivers while the hand is still. The deadzone is well under a slow,
/// deliberate move and well over sensor and event noise.
pub const LEAN_DEADZONE_PX: f64 = 40.0;

/// At and above this speed the lean is full, in px/s.
///
/// A brisk drag across a screen is a few thousand px/s, so this saturates before the
/// fastest thing a hand actually does. Saturating matters more than the exact value:
/// an unbounded lean would keep tilting past anything a shape can carry.
pub const LEAN_FULL_SPEED_PX: f64 = 1200.0;

/// The lean a movement of `(vx, vy)` px/s should aim at, in `-1..1` per axis.
///
/// The direction comes from the velocity and the magnitude from the speed, so a slow
/// diagonal leans the same *way* as a fast one and only less far. Both are needed:
/// #428 §3.4 asks the shape to respond to relative movement speed *and* to the direction of
/// travel, and either alone leaves half the question unanswered.
///
/// Eased between the deadzone and saturation so the first lean and the full lean are
/// both reached without a corner. A linear ramp would step in both places, which is
/// the snap the rest of this module exists to avoid.
pub fn lean_for_motion(vx: f64, vy: f64) -> (f64, f64) {
    if !vx.is_finite() || !vy.is_finite() {
        return (0.0, 0.0);
    }
    let speed = vx.hypot(vy);
    if speed <= LEAN_DEADZONE_PX {
        return (0.0, 0.0);
    }
    let span = LEAN_FULL_SPEED_PX - LEAN_DEADZONE_PX;
    // `span` cannot be zero or negative, because the saturation constant is asserted
    // to be the larger of the two; the guard keeps a future edit from dividing by it.
    let t = if span > 0.0 {
        smoothstep((speed - LEAN_DEADZONE_PX) / span)
    } else {
        1.0
    };
    (vx / speed * t, vy / speed * t)
}

/// Everything a renderer needs before it draws the body, from one call.
///
/// The three backends each used to open the same way: ask for the paint transform, ask
/// for the body plan with it, pull the content rectangle and the fill out of the plan,
/// and keep a second copy of the transform for the border and the ring. That is fourteen
/// lines repeated three times, and it drifted exactly as you would expect -- one platform
/// laid its interior out in `plan.content` and two in the body rectangle, so the same
/// press spilled content outside the silhouette on one backend and not the others.
///
/// Hidden behind one call, the prologue cannot drift: a renderer that gets a frame gets
/// the transform the plan was built from, which is the only way its border and its ring
/// can agree with the body while a lean is running.
///
/// The transform is passed in rather than assembled here so each renderer keeps its own
/// accessor for it -- `pill_paint_transform` is read by the overlays and by the tests too,
/// and one definition per backend is what stops a second, subtly different transform
/// existing. The borrow discipline is the caller's either way, and taking the value keeps
/// the call site's borrows ending before the layout is asked for, the way they did before
/// the prologue was collapsed.
pub fn body_frame(
    transform: PillTransform,
    laid_out: (f64, f64, f64, f64),
    expand_t: f64,
    inflate: f64,
    typing: bool,
) -> Option<(PillTransform, BodyPlan)> {
    body_plan_for(transform, laid_out, expand_t, inflate, typing).map(|plan| (transform, plan))
}

/// Map the laid-out rectangle to the body rectangle for attached overlays.
///
/// This affine map follows the body *box*, not its non-affine dent or lean.
/// A rounded ring or flash can therefore diverge from the sampled contour.
///
/// Attached outlines -- the long-press ring, the flash -- are drawn outside the body,
/// and both deformation sources move the body, so an outline left on the laid-out
/// rectangle detaches from it. Folding both sources into one affine map about the
/// body's own centre maps their rectangles without a per-source case:
///
/// - A monitor seam is a scale about the pill's centre, and this is that same scale
///   about that same centre while the body is still the laid-out rectangle.
/// - Window contact is deliberately *not* a scale about the centre -- it holds the far
///   edge where the layout put it and moves only the pressed one, which is why the body
///   rect carries it. Mapping the laid-out rectangle onto the body rect is exactly that
///   per-side movement of the box. At a full press the near edge travels
///   [`WINDOW_SQUEEZE`] of the pill's width,
///   which is several times the ring's own 2px inset.
///
/// The body itself must never be drawn through this: it already carries both sources
/// through [`PillTransform::body_rect`], and applying them again deforms it twice.
///
/// Returns `(scale_x, scale_y, translate_x, translate_y)` for a canvas that draws the
/// outline in laid-out coordinates -- `translate(centre_of_body)`, `scale`, then
/// `translate(-centre_of_laid_out)`.
pub fn outline_follows_body(
    laid_out: (f64, f64, f64, f64),
    body: (f64, f64, f64, f64),
) -> (f64, f64, f64, f64) {
    let (_, _, laid_w, laid_h) = laid_out;
    let sx = if laid_w > 0.0 { body.2 / laid_w } else { 1.0 };
    let sy = if laid_h > 0.0 { body.3 / laid_h } else { 1.0 };
    (sx, sy, body.0 + body.2 / 2.0, body.1 + body.3 / 2.0)
}

/// How a deformed body sits against the rectangle its content was laid out in.
///
/// Every backend paints the body under the same three numbers, and each of them
/// used to derive them from [`outline_follows_body`] with the same four
/// comparisons. The platform keeps only the affine calls.
pub struct BodyFollow {
    /// Centre of the laid-out rect, the fixed point of the scale.
    pub laid_centre: (f64, f64),
    /// Offset from the laid-out centre to the body's centre.
    pub shift: (f64, f64),
    /// Body size against the laid-out size, per axis.
    pub scale: (f64, f64),
}

/// The transform a body needs when it no longer sits on its laid-out rect.
///
/// `None` means the two agree to within `f64::EPSILON` on all four numbers, so
/// the caller paints without a transform. The tolerance is deliberate: a body
/// that is a hair off its rect would otherwise push and pop a transform every
/// frame for no visible difference.
pub fn body_follow(
    laid_out: (f64, f64, f64, f64),
    body: (f64, f64, f64, f64),
) -> Option<BodyFollow> {
    let (sx, sy, centre_x, centre_y) = outline_follows_body(laid_out, body);
    let laid_centre = (laid_out.0 + laid_out.2 / 2.0, laid_out.1 + laid_out.3 / 2.0);
    let shift = (centre_x - laid_centre.0, centre_y - laid_centre.1);
    let moved = shift.0.abs() > f64::EPSILON
        || shift.1.abs() > f64::EPSILON
        || (sx - 1.0).abs() > f64::EPSILON
        || (sy - 1.0).abs() > f64::EPSILON;
    moved.then_some(BodyFollow {
        laid_centre,
        shift,
        scale: (sx, sy),
    })
}

/// The prologue every backend's `draw_pill` opens with, in one call.
///
/// Returns the transform to push around the body and the [`BodyPaint`] the draws take
/// their numbers from -- or `None`, meaning this frame draws no body at all. The paint is
/// unpacked here rather than at each call site so a backend cannot read the body
/// rectangle where the content rectangle is meant: the outline gives way inside the body,
/// so content laid out against it hangs out of a silhouette that is no longer there.
pub fn body_paint_for<T: BodyRenderer>(
    state: &T,
    laid_out: (f64, f64, f64, f64),
    expand_t: f64,
) -> Option<(PillTransform, BodyPlan, BodyPaint)> {
    let (transform, plan) = frame_for(state, laid_out, expand_t)?;
    let paint = plan.paint();
    Some((transform, plan, paint))
}

/// The transform and the plan for one frame, from the state a backend holds.
///
/// The two lines every renderer opened `draw_pill` with, once: ask for the paint
/// transform, ask for the plan from it, and give up the frame when the layout has no
/// body (the typing panel). The transform comes back alongside because the border and
/// the ring read their emphasis from it, and a renderer that rebuilt it separately
/// could disagree with the body it is drawing around.
///
/// The boundary borrow ends before the layout is asked for, even though no layout
/// function reaches the rig today: a borrow held across a call that might is a deadlock
/// waiting for the next edit, not a problem for this one.
pub fn frame_for<T: BodyRenderer>(
    state: &T,
    laid_out: (f64, f64, f64, f64),
    expand_t: f64,
) -> Option<(PillTransform, BodyPlan)> {
    let transform = {
        let boundary = state.boundary_rig().borrow();
        let (lean_x, lean_y) = boundary.lean();
        pill_transform(
            state.crossing_deform().borrow().scales(),
            boundary.influence(),
        )
        .with_lean(lean_x, lean_y)
    };
    body_frame(
        transform,
        laid_out,
        expand_t,
        state.inflate(),
        state.typing(),
    )
}

/// Undo the brief paint-only press dip for the body interaction rectangle.
/// Boundary, seam and lean transforms never enter this calculation: interaction
/// retains the pre-existing layout footprint independently of the painted contour.
pub fn undipped_body_rect(layout: (f64, f64, f64, f64), dip: f64) -> (f64, f64, f64, f64) {
    if !(dip > 0.0 && dip < 1.0) {
        return layout;
    }
    let (x, y, width, height) = layout;
    let w = width / (1.0 - dip);
    let h = height / (1.0 - dip);
    (x + (width - w) / 2.0, y + (height - h) / 2.0, w, h)
}

/// The four numbers a renderer draws with, in the order every draw helper takes them.
///
/// Open-coded as `let (bx, by, bw, bh) = plan.content.rect(); let fill = plan.fill;` in
/// each of the three backends -- two lines, three times, and the sort of pair that
/// drifts into one backend reading the body rectangle while the others read the content
/// rectangle. That is exactly the drift this file already fixed once.
pub struct BodyPaint {
    /// The content rectangle: what the interior is laid out against.
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub fill: [f64; 4],
    /// The painted contour bounds, not the interaction rectangle. The latter
    /// remains on the undeformed layout even when the visible body gives way.
    pub body: (f64, f64, f64, f64),
}

impl BodyPaint {
    /// The rectangle and fill as one tuple, for the renderers that take their numbers
    /// one at a time. Destructuring five fields is five lines in each of the three
    /// `draw_pill`s and the same five in all of them; this is one line, and it is the
    /// same tuple the layout already produces.
    pub fn cols(&self) -> (f64, f64, f64, f64, [f64; 4]) {
        (self.x, self.y, self.width, self.height, self.fill)
    }

    /// The painted body's contour bounds, distinct from the content rectangle.
    ///
    /// Unlike `cols`, these bounds describe the painted contour rather than
    /// the rectangle used for content layout. They are not interaction bounds.
    pub fn body(&self) -> (f64, f64, f64, f64) {
        self.body
    }
}

impl BodyPlan {
    /// What the content is laid out against and what fills the silhouette.
    ///
    /// The content rectangle, not the body rectangle: the body is drawn from the
    /// contour, which gives way inside that rectangle, so content laid out against it
    /// hangs out of an outline that is no longer there.
    pub fn paint(&self) -> BodyPaint {
        let (x, y, width, height) = self.content.rect();
        BodyPaint {
            x,
            y,
            width,
            height,
            fill: self.fill,
            body: self.body,
        }
    }
}

/// What a renderer must expose for [`impl_body_renderer!`] to build its prologue and its
/// paint transform.
///
/// The three backends answered every one of these identically, so the answers live
/// behind one trait and the *differences* stay in the adapters: how the canvas is
/// drawn, and where the pill sits. Splitting it this way means a backend cannot quietly
/// build its transform from a different influence than the plan it paints.
pub trait BodyRenderer {
    /// The boundary rig whose influence and lean shape this frame.
    fn boundary_rig(&self) -> &core::cell::RefCell<BoundaryRig>;
    /// The monitor-crossing deformation.
    fn crossing_deform(&self) -> &core::cell::RefCell<crate::deform::CrossingDeform>;
    /// Draw-time inflate, 0..1.
    fn inflate(&self) -> f64;
    /// Whether the pill is in the enlarged typing layout, which has no body.
    fn typing(&self) -> bool;
}

/// Emit a renderer's paint transform and body prologue from one definition.
///
/// Both bodies were byte-identical in GTK, macOS and Windows for several commits, and
/// the cost of that is not the lines -- it is that the copy which drifts is the one
/// nobody is looking at. `body_frame` already collapsed the plan half; this collapses
/// the transform half and the two-line prologue above it.
#[macro_export]
macro_rules! impl_body_renderer {
    ($ty:ty, $fn:ident) => {
        /// The one paint-only transform for this frame.
        ///
        /// Both deformation sources are composed into one transform rather than applied
        /// as two nested ones, so a pill crossing a monitor seam while it straddles an
        /// application window edge gets one push/pop around one body instead of two,
        /// with two origins to keep in agreement. The scales multiply by design: that is
        /// what `pill_transform` is for. The native window and saved position do not move;
        /// body hit testing stays on the undeformed layout (issue #428).
        pub(crate) fn $fn(state: &$ty) -> $crate::boundary::PillTransform {
            let boundary = $crate::boundary::BodyRenderer::boundary_rig(state).borrow();
            let (lean_x, lean_y) = boundary.lean();
            $crate::boundary::pill_transform(
                $crate::boundary::BodyRenderer::crossing_deform(state)
                    .borrow()
                    .scales(),
                boundary.influence(),
            )
            .with_lean(lean_x, lean_y)
        }

        /// The four answers [`$crate::boundary::BodyRenderer`] needs. A backend supplies
        /// the fields and nothing else: what shapes a frame is the same everywhere, and
        /// what differs between the backends is how a canvas is painted and where the
        /// pill sits -- neither of which is a question this trait asks.
        impl $crate::boundary::BodyRenderer for $ty {
            fn boundary_rig(&self) -> &::core::cell::RefCell<$crate::boundary::BoundaryRig> {
                &self.boundary
            }

            fn crossing_deform(&self) -> &::core::cell::RefCell<$crate::deform::CrossingDeform> {
                &self.crossing
            }

            fn inflate(&self) -> f64 {
                self.inflate_t.get()
            }

            fn typing(&self) -> bool {
                self.is_typing()
            }
        }
    };
}

/// The part of a body rectangle inside its painted outline's *axis-aligned bounds*.
///
/// This is an axis budget, not a containment guarantee. It is the body rectangle
/// intersected with [`crate::contour::Contour::bounds`], the box the silhouette fits
/// in, and the silhouette is not that box: a 120x32 capsule leaves both upper corners
/// of the rectangle outside its own rounded outline, and a diagonal lean bows the edges
/// further out. Content placed exactly on this rectangle can therefore land outside the
/// painted pill at a corner, and a painter that trusts this as "certainly inside the
/// outline" will draw into that corner.
///
/// It is what the renderers need anyway, because they lay content out in axis-aligned
/// rows and columns and what a press changes is which *stretch* of the axis is
/// available. A consumer that needs the curved boundary itself has to clip to the
/// contour, which is what the interior pass does; this rectangle is the cheap
/// conservative answer for layout only.
///
/// The body rectangle intersected with the contour's own bounds. No border inset is
/// subtracted: at rest the two are the same rectangle, and pulling content inward now
/// would change the resting look to fix a deformed one. Only a deformed frame pulls it
/// in, and only on the axis that gave way. Never inverted: a pill too small to hold the
/// intersection is clamped to zero width at the intersection's near edge rather than a
/// negative width, because a negative size is a rectangle that draws backwards on two backends.
/// An empty silhouette has no bounds to intersect, so it gets a zero rectangle at the
/// origin rather than the `inf - inf` an empty contour would otherwise produce.
fn content_within(
    outline: &crate::contour::Contour,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> BodyContent {
    // The intersection of the body rectangle and the painted outline. The two agree at
    // rest, and where a press has pulled an edge in the outline is the smaller of them --
    // which is the whole reason this is measured from the outline and not the rectangle.
    if outline.points().is_empty() {
        return BodyContent {
            x: 0.0,
            y: 0.0,
            width: 0.0,
            height: 0.0,
        };
    }
    let (min_x, min_y, max_x, max_y) = outline.bounds();
    let left = x.max(min_x);
    let top = y.max(min_y);
    let right = ((x + width).min(max_x)).max(left);
    let bottom = ((y + height).min(max_y)).max(top);
    BodyContent {
        x: left,
        y: top,
        width: right - left,
        height: bottom - top,
    }
}

/// The paint-only transform a renderer applies around the pill body.
///
/// Two deformation sources share one transform rather than nesting two. The scales
/// do multiply (`cx * sx`), which is what nesting would do too -- the difference is
/// that this is one transform, applied once around one body, instead of two nested
/// ones with two origins to keep in agreement.
///
/// The emphasis channels do not compose at all: `lift` and `contact` exist only on
/// the window influence, and are copied through here. The monitor crossing is a
/// scale and nothing else, so there is no second candidate to compare against.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PillTransform {
    /// The combined paint scale about the pill centre on each axis.
    ///
    /// Kept for the boundary response and for anything that wants one number for
    /// "how deformed is this frame". The body itself is not scaled by this: it is drawn from
    /// [`Self::body_rect`], which separates the two sources so the window holds the
    /// pressed edge still and the monitor seam stays centred.
    pub scale_x: f64,
    pub scale_y: f64,
    /// The monitor-crossing scale alone, 1.0 when the pill is not on a seam.
    ///
    /// [`Self::body_rect`] has already applied this, so the body and contour-following
    /// overlays must be painted without an additional transform. Applying it again
    /// scales the seam twice. The remaining legacy box-mapped path is used only
    /// when the contour does not need to follow a seam, press or lean.
    ///
    /// The window deformation is the opposite shape: it must leave the far edge
    /// exactly where the layout put it, so it cannot be expressed as a transform
    /// about a centre and only `body_rect` can carry it.
    pub crossing_x: f64,
    pub crossing_y: f64,
    /// 0..1 emphasis for the renderer's raised layer.
    pub lift: f64,
    /// 0..1 emphasis for the renderer's interaction tint.
    pub contact: f64,
    /// Which side is being pressed, `-1`/`+1`, or `0` for uniform.
    pub toward_x: i8,
    pub toward_y: i8,
    /// Per-axis cue depth, 0..1. `contact` is their sum and saturates at 1.0 for a
    /// single axis, so it cannot stand in for them. This is what the border lift and
    /// the ring read, and it is non-zero while the pill is merely *approaching*.
    pub depth_x: f64,
    pub depth_y: f64,
    /// Per-axis **press**, 0..1: zero until the pill touches the boundary.
    ///
    /// [`Self::body_rect`] is built from these rather than from `depth_*`. The
    /// difference is the whole approach response: inside the band but outside the
    /// window the pill brightens and its silhouette stays the rest capsule, and only a
    /// real overlap dents it. Feeding the cue depth to the rectangle started the dent
    /// 6 px before contact, which is what a hard monitor edge does and what the issue
    /// asks a window boundary not to do.
    pub press_x: f64,
    pub press_y: f64,
    /// The silhouette's tilt, `-1..1` per axis, from the rig's lean springs.
    ///
    /// Carried here rather than read inside [`Self::body_plan`] so the plan stays a
    /// pure function of its transform: a caller that has no rig, such as a test or a
    /// renderer drawing an offscreen frame, gets a still silhouette for free.
    pub lean_x: f64,
    pub lean_y: f64,
}

impl PillTransform {
    /// No transform: the renderer draws the pill exactly as laid out.
    pub const IDENTITY: Self = Self {
        scale_x: 1.0,
        scale_y: 1.0,
        lift: 0.0,
        contact: 0.0,
        toward_x: 0,
        toward_y: 0,
        depth_x: 0.0,
        depth_y: 0.0,
        press_x: 0.0,
        press_y: 0.0,
        lean_x: 0.0,
        lean_y: 0.0,
        crossing_x: 1.0,
        crossing_y: 1.0,
    };

    /// The pill's body rectangle for this frame, in the layout's coordinates.
    ///
    /// Every renderer draws the body from this, so the shape decision is made once
    /// rather than three times. The squeeze on an axis that met an edge is anchored
    /// on the far edge, so left and right presses remain asymmetric. A bulge already
    /// present from the other axis transitions smoothly from centred to that anchor;
    /// its remaining growth can extend past the laid-out far edge during the handover.
    /// The perpendicular axis grows, because
    /// material pushed out of the dent has to go somewhere. At rest the laid-out rect
    /// comes back unchanged, which is what keeps an idle pill pixel-exact.
    pub fn body_rect(&self, rx: f64, ry: f64, pill_w: f64, pill_h: f64) -> (f64, f64, f64, f64) {
        let w = if pill_w.is_finite() {
            pill_w.max(0.0)
        } else {
            0.0
        };
        let h = if pill_h.is_finite() {
            pill_h.max(0.0)
        } else {
            0.0
        };
        // Reduced motion still reports its depths so the border and ring can show the
        // contact, but it must not move the outline, so the geometry reads the gated
        // pair. Either axis may be the pressing one -- the pill parked against the
        // floor presses only Y -- and requiring X here silently discarded a floor
        // press. Measured: a pill pressed into the desk floor painted its resting
        // 120x32, identical to no contact at all.
        let (dx, dy) = self.engaged_depths();
        // Each axis squeezes by its own depth. An axis bulges only to the extent the
        // *other* axis is pressed and it is not, because that is the only case where
        // there is room to give: a pill wedged into a corner has no free axis to bulge
        // into, so it compresses on both. Bulging both when both are pressed made the
        // pill grow by 1% in a corner, which is the one place it should look most
        // squeezed.
        //
        // The freed room is tapered rather than switched, so the bulge fades as the
        // second axis engages instead of vanishing in one frame. The switch it replaces
        // read `dx == 0.0`, which meant the first frame of any horizontal engagement --
        // a depth of 0.001 -- removed a 4.8 px bulge from a 120 px pill outright, while
        // the spring that produced that depth had barely moved. At full engagement
        // `free_axis` reaches zero, so the fully pressed corner is unchanged, and all
        // three pills share the taper because it lives here.
        let squeeze_x = WINDOW_SQUEEZE * dx;
        let squeeze_y = WINDOW_SQUEEZE * dy;
        let bulge_x = WINDOW_STRETCH * dy * free_axis(dx);
        let bulge_y = WINDOW_STRETCH * dx * free_axis(dy);
        // `clamp` panics when its floor exceeds its ceiling, and the ceiling is a
        // multiple of an input this function does not control: a pill narrower than
        // 0.8 px gives an upper bound under the floor of 1.0. Nothing in the renderers
        // asks for that today -- the layout floors the pill well above it -- but a
        // panic in the draw pass is the one failure a paint-time effect must not have,
        // so the bounds are ordered rather than assumed.
        //
        // `.max(1.0)` on the ceiling is what makes that ordering total, and it is
        // checked rather than argued: `a_sub_pixel_pill_clamps_instead_of_panicking`
        // drives 0x0, 0.5x0.5 and 0.79x0.4, where `w * 1.25` is below the floor. With
        // the ceiling held at or above 1.0 for every non-negative finite extent the
        // floor can never exceed it, so the panic arm is unreachable.
        let bw = (w * (1.0 - squeeze_x + bulge_x)).clamp(1.0, (w * 1.25).max(1.0));
        let bh = (h * (1.0 - squeeze_y + bulge_y)).clamp(1.0, (h * 1.25).max(1.0));
        // The squeeze holds its far edge; a perpendicular bulge starts centred
        // and transitions towards that anchor as this axis itself engages.
        let x = body_axis_origin(rx, w, bw, w * bulge_x, dx, self.toward_x);
        let y = body_axis_origin(ry, h, bh, h * bulge_y, dy, self.toward_y);
        // The monitor seam is centred on the pill by its nature, so it is applied
        // last, about the centre of the laid-out rect. Composing both geometries
        // here rather than nesting transforms in each renderer is what lets the body
        // be one rectangle on every platform.
        let (x, bw) = self.about_laid_out_centre(x, bw, rx, pill_w, self.crossing_x);
        let (y, bh) = self.about_laid_out_centre(y, bh, ry, pill_h, self.crossing_y);
        (x, y, bw, bh)
    }

    /// The engagement the contour is allowed to see, after reduced motion.
    ///
    /// `calm()` keeps the depths deliberately: they carry the border lift and the
    /// contact ring, which the preference is supposed to leave standing. The *geometry*
    /// is a separate question, and the scales are what answer it -- `calm()` pins both
    /// to exactly 1.0, so a shape driven by this returns `(0.0, 0.0)` and the outline
    /// stays the rest capsule.
    ///
    /// Both `body_rect` and `body_plan` need this answer. They used to compute it
    /// separately, and only one of them did: the rectangle gated its local copies of
    /// the depths and the contour was handed the transform's ungated pair, so a
    /// reduced-motion frame painted a capsule dented by up to `CONTOUR_DENT` while the
    /// painted body rectangle had not moved at all.
    fn engaged_depths(&self) -> (f64, f64) {
        // Gate on the presses, not the scales. Equal presses of 1/7 on both axes
        // give scales of exactly 1.0, because the taper cancels the squeeze, so a
        // scale test would report no dent for a pill that is pressed on both axes.
        let engaged = self.press_x > 0.0 || self.press_y > 0.0;
        if !engaged {
            return (0.0, 0.0);
        }
        (self.press_x.clamp(0.0, 1.0), self.press_y.clamp(0.0, 1.0))
    }

    /// Whether the body silhouette has a dent or lean that an affine box map
    /// cannot reproduce. The same gated pressure pair feeds `body_plan`.
    pub fn has_deformed_contour(&self) -> bool {
        let (x, y) = self.engaged_depths();
        x > 0.0
            || y > 0.0
            || (self.lean_x.is_finite() && self.lean_x != 0.0)
            || (self.lean_y.is_finite() && self.lean_y != 0.0)
    }

    /// Whether a body-attached overlay must follow the painted contour rather
    /// than an affine copy of the layout. A seam can scale the two axes
    /// differently, while the body recomputes a circular corner radius; scaling
    /// the old rounded path would instead make elliptical corners.
    pub fn requires_contour_overlay(&self) -> bool {
        self.has_deformed_contour()
            || (self.crossing_x.is_finite() && self.crossing_x != 1.0)
            || (self.crossing_y.is_finite() && self.crossing_y != 1.0)
    }

    /// The body rectangle and the radius its corners should use.
    ///
    /// The radius cannot be decided before the rectangle is: it follows the body's
    /// shortest side, so a dented pill keeps true capsule caps at any press depth
    /// instead of pinching toward a rounded rectangle. Every renderer needs those two
    /// answers together and none of them needs one without the other, so they are
    /// returned as a pair rather than recomputed around each platform's drawing call.
    pub fn body_shape(
        &self,
        rx: f64,
        ry: f64,
        pill_w: f64,
        pill_h: f64,
        radius: f64,
    ) -> (f64, f64, f64, f64, f64) {
        let (bx, by, bw, bh) = self.body_rect(rx, ry, pill_w, pill_h);
        (bx, by, bw, bh, radius.min(bw.min(bh) * 0.5))
    }

    /// Every answer the pill body needs before a platform can draw it.
    ///
    /// Shared by all three renderers so fill, border and contact ring use the
    /// same deformation. The crossing transform is already applied here and must
    /// not be applied again to the body.
    pub fn body_plan(&self, laid_out: BodyLayout, inflate: f64) -> BodyPlan {
        let BodyLayout {
            x,
            y,
            width,
            height,
            expand_t,
        } = laid_out;
        let radius = crate::pill_radius(width, height, inflate);
        let (bx, by, bw, bh, radius) = self.body_shape(x, y, width, height, radius);
        let alpha = crate::lerp(IDLE_BG_ALPHA, ACTIVE_BG_ALPHA, expand_t);
        // The same gated pair the rectangle above used. A frame that did not deform has
        // nothing for the contour to spend, and one that did has already accounted for
        // the preference in the scales.
        let (depth_x, depth_y) = self.engaged_depths();
        let outline = crate::contour::contour(
            crate::contour::ContourShape {
                depth_x,
                depth_y,
                toward_x: self.toward_x,
                toward_y: self.toward_y,
                lean_x: self.lean_x,
                lean_y: self.lean_y,
            },
            bx,
            by,
            bw,
            bh,
            radius,
        );
        // Measure the painted bounds, including any free-axis bulge. Interaction
        // stays on the undeformed layout and does not use these bounds.
        let body = outline.bounds_rect();
        BodyPlan {
            content: content_within(&outline, bx, by, bw, bh),
            x: bx,
            y: by,
            width: bw,
            height: bh,
            radius,
            outline,
            body,
            fill: [0.0, 0.0, 0.0, alpha],
        }
    }

    /// Scales one axis of a rect about the centre of the *laid-out* rect.
    ///
    /// The seam is a property of where the pill sits on the desktop, not of what it
    /// is touching, so it is anchored to the layout and not to the dented body.
    fn about_laid_out_centre(&self, x: f64, w: f64, base: f64, base_w: f64, s: f64) -> (f64, f64) {
        let s = if s.is_finite() {
            s.clamp(PILL_TRANSFORM_MIN, PILL_TRANSFORM_MAX)
        } else {
            1.0
        };
        if s == 1.0 {
            return (x, w);
        }
        let c = base + base_w / 2.0;
        (c + (x - c) * s, w * s)
    }

    /// Whether the renderer has to push a transform before drawing. A press counts
    /// even when both scales are exactly 1.0, as on [`BoundaryInfluence::deformed`].
    pub fn deformed(&self) -> bool {
        self.scale_x != 1.0 || self.scale_y != 1.0 || self.press_x > 0.0 || self.press_y > 0.0
    }

    /// Whether any emphasis channel is non-zero.
    pub fn emphasised(&self) -> bool {
        self.lift != 0.0 || self.contact != 0.0
    }

    /// The border brightening this transform asks for, as a multiplier on the
    /// renderer's own border alpha. Exactly 1.0 at rest, so a pile of multiplied
    /// paint values cannot drift the resting look.
    pub fn border_lift(&self) -> f64 {
        1.0 + WINDOW_BORDER_LIFT * self.lift.clamp(0.0, 1.0)
    }

    /// The contact ring's stroke width in px. Zero at rest, so the ring is not
    /// drawn at all unless the pill is meeting something.
    pub fn contact_ring_px(&self) -> f64 {
        if self.contact > 0.0 {
            WINDOW_CONTACT_RING_PX
        } else {
            0.0
        }
    }

    /// The contact ring's opacity, which is what carries the depth.
    ///
    /// A width that grew with the contact made the ring read as a second border
    /// appearing, and at 1.5px it was half again as heavy as the 1px outline it sits
    /// inside. Constant width, varying opacity reads as one surface tightening.
    ///
    /// The scale is applied here rather than at each paint site, so this is the
    /// opacity the renderers draw and not a fraction they each have to remember to
    /// multiply.
    pub fn contact_ring_alpha(&self) -> f64 {
        (CONTACT_RING_ALPHA * self.contact.clamp(0.0, 1.0)).min(1.0)
    }
}

impl Default for PillTransform {
    fn default() -> Self {
        Self::IDENTITY
    }
}

/// Combine a monitor-crossing scale with a window influence into the one
/// transform the renderer should apply.
///
/// `crossing` is [`crate::deform::CrossingDeform::scales`], which is already
/// `(1, 1)` at rest and under reduced motion. `window` is
/// [`boundary_influence`]'s answer, likewise. Neither can move the pill, so the
/// combined transform cannot either: it is paint only, and the clamps keep a
/// pathological input from producing a scale the renderer cannot draw.
pub fn pill_transform(crossing: (f64, f64), window: BoundaryInfluence) -> PillTransform {
    let (cx, cy) = crossing;
    let cx = if cx.is_finite() { cx } else { 1.0 };
    let cy = if cy.is_finite() { cy } else { 1.0 };
    let sx = window.scale_x;
    let sy = window.scale_y;
    let sx = if sx.is_finite() { sx } else { 1.0 };
    let sy = if sy.is_finite() { sy } else { 1.0 };
    // `clamp` passes NaN straight through, so a non-finite influence would reach
    // the renderer and poison every point it multiplies. Rest is the only safe
    // reading of "no measurement".
    let finite_or_rest = |v: f64| if v.is_finite() { v } else { 0.0 };
    let lift = if window.lift.is_finite() {
        window.lift
    } else {
        0.0
    };
    let contact = if window.contact.is_finite() {
        window.contact
    } else {
        0.0
    };
    PillTransform {
        // A renderer that scaled by zero would collapse the pill to a line and
        // never bring it back; the floor keeps a corrupted input survivable.
        scale_x: (cx * sx).clamp(PILL_TRANSFORM_MIN, PILL_TRANSFORM_MAX),
        scale_y: (cy * sy).clamp(PILL_TRANSFORM_MIN, PILL_TRANSFORM_MAX),
        lift: lift.clamp(0.0, 1.0),
        contact: contact.clamp(0.0, 1.0),
        toward_x: window.toward_x.clamp(-1, 1),
        toward_y: window.toward_y.clamp(-1, 1),
        // Lean is not part of an influence: it describes how the pill is moving, not
        // where a boundary is, and an influence is a measurement. A renderer that
        // draws a body takes both -- [`body_frame`] springs the pair together -- and
        // `with_lean` adds the lean to a transform built here for the renderers that
        // paint without a body plan. Building a transform from an influence alone
        // therefore yields an upright silhouette, which is the right answer: there is
        // no motion input here to lean from.
        lean_x: 0.0,
        lean_y: 0.0,
        // Every field gets the finite-to-rest rule, not only the scales. A NaN press on
        // one axis would otherwise survive `clamp` and empty the contour on the other.
        depth_x: finite_or_rest(window.depth_x).clamp(0.0, 1.0),
        depth_y: finite_or_rest(window.depth_y).clamp(0.0, 1.0),
        press_x: finite_or_rest(window.press_x).clamp(0.0, 1.0),
        press_y: finite_or_rest(window.press_y).clamp(0.0, 1.0),
        crossing_x: cx,
        crossing_y: cy,
    }
}

impl PillTransform {
    /// This transform, tilted by the rig's lean.
    ///
    /// Separate from [`pill_transform`] because lean comes from the renderer's own
    /// motion measurement while the transform comes from the window query: folding the
    /// two together would make the query's freshness decide whether the pill leans.
    /// Finite values clamp to `-1..1` and non-finite values become zero, so the lean a
    /// transform carries is always a unit quantity. The rig already bounds its lean to
    /// that range, so the clamp only matters for a caller that passes something else.
    pub fn with_lean(self, lean_x: f64, lean_y: f64) -> Self {
        let clean = |v: f64| {
            if v.is_finite() {
                v.clamp(-1.0, 1.0)
            } else {
                0.0
            }
        };
        Self {
            lean_x: clean(lean_x),
            lean_y: clean(lean_y),
            ..self
        }
    }
}

/// Smallest paint scale a transform may carry. Well below any real deformation
/// and well above zero, so a bad frame stays visible instead of vanishing.
pub const PILL_TRANSFORM_MIN: f64 = 0.5;
/// Largest paint scale a transform may carry, for the same reason.
pub const PILL_TRANSFORM_MAX: f64 = 1.5;

/// Whether a window shares any extent with the monitor the pill is on.
///
/// A window wholly on a neighbouring monitor is not a boundary this pill can be
/// against, and a walk that stops on one hides the window behind it. Platforms
/// test this before they stop searching, so the walk keeps looking.
pub fn on_monitor(window: MonitorRect, monitor: MonitorRect) -> bool {
    !(window.right() <= monitor.x
        || window.x >= monitor.right()
        || window.bottom() <= monitor.y
        || window.y >= monitor.bottom())
}

#[cfg(test)]
mod on_monitor_tests {
    use super::*;

    #[test]
    fn a_window_on_the_neighbouring_monitor_is_not_on_this_one() {
        let left = MonitorRect::without_id(0.0, 0.0, 1000.0, 800.0);
        let right = MonitorRect::without_id(1000.0, 0.0, 1000.0, 800.0);
        // Straddling the seam counts: it shares extent with this monitor.
        assert!(on_monitor(
            MonitorRect::without_id(950.0, 100.0, 100.0, 50.0),
            left
        ));
        // Wholly on the other side, touching the seam, is not.
        assert!(!on_monitor(
            MonitorRect::without_id(1000.0, 100.0, 100.0, 50.0),
            left
        ));
        assert!(on_monitor(
            MonitorRect::without_id(1000.0, 100.0, 100.0, 50.0),
            right
        ));
        assert!(!on_monitor(
            MonitorRect::without_id(0.0, 800.0, 100.0, 50.0),
            left
        ));
        // Each side on its own: wholly left of, or wholly above, the monitor is off it.
        assert!(!on_monitor(
            MonitorRect::without_id(0.0, 100.0, 100.0, 50.0),
            right
        ));
        assert!(!on_monitor(
            MonitorRect::without_id(100.0, -100.0, 100.0, 50.0),
            left
        ));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_non_finite_press_does_not_empty_the_contour_on_the_other_axis() {
        let window = BoundaryInfluence {
            press_x: f64::NAN,
            press_y: 0.3,
            depth_x: 0.3,
            depth_y: 0.3,
            ..BoundaryInfluence::at_rest()
        };
        let transform = pill_transform((1.0, 1.0), window);
        assert_eq!(transform.press_x, 0.0);
        assert!(transform.press_y > 0.0);
        assert!(transform.depth_x.is_finite());
        assert!(transform.has_deformed_contour());
    }

    #[test]
    fn balanced_corner_press_still_dents_the_contour() {
        // Presses of 1/7 on both axes are the balance point where the taper cancels
        // the squeeze, so both scales are exactly 1.0. The dent must still show.
        let press = 1.0 / 7.0;
        let (sx, sy) = directional_scales(press, press, true);
        let mut transform = PillTransform::IDENTITY;
        transform.scale_x = sx;
        transform.scale_y = sy;
        transform.press_x = press;
        transform.press_y = press;
        transform.depth_x = press;
        transform.depth_y = press;
        assert!(transform.has_deformed_contour());
        // The scales are exactly 1.0 here, so a scale test alone reports no deformation.
        assert_eq!((transform.scale_x, transform.scale_y), (1.0, 1.0));
        assert!(transform.deformed());
    }

    #[test]
    fn attached_contour_detection_matches_the_body_shape_gate() {
        let rest = PillTransform::IDENTITY;
        assert!(!rest.has_deformed_contour());
        assert!(!rest.requires_contour_overlay());
        let seam = PillTransform {
            crossing_x: 0.9,
            ..rest
        };
        assert!(!seam.has_deformed_contour());
        assert!(
            seam.requires_contour_overlay(),
            "a seam changes the body's corner geometry"
        );
        assert!(
            !PillTransform {
                depth_x: 1.0,
                ..rest
            }
            .has_deformed_contour(),
            "approach alone is not a dent"
        );
        assert!(
            !PillTransform {
                depth_x: 1.0,
                press_x: 0.0,
                press_y: 0.0,
                ..rest
            }
            .has_deformed_contour(),
            "calm reports no press, so the shape stays at rest"
        );
        assert!(PillTransform {
            press_x: 1.0,
            scale_x: 0.9,
            ..rest
        }
        .has_deformed_contour());
        assert!(PillTransform {
            press_y: 1.0,
            scale_y: 0.9,
            ..rest
        }
        .has_deformed_contour());
        assert!(PillTransform {
            lean_x: 0.1,
            ..rest
        }
        .has_deformed_contour());
        assert!(PillTransform {
            lean_y: -0.1,
            ..rest
        }
        .has_deformed_contour());
        assert!(!PillTransform {
            lean_x: f64::NAN,
            lean_y: f64::INFINITY,
            ..rest
        }
        .has_deformed_contour());
    }

    /// The approach band is capped independently by each pill extent. A wide or
    /// tall pill can therefore feel a large window farther away on its long axis
    /// than half its short axis. Both picker filters must let that contact through.
    #[test]
    fn long_axis_approaches_reach_the_native_pickers() {
        let monitor = rect(0.0, 0.0, 3000.0, 3000.0);
        let cases = [
            (
                rect(500.0, 500.0, 120.0, 32.0),
                rect(638.0, 400.0, 800.0, 800.0),
                true,
            ),
            (
                rect(500.0, 500.0, 32.0, 120.0),
                rect(400.0, 638.0, 800.0, 800.0),
                false,
            ),
        ];
        for (pill, window, horizontal) in cases {
            let contact = window_contact(pill, Some(WindowCover::of(window)), monitor);
            assert!(
                if horizontal {
                    contact.depth_x > 0.0
                } else {
                    contact.depth_y > 0.0
                },
                "fixture must be a real approach: {contact:?}"
            );
            let (x, y, w, h) = window_probe(pill);
            assert!(
                window.x < x + w && window.right() > x && window.y < y + h && window.bottom() > y,
                "probe must include an approach the contact model can feel"
            );
            assert!(
                reaches_pill(pill, window),
                "candidate filter must retain a real approach"
            );
        }
    }

    /// The probe the native pickers ask about reaches the approaching window, and it
    /// is built from the same pill the contact model measures.
    ///
    /// The pickers used to be handed the pill's centre, which can only ever return a
    /// window the pill is already inside -- so on all three platforms the approach arm
    /// of `window_contact` was unreachable, and the lift-and-ring the design describes
    /// before contact never happened. These assertions are the ones that would have
    /// caught that: a window 4 px beyond the pill's edge fails a centre-point test but
    /// is inside this probe.
    #[test]
    fn the_probe_reaches_a_window_before_the_pill_touches_it() {
        let pill = MonitorRect::without_id(500.0, 500.0, 120.0, 32.0);
        let (px, py, pw, ph) = window_probe(pill);
        // Each band has its own axis cap, so the broad-phase probe does too.
        let reach_x = pill.width * WINDOW_PROXIMITY_FRACTION;
        let reach_y = pill.height * WINDOW_PROXIMITY_FRACTION;
        assert!((px - (pill.x - reach_x)).abs() < 1e-12);
        assert!((py - (pill.y - reach_y)).abs() < 1e-12);
        assert!((pw - (pill.width + reach_x * 2.0)).abs() < 1e-12);
        assert!((ph - (pill.height + reach_y * 2.0)).abs() < 1e-12);

        let monitor = MonitorRect::without_id(0.0, 0.0, 1920.0, 1080.0);
        // A window starting 4 px past the pill's right edge: the pill's centre
        // (560, 516) is not inside it, so a centre probe would never return it.
        let approaching = rect(pill.x + pill.width + 4.0, 400.0, 200.0, 300.0);
        assert!(approaching.x > pill.x + pill.width);
        // The pill's centre is the point the pickers used to ask about, and this
        // window does not hold it -- which is exactly why the old probe never saw it.
        let centre_x = pill.x + pill.width / 2.0;
        assert!(centre_x < approaching.x);
        // The probe meets it, which is what lets the picker return it at all...
        assert!(px + pw >= approaching.x);
        // ...and the model then reports an approach rather than a crossing: contact
        // exists, so the picker's answer is used, but the depth is still below full.
        let contact = window_contact(pill, Some(WindowCover::of(approaching)), monitor);
        assert!(contact.depth_x > 0.0, "the approach arm must engage");
        assert!(
            contact.depth_x <= WINDOW_PROXIMITY_CEIL,
            "a gap in front of the edge is approach, not crossing: {}",
            contact.depth_x
        );

        // A window clear of the probe is never returned, so over-reaching costs a
        // query rather than inventing a contact.
        let clear = rect(pill.x + pill.width + reach_x + 50.0, 400.0, 200.0, 300.0);
        assert!(
            px + pw < clear.x,
            "a window past the probe is not asked about"
        );
    }

    const MONITOR: MonitorRect = MonitorRect {
        x: 0.0,
        y: 0.0,
        width: 1920.0,
        height: 1080.0,
        id: None,
    };

    fn rect(x: f64, y: f64, width: f64, height: f64) -> MonitorRect {
        MonitorRect::without_id(x, y, width, height)
    }

    /// A pill resting inside a window's left edge, straddling it by `depth`.
    fn crossing_left_edge(depth: f64) -> (MonitorRect, MonitorRect) {
        let window = rect(600.0, 300.0, 800.0, 600.0);
        let pill = rect(600.0 - 48.0 + depth, 700.0, 48.0, 24.0);
        (pill, window)
    }

    /// The monitor seam is a second deformation source and must survive the move to
    /// a rectangle. It was easy to lose: the seam used to be a centred Cairo
    /// transform applied by the renderer, and deleting that transform to stop the
    /// squeeze being applied twice also deleted the seam.
    #[test]
    fn the_monitor_seam_still_squeezes_the_body_about_its_centre() {
        let seam = pill_transform((0.9, 1.0), WindowContact::NONE.influence());
        let (x, _, w, _) = seam.body_rect(40.0, 5.0, 120.0, 32.0);
        assert!(
            (w - 108.0).abs() < 1e-9,
            "a 0.9 seam must narrow to 108: {w}"
        );
        // Centred on the laid-out rect, whose centre is 100: 46..154.
        assert!((x - 46.0).abs() < 1e-9);
        assert!((x + w - 154.0).abs() < 1e-9);
        // No seam, no change: the resting rect is still the layout's own.
        let rest = pill_transform((1.0, 1.0), WindowContact::NONE.influence());
        assert_eq!(
            rest.body_rect(40.0, 5.0, 120.0, 32.0),
            (40.0, 5.0, 120.0, 32.0)
        );
        // Both at once compose, and the window still holds the far edge.
        let both = pill_transform(
            (0.9, 1.0),
            WindowContact {
                depth_x: 1.0,
                depth_y: 0.0,
                toward_x: PRESS_RIGHT,
                toward_y: 0,
            }
            .influence(),
        );
        let (bx, _, bw, _) = both.body_rect(40.0, 5.0, 120.0, 32.0);
        assert!(
            bw < 108.0,
            "the press must narrow past the seam alone: {bw}"
        );
        assert!(
            bx >= 46.0 - 1e-9,
            "the far end must not move past the seam's own bound: {bx}"
        );
    }

    /// The monitor edge is a boundary the pill cannot cross, which is why it
    /// needs its own measure rather than the window one.
    #[test]
    fn a_pressed_screen_edge_names_the_side_and_only_at_pressure() {
        // Nothing pushing: the pill sits on its resting line and must be at rest.
        let calm = EdgeContact::of_pressure(0.0, 0.0, 0.0, 0.0);
        assert_eq!(calm, EdgeContact::NONE);
        assert_eq!(calm.axes(), ((0.0, 0), (0.0, 0)));
        // The pointer pulling the bottom edge a full gap into the clamp.
        let floor = EdgeContact::of_pressure(0.0, 0.0, 0.0, EDGE_PRESS_SPAN);
        let ((dx, sx), (dy, sy)) = floor.axes();
        assert_eq!((dx, sx), (0.0, 0), "the horizontal axis is untouched");
        // The floor dents the bottom end, which is `PRESS_BOTTOM`. This asserted
        // `PRESS_RIGHT` -- a horizontal direction on the vertical axis -- and that is
        // exactly the pair `axes` was returning, so the test could not see it. It then
        // asserted `PRESS_TOP`, which is the *window* convention reused for a screen
        // edge and so dented the end pointing away from the desk.
        assert_eq!((dy, sy), (1.0, PRESS_BOTTOM));
        // Halfway in gives half the press, so the indication builds instead of appearing.
        let half = EdgeContact::of_pressure(0.0, 0.0, 0.0, EDGE_PRESS_SPAN / 2.0);
        assert!((half.axes().1 .0 - 0.5).abs() < 1e-12);
        assert_eq!(half.axes().1 .1, PRESS_BOTTOM);
        // The ceiling is the other sign on the same axis, and it dents the top end.
        let ceiling = EdgeContact::of_pressure(0.0, 0.0, EDGE_PRESS_SPAN, 0.0);
        assert_eq!(ceiling.axes().1, (1.0, PRESS_TOP));
        // And the horizontal axis names its own sides, not the vertical ones.
        //
        // A screen edge is not a window edge and the signs are the opposite way round.
        // The screen-facing end is the one that dents: a display's left edge dents the
        // pill's left end, which is `PRESS_LEFT` (-1). This asserted `PRESS_RIGHT` --
        // the window's convention -- so the dent landed on the end pointing *away* from
        // the edge, leaving the side against the screen perfectly round.
        assert_eq!(
            EdgeContact::of_pressure(EDGE_PRESS_SPAN, 0.0, 0.0, 0.0)
                .axes()
                .0,
            (1.0, PRESS_LEFT),
            "the left screen edge must dent the left end, which faces the screen"
        );
        assert_eq!(
            EdgeContact::of_pressure(0.0, EDGE_PRESS_SPAN, 0.0, 0.0)
                .axes()
                .0,
            (1.0, PRESS_RIGHT),
            "the right screen edge must dent the right end, which faces the screen"
        );
    }

    /// A press must strengthen as the hand keeps pushing, and the applied rectangle
    /// cannot report that: the ease is clamped at the resting line, so the window
    /// stops moving while the pointer does not.
    #[test]
    fn requested_edge_pressure_reads_the_travel_the_boundary_refused() {
        let work = MonitorRect::without_id(0.0, 0.0, 1920.0, 1040.0);
        let half = (60.0, 16.0);
        // The resting line: the ease holds the window one gap inside the edge, and
        // a request that asks for exactly that is not yet a press.
        let gap = crate::edge::EDGE_REST_GAP;
        let at_rest = requested_edge_pressure((gap, 500.0), (0.0, 0.0), half, work);
        assert_eq!(at_rest, EdgeContact::NONE, "resting must not report");

        // Pushing further into the edge is refused travel, and that is the press.
        let deeper = requested_edge_pressure((work.x, 500.0), (0.0, 0.0), half, work);
        assert!(
            deeper.depth_min_x > 0.0,
            "a request past the resting line must report: {deeper:?}"
        );
        assert!(
            deeper.depth_min_x > at_rest.depth_min_x,
            "pushing harder must read stronger"
        );

        // The applied-origin measure at the resting line is zero *by construction*,
        // which is exactly why it cannot be used mid-press.
        let applied = screen_edge_pressure(
            MonitorRect::without_id(gap, 500.0, half.0 * 2.0, half.1 * 2.0),
            work,
        );
        assert_eq!(
            applied,
            EdgeContact::NONE,
            "the applied rectangle is pinned at the resting line"
        );

        // No drag frame yet is not a press.
        assert_eq!(
            requested_edge_pressure((f64::NAN, f64::NAN), (0.0, 0.0), half, work),
            EdgeContact::NONE
        );
    }

    /// The pill is not at its window's origin, and a press must not pretend it is.
    ///
    /// The test above uses an offset of zero, which is the one value that makes the
    /// defect invisible: with the offset dropped the arithmetic is off by a constant,
    /// and a constant cancels in `deeper > at_rest`. What does not cancel is the
    /// *level*. Each pill draws a small pill inside a large transparent canvas -- 74 pt
    /// in from the left edge on macOS at rest, centred on the other two -- and the
    /// clamp builds its bounds from the pill, so it can start out with a negative
    /// minimum. Measured from the origin instead, a request the clamp placed on the
    /// resting line then reads as travel the edge refused when there was none, and the
    /// pill reports a press while parked in the middle of its travel.
    #[test]
    fn requested_edge_pressure_reads_the_pill_not_the_window_origin() {
        let work = MonitorRect::without_id(0.0, 0.0, 1920.0, 1040.0);
        let gap = crate::edge::EDGE_REST_GAP;
        let half = (60.0, 16.0);
        // A pill inside a wider canvas, as the draw code reports it. The value is
        // arbitrary but not the point: what matters is that it is not zero.
        let offset = (60.0, 12.0);
        // The request that puts the *painted* pill exactly on its resting line.
        let on_the_line = (work.x + gap - offset.0, 500.0);
        let honest = requested_edge_pressure(on_the_line, offset, half, work);
        assert_eq!(
            honest,
            EdgeContact::NONE,
            "a pill on its resting line is not pressing: {honest:?}"
        );
        // The same request measured from the window origin, which is the bug.
        let from_origin = requested_edge_pressure(on_the_line, (0.0, 0.0), half, work);
        assert!(
            from_origin.depth_min_x > 0.0,
            "the origin-based measure must be the one that is wrong here: {from_origin:?}"
        );
        // And the offset does not blunt a real press: one gap past the line still
        // reads full depth, which is the press the drag clamp refuses.
        let pressed = requested_edge_pressure((on_the_line.0 - gap, 500.0), offset, half, work);
        assert!(
            (pressed.depth_min_x - 1.0).abs() < 1e-12,
            "a real press must still reach full depth: {pressed:?}"
        );
    }

    /// The vertical offset is the adapter's, against the work area the clamp used.
    ///
    /// The macOS adapter hands the composer `(fx, win_h - fy - ph)`: the pill's offset
    /// inside its window, with `fy` -- already `content_offset.1 + pill_position.1` --
    /// flipped out of the flipped view. Its work area is Cocoa's own, because the
    /// controller subtracts the grab from a screen pointer and passes the result
    /// straight to `set_window_origin`.
    ///
    /// Shifting that rectangle up by the window height, which is what the adapter used
    /// to do, moves the floor line a window height up the screen. A press into the floor
    /// then reports nothing -- the press disappears, which is the quietest failure this
    /// code has -- while a pill floating mid-screen reports a full floor press and dents
    /// its bottom end at an edge it is nowhere near. Both halves are asserted, because
    /// "reports zero" alone is indistinguishable from "reports almost nothing".
    #[test]
    fn the_vertical_offset_is_measured_against_the_unshifted_work_area() {
        let win_h = 600.0;
        let (fx, fy, pw, ph) = (240.0, 540.0, 120.0, 40.0);
        // Cocoa's work area: 1920x1080 with a 40 px menu bar, so y runs 0..1040.
        let work = MonitorRect::without_id(0.0, 0.0, 1920.0, 1040.0);
        let gap = crate::edge::EDGE_REST_GAP;
        let off_y = win_h - fy - ph;
        let half_ph = ph / 2.0;
        let offset = (fx, off_y);
        let half = (pw / 2.0, half_ph);

        // The request that puts the painted pill's bottom edge on the floor's line.
        let on_the_line = (500.0, work.y + gap + half_ph - off_y - half_ph);
        assert_eq!(
            requested_edge_pressure(on_the_line, offset, half, work),
            EdgeContact::NONE,
            "a pill on the floor's resting line is not pressing"
        );
        // One gap deeper is the press the clamp refuses. In Cocoa's space that is a
        // smaller y, so it lands under the floor line and reads as the work area's
        // minimum side -- which is the floor, not the ceiling.
        let pressed =
            requested_edge_pressure((on_the_line.0, on_the_line.1 - gap), offset, half, work);
        assert_eq!(
            pressed.depth_min_y, 1.0,
            "the floor is Cocoa's minimum y: {pressed:?}"
        );
        // Read unmirrored it names the ceiling, which is the defect the adapter has to
        // correct at the boundary. Mirrored, the same press dents the end it should.
        assert_eq!(
            pressed.axes().1 .1,
            PRESS_TOP,
            "unmirrored, the floor press names the wrong end: {pressed:?}"
        );
        assert_eq!(
            pressed.in_bottom_up_y().axes().1 .1,
            PRESS_BOTTOM,
            "mirrored, a press into the floor dents the pill's bottom end"
        );
        let mirrored = pressed.in_bottom_up_y();
        assert_eq!(
            (mirrored.depth_min_x, mirrored.depth_max_x),
            (pressed.depth_min_x, pressed.depth_max_x),
            "the mirror is on y only: a left press must not become a right one"
        );

        // The same two requests against the rectangle the adapter used to pass, shifted
        // up by the window height. The floor line rises with it, so the press is lost.
        let shifted = MonitorRect::without_id(0.0, -win_h, 1920.0, 1040.0);
        for requested in [on_the_line, (on_the_line.0, on_the_line.1 - gap)] {
            assert_eq!(
                requested_edge_pressure(requested, offset, half, shifted).in_bottom_up_y(),
                EdgeContact::NONE,
                "the shifted rectangle loses a press into the floor: {requested:?}"
            );
        }

        // And it invents one elsewhere. The shifted band spans -600..440, so its far
        // side sits in the middle of the screen, and a pill floating there reads a
        // full press against that line while the real work area has no edge near it.
        let mid_screen = (500.0, 500.0 - off_y - half_ph);
        assert_eq!(
            requested_edge_pressure(mid_screen, offset, half, work),
            EdgeContact::NONE,
            "mid-screen is not an edge"
        );
        let invented = requested_edge_pressure(mid_screen, offset, half, shifted);
        assert_eq!(
            invented.depth_max_y, 1.0,
            "the shifted band's far side presses where the screen has no edge: {invented:?}"
        );
    }

    /// An open seam is not a wall.
    ///
    /// The drag resolver opens the side of a monitor that another display continues
    /// past: the pill is allowed to cross there, and a window contact is composed from
    /// the crossing instead. Pressure that ignored the mask read that shared line as an
    /// edge, so a pill straddling two displays dented into a boundary it could freely
    /// move through -- while the contact channel said there was no boundary at all.
    #[test]
    fn an_open_seam_reports_no_pressure() {
        use crate::edge::EdgeMask;
        let work = MonitorRect::without_id(0.0, 0.0, 1920.0, 1040.0);
        let gap = crate::edge::EDGE_REST_GAP;
        // A pill pressed hard into the left edge, and into the floor.
        let pill = MonitorRect::without_id(
            work.x + gap - 60.0,
            work.y + work.height - gap - 16.0,
            120.0,
            32.0,
        );
        let closed = masked_edge_pressure(pill, work, EdgeMask::ALL);
        assert!(closed.depth_min_x > 0.0, "left must press: {closed:?}");
        assert!(closed.depth_max_y > 0.0, "floor must press: {closed:?}");
        // Open both of those sides, as a display continuing past each would.
        let opened = masked_edge_pressure(
            pill,
            work,
            EdgeMask {
                left: false,
                right: true,
                top: true,
                bottom: false,
            },
        );
        assert_eq!(opened.depth_min_x, 0.0, "an open seam cannot press");
        assert_eq!(opened.depth_max_y, 0.0, "an open seam cannot press");
        assert_eq!(opened, EdgeContact::NONE);
        // The closed sides are untouched by the mask on the others.
        let one_open = masked_edge_pressure(
            pill,
            work,
            EdgeMask {
                left: false,
                right: true,
                top: true,
                bottom: true,
            },
        );
        assert_eq!(one_open.depth_min_x, 0.0);
        assert_eq!(one_open.depth_max_y, closed.depth_max_y);
    }

    #[test]
    fn screen_edge_pressure_is_the_adapters_arithmetic_without_the_preference() {
        // The entry point Windows and macOS call. Three properties, each one a bug
        // that existed before it was shared:
        //
        // 1. It measures from the pill's centre and half-extent, not from its
        //    origin, so a pill parked at the resting line on the left reads zero.
        // 2. It takes no reduced-motion parameter: the preference belongs to
        //    `calm()`, and passing it here is what silently dropped the press.
        // 3. It answers the same thing `work_area_pressure` does for the same inputs.
        let work = MonitorRect::without_id(0.0, 0.0, 1920.0, 1040.0);
        let gap = crate::edge::EDGE_REST_GAP;
        let pill = MonitorRect::without_id(gap, 500.0, 120.0, 32.0);
        assert_eq!(screen_edge_pressure(pill, work), EdgeContact::NONE);

        let pushed = MonitorRect::without_id(work.x, 500.0, 120.0, 32.0);
        let measured = screen_edge_pressure(pushed, work);
        assert!(measured.depth_min_x > 0.0, "got {measured:?}");

        assert_eq!(
            measured,
            work_area_pressure(
                (
                    pushed.x + pushed.width / 2.0,
                    pushed.y + pushed.height / 2.0
                ),
                (pushed.width / 2.0, pushed.height / 2.0),
                work,
                gap
            )
        );
    }

    /// The shared arithmetic both platforms pass through, on both axes.
    #[test]
    fn work_area_pressure_reads_each_axis_against_its_own_resting_line() {
        let work = MonitorRect::without_id(0.0, 0.0, 1920.0, 1040.0);
        let gap = crate::edge::EDGE_REST_GAP;
        // A pill at the middle of the work area touches nothing.
        let middle = work_area_pressure((960.0, 520.0), (60.0, 16.0), work, gap);
        assert_eq!(middle, EdgeContact::NONE);
        // Half extents differ per axis: a 120x32 pill has a much wider half-width,
        // so its side lines are further from the edge than its floor line.
        let half = (60.0, 16.0);
        // The resting line already contains the gap, so sitting exactly on it is
        // zero pressure: the line is the reference, not the raw work-area edge.
        let on_the_line = work.x + gap + half.0;
        let at_left_line = axis_pressure(on_the_line, half.0, work.x, work.width, gap);
        assert!(at_left_line.0.abs() < 1e-12, "got {at_left_line:?}");
        // One gap *beyond* the line is full pressure, which is the travel the drag
        // clamp suppresses.
        let beyond = axis_pressure(on_the_line - gap, half.0, work.x, work.width, gap);
        assert!((beyond.0 - 1.0).abs() < 1e-12, "got {beyond:?}");
        // One gap inside the line is full pressure.
        let pressed = work_area_pressure((half.0, 520.0), half, work, gap);
        assert_eq!(pressed.depth_min_x, 1.0, "got {pressed:?}");
        assert_eq!(pressed.depth_max_x, 0.0);
        // The floor, by the same measure but with the other half extent.
        let floor = work_area_pressure((960.0, work.y + work.height - gap), half, work, gap);
        assert_eq!(floor.depth_max_y, 1.0, "got {floor:?}");
        assert_eq!(floor.depth_min_y, 0.0);
        // The far corner presses both axes at once, which is what a pill wedged
        // into a corner actually does.
        let corner = work_area_pressure(
            (work.x + work.width - gap, work.y + work.height - gap),
            half,
            work,
            gap,
        );
        assert_eq!(corner.depth_max_x, 1.0);
        assert_eq!(corner.depth_max_y, 1.0);
        // Degenerate inputs answer nothing rather than dividing by zero.
        assert_eq!(
            work_area_pressure((960.0, 520.0), half, work, 0.0),
            EdgeContact::NONE
        );
    }

    #[test]
    fn a_live_zero_pressure_sample_is_not_a_missing_sample() {
        let parked = EdgeContact::of_pressure(0.0, 0.0, 0.0, EDGE_PRESS_SPAN);
        let held = EdgeContact::of_pressure(EDGE_PRESS_SPAN, 0.0, 0.0, 0.0);
        assert_eq!(
            select_edge_contact(Some(EdgeContact::NONE), || parked),
            EdgeContact::NONE
        );
        assert_eq!(
            select_edge_contact(Some(held), || panic!(
                "live sample must not read parked geometry"
            )),
            held
        );
        assert_eq!(select_edge_contact(None, || parked), parked);
    }

    #[test]
    fn pressure_beyond_one_span_is_capped_not_overdriven() {
        let hard = EdgeContact::of_pressure(0.0, 4.0 * EDGE_PRESS_SPAN, 0.0, 0.0);
        assert!((hard.axes().0 .0 - 1.0).abs() < 1e-12);
        // A non-finite or negative pull must not read as contact.
        let junk = EdgeContact::of_pressure(f64::NAN, -3.0, 0.0, 0.0);
        assert_eq!(junk.axes(), ((0.0, 0), (0.0, 0)));
    }

    /// A pill caught between a window edge and a desk edge is the common case and
    /// the one the brief calls out as needing a predictable answer.
    #[test]
    fn the_deeper_boundary_owns_the_axis_and_the_two_never_sum() {
        let window = WindowContact {
            depth_x: 0.4,
            depth_y: 0.0,
            toward_x: PRESS_LEFT,
            toward_y: 0,
        };
        let edge = EdgeContact::of_pressure(0.0, EDGE_PRESS_SPAN, 0.0, 0.0);
        let both = compose_contact(window, edge);
        // The edge is deeper, so it owns the axis rather than adding to the window.
        assert!((both.depth_x - 1.0).abs() < 1e-12, "got {}", both.depth_x);
        // The edge in this fixture is a *right* screen edge (`depth_max_x`). The end
        // that faces a screen edge is the one that dents, so a right edge presses the
        // pill's right end inward, which is `PRESS_RIGHT` -- the opposite of the window
        // it just beat, whose left-edge approach presses left. The side is the point of
        // the assertion, not the depth.
        assert_eq!(both.toward_x, PRESS_RIGHT);
        // And a shallow edge loses to a deep window.
        let shallow = EdgeContact::of_pressure(0.0, EDGE_PRESS_SPAN * 0.1, 0.0, 0.0);
        let window_wins = compose_contact(window, shallow);
        assert!((window_wins.depth_x - 0.4).abs() < 1e-12);
        assert_eq!(window_wins.toward_x, PRESS_LEFT);
        // An exact tie keeps the window, the boundary the user is looking at.
        let tie = EdgeContact::of_pressure(0.0, EDGE_PRESS_SPAN * 0.4, 0.0, 0.0);
        assert_eq!(compose_contact(window, tie).toward_x, PRESS_LEFT);
        // Either way the composed depth never exceeds a single full contact.
        assert!(both.depth_x <= 1.0 && window_wins.depth_x <= 1.0);
    }

    #[test]
    fn a_window_and_a_screen_edge_on_different_axes_both_survive() {
        let window = WindowContact {
            depth_x: 1.0,
            depth_y: 0.0,
            toward_x: PRESS_RIGHT,
            toward_y: 0,
        };
        let edge = EdgeContact::of_pressure(0.0, 0.0, 0.0, EDGE_PRESS_SPAN);
        let both = compose_contact(window, edge);
        assert_eq!(both.toward_x, PRESS_RIGHT);
        // A vertical press must stay vertical, and a bottom screen edge dents the
        // bottom end. This read `PRESS_RIGHT` -- the horizontal constant -- which is the
        // bug this test was written to guard against and could not see, because it
        // asserted the same wrong value the code produced. It then read `PRESS_TOP`,
        // which dented the end pointing away from the desk.
        assert_eq!(both.toward_y, PRESS_BOTTOM);
        assert!((both.depth_x - 1.0).abs() < 1e-12);
        assert!((both.depth_y - 1.0).abs() < 1e-12);
    }

    /// A pill approaching a window edge responds before it touches it.
    ///
    /// Issue #428 asks for the response to be "subtle at a distance and more noticeable
    /// near the boundary". Before this, the depth was zero until the pill had crossed
    /// the line, so the pill could not react to a window it was about to meet, which is
    /// the behaviour that reads as rigid.
    #[test]
    fn approaching_a_window_edge_is_answered_before_contact() {
        let window = MonitorRect::without_id(300.0, 0.0, 400.0, 600.0);
        let monitor = MonitorRect::without_id(0.0, 0.0, 1920.0, 1080.0);
        let contact_at = |x: f64| {
            window_contact(
                MonitorRect::without_id(x, 100.0, 120.0, 32.0),
                Some(WindowCover::of(window)),
                monitor,
            )
        };
        // Pill's right edge is at x + 120. Sitting 4px short of the line.
        let near = contact_at(176.0);
        assert!(
            near.depth_x > 0.0,
            "a pill 4px from a window edge reported no response"
        );
        assert_eq!(near.toward_x, PRESS_RIGHT);
        // And it must stay well below a press: an approach is not a contact.
        assert!(
            near.depth_x <= WINDOW_PROXIMITY_CEIL + 1e-12,
            "an approach read as a press: {}",
            near.depth_x
        );
    }

    /// The approach rises as the gap closes and is zero outside the reach.
    #[test]
    fn the_approach_response_grows_as_the_gap_closes() {
        let window = MonitorRect::without_id(300.0, 0.0, 400.0, 600.0);
        let monitor = MonitorRect::without_id(0.0, 0.0, 1920.0, 1080.0);
        let depth_at = |gap: f64| {
            window_contact(
                MonitorRect::without_id(180.0 - gap, 100.0, 120.0, 32.0),
                Some(WindowCover::of(window)),
                monitor,
            )
            .depth_x
        };
        // The band is 5% of the window's short side, floored at `WINDOW_MIN_BAND`, so a
        // 400x600 window gets 30px of band and `WINDOW_PROXIMITY_FRACTION` of it -- 15px
        // -- of approach. The reach is derived here rather than hard-coded, so changing
        // either constant fails on the intent instead of on an arithmetic surprise.
        let band = 400.0f64.min(600.0) * WINDOW_BAND_FRACTION;
        let reach = band.max(WINDOW_MIN_BAND) * WINDOW_PROXIMITY_FRACTION;
        assert_eq!(depth_at(reach * 3.0), 0.0, "far away must be nothing");
        assert_eq!(
            depth_at(reach + 0.5),
            0.0,
            "just outside the reach must be nothing"
        );
        let mut previous = 0.0;
        for gap in [reach - 1.0, reach - 3.0, reach / 2.0, 3.0, 1.0] {
            let depth = depth_at(gap);
            assert!(
                depth >= previous,
                "the response fell as the gap closed at {gap}px: {depth} after {previous}"
            );
            assert!(depth > 0.0, "no response at {gap}px");
            previous = depth;
        }
    }

    /// An approach is smooth at both ends, which is what stops a visible snap.
    #[test]
    fn the_approach_response_has_no_corner_at_either_end() {
        let window = MonitorRect::without_id(300.0, 0.0, 400.0, 600.0);
        let monitor = MonitorRect::without_id(0.0, 0.0, 1920.0, 1080.0);
        let depth_at = |gap: f64| {
            window_contact(
                MonitorRect::without_id(180.0 - gap, 100.0, 120.0, 32.0),
                Some(WindowCover::of(window)),
                monitor,
            )
            .depth_x
        };
        // Far from the reach, and at the reach's inner edge, a single small step must
        // move the answer by less than a hundredth of the total range. A linear ramp
        // fails this at the outer end, where it starts from zero with full slope.
        let band = (400.0f64.min(600.0) * WINDOW_BAND_FRACTION).max(WINDOW_MIN_BAND);
        let reach = band * WINDOW_PROXIMITY_FRACTION;
        // Measured against the crossing-free range: past the line the crossed arms take
        // over and the depth rises to a press, which is a different curve.
        let span = depth_at(0.1) - depth_at(reach);
        assert!(span > 0.0, "there is no approach to measure: {span}");
        // Measured inside the approach only. What happens at and past the line is the
        // crossed arms taking over, which is a step between two different measurements
        // rather than a corner in this curve.
        for gap in [reach, reach - 0.1, 0.5, 0.2] {
            let step = (depth_at(gap) - depth_at(gap + 0.1)).abs();
            assert!(
                step < span * 0.1,
                "a sudden step of {step} at a {gap}px gap (span {span})"
            );
        }
    }

    /// Approaching from the other side names the other edge.
    #[test]
    fn an_approach_names_the_edge_it_is_coming_from() {
        let window = MonitorRect::without_id(300.0, 0.0, 400.0, 600.0);
        let monitor = MonitorRect::without_id(0.0, 0.0, 1920.0, 1080.0);
        // Coming from the right: the pill's left edge is 4px past the window's right
        // edge, so it approaches that edge and is pressed leftwards.
        let contact = window_contact(
            MonitorRect::without_id(704.0, 100.0, 120.0, 32.0),
            Some(WindowCover::of(window)),
            monitor,
        );
        assert!(contact.depth_x > 0.0);
        assert_eq!(contact.toward_x, PRESS_LEFT);
    }

    #[test]
    fn without_a_screen_edge_the_window_answer_is_unchanged() {
        let pill = MonitorRect::without_id(40.0, 100.0, 120.0, 32.0);
        let window = WindowCover::of(MonitorRect::without_id(160.0, 0.0, 400.0, 600.0));
        let monitor = MonitorRect::without_id(0.0, 0.0, 1920.0, 1080.0);
        let plain = window_contact(pill, Some(window), monitor);
        let composed = window_contact_with_edge(pill, Some(window), monitor, None);
        assert_eq!(plain, composed);
        // With no window at all, the edge alone is still reported: a pill pressed
        // into the desktop floor must respond even over bare wallpaper.
        let bare = window_contact_with_edge(
            pill,
            None,
            monitor,
            Some(EdgeContact::of_pressure(0.0, 0.0, 0.0, EDGE_PRESS_SPAN)),
        );
        assert!(bare.depth_y > 0.0, "the desktop floor is a boundary too");
    }

    #[test]
    fn a_platform_without_window_geometry_is_at_rest() {
        let (pill, _) = crossing_left_edge(20.0);
        let influence = boundary_influence(pill, None, MONITOR, false);
        assert_eq!(influence, BoundaryInfluence::at_rest());
        assert!(!influence.deformed());
        assert_eq!(window_contact(pill, None, MONITOR), WindowContact::NONE);
    }

    #[test]
    fn a_pill_that_has_not_reached_the_window_is_at_rest() {
        let window = rect(600.0, 300.0, 800.0, 600.0);
        let pill = rect(100.0, 700.0, 48.0, 24.0);
        assert_eq!(
            boundary_influence(pill, Some(WindowCover::of(window)), MONITOR, false),
            BoundaryInfluence::at_rest()
        );
    }

    #[test]
    fn crossing_a_window_edge_squeezes_the_axis_being_crossed() {
        let (pill, window) = crossing_left_edge(20.0);
        let influence = boundary_influence(pill, Some(WindowCover::of(window)), MONITOR, false);
        assert!(influence.scale_x < 1.0, "the crossed axis must squeeze");
        assert!(influence.scale_y > 1.0, "the other axis must stretch");
        assert!(
            (1.0 - influence.scale_x) <= WINDOW_SQUEEZE + f64::EPSILON,
            "the squeeze must stay inside its documented bound"
        );
        assert!(influence.lift > 0.0 && influence.contact > 0.0);
    }

    #[test]
    fn deeper_engagement_deforms_more_until_the_band_is_full() {
        let shallow_contact = window_contact(
            crossing_left_edge(4.0).0,
            Some(WindowCover::of(crossing_left_edge(4.0).1)),
            MONITOR,
        );
        // The band on this window is its shorter side (600) at `WINDOW_BAND_FRACTION`,
        // which is 30 px and above the 24 px floor; the 48 px wide pill does not cap it.
        //
        // That 30 px is the number the fix is about. The band used to be capped at
        // `min(pill.width, pill.height)` for both axes, so on this fixture it was the
        // pill's 24 px height, and full pressure arrived 6 px inside the band the
        // horizontal axis is documented with.
        let band_px = (600.0 * WINDOW_BAND_FRACTION).max(WINDOW_MIN_BAND);
        let half_contact = window_contact(
            crossing_left_edge(band_px / 2.0).0,
            Some(WindowCover::of(crossing_left_edge(band_px / 2.0).1)),
            MONITOR,
        );
        let deep_contact = window_contact(
            crossing_left_edge(band_px).0,
            Some(WindowCover::of(crossing_left_edge(band_px).1)),
            MONITOR,
        );
        let shallow = shallow_contact.influence();
        let half = half_contact.influence();
        let deep = deep_contact.influence();
        assert!(half.scale_x < shallow.scale_x);
        assert!(deep.scale_x < half.scale_x);
        assert!(deep.lift > half.lift && half.lift > shallow.lift);
        // `lift` is the raw depth, so it is the discriminator for the band itself. The
        // curve starts at the touch ceiling rather than zero -- `approach_at_touch`, so a
        // pill that was glowing just before it arrived does not go dark on contact -- which
        // is why half the band reads as `ceil + (1 - ceil) / 2` and not 0.5.
        let ceil = approach_at_touch();
        assert!((deep.lift - 1.0).abs() < 1e-9, "a full band is full");
        assert!(
            (half.lift - (ceil + (1.0 - ceil) / 2.0)).abs() < 1e-9,
            "half the band continues the touch curve, got {}",
            half.lift
        );
        // The squeeze the user actually sees is `press_engagement` of that depth, so it
        // is a different curve through the same knot: assert it moved rather than that it
        // landed on a share of the lift.
        assert!(
            half.scale_x < shallow.scale_x && deep.scale_x < half.scale_x,
            "the squeeze must follow the band monotonically"
        );
    }

    /// Each axis owns its own band, capped by the pill's extent on that axis.
    ///
    /// Both axes used to be capped at `min(pill.width, pill.height)`, so the horizontal
    /// band of a wide, short pill was the pill's *height*. A 120 x 32 pill crossing a
    /// tall window on x therefore reached full pressure at 32 px while the same crossing
    /// on y had the band it was documented with -- the axis being crossed did not decide
    /// how much travel it took.
    #[test]
    fn each_axis_caps_its_band_with_its_own_extent() {
        // The window's shorter side at the band fraction is 40 px, which is above the
        // floor, so the band the geometry asks for is 40 px on both axes until the pill
        // caps it.
        let window = rect(600.0, 300.0, 800.0, 800.0);
        // Wide and short, and wider than the 40 px band: 200 x 24. The horizontal axis
        // therefore owns the whole 40 px band and the vertical axis is capped by the
        // pill's 24 px height, so the two caps are 40 and 24 and a crossing between them
        // tells the two rules apart.
        let pill = rect(0.0, 700.0, 200.0, 24.0);
        assert!(
            (band(window, pill.width) - 40.0).abs() < 1e-9,
            "the horizontal band must be the window's band, got {}",
            band(window, pill.width)
        );
        assert!(
            (band(window, pill.height) - 24.0).abs() < 1e-9,
            "the vertical band must be the pill's height, got {}",
            band(window, pill.height)
        );
        // A crossing of exactly the horizontal band is full pressure on x.
        let full = rect(600.0 - 200.0 + 40.0, 700.0, 200.0, 24.0);
        let contact = window_contact(full, Some(WindowCover::of(window)), MONITOR);
        assert!(
            (contact.depth_x - 1.0).abs() < 1e-9,
            "a full horizontal band must be full pressure on x, got {}",
            contact.depth_x
        );
        // A crossing between the two caps is the discriminator. Under the fixed rule it is
        // 36 of 40 px; under the old shared cap it was 36 of the pill's 24 px height, so it
        // saturated. 24 px itself could not tell them apart -- it is inside both caps.
        let between = rect(600.0 - 200.0 + 36.0, 700.0, 200.0, 24.0);
        let contact = window_contact(between, Some(WindowCover::of(window)), MONITOR);
        assert!(
            contact.depth_x < 1.0,
            "36 px is not a full horizontal band on a 200 x 24 pill, got {} \
             (the old cap was the pill's 24 px height on both axes)",
            contact.depth_x
        );
    }

    #[test]
    fn crossing_a_top_edge_squeezes_the_vertical_axis_instead() {
        let window = rect(600.0, 300.0, 800.0, 600.0);
        let pill = rect(800.0, 300.0 - 12.0, 48.0, 24.0);
        let influence = boundary_influence(pill, Some(WindowCover::of(window)), MONITOR, false);
        assert!(influence.scale_y < 1.0, "the crossed axis must squeeze");
        assert!(influence.scale_x > 1.0);
    }

    #[test]
    fn a_pill_wholly_inside_the_window_relaxes() {
        let window = rect(600.0, 300.0, 800.0, 600.0);
        let pill = rect(900.0, 700.0, 48.0, 24.0);
        assert_eq!(
            boundary_influence(pill, Some(WindowCover::of(window)), MONITOR, false),
            BoundaryInfluence::at_rest()
        );
    }

    #[test]
    fn an_edge_crossing_needs_overlap_on_the_perpendicular_axis() {
        // Directly to the left of the window's left edge but far below it: the
        // two rectangles share no vertical extent, so nothing was crossed.
        let window = rect(600.0, 300.0, 800.0, 600.0);
        let pill = rect(564.0, 1000.0, 48.0, 24.0);
        assert_eq!(
            boundary_influence(pill, Some(WindowCover::of(window)), MONITOR, false),
            BoundaryInfluence::at_rest()
        );
    }

    #[test]
    fn reduced_motion_never_deforms_but_still_reports_the_contact() {
        let (pill, window) = crossing_left_edge(24.0);
        let cover = WindowCover::of(window);
        let moving = boundary_influence(pill, Some(WindowCover::of(window)), MONITOR, false);
        let calm = boundary_influence(pill, Some(WindowCover::of(window)), MONITOR, true);

        // The silhouette does not move: no scale change on either axis.
        assert!(!calm.deformed(), "reduced motion must not change the shape");
        assert_eq!((calm.scale_x, calm.scale_y), (1.0, 1.0));

        // But the engagement is still reported, and only the static channels carry
        // it. An indication that vanishes for the people who asked for less motion
        // is the bug this asserts against.
        assert!(calm.emphasised(), "the contact must still be indicated");
        assert_eq!(calm.lift, moving.lift);
        assert_eq!(calm.contact, moving.contact);

        // And no contact at all still reads as nothing at all.
        assert_eq!(
            boundary_influence(rect(900.0, 700.0, 48.0, 24.0), Some(cover), MONITOR, true),
            BoundaryInfluence::at_rest()
        );
    }

    #[test]
    fn the_calm_influence_drives_a_border_but_never_a_ring_of_motion() {
        // `border_lift` is a static multiplier and `contact_ring_px` a static
        // width; both can change instantly without animating the silhouette. The
        // scale methods are the only ones that could, so they must stay at rest.
        let (pill, window) = crossing_left_edge(24.0);
        let calm = boundary_influence(pill, Some(WindowCover::of(window)), MONITOR, true);
        let transform = pill_transform((1.0, 1.0), calm);
        assert_eq!(transform.scale_x, 1.0);
        assert_eq!(transform.scale_y, 1.0);
        assert!(transform.border_lift() > 1.0);
        assert!(transform.contact_ring_px() > 0.0);
    }

    #[test]
    fn unusable_window_and_pill_geometry_are_at_rest() {
        let (pill, window) = crossing_left_edge(20.0);
        for broken in [
            rect(600.0, 300.0, 0.0, 600.0),
            rect(600.0, 300.0, 800.0, 0.0),
            rect(f64::NAN, 300.0, 800.0, 600.0),
            rect(600.0, 300.0, f64::INFINITY, 600.0),
        ] {
            assert_eq!(
                boundary_influence(pill, Some(WindowCover::of(broken)), MONITOR, false),
                BoundaryInfluence::at_rest(),
                "a window of {broken:?} must not be a boundary"
            );
        }
        assert_eq!(
            boundary_influence(
                rect(0.0, 0.0, 0.0, 0.0),
                Some(WindowCover::of(window)),
                MONITOR,
                false
            ),
            BoundaryInfluence::at_rest()
        );
    }

    #[test]
    fn the_desktop_shell_is_not_a_window_edge() {
        // The shell covers the whole monitor, like the wallpaper does. The pill
        // straddles the monitor's left edge, so the shell's rectangle has a real
        // left edge to cross. A pill wholly inside it would relax either way and
        // prove nothing about identity.
        let shell = rect(0.0, 0.0, 1920.0, 1080.0);
        let pill = rect(-12.0, 700.0, 48.0, 24.0);
        assert_eq!(
            boundary_influence(pill, Some(WindowCover::shell(shell)), MONITOR, false),
            BoundaryInfluence::at_rest(),
            "the shell is named, so the same rectangle must not deform"
        );
        // The control: the identical rectangle reported as an application does deform.
        assert!(
            boundary_influence(pill, Some(WindowCover::of(shell)), MONITOR, false).deformed(),
            "the control must deform, or the shell answer above proves nothing"
        );
    }

    #[test]
    fn a_fullscreen_application_is_a_boundary_where_the_extent_rule_said_it_was_not() {
        // The regression this closes: a fullscreen video, game or borderless
        // presentation covers the monitor exactly like the desktop does, so an
        // extent rule silently deleted the deformation in the one case a user is
        // most obviously interacting with a window.
        let fullscreen = rect(0.0, 0.0, 1920.0, 1080.0);
        // Straddling the window's own left edge: a monitor-filling window still
        // presents edges, they are just at the monitor boundary.
        let pill = rect(-12.0, 700.0, 48.0, 24.0);
        let influence = boundary_influence(pill, Some(WindowCover::of(fullscreen)), MONITOR, false);
        assert!(
            influence.deformed(),
            "a fullscreen application is still an application"
        );
        assert!(influence.scale_x < 1.0, "it has a left edge to cross");

        // The identical rectangle, identified as the shell, is not.
        assert_eq!(
            boundary_influence(pill, Some(WindowCover::shell(fullscreen)), MONITOR, false),
            BoundaryInfluence::at_rest()
        );
    }

    #[test]
    fn the_shell_answer_comes_from_identity_not_from_size() {
        // A shell too small to cover the monitor is still the shell, and an
        // application covering it entirely is still an application. Only the flag
        // decides, so a platform whose identity check is wrong is wrong in one
        // place instead of in a fraction that drifts with the monitor size.
        let small_shell = rect(0.0, 0.0, 200.0, 100.0);
        let pill = rect(-12.0, 60.0, 48.0, 24.0);
        assert_eq!(
            boundary_influence(pill, Some(WindowCover::shell(small_shell)), MONITOR, false),
            BoundaryInfluence::at_rest()
        );

        for (w, h) in [(1920.0, 1080.0), (3840.0, 2160.0), (9999.0, 9999.0)] {
            let influence = boundary_influence(
                pill,
                Some(WindowCover::of(rect(0.0, 0.0, w, h))),
                MONITOR,
                false,
            );
            assert!(influence.deformed(), "{w}x{h} must still deform");
        }
    }

    #[test]
    fn a_platform_that_cannot_identify_the_shell_still_deforms() {
        // `WindowCover::of` is the "I could not tell" answer, and it has to err
        // towards deforming. If a platform cannot name the desktop, the pill meets
        // the wallpaper once and stops; the other default would take the feature
        // away from every fullscreen application on a platform that was merely
        // honest about not knowing.
        let wallpaper = rect(0.0, 0.0, 1920.0, 1080.0);
        let pill = rect(-12.0, 700.0, 48.0, 24.0);
        assert!(
            boundary_influence(pill, Some(WindowCover::of(wallpaper)), MONITOR, false).deformed()
        );
    }

    #[test]
    fn a_maximised_window_still_has_real_vertical_edges() {
        // Full width, but not the full height: an ordinary maximised editor, and
        // the pill reaching its title bar is a boundary the user can see.
        let editor = rect(0.0, 0.0, 1920.0, 900.0);
        let pill = rect(900.0, 900.0 - 12.0, 48.0, 24.0);
        let influence = boundary_influence(pill, Some(WindowCover::of(editor)), MONITOR, false);
        assert!(influence.deformed());
        assert!(influence.scale_y < 1.0);
    }

    #[test]
    fn a_pill_on_a_left_hand_monitor_meets_a_window_at_a_negative_origin() {
        // Displays to the left of the primary put every rectangle at a negative x.
        // Containment and band math are all relative, but nothing had exercised it,
        // and a sign error here would only ever show up on a two-monitor desk.
        let left_monitor = rect(-1920.0, -100.0, 1920.0, 1080.0);
        let window = rect(-1700.0, 200.0, 800.0, 600.0);
        let pill = rect(-1700.0 - 12.0, 500.0, 48.0, 24.0);
        let influence =
            boundary_influence(pill, Some(WindowCover::of(window)), left_monitor, false);
        assert!(
            influence.deformed(),
            "the left edge of the window was crossed"
        );
        assert!(influence.scale_x < 1.0);

        // Fully inside the window: nothing crossed, even at a negative origin.
        let inside = rect(-1400.0, 500.0, 48.0, 24.0);
        assert_eq!(
            boundary_influence(inside, Some(WindowCover::of(window)), left_monitor, false),
            BoundaryInfluence::at_rest()
        );
    }

    #[test]
    fn a_window_on_the_neighbouring_monitor_is_not_a_boundary() {
        // The window ends 5px short of the seam, on the left display, and the pill
        // on the right display straddles that edge. Geometry alone would call it a
        // crossing, so the only thing that can reject it is the monitor it sits on.
        let right_monitor = rect(1920.0, 0.0, 1920.0, 1080.0);
        let neighbour_window = rect(1000.0, 200.0, 915.0, 600.0);
        let pill = rect(1900.0, 500.0, 48.0, 24.0);
        assert_eq!(
            boundary_influence(
                pill,
                Some(WindowCover::of(neighbour_window)),
                right_monitor,
                false
            ),
            BoundaryInfluence::at_rest(),
            "a window on the other display must not be a boundary"
        );
        // The control: the same geometry on the display the window is on does deform.
        let left_monitor = rect(0.0, 0.0, 1920.0, 1080.0);
        assert!(
            boundary_influence(
                pill,
                Some(WindowCover::of(neighbour_window)),
                left_monitor,
                false
            )
            .deformed(),
            "the control must deform, or the rejection above proves nothing"
        );
    }

    /// A window that moves under a stationary pill changes the answer.
    ///
    /// Issue #428 lists "A window moving while the pill is being dragged" among the
    /// cases that must be covered. The model is pure, so what has to be true is that
    /// the *same* pill rectangle meeting the *same* window rectangle in a new place
    /// gives a different contact - the renderer's job is then only to call it again
    /// on the next poll, which `is_due` already schedules.
    ///
    /// The failure this guards against is a model that keyed off the window's
    /// identity rather than its geometry, which would keep reporting the contact of
    /// where the window used to be.
    #[test]
    fn a_window_that_moves_under_a_still_pill_changes_the_contact() {
        // The fixture's pill straddles its window's left edge by 24px.
        let (pill, covering) = crossing_left_edge(24.0);
        let monitor = MONITOR;
        let before = window_contact(pill, Some(WindowCover::of(covering)), monitor);
        assert!(
            before.depth_x > 0.0 || before.depth_y > 0.0,
            "the fixture must start in contact: {before:?}"
        );
        // The window is dragged away from under the pill without the pill moving.
        // Same size, moved clear of the probe rather than off the monitor, so the
        // only thing that changed is where the window is.
        let moved = rect(600.0, -1200.0, 800.0, 600.0);
        let after = window_contact(pill, Some(WindowCover::of(moved)), monitor);
        assert_eq!(
            after,
            WindowContact::NONE,
            "a window that has moved away must stop deforming the pill"
        );
        // And back again: the answer follows the geometry, not a remembered cover.
        let again = window_contact(pill, Some(WindowCover::of(covering)), monitor);
        assert_eq!(again, before, "returning to the same geometry must agree");
    }

    /// The deformation left behind by a window must ease out, not snap out.
    ///
    /// When the contact drops to zero the depths only decay once per frame, but the
    /// side latch was cleared in the *same* frame the measurement went to zero. From
    /// then on the surviving depth was spent on side `0`, and a zero side means no
    /// dent at all -- so the contour lost its entire edge deformation in one frame
    /// while the depth spring was still travelling. On release from a window edge the
    /// pill's silhouette jumped instead of easing.
    ///
    /// The side cannot simply be kept forever: `influence` builds the contact from
    /// the latch, so a stale latch is a dent that never leaves. It is kept exactly
    /// while there is depth left to spend, which is the crossing decay's own release
    /// threshold, and released after.
    #[test]
    fn a_contact_that_ends_eases_out_instead_of_snapping_out() {
        let mut rig = BoundaryRig::new();
        let engaged = WindowContact {
            depth_x: 0.8,
            depth_y: 0.0,
            toward_x: 1,
            toward_y: 0,
        };
        rig.set_target(engaged);
        // Settle to full contact, so the depths are where the release starts from.
        for _ in 0..240 {
            rig.advance(200.0, 1.0 / 60.0, false);
        }
        let held = rig.influence();
        assert!(
            held.depth_x > 0.7 && held.toward_x == 1,
            "the fixture must reach a held left-side contact: {held:?}"
        );
        // The window is gone.
        rig.set_target(WindowContact::NONE);
        let first = rig.advance(200.0, 1.0 / 60.0, false);
        assert!(
            first.depth_x > 0.0,
            "the depth must still be decaying, or the rest of this test says nothing"
        );
        assert_eq!(
            first.toward_x, held.toward_x,
            "the frame after release must still dent the side it was denting"
        );
        // And it does let go: a dent with no contact behind it must not survive.
        for _ in 0..600 {
            rig.advance(200.0, 1.0 / 60.0, false);
        }
        let resting = rig.influence();
        assert_eq!(
            resting,
            BoundaryInfluence::at_rest(),
            "a released contact must come fully to rest"
        );
    }

    #[test]
    fn a_window_spanning_two_monitors_is_measured_against_the_pills_monitor() {
        // A maximised window across a two-display desk overlaps both. The pill sits
        // on the right one and straddles the window's right edge, which is on that
        // display, so the boundary is real even though the window also extends onto
        // its neighbour.
        let right_monitor = rect(1920.0, 0.0, 1920.0, 1080.0);
        let spanning = rect(0.0, 0.0, 3000.0, 1000.0);
        let pill = rect(3000.0 - 12.0, 500.0, 48.0, 24.0);
        let influence =
            boundary_influence(pill, Some(WindowCover::of(spanning)), right_monitor, false);
        assert!(influence.deformed());
        assert!(influence.scale_x < 1.0);
    }

    /// §10 asks for "the pill crossing between monitors while near a window boundary".
    ///
    /// The composability tests cover two *sources* on one monitor and two axes at one
    /// instant. Neither covers the transition: the window half is measured against the
    /// monitor the pill is on, so the same absolute window rectangle is a boundary from
    /// one display and not from the other. That is the property worth pinning, because a
    /// checker comparing absolute coordinates would agree with itself and still be wrong.
    #[test]
    fn crossing_a_monitor_seam_re_measures_the_window_against_the_new_monitor() {
        // Two displays side by side. The window's right edge is at 1800, on the left one.
        let left = rect(0.0, 0.0, 1920.0, 1080.0);
        let right = rect(1920.0, 0.0, 1920.0, 1080.0);
        let window = rect(1000.0, 300.0, 800.0, 600.0);
        // The pill straddling that edge, 28px past it.
        let straddling = rect(1772.0, 700.0, 48.0, 24.0);
        let on_left = boundary_influence(straddling, Some(WindowCover::of(window)), left, false);
        assert!(
            on_left.deformed(),
            "the window's right edge is a boundary while the pill is on its display"
        );
        // The identical pill geometry, measured against the other monitor. The window
        // stops at 1800 and that monitor starts at 1920, so there is nothing to meet --
        // and the answer must be rest rather than the same contact scaled differently.
        let on_right = boundary_influence(straddling, Some(WindowCover::of(window)), right, false);
        assert_eq!(
            on_right,
            BoundaryInfluence::at_rest(),
            "a window that ends before the pill's monitor begins is not a boundary"
        );
        // Which means the crossing itself is continuous in the only sense this layer can
        // promise: once the pill is past the seam, the window it left contributes
        // nothing, so the monitor change cannot add a step of its own. §7's "no
        // discontinuities when switching between environmental boundaries", measured at
        // the instant the switched-to monitor disagrees with the switched-from one.
        for x in [1920.0, 1921.0, 1960.0] {
            assert_eq!(
                boundary_influence(
                    rect(x, 700.0, 48.0, 24.0),
                    Some(WindowCover::of(window)),
                    right,
                    false
                ),
                BoundaryInfluence::at_rest(),
                "past the seam the window is behind the pill, at x={x}"
            );
        }
    }

    /// A window minimised or closed under the pill takes its boundary with it.
    ///
    /// §10 lists both cases. They reach this layer the same way: the adapter's walk
    /// stops answering for that window, so the next poll supplies `None` rather than a
    /// rectangle. What must not happen is the last rectangle being held -- the pill
    /// would keep deforming toward an edge that is no longer on screen, and it would
    /// keep doing it indefinitely, which is the "animation that continues after the pill
    /// returns to rest" §7 rules out.
    #[test]
    fn a_window_that_closes_under_the_pill_releases_the_contact() {
        let (pill, window) = crossing_left_edge(20.0);
        let met = boundary_influence(pill, Some(WindowCover::of(window)), MONITOR, false);
        assert!(
            met.deformed(),
            "the edge is a boundary while the window exists"
        );
        // The window is closed or minimised: the walk now answers nothing.
        let gone = boundary_influence(pill, None, MONITOR, false);
        assert_eq!(
            gone,
            BoundaryInfluence::at_rest(),
            "a boundary the adapter can no longer see must not be held"
        );
        // And it stays released on every later frame, rather than decaying toward the
        // edge it remembers.
        for _ in 0..5 {
            assert_eq!(
                boundary_influence(pill, None, MONITOR, false),
                BoundaryInfluence::at_rest()
            );
        }
    }

    #[test]
    fn a_window_from_another_space_is_not_a_boundary() {
        // A window on a display that is no longer connected, or a snapshot in a
        // different coordinate space, sits wholly outside the pill's monitor.
        let (pill, _) = crossing_left_edge(24.0);
        let elsewhere = rect(5000.0, 300.0, 800.0, 600.0);
        assert_eq!(
            boundary_influence(pill, Some(WindowCover::of(elsewhere)), MONITOR, false),
            BoundaryInfluence::at_rest()
        );
    }

    #[test]
    fn negative_origins_and_negative_coordinates_are_handled() {
        // A monitor to the left of the primary one owns negative coordinates.
        let monitor = rect(-1920.0, 0.0, 1920.0, 1080.0);
        let window = rect(-1600.0, 300.0, 800.0, 600.0);
        let pill = rect(-1600.0 - 48.0 + 20.0, 700.0, 48.0, 24.0);
        let influence = boundary_influence(pill, Some(WindowCover::of(window)), monitor, false);
        assert!(influence.deformed());
        assert!(influence.scale_x < 1.0);
    }

    #[test]
    fn the_band_scales_with_the_window_but_stays_bounded() {
        let large = rect(0.0, 0.0, 1600.0, 1000.0);
        assert!(band(large, 48.0) >= WINDOW_MIN_BAND);
        // A small window is floored rather than collapsed.
        let small = rect(0.0, 0.0, 100.0, 100.0);
        assert_eq!(band(small, 48.0), WINDOW_MIN_BAND);
        // The band can never exceed the pill, or full engagement is unreachable.
        assert!(band(large, 12.0) <= 12.0);
    }

    #[test]
    fn the_shape_never_leaves_its_documented_range() {
        // Sweep both depths over the unit square, including beyond it.
        for step_x in -2..=12 {
            for step_y in -2..=12 {
                let x = step_x as f64 / 10.0;
                let y = step_y as f64 / 10.0;
                let influence = WindowContact {
                    depth_x: x,
                    depth_y: y,
                    toward_x: 0,
                    toward_y: 0,
                }
                .influence();
                let low = 1.0 - WINDOW_SQUEEZE - 1e-12;
                let high = 1.0 + WINDOW_STRETCH + 1e-12;
                assert!(
                    (low..=high).contains(&influence.scale_x),
                    "scale_x {} out of range at ({x}, {y})",
                    influence.scale_x
                );
                assert!((low..=high).contains(&influence.scale_y));
                assert!((0.0..=1.0).contains(&influence.lift));
                assert!((0.0..=1.0).contains(&influence.contact));
            }
        }
    }

    #[test]
    fn the_rig_eases_toward_its_target_and_settles() {
        let (pill, window) = crossing_left_edge(24.0);
        let target = window_contact(pill, Some(WindowCover::of(window)), MONITOR);
        let mut rig = BoundaryRig::default();
        assert_eq!(rig.influence(), BoundaryInfluence::at_rest());

        // One frame cannot reach the target from rest.
        rig.set_target(target);
        let first = rig.advance(200.0, 1.0 / 60.0, false);
        assert!(first.scale_x > target.influence().scale_x, "must ease in");
        assert!(rig.animating());

        // Enough frames converge on it and stop.
        let mut last = first;
        for _ in 0..240 {
            last = rig.advance(200.0, 1.0 / 60.0, false);
        }
        assert!((last.scale_x - target.influence().scale_x).abs() < 1e-6);
        assert!(
            !rig.animating(),
            "a settled rig must stop asking for frames"
        );
        // Settled is not the same as round: the pill is still engaged with the
        // edge it is parked against.
        assert!(last.deformed());
    }

    #[test]
    fn the_rig_returns_to_rest_when_the_pill_leaves_the_edge() {
        let (pill, window) = crossing_left_edge(24.0);
        let mut rig = BoundaryRig::default();
        for _ in 0..60 {
            rig.set_target(window_contact(pill, Some(WindowCover::of(window)), MONITOR));
            rig.advance(200.0, 1.0 / 60.0, false);
        }
        assert!(rig.influence().deformed());
        // Wholly inside the window: nothing to cross.
        let inside = rect(900.0, 700.0, 48.0, 24.0);
        for _ in 0..240 {
            rig.set_target(window_contact(
                inside,
                Some(WindowCover::of(window)),
                MONITOR,
            ));
            rig.advance(200.0, 1.0 / 60.0, false);
        }
        assert_eq!(rig.influence(), BoundaryInfluence::at_rest());
        assert!(!rig.animating());
    }

    #[test]
    fn reduced_motion_keeps_the_contact_and_drops_only_the_geometry() {
        // The preference asks for less motion, not for less information. The pill must
        // still say it is against a window -- the border lift and the contact ring --
        // and must reach them in one frame, because there is no motion to ease through.
        let (pill, window) = crossing_left_edge(24.0);
        let target = window_contact(pill, Some(WindowCover::of(window)), MONITOR);
        let mut rig = BoundaryRig::default();
        rig.set_target(target);
        for _ in 0..30 {
            rig.advance(200.0, 1.0 / 60.0, false);
        }
        assert!(rig.influence().deformed());
        assert!(!rig.reduced());

        let output = rig.advance(200.0, 1.0 / 60.0, true);
        assert!(rig.reduced());
        assert!(!rig.animating(), "nothing to animate under reduced motion");
        assert_eq!((output.scale_x, output.scale_y), (1.0, 1.0));
        assert!(output.lift > 0.0, "the border must still lift");
        assert!(output.contact > 0.0, "the contact ring must still appear");
        assert!(output.emphasised());
        // A renderer reading `influence` directly cannot disagree with the value
        // `advance` returned, which is what makes the indication reachable on screen.
        assert_eq!(rig.influence(), output);
    }

    /// Before the pill has touched anything, the border and the ring brighten and the
    /// shape does not move.
    ///
    /// The approach arm reports a small depth while the pill is inside the band but
    /// still outside the window -- 0.0444 at a 4 px gap in a 12 px band. That depth is
    /// what lifts the border and draws the contact ring, and it must not reach the
    /// silhouette: `WINDOW_PROXIMITY_CEIL` is documented as "deliberately below the
    /// threshold where the silhouette changes shape", and the issue it comes from draws
    /// the line between a window boundary and a hard monitor edge.
    ///
    /// Handing the approach depth straight to the scales dents and bulges the body
    /// before any touch: `scale_x` came out 0.9973 at that 4 px gap. The engagement
    /// below is what keeps the cue and the deformation separate -- a press is
    /// continuous from the touch line, so nothing steps when the pill arrives.
    #[test]
    fn approaching_a_window_brightens_without_deforming() {
        let pill = MonitorRect::without_id(700.0, 500.0, 160.0, 160.0);
        // Shares the vertical axis with the pill and sits 4 px past its right edge.
        let near = MonitorRect::without_id(864.0, 520.0, 200.0, 60.0);
        let contact = window_contact(pill, Some(WindowCover::of(near)), MONITOR);
        assert!(
            contact.depth_x > 0.0,
            "the fixture has to be an approach: {contact:?}"
        );
        let influence = contact.influence();
        assert!(influence.lift > 0.0, "the border still lifts");
        assert!(influence.contact > 0.0, "the ring still appears");
        assert_eq!(
            (influence.scale_x, influence.scale_y),
            (1.0, 1.0),
            "an approach must not reshape the body"
        );
        // The rectangle and the contour read the scales, so both stay at the rest
        // capsule for the same reason the scales do.
        assert_eq!(influence.depth_x, contact.depth_x);
        // Crossing the line does deform it, and by the full depth: the gate must not
        // swallow the press it is there to defer.
        let overlapping = MonitorRect::without_id(830.0, 520.0, 200.0, 60.0);
        let crossed = window_contact(pill, Some(WindowCover::of(overlapping)), MONITOR);
        let crossed = crossed.influence();
        assert!(
            crossed.scale_x != 1.0 || crossed.scale_y != 1.0,
            "a crossing has to reshape the body: {crossed:?}"
        );
    }

    #[test]
    fn reduced_motion_moves_the_painted_side_with_the_contact() {
        // Under reduced motion the shape does not move -- `calm` pins the scales, so no
        // depth is engaged and the contour stays at rest; only the border and ring
        // carry the indication. The latch still has to move with the contact, because
        // it is what the first *full-motion* frame reads: left on the previous side,
        // that frame reports the old side at near-full depth and then travels to the one
        // on screen, and the user sees the new side, a reversal, and the new side again.
        //
        // So this test asserts the latch, not a painted dent. There is no dent to
        // assert under the preference; the defect is one frame long and starts when the
        // preference is turned off.
        let (pill, window) = crossing_left_edge(24.0);
        let right = window_contact(pill, Some(WindowCover::of(window)), MONITOR);
        assert_ne!(right.toward_x, 0, "the fixture needs a real contact");
        let mut rig = BoundaryRig::default();
        rig.set_target(right);
        for _ in 0..30 {
            rig.advance(200.0, 1.0 / 60.0, false);
        }
        let painted = rig.influence().toward_x;
        assert_eq!(painted, right.toward_x);

        // The contact moves to the other end of the axis while the preference is on.
        // Reduced motion paints it at once, so the latched side has to move with it.
        let mut mirrored = right;
        mirrored.toward_x = -right.toward_x;
        rig.set_target(mirrored);
        let reduced = rig.advance(200.0, 1.0 / 60.0, true);
        assert!(rig.reduced());
        assert_eq!(
            reduced.toward_x, mirrored.toward_x,
            "the first reduced frame already shows the new side"
        );

        // Motion comes back with that target unchanged. The first frame must stay on
        // the side that was on screen -- no frame may paint the old side again.
        let output = rig.advance(200.0, 1.0 / 60.0, false);
        assert_ne!(
            output.toward_x, painted,
            "the old side ({painted}) must not be painted again before the new one"
        );
    }

    #[test]
    fn reduced_motion_still_reports_a_pressed_screen_edge() {
        // The renderers answer the screen-edge pressure without consulting the
        // preference, and this is the test that holds them to it. Each of the three
        // used to return `EdgeContact::NONE` when reduced motion was on, which threw
        // the press away before `calm()` could spend it on the border lift and the
        // contact ring -- so a user who asked for less motion got no indication at
        // all from a desk edge, while window edges still reported.
        //
        // The composition is the contract: a pressed edge produces an influence whose
        // scales are exactly 1.0 and whose emphasis channels are not.
        let work = MonitorRect::without_id(0.0, 0.0, 1920.0, 1040.0);
        let gap = crate::edge::EDGE_REST_GAP;
        let half = (60.0, 16.0);
        // The pointer has pulled the pill a full span past the resting line.
        let pressed = work_area_pressure(
            (work.x + half.0, work.y + work.height / 2.0),
            half,
            work,
            gap,
        );
        assert_ne!(pressed, EdgeContact::NONE, "a pressed edge must report");

        let composed = compose_contact(WindowContact::NONE, pressed);
        assert!(composed.depth_x > 0.0);

        let calm = composed.calm();
        assert_eq!(
            (calm.scale_x, calm.scale_y),
            (1.0, 1.0),
            "reduced motion must not move the silhouette"
        );
        assert!(calm.lift > 0.0, "the border must still lift: {calm:?}");
        assert!(
            calm.contact > 0.0,
            "the contact ring must still appear: {calm:?}"
        );
        assert!(calm.emphasised());
        assert!(!calm.deformed(), "the geometry must be untouched: {calm:?}");
    }

    #[test]
    fn reduced_motion_reports_nothing_when_there_is_no_window() {
        // The other half of the same contract: no window, no indication. A calm
        // influence that outlived its window would leave the pill permanently
        // outlined against nothing.
        let mut rig = BoundaryRig::default();
        rig.set_target(WindowContact::NONE);
        assert_eq!(
            rig.advance(200.0, 1.0 / 60.0, true),
            BoundaryInfluence::at_rest()
        );
        assert!(rig.reduced());
        assert!(!rig.animating());
    }

    /// A window the probe caught in a corner cannot shape the pill, and saying so is
    /// what lets the platform walk keep looking behind it.
    #[test]
    fn a_window_in_the_probe_corner_does_not_reach_the_pill() {
        let pill = MonitorRect::without_id(720.0, 520.0, 60.0, 60.0);
        // Past the pill's right edge and below its bottom edge: inside the probe's
        // corner square, sharing no extent with the pill on either axis.
        let corner = MonitorRect::without_id(790.0, 590.0, 40.0, 40.0);
        assert!(!reaches_pill(pill, corner));

        // Sharing an axis is a real approach -- the pair is inside the band on the
        // other one -- so the walk must stop there.
        let beside = MonitorRect::without_id(790.0, 540.0, 40.0, 40.0);
        assert!(reaches_pill(pill, beside));
        let above = MonitorRect::without_id(740.0, 590.0, 40.0, 40.0);
        assert!(reaches_pill(pill, above));

        // A window the pill sits inside reaches it on both axes.
        let enclosing = MonitorRect::without_id(0.0, 0.0, 1920.0, 1080.0);
        assert!(reaches_pill(pill, enclosing));
    }

    /// A candidate that cannot produce contact must not end the walk.
    ///
    /// The probe is the pill widened by the *pill's* reach, but a window's band comes
    /// from the *window's* shorter side and can be smaller. A 100x100 window 14px from a
    /// 120x32 pill passes the probe and shares the vertical axis -- and its own
    /// reach is `max(100*0.05, 24) * 0.5` = 12px, so `window_contact` answers zero for
    /// it. Stopping there hid the window behind it, which is the one the pill was
    /// actually against.
    #[test]
    fn a_window_outside_its_own_reach_does_not_end_the_walk() {
        let pill = rect(0.0, 0.0, 120.0, 32.0);
        // 14px away, sharing the vertical extent: past the probe, outside its own reach.
        let just_out = rect(134.0, 0.0, 100.0, 100.0);
        assert!(
            overlaps_vertically(pill, just_out),
            "the fixture must share an axis, or it tests the old rule"
        );
        assert!(
            !reaches_pill(pill, just_out),
            "a window that cannot produce contact must not stop the walk"
        );
        // Inside its own reach, it is a real approach and must be kept.
        let just_in = rect(130.0, 0.0, 100.0, 100.0);
        assert!(
            reaches_pill(pill, just_in),
            "a window within its own reach is the approach response"
        );
        // And a window sharing both axes is always kept, whatever the reach.
        assert!(reaches_pill(pill, rect(10.0, 10.0, 100.0, 100.0)));
    }

    /// A pill past both edges at the same distance is pressed, not at rest.
    ///
    /// The strict comparisons above this cannot order an exact tie, so both axes fell
    /// through to the no-press arm: a 120 px pill over a 40 px window sat 80 px past
    /// each edge and reported depth 0.0. Moving it one pixel either way restored full
    /// depth, so the pill blinked out exactly where it was most deeply pressed. An equal
    /// pair of *zeros* is the touch case and is still handled by the touching flags; an
    /// equal pair of positive depths is a real crossing on both sides.
    #[test]
    fn a_pill_past_both_edges_equally_is_pressed() {
        let band = 50.0;
        // 120 px wide pill, 40 px wide window, centred: 80 px past each edge.
        let window = rect(140.0, 0.0, 40.0, 600.0);
        let pill = MonitorRect::without_id(100.0, 100.0, 120.0, 32.0);
        let (depth, side) = horizontal_depth(pill, window, band);
        assert!(
            depth > 0.0,
            "a tie at 80 px past both edges must press, got depth {depth}"
        );
        assert_eq!(side, PRESS_RIGHT, "the tie breaks toward the leading edge");
        // One pixel either side of the tie must not change the answer's magnitude much:
        // this is the discontinuity the tie test is really about.
        let left = MonitorRect::without_id(99.0, 100.0, 120.0, 32.0);
        let right = MonitorRect::without_id(101.0, 100.0, 120.0, 32.0);
        for near in [left, right] {
            let (d, _) = horizontal_depth(near, window, band);
            assert!(
                (d - depth).abs() < 0.1,
                "one pixel from the tie changed depth from {depth} to {d}"
            );
        }
    }

    /// Contact must be the same on both horizontal edges.
    ///
    /// Both sides report how much of the pill has crossed the edge, saturating at the
    /// band, so they are exact mirrors while the pill is arriving. They diverge only
    /// when departing: a pill sliding on past the far edge holds full contact until its
    /// trailing side enters, then decays. The right-hand arm is not an inverted
    /// formula -- it measures the trailing overlap -- and this test pins both directions
    /// so the next reader does not have to re-derive it.
    #[test]
    fn both_horizontal_edges_measure_the_same_way() {
        let window = rect(0.0, 0.0, 400.0, 600.0);
        let band = 50.0;
        let width = 120.0;
        // Arriving through the left edge from outside.
        let through_left = |penetration: f64| {
            horizontal_depth(
                MonitorRect::without_id(window.x - width + penetration, 100.0, width, 32.0),
                window,
                band,
            )
        };
        // Arriving through the right edge from outside, travelling left.
        let through_right = |penetration: f64| {
            horizontal_depth(
                MonitorRect::without_id(window.right() - penetration, 100.0, width, 32.0),
                window,
                band,
            )
        };
        // Penetrations up to the pill's own width: past that it is wholly inside
        // the window and has crossed nothing, which is its own case below.
        for penetration in [0.0_f64, 5.0, 10.0, 25.0, 50.0, 80.0] {
            let (l, ls) = through_left(penetration);
            let (r, rs) = through_right(penetration);
            assert!(
                (l - r).abs() < 1e-12,
                "edges disagree at penetration {penetration}: left {l}, right {r}"
            );
            // The crossed arm begins at the approach ceiling and ramps to 1, so the
            // depth is continuous across the touch line instead of dropping from 0.06
            // to 0.003 the frame the pill arrives.
            let expect =
                approach_at_touch() + (1.0 - approach_at_touch()) * (penetration / band).min(1.0);
            assert!(
                (l - expect).abs() < 1e-12,
                "depth must ramp from the approach ceiling at {penetration}: want {expect}, \
                 got {l}"
            );
            if penetration > 0.0 {
                assert_eq!(ls, PRESS_RIGHT, "crossing the left edge presses right");
                assert_eq!(rs, PRESS_LEFT, "crossing the right edge presses left");
            } else {
                // Exactly on the line: touching, so the depth is the approach ceiling
                // and the side is named. This used to read 0.0/0 -- "nothing crossed,
                // nothing pressed" -- which is the flicker: the pill dimmed to nothing
                // the frame it arrived.
                assert_eq!(l, approach_at_touch(), "touching must not read as at rest");
                assert_eq!(ls, PRESS_RIGHT, "a pill on the left line faces that line");
                assert_eq!(rs, PRESS_LEFT, "a pill on the right line faces that line");
            }
        }
        // Both sides reach exactly zero once the pill is wholly inside the window,
        // rather than saturating: a pill floating in the middle of a window is not
        // meeting any edge of it, on either end.
        assert_eq!(through_left(width).0, 0.0);
        assert_eq!(through_right(width).0, 0.0);
        // Departing: the pill keeps full contact while it still straddles the line.
        let straddling = MonitorRect::without_id(window.right() - width + 1.0, 100.0, width, 32.0);
        assert_eq!(horizontal_depth(straddling, window, band).0, 1.0);
        // Once its trailing side is past the edge, contact decays with what is left.
        let leaving = MonitorRect::without_id(window.right() - 10.0, 100.0, width, 32.0);
        let (depth, side) = horizontal_depth(leaving, window, band);
        // The trailing overlap ramps from the approach ceiling like the arriving arm,
        // so the decay is continuous with the touch point rather than starting over.
        let expect = approach_at_touch() + (1.0 - approach_at_touch()) * (10.0 / band);
        assert!(
            (depth - expect).abs() < 1e-12,
            "trailing overlap: {depth}, want {expect}"
        );
        assert_eq!(side, PRESS_LEFT);
    }

    /// A pill past both edges by the same distance is a real press, not a touch.
    ///
    /// The tie used to read as exact touch -- 0.06 instead of full depth -- and moving
    /// the pill one pixel either way restored it. The arm that was meant to handle it
    /// sat *after* the `touching` flags, so it could never run: a positive crossing
    /// always implies its own touch flag, because `past_left_edge > 0.0` requires
    /// `pill.right() > window.x`, which is one of the two clauses of `touching_left`.
    #[test]
    fn a_tie_between_two_real_crossings_is_a_press_and_not_a_touch() {
        // Pill 120 wide over a narrow window: both crossings are 80px, well past the
        // band, so both sides are saturated.
        let window = rect(140.0, 100.0, 40.0, 40.0);
        let band = 24.0;
        let pill = |x: f64| MonitorRect::without_id(x, 100.0, 120.0, 32.0);

        let (tied, side) = horizontal_depth(pill(100.0), window, band);
        assert_eq!(
            tied, 1.0,
            "a pill past both edges belongs at full depth, not at the touch ceiling"
        );
        assert_eq!(side, PRESS_RIGHT, "the tie names the side it presses");

        // And it is the same depth as the frames on either side of it, which is what
        // makes the tie invisible rather than a one-frame notch.
        for offset in [-1.0, 1.0] {
            let (neighbour, _) = horizontal_depth(pill(100.0 + offset), window, band);
            assert_eq!(
                neighbour, tied,
                "the tie must not be a dip against the frames beside it"
            );
        }

        // The vertical axis is written the same way and had the same dead arm. The
        // window sits at y=140..180 so a 120-tall pill at y=100 is 80px past *both* of
        // its edges, which is the tie; putting the window at y=100 would make the pill
        // leave it downwards instead, a different case that only looks similar.
        let narrow = rect(140.0, 140.0, 40.0, 40.0);
        let tall = |y: f64| MonitorRect::without_id(140.0, y, 32.0, 120.0);
        let (tied_y, side_y) = vertical_depth(tall(100.0), narrow, band);
        assert_eq!(tied_y, 1.0, "the vertical tie is a press too");
        assert_eq!(side_y, PRESS_BOTTOM, "the vertical tie names its side");

        // Exact touch -- nothing crossed -- is still the approach ceiling, so the fix
        // did not turn a pill resting on the line into a full press.
        let resting = MonitorRect::without_id(40.0, 100.0, 100.0, 32.0);
        let touching = rect(140.0, 100.0, 40.0, 40.0);
        assert_eq!(
            horizontal_depth(resting, touching, band).0,
            approach_at_touch(),
            "a pill whose edge is exactly on the line has crossed nothing"
        );
    }

    /// The vertical pair, including the bottom edge.
    #[test]
    fn both_vertical_edges_measure_the_same_way() {
        let window = rect(0.0, 0.0, 400.0, 600.0);
        let band = 50.0;
        let height = 32.0;
        let through_top = |penetration: f64| {
            vertical_depth(
                MonitorRect::without_id(100.0, window.y - height + penetration, 120.0, height),
                window,
                band,
            )
        };
        let through_bottom = |penetration: f64| {
            vertical_depth(
                MonitorRect::without_id(100.0, window.bottom() - penetration, 120.0, height),
                window,
                band,
            )
        };
        // Up to, but not including, the pill's own height -- at exact contact it is
        // wholly inside and the case below covers it.
        for penetration in [0.0_f64, 4.0, 8.0, 16.0, 24.0] {
            let (t, ts) = through_top(penetration);
            let (b, bs) = through_bottom(penetration);
            assert!(
                (t - b).abs() < 1e-12,
                "edges disagree at penetration {penetration}: top {t}, bottom {b}"
            );
            let expect =
                approach_at_touch() + (1.0 - approach_at_touch()) * (penetration / band).min(1.0);
            assert!(
                (t - expect).abs() < 1e-12,
                "depth must ramp from the approach ceiling at {penetration}: want {expect}, \
                 got {t}"
            );
            if penetration > 0.0 {
                assert_eq!(ts, PRESS_BOTTOM);
                assert_eq!(bs, PRESS_TOP);
            }
        }
        // Wholly inside on the vertical axis too, on both ends.
        assert_eq!(through_top(height).0, 0.0);
        assert_eq!(through_bottom(height).0, 0.0);
        // A pill fully inside the window has crossed nothing and must be at rest.
        let inside = MonitorRect::without_id(100.0, 200.0, 120.0, 32.0);
        assert_eq!(vertical_depth(inside, window, band), (0.0, 0));
        assert_eq!(horizontal_depth(inside, window, band), (0.0, 0));
    }

    /// A proximity measurement must not mint a contact out of a NaN gap.
    ///
    /// The guard used to be `!(gap > 0.0)`, which is true for a NaN -- and clippy was
    /// right to flag the construction, because the negation is what made the NaN case
    /// work by accident rather than by statement. A rectangle with a NaN origin reaches
    /// here when a platform hands one over; reading it as "not approaching" is the only
    /// answer that cannot produce a contact from a number that is not one.
    #[test]
    fn a_nan_gap_is_not_an_approach() {
        let window = MonitorRect::without_id(f64::NAN, 300.0, 800.0, 600.0);
        let pill = MonitorRect::without_id(100.0, 500.0, 120.0, 32.0);
        assert_eq!(horizontal_proximity(pill, window, 120.0), None);
        assert_eq!(vertical_proximity(pill, window, 120.0), None);
    }

    /// The lean is painted, so it has to be able to dirty a frame.
    ///
    /// `same_shape` is what the renderers' redraw gate compares against, and it listed
    /// the scales, the emphasis and the depths but not the lean. The lean is not a
    /// scale: it bends the contour while the depths stay put, so a pill that stopped
    /// moving compared equal to the frame it had just painted and the un-lean back to
    /// upright was never drawn. The pill finished its move tilted, and kept the tilt
    /// until something unrelated repainted it.
    #[test]
    fn the_un_lean_dirties_a_frame() {
        let mut rig = BoundaryRig::new();
        // Move right hard enough to spring a real lean, then paint that frame.
        let mut x = 0.0;
        for _ in 0..12 {
            x += 240.0 / 60.0;
            rig.note_travel(x, 500.0, 1.0 / 60.0);
            rig.advance(200.0, 1.0 / 60.0, false);
        }
        let (flat, lean) = rig.pose();
        assert!(
            lean.0.abs() > 0.01,
            "the move should have leaned the shape, got {lean:?}"
        );
        assert!(
            (flat.depth_x, flat.depth_y) == (0.0, 0.0),
            "no window is involved: this is lean alone, and a scale would hide the bug"
        );
        rig.mark_painted();
        // The move stops. Every frame of the way back has a different outline.
        let mut dirty = 0;
        for _ in 0..120 {
            rig.note_travel(x, 500.0, 1.0 / 60.0);
            rig.advance(200.0, 1.0 / 60.0, false);
            if rig.needs_paint() {
                dirty += 1;
                rig.mark_painted();
            }
        }
        assert!(dirty > 0, "the un-lean was never painted");
        // And it comes to rest, upright, with nothing left to draw.
        assert_eq!(rig.lean(), (0.0, 0.0));
        assert!(
            !rig.needs_paint(),
            "a settled pill must not keep the redraw gate open"
        );
    }

    /// A non-finite influence must not reach a renderer.
    ///
    /// `f64::clamp` returns NaN unchanged, so the old code passed a NaN `lift` or
    /// `contact` straight through. A NaN alpha makes every fill and stroke it
    /// touches invisible on some drivers and black on others -- the worst kind of
    /// failure, because it looks like a rendering bug anywhere but here.
    #[test]
    fn a_non_finite_influence_is_read_as_rest() {
        let broken = BoundaryInfluence {
            scale_x: f64::NAN,
            scale_y: 1.0,
            lift: f64::NAN,
            contact: f64::NAN,
            toward_x: 0,
            toward_y: 0,
            depth_x: f64::NAN,
            depth_y: 0.0,
            press_x: f64::NAN,
            press_y: 0.0,
        };
        let t = pill_transform((1.0, 1.0), broken);
        assert!(t.lift.is_finite(), "lift must not be NaN");
        assert!(t.contact.is_finite(), "contact must not be NaN");
        assert_eq!(t.lift, 0.0);
        assert_eq!(t.contact, 0.0);
        assert!(t.scale_x.is_finite() && t.scale_y.is_finite());
        // Out-of-range values on the finite channels are clamped, not ignored.
        let wide = BoundaryInfluence {
            lift: 4.0,
            contact: -2.0,
            ..BoundaryInfluence::at_rest()
        };
        let t = pill_transform((1.0, 1.0), wide);
        assert_eq!(t.lift, 1.0);
        assert_eq!(t.contact, 0.0);
    }

    /// A drag shortens the interval even when nothing has deformed yet.
    ///
    /// This is the case `animating()` cannot see: a pill travelling inside a window
    /// measures no contact, so no spring is moving, and the parked interval would
    /// apply to a pill crossing a window at speed. A window entered and left between
    /// two parked polls is never seen at all.
    #[test]
    fn a_drag_polls_on_the_animating_interval_before_anything_deforms() {
        let rig = BoundaryRig::new();
        rig.note_poll(0.0);
        // A moment that is past the animating interval but well inside the parked
        // one: a still pill would not be read yet, and a drag must be.
        let mid = WINDOW_POLL_SECONDS_ANIMATING * 1.5;
        assert!(
            mid < WINDOW_POLL_SECONDS,
            "fixture assumption: the two intervals must differ"
        );
        assert!(!rig.is_due(mid), "a parked pill must not re-read this soon");
        assert!(
            rig.is_due_while(mid, true),
            "a drag must re-read before the parked interval expires, or it can cross \
             a whole window between two polls and never see it"
        );
        // And the plain form still answers the old way, so nothing that has no
        // gesture to report changes behaviour.
        assert!(!rig.is_due(mid));
    }

    /// `is_due` and `note_poll` must agree about what a timestamp is.
    ///
    /// They already did -- both ignore a non-finite clock -- but nothing said so,
    /// and the failure mode if they ever disagreed is a poll loop that runs every
    /// frame through a window-server round trip. Pinning it costs one test.
    #[test]
    fn a_non_finite_clock_never_asks_for_a_poll_and_never_arms_one() {
        // Every mutator here takes `&self` -- the rig is cells all the way down.
        let rig = BoundaryRig::new();
        // First frame always reads, whatever the clock says.
        assert!(rig.is_due(0.0));
        rig.note_poll(0.0);
        assert!(!rig.is_due(WINDOW_POLL_SECONDS * 0.5));
        assert!(rig.is_due(WINDOW_POLL_SECONDS));
        // A non-finite clock asks for nothing, and storing one changes nothing.
        assert!(!rig.is_due(f64::NAN));
        assert!(!rig.is_due(f64::INFINITY));
        rig.note_poll(f64::NAN);
        assert!(
            !rig.is_due(f64::NAN),
            "a NaN clock must not turn into a per-frame query"
        );
        // The last real reading still governs.
        assert!(rig.is_due(WINDOW_POLL_SECONDS));
        assert!(!rig.is_due(WINDOW_POLL_SECONDS * 0.5));
    }

    #[test]
    fn the_contact_names_the_side_it_met() {
        let window = rect(600.0, 300.0, 800.0, 600.0);
        let contact =
            |pill: MonitorRect| window_contact(pill, Some(WindowCover::of(window)), MONITOR);
        // The fixture has to *straddle* an edge: a pill whose left side starts exactly
        // on the window's left edge is entirely inside it and has met nothing.
        let left = contact(rect(580.0, 700.0, 48.0, 24.0));
        assert!(left.depth_x > 0.0, "straddling the left edge must engage");
        assert_eq!(left.toward_x, PRESS_RIGHT);
        let right = contact(rect(1372.0, 700.0, 48.0, 24.0));
        assert!(right.depth_x > 0.0);
        assert_eq!(right.toward_x, PRESS_LEFT);
        let top = contact(rect(800.0, 288.0, 48.0, 24.0));
        assert!(top.depth_y > 0.0);
        assert_eq!(top.toward_y, PRESS_BOTTOM);
        let bottom = contact(rect(800.0, 888.0, 48.0, 24.0));
        assert!(bottom.depth_y > 0.0);
        assert_eq!(bottom.toward_y, PRESS_TOP);
        // Fully inside meets no edge, so there is no side to name.
        assert_eq!(contact(rect(900.0, 700.0, 48.0, 24.0)), WindowContact::NONE);
    }

    #[test]
    fn the_body_keeps_the_far_edge_where_the_layout_put_it() {
        // This is what makes the shape read as a press rather than a resize: one end
        // moves, the other does not. Measured on the rect every renderer draws.
        // Built through the real model rather than by hand: `body_rect` keys off the
        // scales, so a fixture that set depths without them would describe a contact
        // that cannot occur.
        let shaped = |toward_x: i8| {
            pill_transform(
                (1.0, 1.0),
                WindowContact {
                    depth_x: 1.0,
                    depth_y: 0.0,
                    toward_x,
                    toward_y: 0,
                }
                .influence(),
            )
        };
        let left = shaped(PRESS_LEFT);
        let right = shaped(PRESS_RIGHT);
        let (press_right_x, _, press_right_w, _) = right.body_rect(40.0, 5.0, 120.0, 32.0);
        let (press_left_x, _, press_left_w, _) = left.body_rect(40.0, 5.0, 120.0, 32.0);
        // Pressing the right edge: the left edge stays at 40 and the body narrows, so
        // only the right end moved.
        assert_eq!(press_right_x, 40.0);
        assert!(press_right_w < 120.0, "the pressed side must come in");
        // Pressing the left edge: the right edge stays at 160, so the body starts later.
        assert!((press_left_x + press_left_w - 160.0).abs() < 1e-9);
        assert!(press_left_x > 40.0);
        // The two are mirror images, so neither side is privileged.
        assert!((press_right_w - press_left_w).abs() < 1e-9);
    }

    #[test]
    fn an_unpressed_axis_grows_about_the_centre_instead() {
        // Bulge is symmetric by nature, so it stays centred rather than one-sided.
        let only_x = pill_transform(
            (1.0, 1.0),
            WindowContact {
                depth_x: 1.0,
                depth_y: 0.0,
                toward_x: PRESS_RIGHT,
                toward_y: 0,
            }
            .influence(),
        );
        let (_, y, _, h) = only_x.body_rect(40.0, 5.0, 120.0, 32.0);
        assert!(h > 32.0, "the perpendicular axis must bulge");
        assert!(
            (y + h / 2.0 - 21.0).abs() < 1e-9,
            "and stay centred on the pill"
        );
    }

    #[test]
    fn a_floor_press_keeps_the_top_fixed_and_insets_the_bottom() {
        // Drive the screen-edge side through composition and the body transform.
        // A floor touches the bottom, not the top as a window-bottom crossing does.
        let edge = EdgeContact::of_pressure(0.0, 0.0, 0.0, EDGE_PRESS_SPAN);
        let contact = compose_contact(WindowContact::NONE, edge);
        let transform = pill_transform((1.0, 1.0), contact.influence());
        let (_, y, _, height) = transform.body_rect(40.0, 5.0, 120.0, 32.0);
        assert_eq!(y, 5.0, "floor pressure must hold the top edge fixed");
        assert!(height < 32.0, "the bottom edge must move inward");
    }

    #[test]
    fn a_second_press_joins_the_existing_bulge_continuously() {
        // A full press on one axis has already grown the perpendicular axis.
        // The first tiny engagement of that other axis must not remove the
        // whole bulge on one frame. Exercise the real contact-to-body path on
        // both axes rather than testing the taper helper in isolation.
        let body = |depth_x, depth_y| {
            pill_transform(
                (1.0, 1.0),
                WindowContact {
                    depth_x,
                    depth_y,
                    toward_x: PRESS_RIGHT,
                    toward_y: PRESS_BOTTOM,
                }
                .influence(),
            )
            .body_rect(0.0, 0.0, 120.0, 32.0)
        };
        let at_touch = approach_at_touch();
        let tiny_press = at_touch + (1.0 - at_touch) * 0.001;
        let first_x = body(at_touch, 1.0);
        let next_x = body(tiny_press, 1.0);
        assert!(first_x.2 > 120.0, "fixture must start with an x bulge");
        assert!(
            (next_x.2 - first_x.2).abs() < 0.1,
            "a tiny x press abruptly removed the x bulge: {} -> {}",
            first_x.2,
            next_x.2
        );
        let first_y = body(1.0, at_touch);
        let next_y = body(1.0, tiny_press);
        assert!(first_y.3 > 32.0, "fixture must start with a y bulge");
        assert!(
            (next_y.3 - first_y.3).abs() < 0.1,
            "a tiny y press abruptly removed the y bulge: {} -> {}",
            first_y.3,
            next_y.3
        );
    }

    #[test]
    fn second_axis_position_joins_continuously_from_both_directions() {
        let touch = approach_at_touch();
        let next = touch + (1.0 - touch) * 0.000_001;
        for side in [PRESS_LEFT, PRESS_RIGHT] {
            let body = |depth_x| {
                pill_transform(
                    (1.0, 1.0),
                    WindowContact {
                        depth_x,
                        depth_y: 1.0,
                        toward_x: side,
                        toward_y: PRESS_BOTTOM,
                    }
                    .influence(),
                )
                .body_rect(40.0, 5.0, 120.0, 32.0)
            };
            let before = body(touch);
            let after = body(next);
            assert!(
                (after.0 - before.0).abs() < 0.001,
                "x side {side}: {before:?} -> {after:?}"
            );
            assert!((after.0 + after.2 - before.0 - before.2).abs() < 0.001);
        }
        for side in [PRESS_TOP, PRESS_BOTTOM] {
            let body = |depth_y| {
                pill_transform(
                    (1.0, 1.0),
                    WindowContact {
                        depth_x: 1.0,
                        depth_y,
                        toward_x: PRESS_RIGHT,
                        toward_y: side,
                    }
                    .influence(),
                )
                .body_rect(40.0, 5.0, 120.0, 32.0)
            };
            let before = body(touch);
            let after = body(next);
            assert!(
                (after.1 - before.1).abs() < 0.001,
                "y side {side}: {before:?} -> {after:?}"
            );
            assert!((after.1 + after.3 - before.1 - before.3).abs() < 0.001);
        }
    }

    /// A side that only carries a cue must not anchor the bulge the other axis grows.
    ///
    /// A contact names its side as soon as it is detected, but `press_engagement` holds
    /// the shape still until the pill is past the touch line, so a shallow approach on
    /// one axis names it and presses it by exactly nothing. The *other* axis bulges into
    /// that free room. Anchoring the bulge on the named-but-unpressed side moved the
    /// body for a press that had not happened: a full horizontal press centred a 2.24 px
    /// vertical bulge on a 32 px pill, and adding a 0.04 top contact -- an approach,
    /// `press_y` is still 0 -- walked the top edge 1.12 px upward.
    ///
    /// A standalone approach test cannot catch it, because an approach alone deforms
    /// nothing at all; the bulge has to come from somewhere else.
    #[test]
    fn a_side_that_only_carries_a_cue_does_not_anchor_the_perpendicular_bulge() {
        // A full horizontal press, built through the real model: a hand-built
        // `PillTransform` with depths and no scales describes a frame nothing renders.
        let only_x = pill_transform(
            (1.0, 1.0),
            WindowContact {
                depth_x: 1.0,
                depth_y: 0.0,
                toward_x: PRESS_RIGHT,
                toward_y: 0,
            }
            .influence(),
        );
        let centred = only_x.body_rect(40.0, 5.0, 120.0, 32.0);

        // The same press with a shallow top contact, which names `toward_y` without
        // engaging it. Under `approach_at_touch` this is below the touch line.
        let with_cue = pill_transform(
            (1.0, 1.0),
            WindowContact {
                depth_x: 1.0,
                depth_y: 0.04,
                toward_x: PRESS_RIGHT,
                toward_y: PRESS_BOTTOM,
            }
            .influence(),
        );
        assert_eq!(
            with_cue.press_y, 0.0,
            "the fixture is only meaningful if the cue does not press"
        );
        let cued = with_cue.body_rect(40.0, 5.0, 120.0, 32.0);
        assert_eq!(
            (centred.1, centred.3),
            (cued.1, cued.3),
            "a cue-only top side walked the bulge it does not press"
        );

        // And the side is still honoured where it does press, or the fix would have
        // thrown away the far-edge rule that makes a press read as a press.
        // Half-pressed on the vertical axis, so it still has free room to bulge into:
        // the corner case is fully engaged on both axes and bulges on neither.
        let pressing = pill_transform(
            (1.0, 1.0),
            WindowContact {
                depth_x: 1.0,
                depth_y: 0.5,
                toward_x: PRESS_RIGHT,
                toward_y: PRESS_BOTTOM,
            }
            .influence(),
        );
        let (_, y, _, h) = pressing.body_rect(40.0, 5.0, 120.0, 32.0);
        assert!(
            h > 32.0,
            "the vertical axis still bulges into the free horizontal room"
        );
        let bulge = 32.0 * WINDOW_STRETCH * pressing.press_x * free_axis(pressing.press_y);
        let expected_y = 5.0 - bulge * (1.0 - pressing.press_y) / 2.0;
        assert!(
            (y - expected_y).abs() < 1e-9,
            "the squeezed edge stays anchored while the remaining bulge transitions"
        );
    }

    /// The attached-outline affine map must reproduce the body rectangle.
    ///
    /// This tests only the box mapping. It does not prove that a rounded ring or
    /// flash follows the body's non-affine dent and lean contour.
    #[test]
    fn an_attached_outline_lands_exactly_on_the_body_it_follows() {
        fn mapped(
            laid_out: (f64, f64, f64, f64),
            body: (f64, f64, f64, f64),
        ) -> (f64, f64, f64, f64) {
            let (sx, sy, cx, cy) = outline_follows_body(laid_out, body);
            let (lx, ly, lw, lh) = laid_out;
            let left = (lx - (lx + lw / 2.0)) * sx + cx;
            let top = (ly - (ly + lh / 2.0)) * sy + cy;
            (left, top, lw * sx, lh * sy)
        }
        fn close(a: (f64, f64, f64, f64), b: (f64, f64, f64, f64)) -> bool {
            (a.0 - b.0).abs() < 1e-9
                && (a.1 - b.1).abs() < 1e-9
                && (a.2 - b.2).abs() < 1e-9
                && (a.3 - b.3).abs() < 1e-9
        }
        let laid_out = (40.0, 480.0, 120.0, 32.0);
        // At rest there is nothing to do, and the identity is exact rather than near:
        // an idle pill must not be painted through a transform at all.
        assert_eq!(
            outline_follows_body(laid_out, laid_out),
            (1.0, 1.0, 100.0, 496.0),
            "an undeformed frame must map to itself"
        );
        assert!(close(mapped(laid_out, laid_out), laid_out));
        // A window on the left holds the right edge where the layout put it and pulls
        // the left one in by the squeeze. This is the case a centre scale cannot do,
        // and the one that used to leave the ring hanging in mid-air.
        let pressed_left = (
            laid_out.0 + 120.0 * WINDOW_SQUEEZE,
            laid_out.1,
            laid_out.2 - 120.0 * WINDOW_SQUEEZE,
            laid_out.3,
        );
        assert!(
            close(mapped(laid_out, pressed_left), pressed_left),
            "the outline must land on the pressed body, not on a centre scale of it"
        );
        // A monitor seam is a scale about the centre of the laid-out rectangle, and
        // the same map has to reproduce it -- so neither source needs its own case.
        let seam = (46.0, 483.2, 108.0, 25.6);
        assert!(close(mapped(laid_out, seam), seam));
    }

    #[test]
    fn a_settled_pill_keeps_its_exact_outline() {
        // An idle pill is on screen all day, so a dent that never quite returns to
        // zero leaves every user with a subtly deformed pill.
        let rest = pill_transform((1.0, 1.0), WindowContact::NONE.influence());
        assert_eq!(
            rest.body_rect(40.0, 5.0, 120.0, 32.0),
            (40.0, 5.0, 120.0, 32.0)
        );
        assert_eq!(rest.contact_ring_px(), 0.0);
        assert_eq!(rest.contact_ring_alpha(), 0.0);
        assert_eq!(rest.border_lift(), 1.0);
    }

    /// A pill can only be re-homed against the place its contact was measured.
    ///
    /// The renderers ask whether to throw away a contact that belongs to somewhere
    /// else. The origin is recorded every frame, so the measurement's record has to
    /// be *seeded* at the poll; without that the very first frame after a
    /// measurement looks like a move and the contact is discarded the moment it is
    /// taken.
    ///
    /// The two failure directions matter equally: never stale means a re-homed pill
    /// keeps the old window's deformation for half a second, and always stale means
    /// the deformation never survives a frame.
    #[test]
    fn a_contact_is_only_stale_once_the_pill_moves_away_from_where_it_was_measured() {
        let rig = BoundaryRig::default();
        // Nothing measured yet, so nothing can be stale against it.
        assert!(
            !rig.stale_since_poll(),
            "a rig that has never measured must not claim a stale contact"
        );
        rig.note_origin(1000.0, 500.0);
        rig.note_measured_origin(1000.0, 500.0);
        assert!(
            !rig.stale_since_poll(),
            "the frame the contact is measured on is not a move"
        );
        // The pill is dragged a few pixels: not a re-home, and the contact still
        // describes where the pill is.
        rig.note_origin(1002.0, 501.0);
        assert!(!rig.stale_since_poll(), "sub-pill jitter is not a re-home");
        // A display came out from under it: the window moved the pill, not the user.
        rig.note_origin(1700.0, 500.0);
        assert!(
            rig.stale_since_poll(),
            "a pill moved away from its measurement must re-read before painting"
        );
        // And a nudge below the slop still is not one, in either direction.
        rig.note_origin(1698.0, 500.0);
        rig.note_measured_origin(1698.0, 500.0);
        rig.note_origin(1700.0, 500.0);
        assert!(!rig.stale_since_poll());
    }

    #[test]
    fn reset_forgets_the_old_contact_stamp_without_suppressing_a_new_one() {
        let mut rig = BoundaryRig::default();
        rig.note_poll(10.0);
        rig.note_measured_origin(100.0, 100.0);
        rig.note_origin(200.0, 100.0);
        assert!(rig.stale_since_poll(), "the old sample must be stale first");
        rig.reset();
        assert!(
            !rig.stale_since_poll(),
            "a forgotten sample cannot remain stale"
        );
        assert!(!rig.is_due(10.01), "reset alone must not re-arm the poll");
        // A successful later poll must still be able to track a new re-home.
        rig.note_measured_origin(200.0, 100.0);
        rig.note_origin(300.0, 100.0);
        assert!(
            rig.stale_since_poll(),
            "a later sample must track its own origin"
        );
    }

    /// The stamp names the frame the walk measured, not the frame that asked.
    ///
    /// `note_measured_origin` used to copy the live `origin`, so a caller that measured a
    /// rectangle from its own frame and then stamped after moving the pill recorded a
    /// position the contact was never taken against. The re-home test then saw no
    /// difference -- on exactly the frame the poll exists for -- and the shape was
    /// painted from a measurement a frame out of date.
    #[test]
    fn the_stamp_names_the_origin_the_contact_was_measured_at() {
        let rig = BoundaryRig::default();
        // The walk measured the pill at its old place...
        rig.note_measured_origin(1000.0, 500.0);
        // ...and by the time the frame ends the pill has moved far enough to matter.
        rig.note_origin(1700.0, 500.0);
        assert!(
            rig.stale_since_poll(),
            "a contact stamped at a place the pill has left must re-read"
        );
        // Stamping the live origin instead would have hidden that.
        rig.note_measured_origin(1700.0, 500.0);
        assert!(
            !rig.stale_since_poll(),
            "stamping where it actually was clears the move"
        );
    }

    #[test]
    fn a_moving_pill_is_re_read_sooner_than_a_parked_one() {
        // The query is the expensive half of the feature, so there are two clocks:
        // slow for a pill sitting still, fast while its shape is still easing.
        let mut rig = BoundaryRig::default();
        let (pill, window) = crossing_left_edge(24.0);
        rig.note_poll(0.0);
        assert!(!rig.is_due(WINDOW_POLL_SECONDS * 0.5));
        assert!(rig.is_due(WINDOW_POLL_SECONDS));
        rig.set_target(window_contact(pill, Some(WindowCover::of(window)), MONITOR));
        rig.advance(200.0, 1.0 / 60.0, false);
        assert!(rig.animating());
        assert!(
            rig.is_due(WINDOW_POLL_SECONDS_ANIMATING),
            "a moving shape must not wait out the slow interval"
        );
        assert!(
            !rig.is_due(WINDOW_POLL_SECONDS_ANIMATING * 0.5),
            "and it is still not a per-frame query"
        );
    }

    #[test]
    fn an_armed_gesture_reads_at_once_and_only_once() {
        let rig = BoundaryRig::default();
        rig.note_poll(100.0);
        assert!(!rig.is_due(100.01));
        rig.invalidate();
        assert!(
            rig.is_due(100.01),
            "a gesture start must re-read immediately"
        );
        rig.note_poll(100.01);
        assert!(!rig.is_due(100.02), "and then go back to the interval");
    }

    #[test]
    fn the_rig_ignores_a_garbage_contact_instead_of_diverging() {
        let mut rig = BoundaryRig::default();
        let garbage = WindowContact {
            depth_x: f64::NAN,
            depth_y: f64::INFINITY,
            toward_x: 0,
            toward_y: 0,
        };
        rig.set_target(garbage);
        let output = rig.advance(200.0, 1.0 / 60.0, false);
        assert!(output.scale_x.is_finite(), "a NaN contact reached paint");
        assert!(output.scale_y.is_finite());
        assert!((0.0..=1.0).contains(&output.lift));
        assert!((0.0..=1.0).contains(&output.contact));
    }

    #[test]
    fn an_undeformed_pair_is_the_identity_transform() {
        let transform = pill_transform((1.0, 1.0), BoundaryInfluence::at_rest());
        assert_eq!(transform, PillTransform::IDENTITY);
        assert!(!transform.deformed());
        assert!(!transform.emphasised());
        // Rest is exactly the values the renderers drew before this module
        // existed: no brightening multiplier, and no ring to stroke.
        assert_eq!(transform.border_lift(), 1.0);
        assert_eq!(transform.contact_ring_px(), 0.0);
    }

    #[test]
    fn the_two_deformation_sources_compose_into_one_scale() {
        // A crossing squeeze on X and a window squeeze on X must not be applied
        // one after the other: the renderer pushes one transform.
        let window = WindowContact {
            depth_x: 1.0,
            depth_y: 0.0,
            toward_x: 0,
            toward_y: 0,
        }
        .influence();
        let transform = pill_transform((0.9, 1.05), window);
        assert!((transform.scale_x - 0.9 * window.scale_x).abs() < 1e-12);
        assert!((transform.scale_y - 1.05 * window.scale_y).abs() < 1e-12);
        assert!((transform.lift - window.lift).abs() < 1e-12);
        assert!((transform.border_lift() - (1.0 + WINDOW_BORDER_LIFT)).abs() < 1e-12);
        assert!((transform.contact_ring_px() - WINDOW_CONTACT_RING_PX).abs() < 1e-12);
    }

    /// The one call a renderer makes returns a transform and a plan that agree.
    ///
    /// This replaced fourteen identical lines in three backends, which is where the
    /// interior/silhouette drift came from. The property worth pinning is the one the
    /// duplication kept breaking: the transform the caller gets back is the one the plan
    /// was built from, including the lean, so the border and the ring cannot disagree
    /// with the body they are drawn around.
    #[test]
    fn the_body_frame_pairs_the_plan_with_the_transform_that_built_it() {
        let influence = WindowContact::on_axes(1.0, 0.4).influence();
        let (transform, plan) = body_frame(
            pill_transform((0.95, 1.0), influence).with_lean(0.5, -0.25),
            (40.0, 40.0, 120.0, 32.0),
            1.0,
            0.0,
            false,
        )
        .expect("a laid-out pill has a body");
        // The lean is in both halves, which is the pairing the renderers rely on.
        assert_eq!((transform.lean_x, transform.lean_y), (0.5, -0.25));
        let rebuilt = body_plan_for(transform, (40.0, 40.0, 120.0, 32.0), 1.0, 0.0, false)
            .expect("the same transform must build the same plan");
        assert_eq!(rebuilt, plan);
        // A typing pill has no body, and the frame has to say so rather than return a
        // transform a renderer would then draw with.
        assert!(body_frame(
            pill_transform((1.0, 1.0), influence),
            (40.0, 40.0, 120.0, 32.0),
            1.0,
            0.0,
            true,
        )
        .is_none());
    }

    /// The content budget stays within the contour's axis-aligned bounds as the
    /// press changes. This does not prove containment in the curved silhouette;
    /// the platform interior passes must also clip to the contour.
    #[test]
    fn content_budget_stays_within_the_outline_bounds() {
        for step in 0..=20 {
            let depth = step as f64 / 20.0;
            for toward in [PRESS_LEFT, PRESS_RIGHT] {
                let transform = pill_transform(
                    (1.0, 1.0),
                    WindowContact {
                        depth_x: depth,
                        depth_y: depth,
                        toward_x: toward,
                        toward_y: PRESS_BOTTOM,
                    }
                    .influence(),
                )
                .with_lean(0.5, -0.5);
                let plan = body_plan_for(transform, (40.0, 40.0, 120.0, 32.0), 1.0, 0.2, false)
                    .expect("a laid-out pill has a body");
                let (min_x, min_y, max_x, max_y) = plan.outline.bounds();
                let content = plan.content;
                assert!(
                    content.x >= min_x - 1e-9
                        && content.y >= min_y - 1e-9
                        && content.x + content.width <= max_x + 1e-9
                        && content.y + content.height <= max_y + 1e-9,
                    "content {content:?} left the outline bounds at depth {depth}: \
                     {min_x}..{max_x} by {min_y}..{max_y}"
                );
                assert!(
                    content.width > 0.0 && content.height > 0.0,
                    "a 120x32 pill has no room for content at depth {depth}: {content:?}"
                );
            }
        }
    }

    /// At rest the content rectangle is the body, so nothing about an idle pill moved.
    #[test]
    fn a_resting_pill_keeps_the_content_where_the_layout_put_it() {
        let transform = pill_transform((1.0, 1.0), WindowContact::NONE.influence());
        let plan = body_plan_for(transform, (40.0, 40.0, 120.0, 32.0), 1.0, 0.0, false)
            .expect("a laid-out pill has a body");
        assert_eq!(plan.content.x, 40.0);
        assert_eq!(plan.content.y, 40.0);
        assert_eq!(plan.content.width, 120.0);
        assert_eq!(plan.content.height, 32.0);
    }

    /// A pill with no room for the inset yields an empty rectangle, not a negative one.
    ///
    /// Every backend draws a negative-size rectangle backwards, which on a fill means a
    /// shape mirrored through its own corner rather than nothing at all.
    #[test]
    fn a_tiny_pill_gets_an_empty_content_box_rather_than_an_inverted_one() {
        let transform = pill_transform((1.0, 1.0), WindowContact::on_axes(1.0, 1.0).influence());
        let plan = body_plan_for(transform, (0.0, 0.0, 4.0, 2.0), 1.0, 0.0, false)
            .expect("a laid-out pill has a body");
        assert!(plan.content.width >= 0.0, "{:?}", plan.content);
        assert!(plan.content.height >= 0.0, "{:?}", plan.content);
    }

    /// The stiffness the three renderers pass to [`BoundaryRig::advance`].
    ///
    /// Written here, not read from a platform crate, so the tests below measure the
    /// curve the app actually draws. A test that leans at a made-up stiffness proves
    /// the springs run, not that the pill leans by the time anyone sees it.
    const RENDERER_STIFFNESS: f64 = 200.0;

    /// Run `frames` worth of 60 Hz frames and return where the rig ended up.
    fn run(rig: &mut BoundaryRig, stiffness: f64, frames: usize) -> BoundaryInfluence {
        let mut last = rig.advance(stiffness, 1.0 / 60.0, false);
        for _ in 1..frames {
            last = rig.advance(stiffness, 1.0 / 60.0, false);
        }
        last
    }

    /// A moving pill leans into the move, and the shape only -- never the window.
    ///
    /// Issue #428 asks the silhouette to respond to relative movement speed. A depth
    /// cannot express it: sliding along a window edge never crosses it, so the depth
    /// holds still while the pill is plainly moving.
    #[test]
    fn the_silhouette_leans_into_movement() {
        let mut rig = BoundaryRig::default();
        rig.point_lean(1.0, 0.0);
        // A sixth of a second is ten frames: long enough for the lean to be visible at
        // the stiffness the renderers use, short enough that it has not simply settled
        // -- a lean that only arrives after a second would be a lag, not a response.
        run(&mut rig, RENDERER_STIFFNESS, 10);
        let leaned = rig.lean().0;
        assert!(
            leaned > 0.6,
            "the silhouette did not lean into a tenth of a second of movement: {leaned}"
        );
        // The lean must not reach the body: a shape change is not a position change.
        let plan = body_plan_for(
            pill_transform((1.0, 1.0), rig.influence()).with_lean(rig.lean().0, rig.lean().1),
            (400.0, 400.0, 120.0, 32.0),
            1.0,
            0.0,
            false,
        );
        let plan = plan.expect("a laid-out pill has a body");
        assert_eq!(plan.x, 400.0);
        assert_eq!(plan.width, 120.0);
    }

    /// The lean recovers on its own once the movement stops.
    #[test]
    fn the_lean_settles_back_when_the_move_stops() {
        let mut rig = BoundaryRig::default();
        rig.point_lean(1.0, 1.0);
        run(&mut rig, RENDERER_STIFFNESS, 20);
        assert!(
            rig.lean().0 > 0.3,
            "the rig never leaned, so this proves nothing"
        );
        rig.point_lean(0.0, 0.0);
        run(&mut rig, RENDERER_STIFFNESS, 240);
        // Exactly zero, not merely small: the gate reads the lean, so an asymptotic
        // tail would keep the pill asking for frames for as long as it is open.
        assert_eq!(rig.lean(), (0.0, 0.0), "the lean never straightened up");
    }

    /// Reduced motion removes the lean, not just the depths.
    ///
    /// The preference is not "less deformation": it is no motion. A lean left running
    /// under it would be exactly the thing it asks not to happen, and the depths being
    /// zeroed would not cover it.
    #[test]
    fn reduced_motion_removes_the_lean() {
        let mut rig = BoundaryRig::default();
        rig.point_lean(1.0, 1.0);
        for _ in 0..60 {
            let influence = rig.advance(1.0, 1.0 / 60.0, true);
            assert_eq!(rig.lean(), (0.0, 0.0));
            assert_eq!((influence.depth_x, influence.depth_y), (0.0, 0.0));
        }
    }

    #[test]
    fn a_zero_duration_does_not_consume_an_unstepped_contact() {
        for dt in [0.0, -1.0, f64::NAN] {
            let mut rig = BoundaryRig::default();
            rig.mark_painted();
            rig.set_target(WindowContact {
                depth_x: 0.8,
                depth_y: 0.0,
                toward_x: 1,
                toward_y: 0,
            });
            assert!(rig.needs_frame(), "a new target must request a frame");
            rig.advance(RENDERER_STIFFNESS, dt, false);
            assert!(
                rig.needs_frame(),
                "unstepped target was forgotten for dt={dt}"
            );
            rig.advance(RENDERER_STIFFNESS, 1.0 / 60.0, false);
            assert!(
                rig.influence().depth_x > 0.0,
                "positive time must start the spring"
            );
            run(&mut rig, RENDERER_STIFFNESS, 240);
            rig.mark_painted();
            assert!(
                !rig.needs_frame(),
                "settled and painted contact must stop requesting frames"
            );
        }
    }

    /// A leaning silhouette still asks for frames; a still one does not.
    #[test]
    fn a_leaning_pill_keeps_requesting_frames_until_it_is_still() {
        let mut rig = BoundaryRig::default();
        run(&mut rig, RENDERER_STIFFNESS, 8);
        rig.mark_painted();
        assert!(!rig.needs_frame(), "a still pill asked for a frame");
        rig.point_lean(1.0, 0.0);
        run(&mut rig, RENDERER_STIFFNESS, 4);
        assert!(rig.leaning(), "a leaning pill is not reported as leaning");
        assert!(
            rig.needs_frame(),
            "a leaning pill stopped asking for frames"
        );
        rig.point_lean(0.0, 0.0);
        run(&mut rig, RENDERER_STIFFNESS, 600);
        rig.mark_painted();
        assert!(!rig.needs_frame(), "the lean never came to rest");
    }

    /// A slow hand does not tilt the shape, and noise around zero never does.
    #[test]
    fn a_still_or_jittering_pointer_does_not_lean() {
        assert_eq!(lean_for_motion(0.0, 0.0), (0.0, 0.0));
        // Event noise: a pixel or two of jitter between frames.
        assert_eq!(lean_for_motion(12.0, -9.0), (0.0, 0.0));
        assert_eq!(lean_for_motion(0.0, LEAN_DEADZONE_PX), (0.0, 0.0));
    }

    /// A lean reaches both signs, and the gate closes once it has.
    ///
    /// The lean is a direction, so the spring that carries it has to cross zero:
    /// while it was `spring_01` the target was clamped to `0..1`, a leftward move
    /// settled at zero, and `leaning()` compared that settled zero against the
    /// negative target it had asked for -- so the repaint gate stayed open with the
    /// shape at rest. Both signs are checked against the same magnitude, because the
    /// two directions are meant to be mirror images.
    #[test]
    fn a_negative_lean_settles_and_closes_the_gate() {
        let mut rig = BoundaryRig::default();
        rig.point_lean(-1.0, 0.0);
        for _ in 0..200 {
            rig.advance(200.0, 1.0 / 60.0, false);
        }
        let (lean_x, lean_y) = rig.lean();
        assert!(lean_x < -0.5, "a leftward lean settled at {lean_x}");
        assert_eq!(lean_y, 0.0);
        assert!(rig.lean_target.get().0 < 0.0);
        assert!(
            !rig.leaning(),
            "the lean never came to rest: {:?} against {:?}",
            (lean_x, lean_y),
            rig.lean_target.get()
        );

        // The mirror direction reaches the same magnitude.
        rig.point_lean(1.0, 0.0);
        for _ in 0..200 {
            rig.advance(200.0, 1.0 / 60.0, false);
        }
        assert!((rig.lean().0 - lean_x.abs()).abs() < 1e-9);
    }

    /// A fast move saturates instead of tilting without limit, and keeps its direction.
    #[test]
    fn a_fast_move_leans_fully_in_the_direction_of_travel() {
        let (x, y) = lean_for_motion(LEAN_FULL_SPEED_PX * 4.0, 0.0);
        assert!(
            (x - 1.0).abs() < 1e-12,
            "a fast move did not lean fully: {x}"
        );
        assert_eq!(y, 0.0);
        // Diagonally, the same speed splits the lean rather than doubling it.
        let (dx, dy) = lean_for_motion(LEAN_FULL_SPEED_PX * 2.0, LEAN_FULL_SPEED_PX * 2.0);
        let magnitude = dx.hypot(dy);
        assert!(
            (magnitude - 1.0).abs() < 1e-9,
            "a diagonal move leaned {magnitude} instead of 1.0"
        );
        assert!(
            (dx - dy).abs() < 1e-9,
            "a diagonal move did not stay diagonal"
        );
    }

    /// The lean rises with speed and never falls.
    #[test]
    fn the_lean_grows_with_speed() {
        let mut previous = 0.0;
        for speed in [60.0, 120.0, 300.0, 600.0, 900.0, 1200.0, 4000.0] {
            let lean = lean_for_motion(speed, 0.0).0;
            assert!(
                lean >= previous,
                "the lean fell between speeds at {speed}: {lean} after {previous}"
            );
            assert!(lean <= 1.0, "the lean left its range at {speed}: {lean}");
            previous = lean;
        }
        // Monotone is also true of a lean that never leaves zero, so pin the ends too:
        // a fast move must lean, and it must lean in the direction it moves.
        assert!(
            lean_for_motion(1200.0, 0.0).0 > 0.0,
            "a fast move must lean"
        );
        assert!(
            lean_for_motion(-1200.0, 0.0).0 < 0.0,
            "a leftward move leans left"
        );
    }

    /// A move measured over a real frame leans; a jump across a re-home does not.
    ///
    /// The rig divides its own displacement, so a platform that re-homes the pill -- a
    /// monitor change, a clamp after a drag -- must not be read as a very fast move.
    /// That is what the first-sample rule and the long-gap rule are for.
    #[test]
    fn travel_is_measured_from_frames_and_not_from_jumps() {
        let mut rig = BoundaryRig::default();
        // A fresh rig has nothing to compare against, so its first sample is not a move.
        rig.note_travel(0.0, 0.0, 1.0 / 60.0);
        assert_eq!(rig.lean(), (0.0, 0.0));
        // Twenty pixels in one frame is 1200 px/s: a brisk drag.
        rig.note_travel(20.0, 0.0, 1.0 / 60.0);
        run(&mut rig, RENDERER_STIFFNESS, 6);
        assert!(
            rig.lean().0 > 0.3,
            "a brisk move produced no lean: {:?}",
            rig.lean()
        );
        // A stall longer than the sample window is not a slow move and not a fast one.
        // The sample is dropped, so the lean holds where it was rather than decaying to
        // nothing while the app is struggling to draw.
        let before_stall = rig.lean().0;
        rig.note_travel(900.0, 0.0, 1.0);
        run(&mut rig, RENDERER_STIFFNESS, 1);
        assert!(
            rig.lean().0 >= before_stall - 1e-3,
            "a long gap threw the lean away instead of holding it: {} after {before_stall}",
            rig.lean().0
        );
    }

    #[test]
    fn a_side_crossover_finishes_when_only_requested_frames_are_painted() {
        // Vary both the sampling interval and the interruption of the old
        // trajectory. Reversals can start while the old dent is still growing
        // or while it is falling toward the opposite edge.
        for horizontal in [true, false] {
            for wanted in [-1, 1] {
                for dt in [0.001, 1.0 / 120.0, 1.0 / 60.0, 0.05] {
                    for rise in [1, 3, 10, 30, 120] {
                        for reverse in [0, 1, 3, 10, 30] {
                            assert_crossover_lands(horizontal, wanted, dt, rise, reverse);
                        }
                    }
                }
            }
        }
    }

    /// One crossover case: the rig leans toward `wanted`, reverses for `reverse`
    /// frames, then is asked for `wanted` again. It must land on that side at full
    /// depth, and stop asking for frames once it has.
    fn assert_crossover_lands(horizontal: bool, wanted: i8, dt: f64, rise: usize, reverse: usize) {
        let contact = |side: i8| {
            if horizontal {
                WindowContact {
                    depth_x: 1.0,
                    depth_y: 0.0,
                    toward_x: side,
                    toward_y: 0,
                }
            } else {
                WindowContact {
                    depth_x: 0.0,
                    depth_y: 1.0,
                    toward_x: 0,
                    toward_y: side,
                }
            }
        };
        let mut rig = BoundaryRig::new();
        rig.set_target(contact(wanted));
        for _ in 0..rise {
            rig.advance(RENDERER_STIFFNESS, dt, false);
            rig.mark_painted();
        }
        rig.set_target(contact(-wanted));
        for _ in 0..reverse {
            rig.advance(RENDERER_STIFFNESS, dt, false);
            rig.mark_painted();
        }
        rig.set_target(contact(wanted));
        settle_painted(&mut rig, dt);
        let pose = rig.influence();
        let (depth, side) = if horizontal {
            (pose.depth_x, pose.toward_x)
        } else {
            (pose.depth_y, pose.toward_y)
        };
        assert_eq!(
            side, wanted,
            "wrong side: horizontal={horizontal}, wanted={wanted}, dt={dt}, rise={rise}, reverse={reverse}"
        );
        assert_eq!(
            depth, 1.0,
            "unfinished depth: horizontal={horizontal}, wanted={wanted}, dt={dt}, rise={rise}, reverse={reverse}"
        );
        assert!(!rig.needs_frame(), "landed shape keeps repainting");
    }

    /// Advances and paints only while the rig asks for frames, up to a fixed cap.
    fn settle_painted(rig: &mut BoundaryRig, dt: f64) {
        for _ in 0..3000 {
            if !rig.needs_frame() {
                break;
            }
            rig.advance(RENDERER_STIFFNESS, dt, false);
            rig.mark_painted();
        }
    }

    #[test]
    fn a_stalled_native_frame_cannot_invent_a_lean() {
        let mut rig = BoundaryRig::default();
        rig.note_travel(0.0, 0.0, 1.0 / 60.0);
        let elapsed = 1.0;
        let animation_dt = crate::spring::animation_frame_dt(elapsed);
        assert_eq!(animation_dt, 0.05, "spring integration stays bounded");
        // The pill moved 30px across a one-second pause. The sample is stale;
        // dividing by the bounded animation step would invent 600px/s of lean.
        rig.note_travel(30.0, 0.0, elapsed);
        for _ in 0..60 {
            rig.advance(RENDERER_STIFFNESS, animation_dt, false);
        }
        assert_eq!(rig.lean(), (0.0, 0.0), "a stall invented motion");
        // Sampling resumes from the new location rather than losing the next drag.
        rig.note_travel(50.0, 0.0, 1.0 / 60.0);
        run(&mut rig, RENDERER_STIFFNESS, 6);
        assert!(rig.lean().0 > 0.3, "fresh movement must still lean");
    }

    #[test]
    fn repeated_stalled_samples_at_a_standstill_clear_the_lean() {
        let mut rig = BoundaryRig::default();
        rig.note_travel(0.0, 0.0, 1.0 / 60.0);
        run(&mut rig, RENDERER_STIFFNESS, 1);
        rig.note_travel(10.0, 0.0, 1.0 / 60.0);
        run(&mut rig, RENDERER_STIFFNESS, 6);
        assert!(rig.lean().0 > 0.1, "setup: a brisk move leans");
        // Half-second frames with the origin unchanged: each is a stall, and none of them
        // is movement. The lean must not survive them.
        for _ in 0..20 {
            rig.note_travel(10.0, 0.0, 0.5);
            run(&mut rig, RENDERER_STIFFNESS, 6);
        }
        assert!(
            rig.lean().0.abs() < 1e-3,
            "stationary stalls kept the pill tilted: {:?}",
            rig.lean()
        );
    }

    /// An unusable travel sample clears the lean rather than holding the last one.
    #[test]
    fn a_broken_travel_sample_does_not_leave_a_stale_lean() {
        let mut rig = BoundaryRig::default();
        rig.note_travel(0.0, 0.0, 1.0 / 60.0);
        rig.note_travel(30.0, 0.0, 1.0 / 60.0);
        run(&mut rig, RENDERER_STIFFNESS, 6);
        assert!(
            rig.lean().0 > 0.0,
            "the rig never leaned, so this proves nothing"
        );
        // An unusable sample clears the target, so the silhouette comes back to upright
        // instead of continuing to lean on a number that no longer exists.
        rig.note_travel(f64::NAN, 0.0, 1.0 / 60.0);
        run(&mut rig, RENDERER_STIFFNESS, 240);
        assert_eq!(rig.lean().0, 0.0, "a broken sample left a stale lean");
        // A zero or negative dt is a broken frame, not an infinitely fast move.
        rig.note_travel(60.0, 0.0, 1.0 / 60.0);
        rig.note_travel(90.0, 0.0, 1.0 / 60.0);
        run(&mut rig, RENDERER_STIFFNESS, 6);
        assert!(
            rig.lean().0 > 0.0,
            "the rig never leaned, so this proves nothing"
        );
        rig.note_travel(90.0, 0.0, 0.0);
        run(&mut rig, RENDERER_STIFFNESS, 240);
        assert_eq!(rig.lean().0, 0.0, "a zero dt left a stale lean");
    }

    /// A broken lean number is dropped, not clamped into a spectacular tilt.
    #[test]
    fn a_non_finite_lean_settles_to_rest() {
        // A non-finite target is treated as "no lean", not as a value to spring toward.
        // The baseline has to be a real lean first: a rig that starts at rest would pass
        // whether or not the bad input reached it.
        let mut rig = BoundaryRig::default();
        rig.point_lean(0.5, -0.25);
        run(&mut rig, RENDERER_STIFFNESS, 240);
        let (lx, ly) = rig.lean();
        assert!(
            lx > 0.4 && ly < -0.2,
            "the baseline lean did not form: {lx}, {ly}"
        );

        rig.point_lean(f64::NAN, f64::INFINITY);
        run(&mut rig, RENDERER_STIFFNESS, 240);
        let (lx, ly) = rig.lean();
        assert!(
            lx.is_finite() && ly.is_finite(),
            "a non-finite lean leaked: {lx}, {ly}"
        );
        assert!(
            lx.abs() < 1e-3 && ly.abs() < 1e-3,
            "a non-finite target must settle to rest, got {lx}, {ly}"
        );
    }

    #[test]
    fn the_emphasis_channels_are_bounded_and_never_leave_the_pill_small() {
        // A ring wider than the pill would invert its rounded rect, and a scale
        // outside the documented range would let a hand-built contact drive the
        // shape anywhere. Both are clamped at the source.
        let full = PillTransform {
            scale_x: 1.0,
            scale_y: 1.0,
            lift: 7.0,
            contact: 9.0,
            toward_x: 0,
            toward_y: 0,
            depth_x: 0.0,
            depth_y: 0.0,
            press_x: 0.0,
            press_y: 0.0,
            lean_x: 0.0,
            lean_y: 0.0,
            crossing_x: 1.0,
            crossing_y: 1.0,
        };
        assert!((full.border_lift() - (1.0 + WINDOW_BORDER_LIFT)).abs() < 1e-12);
        assert!((full.contact_ring_px() - WINDOW_CONTACT_RING_PX).abs() < 1e-12);
        // The alpha is the opacity the renderers paint, so a contact past full
        // cannot brighten the ring past the constant the palette defines.
        assert!((full.contact_ring_alpha() - CONTACT_RING_ALPHA).abs() < 1e-12);
        let negative = PillTransform {
            scale_x: 1.0,
            scale_y: 1.0,
            lift: -3.0,
            contact: -2.0,
            toward_x: 0,
            toward_y: 0,
            depth_x: 0.0,
            depth_y: 0.0,
            press_x: 0.0,
            press_y: 0.0,
            lean_x: 0.0,
            lean_y: 0.0,
            crossing_x: 1.0,
            crossing_y: 1.0,
        };
        assert_eq!(negative.border_lift(), 1.0);
        assert_eq!(negative.contact_ring_px(), 0.0);
        assert_eq!(negative.contact_ring_alpha(), 0.0);
    }

    #[test]
    fn a_garbage_crossing_does_not_reach_the_renderer() {
        let transform = pill_transform(
            (f64::NAN, f64::INFINITY),
            WindowContact {
                depth_x: 1.0,
                depth_y: 1.0,
                toward_x: 0,
                toward_y: 0,
            }
            .influence(),
        );
        assert!(transform.scale_x.is_finite() && transform.scale_y.is_finite());
        assert!((PILL_TRANSFORM_MIN..=PILL_TRANSFORM_MAX).contains(&transform.scale_x));
        assert!((PILL_TRANSFORM_MIN..=PILL_TRANSFORM_MAX).contains(&transform.scale_y));
    }

    #[test]
    fn a_pathological_crossing_cannot_collapse_the_pill() {
        // The clamp is the renderer's last line of defence: a zero scale would
        // collapse the pill to nothing and never bring it back.
        for crossing in [(0.0, 0.0), (100.0, -100.0)] {
            let transform = pill_transform(crossing, BoundaryInfluence::at_rest());
            assert!(transform.scale_x >= PILL_TRANSFORM_MIN);
            assert!(transform.scale_y >= PILL_TRANSFORM_MIN);
            assert!(transform.scale_x <= PILL_TRANSFORM_MAX);
            assert!(transform.scale_y <= PILL_TRANSFORM_MAX);
        }
    }

    #[test]
    fn the_first_frame_is_due_so_a_launch_queries_at_once() {
        let rig = BoundaryRig::default();
        assert!(rig.is_due(0.0));
        assert!(rig.is_due(1_000.0));
    }

    #[test]
    fn the_poll_gate_holds_for_the_interval_and_then_reopens() {
        let rig = BoundaryRig::default();
        rig.note_poll(10.0);
        assert!(!rig.is_due(10.0));
        assert!(!rig.is_due(10.0 + WINDOW_POLL_SECONDS * 0.99));
        assert!(rig.is_due(10.0 + WINDOW_POLL_SECONDS));
        rig.note_poll(11.0);
        assert!(!rig.is_due(11.0 + WINDOW_POLL_SECONDS * 0.5));
    }

    #[test]
    fn a_garbage_clock_neither_opens_the_gate_nor_moves_it() {
        let rig = BoundaryRig::default();
        rig.note_poll(f64::NAN);
        assert!(rig.is_due(0.0), "a NaN read must not close the gate");
        rig.note_poll(5.0);
        assert!(!rig.is_due(f64::NAN), "a NaN clock must not open it");
        assert!(!rig.is_due(f64::INFINITY));
    }

    #[test]
    fn a_gesture_start_makes_the_very_next_frame_query() {
        // The drag case: without this the first frame of a drag reads a
        // measurement from up to half a second ago, because the interval that
        // protects the window server does not know a gesture just began.
        let rig = BoundaryRig::default();
        rig.note_poll(10.0);
        assert!(!rig.is_due(10.1), "inside the interval");
        rig.invalidate();
        assert!(rig.is_due(10.1), "a gesture start must force a read");
        rig.note_poll(10.1);
        assert!(!rig.is_due(10.2), "and the interval resumes afterwards");
    }

    #[test]
    fn forgetting_the_window_does_not_rearm_the_poll() {
        let mut rig = BoundaryRig::default();
        rig.note_poll(20.0);
        rig.reset();
        assert!(!rig.is_due(20.1), "a reset must not become a query");
    }

    #[test]
    fn reset_forgets_a_deformation_that_is_still_moving() {
        let (pill, window) = crossing_left_edge(24.0);
        let mut rig = BoundaryRig::default();
        rig.set_target(window_contact(pill, Some(WindowCover::of(window)), MONITOR));
        rig.advance(200.0, 1.0 / 60.0, false);
        assert!(rig.animating());
        rig.reset();
        assert!(!rig.animating());
        assert!(!rig.reduced());
        assert_eq!(rig.influence(), BoundaryInfluence::at_rest());
    }

    #[test]
    fn interaction_rect_undoes_the_press_dip_without_boundary_geometry() {
        let original = (40.0, 40.0, 120.0, 32.0);
        let dip = crate::PRESS_DIP;
        let drawn = (
            original.0 + original.2 * dip / 2.0,
            original.1 + original.3 * dip / 2.0,
            original.2 * (1.0 - dip),
            original.3 * (1.0 - dip),
        );
        let restored = undipped_body_rect(drawn, dip);
        for (actual, expected) in [restored.0, restored.1, restored.2, restored.3]
            .into_iter()
            .zip([original.0, original.1, original.2, original.3])
        {
            assert!((actual - expected).abs() < 1e-9);
        }
        assert_eq!(undipped_body_rect(original, 0.0), original);
    }

    /// A pill narrower than the clamp's floor must not panic the draw pass.
    ///
    /// `f64::clamp` panics when `min > max`. The ceiling here is `w * 1.25`, which
    /// drops below the floor of `1.0` once the pill is under 0.8 px wide. The layout
    /// never asks for that, which is exactly why it needs a test rather than a
    /// convention: this is the paint path, and a panic there takes the pill down.
    #[test]
    fn a_sub_pixel_pill_clamps_instead_of_panicking() {
        for (w, h) in [(0.0, 0.0), (0.5, 0.5), (0.79, 0.4)] {
            let plan = body_plan_for(
                pill_transform((1.0, 1.0), BoundaryInfluence::at_rest()),
                (0.0, 0.0, w, h),
                1.0,
                0.0,
                false,
            );
            let plan = plan.expect("a laid-out pill has a body");
            assert!(
                plan.width >= 1.0 && plan.height >= 1.0,
                "{w}x{h} produced a body of {}x{}",
                plan.width,
                plan.height
            );
        }
    }

    /// Reduced motion must paint the rest capsule, not a dented one.
    ///
    /// `calm()` keeps the depths on purpose -- they carry the border lift and the ring
    /// -- and `body_rect` gates its *local* copies on the scales. `body_plan` used to
    /// pass the transform's ungated depths straight to `contour`, so a reduced-motion
    /// frame painted up to `CONTOUR_DENT` of dent while the painted body rectangle
    /// had not moved: the shape changed in a step, on the axis nobody had
    /// measured, under a preference that exists to remove exactly that.
    ///
    /// This starts from a real press rather than from a hand-built influence, because
    /// the defect only appears once the depths are genuinely engaged.
    #[test]
    fn reduced_motion_paints_the_rest_contour_not_a_dented_one() {
        let (pill, window) = crossing_left_edge(24.0);
        let mut rig = BoundaryRig::default();
        rig.set_target(window_contact(pill, Some(WindowCover::of(window)), MONITOR));
        run(&mut rig, RENDERER_STIFFNESS, 10);
        assert!(
            rig.influence().depth_x > 0.3,
            "the press never engaged, so this proves nothing"
        );
        // The preference flips on. The depths survive in the influence, which is what
        // keeps the ring and the border; the geometry must not.
        let calm = rig.advance(RENDERER_STIFFNESS, 1.0 / 60.0, true);
        assert!(calm.depth_x > 0.0, "the contact was thrown away");
        assert_eq!((calm.scale_x, calm.scale_y), (1.0, 1.0));

        let plan = body_plan_for(
            pill_transform((1.0, 1.0), calm).with_lean(rig.lean().0, rig.lean().1),
            (400.0, 400.0, 120.0, 32.0),
            1.0,
            0.0,
            false,
        )
        .expect("a laid-out pill has a body");
        let lay_out = body_plan_for(
            pill_transform((1.0, 1.0), BoundaryInfluence::at_rest()),
            (400.0, 400.0, 120.0, 32.0),
            1.0,
            0.0,
            false,
        )
        .expect("a laid-out pill has a body");
        assert!(
            plan.outline.points().eq(lay_out.outline.points()),
            "a calmed pill painted a silhouette a pill at rest would not"
        );
        assert_eq!((plan.width, plan.height), (lay_out.width, lay_out.height));
    }

    /// A painted contour and its content rectangle remain distinct under pressure.
    #[test]
    fn a_pressed_frame_carries_the_body_rect_apart_from_the_content_rect() {
        // A press on the left side of the pill, through the same route a renderer takes:
        // a contact measured against a real window, sprung by the rig. Building the
        // influence by hand got the scales wrong, and the geometry reads those.
        let (pill, window) = crossing_left_edge(24.0);
        let mut rig = BoundaryRig::default();
        rig.set_target(window_contact(pill, Some(WindowCover::of(window)), MONITOR));
        run(&mut rig, RENDERER_STIFFNESS, 10);
        let transform =
            pill_transform((1.0, 1.0), rig.influence()).with_lean(rig.lean().0, rig.lean().1);
        let plan = body_plan_for(transform, (400.0, 400.0, 120.0, 32.0), 1.0, 0.0, false)
            .expect("a laid-out pill has a body");
        let paint = plan.paint();
        let (body_x, body_y, body_w, body_h) = paint.body();
        // The press reached the geometry at all, or the comparison below is vacuous.
        assert!(
            body_w < 120.0,
            "the press did not narrow the body: {body_w}"
        );
        // The body bounds measure the painted silhouette, not interaction.
        assert_eq!(
            (body_x, body_y, body_w, body_h),
            plan.outline.bounds_rect(),
            "painted body bounds must be the contour's own footprint"
        );
        assert_eq!(paint.x, plan.content.rect().0, "the content rect moved");
        // The free-axis bulge extends beyond the contour's sampled rectangle.
        assert!(
            body_y < plan.y - 1e-6 && body_y + body_h > plan.y + plan.height + 1e-6,
            "the free axis must bulge past the sampled rectangle: bounds top {body_y} \
             bottom {} vs rect top {} bottom {}",
            body_y + body_h,
            plan.y,
            plan.y + plan.height
        );
        assert!(
            body_x >= plan.x - 1e-6 && body_x + body_w < plan.x + plan.width - 1e-6,
            "the pressed axis must dent inside the sampled rectangle: bounds {body_x}..{} \
             vs rect {}..{}",
            body_x + body_w,
            plan.x,
            plan.x + plan.width
        );
        // Content must fit within the painted contour bounds.
        assert!(
            paint.x >= body_x && paint.y >= body_y,
            "content starts outside painted bounds: content ({}, {}) vs body ({body_x}, {body_y})",
            paint.x,
            paint.y
        );
        assert!(
            paint.x + paint.width <= body_x + body_w + 1e-9
                && paint.y + paint.height <= body_y + body_h + 1e-9,
            "content runs past painted bounds: content ({}, {}) {:?} vs body ({body_x}, \
             {body_y}) {body_w}x{body_h}",
            paint.x,
            paint.y,
            (paint.width, paint.height)
        );
    }

    /// A screen edge dents the end that faces it, not the end that faces away.
    ///
    /// The window convention is the other way round -- meeting a window's left edge
    /// presses the pill rightwards, so the dent lands on the right end -- and
    /// `EdgeContact::axes` used to reuse that pair for the screen edge too. A pill
    /// pressed against the left of the display therefore dented its right end: the
    /// strip against the screen, which is the thing the user is looking at, stayed a
    /// perfect semicircle while the far end caved in.
    #[test]
    fn a_screen_edge_dents_the_end_that_faces_it() {
        let work = MonitorRect::without_id(0.0, 0.0, 1920.0, 1080.0);
        let rest = (1.0, 1.0);
        // A 120x32 pill pushed hard against the left edge: the dent is on the left end,
        // so it comes in from the screen while the far end holds.
        let pressed_left = MonitorRect::without_id(0.0, 500.0, 120.0, 32.0);
        let contact = compose_contact(
            WindowContact::NONE,
            screen_edge_pressure(pressed_left, work),
        );
        let transform = pill_transform(rest, contact.influence());
        let (bx, _, bw, _) = transform.body_rect(pressed_left.x, pressed_left.y, 120.0, 32.0);
        assert!(
            bw < 120.0 - 1e-6,
            "the press must narrow the body: width {bw}"
        );
        assert!(
            bx > pressed_left.x + 1e-6,
            "the end against the left screen edge must dent inward: body starts {bx}, \
             screen edge at {}",
            pressed_left.x
        );
        assert!(
            (bx + bw - (pressed_left.x + 120.0)).abs() < 1e-6,
            "the far end must hold still: body ends {}, layout ends {}",
            bx + bw,
            pressed_left.x + 120.0
        );
        // The same for the right edge, which is the mirror image.
        let pressed_right = MonitorRect::without_id(1800.0, 500.0, 120.0, 32.0);
        let contact = compose_contact(
            WindowContact::NONE,
            screen_edge_pressure(pressed_right, work),
        );
        let transform = pill_transform(rest, contact.influence());
        let (bx, _, bw, _) = transform.body_rect(pressed_right.x, pressed_right.y, 120.0, 32.0);
        assert!(bw < 120.0 - 1e-6, "the press must narrow the body: {bw}");
        assert!(
            bx + bw < pressed_right.x + 120.0 - 1e-6,
            "the end against the right screen edge must dent inward: body ends {}, \
             screen edge at {}",
            bx + bw,
            pressed_right.x + 120.0
        );
        assert!(
            (bx - pressed_right.x).abs() < 1e-6,
            "the far end must hold still: body starts {bx}, layout starts {}",
            pressed_right.x
        );
    }

    /// The depth may not drop on the frame a window edge is reached.
    ///
    /// The approach arm ramps to `WINDOW_PROXIMITY_CEIL` (0.06) as the gap closes, and
    /// the crossed arm used to start from zero: at 0.1 px penetration it read 0.004, so
    /// a pill that had been visibly responding went almost dark the instant it touched
    /// the thing it was responding to. Reduced motion applies that drop at once instead
    /// of springing it, which is where it reads as a flicker.
    #[test]
    fn reaching_a_window_edge_does_not_dim_the_contact() {
        let window = rect(200.0, 100.0, 400.0, 300.0);
        let band = 48.0;
        // Approaching the window's left edge from the left, sampled either side of it.
        let at_gap = |gap: f64| {
            horizontal_depth(
                MonitorRect::without_id(window.x - gap - 120.0, 150.0, 120.0, 32.0),
                window,
                band,
            )
        };
        // Penetration is how far the leading (right) edge is past the window's left
        // line, so the pill starts that much to the right of it.
        let at_penetration = |penetration: f64| {
            horizontal_depth(
                MonitorRect::without_id(window.x + penetration - 120.0, 150.0, 120.0, 32.0),
                window,
                band,
            )
        };
        let (outside, outside_side) = at_gap(0.1);
        let (touch, touch_side) = at_penetration(0.0);
        let (inside, inside_side) = at_penetration(0.1);
        assert!(
            outside > 0.0,
            "the approach must be visible before contact, or this proves nothing"
        );
        // The step across the line must not fall off a cliff. Before the fix this read
        // 0.06 outside -> 0.0 touching -> 0.004 inside.
        assert!(
            touch >= outside - 1e-9,
            "the depth dropped at the touch line: {outside} just outside, {touch} on it"
        );
        assert!(
            inside >= touch - 1e-9,
            "the depth dropped just inside the touch line: {touch} on it, {inside} at 0.1 \
             px penetration"
        );
        assert_eq!(outside_side, PRESS_RIGHT, "approaching names the side");
        assert_eq!(touch_side, PRESS_RIGHT, "touching still names it");
        assert_eq!(inside_side, PRESS_RIGHT, "and so does penetrating");
    }

    /// A contact that changes sides must pass through neutral, not step across.
    ///
    /// A window holds an x dent at full depth; a screen edge on the opposite side then
    /// takes the axis. The depth spring has barely moved while the sign flipped, so
    /// pairing the sprung depth with the new sign moves nearly the whole dent to the
    /// other end of the pill in a single frame -- the step the spring exists to prevent.
    #[test]
    fn a_side_change_passes_through_neutral() {
        let mut rig = BoundaryRig::default();
        rig.set_target(WindowContact {
            depth_x: 1.0,
            depth_y: 0.0,
            toward_x: PRESS_RIGHT,
            toward_y: 0,
        });
        run(&mut rig, RENDERER_STIFFNESS, 40);
        let engaged = rig.influence();
        assert!(
            engaged.depth_x > 0.9,
            "the contact must be fully engaged first: depth {}",
            engaged.depth_x
        );
        // The opposite side takes the axis while the depth is still high.
        rig.set_target(WindowContact {
            depth_x: 1.0,
            depth_y: 0.0,
            toward_x: PRESS_LEFT,
            toward_y: 0,
        });
        let mut depths = Vec::new();
        for _ in 0..240 {
            let frame = rig.advance(RENDERER_STIFFNESS, 1.0 / 60.0, false);
            depths.push((frame.depth_x, frame.toward_x));
            if frame.depth_x > 0.99 && frame.toward_x == PRESS_LEFT {
                break;
            }
        }
        let first_new = depths
            .iter()
            .position(|(_, sign)| *sign == PRESS_LEFT)
            .expect("the new side must appear");
        // The old side held the paint while its dent decayed.
        assert!(
            first_new > 0,
            "the side swapped on the first frame, without decaying"
        );
        let smallest_before = depths[..first_new]
            .iter()
            .map(|(d, _)| *d)
            .fold(f64::INFINITY, f64::min);
        assert!(
            smallest_before < 0.15,
            "the dent was still {smallest_before} when the side swapped; the crossover \
             must spend it first (trajectory {:?})",
            &depths[..first_new.min(12)]
        );
        // The new side inherits a small depth rather than the old, engaged one.
        assert!(
            depths[first_new].0 < engaged.depth_x * 0.5,
            "the new side appeared at {} of an engaged {}",
            depths[first_new].0,
            engaged.depth_x
        );
        let last = *depths.last().unwrap();
        assert_eq!(last.1, PRESS_LEFT, "the new side must take over");
        assert!(
            last.0 > 0.99,
            "the dent must be fully engaged on the new side: {}",
            last.0
        );
    }

    /// A re-home must not read as travel.
    ///
    /// `reset` is what the renderers call when the platform moves the pill itself. The
    /// jump across a re-home is a displacement between the same two instants a drag
    /// would be measured over, so a lean and a travel origin left behind turn it into
    /// exactly the tilt this is supposed to prevent: the pill leans into a movement it
    /// never made. Clearing the lean and the sample is the whole fix.
    #[test]
    fn a_reset_leaves_no_lean_or_travel_to_carry_into_the_rehome() {
        let mut rig = BoundaryRig::default();
        rig.point_lean(1.0, 0.0);
        run(&mut rig, RENDERER_STIFFNESS, 10);
        assert!(
            rig.lean().0 > 0.6,
            "the rig never leaned, so this proves nothing"
        );
        rig.note_travel(100.0, 100.0, 1.0 / 60.0);
        rig.reset();
        assert_eq!(rig.lean(), (0.0, 0.0), "the lean survived the reset");
        assert!(!rig.leaning(), "the lean is still settling after a reset");
        // The next sample has no partner to compare against, so it cannot produce a
        // lean no matter how far away it is.
        rig.note_travel(900.0, 100.0, 1.0 / 60.0);
        assert_eq!(
            rig.lean(),
            (0.0, 0.0),
            "the jump across the re-home was measured as travel"
        );
    }

    /// Turning reduced motion on while a contact is settled still opens the redraw
    /// gate.
    ///
    /// The branch this guards used to reset the depths to rest, so nothing changed on
    /// screen and `needs_paint` stayed false -- the deformed pill stayed deformed with
    /// no frame ever coming to undent it. Now the branch pins the depths to the
    /// measurement and hands back `calm`, which pins both scales to 1.0, so the shape
    /// *does* change and the gate has to say so.
    ///
    /// Settled first, so this is the case the report describes: an edge the pill has
    /// come to rest against with every spring at zero. A gate built on `animating()`
    /// or `leaning()` is false in that state, which is why the fix and the gate are
    /// both pose-based rather than velocity-based.
    #[test]
    fn reduced_motion_switched_on_while_settled_still_redraws() {
        let mut rig = BoundaryRig::default();
        rig.set_target(WindowContact {
            depth_x: 1.0,
            depth_y: 0.0,
            toward_x: PRESS_LEFT,
            toward_y: 0,
        });
        run(&mut rig, RENDERER_STIFFNESS, 240);
        assert!(
            !rig.animating() && !rig.leaning(),
            "the fixture must be settled, or the velocity checks would answer for it"
        );
        rig.mark_painted();
        assert!(
            !rig.needs_paint(),
            "a settled shape that has been painted needs no frame"
        );

        let calmed = rig.advance(RENDERER_STIFFNESS, 1.0 / 60.0, true);
        assert_eq!(
            (calmed.scale_x, calmed.scale_y),
            (1.0, 1.0),
            "the preference removes the elastic shape, so both scales pin"
        );
        assert!(
            calmed.lift > 0.0 && calmed.contact > 0.0,
            "and the indication survives: {calmed:?}"
        );
        assert!(
            rig.needs_paint(),
            "the shape changed on screen, so the gate has to be open"
        );
    }

    /// A preference change during a lean must not leave the redraw gate open.
    ///
    /// The reduced-motion branch returns before the springs run, so a lean left where it
    /// was never settles: `leaning()` compares it against a target the early return never
    /// reads, stays true, and the pill repaints at rest forever -- the failure issue #428
    /// rules out, arriving from the branch that exists to remove motion.
    #[test]
    fn reduced_motion_switched_on_mid_lean_does_not_leave_the_gate_open() {
        let mut rig = BoundaryRig::default();
        rig.point_lean(1.0, 1.0);
        run(&mut rig, RENDERER_STIFFNESS, 10);
        assert!(
            rig.lean().0 > 0.6,
            "the rig never leaned, so this proves nothing"
        );
        rig.advance(RENDERER_STIFFNESS, 1.0 / 60.0, true);
        assert_eq!(
            rig.lean(),
            (0.0, 0.0),
            "reduced motion left the lean running"
        );
        assert!(
            !rig.leaning(),
            "the gate stays open: the lean can never settle in this branch"
        );
        assert!(
            !rig.needs_frame(),
            "a calmed pill is still asking for frames"
        );
    }
}

#[cfg(test)]
mod non_finite_layout_tests {
    use super::*;

    /// A layout that is not finite produces an empty silhouette. The content rectangle
    /// is laid out against that silhouette's bounds, and an empty contour has infinite
    /// bounds, so the content used to come out as `inf - inf` -- a NaN width handed to
    /// the renderers' text and waveform layout. Content must stay finite and
    /// non-negative whenever the outline is empty.
    #[test]
    fn a_non_finite_layout_gives_an_empty_body_with_finite_content() {
        let plan = PillTransform::IDENTITY.body_plan(
            BodyLayout {
                x: f64::NAN,
                y: 0.0,
                width: 120.0,
                height: 32.0,
                expand_t: 0.0,
            },
            0.0,
        );
        assert!(plan.outline.points().is_empty());
        assert!(plan.content.x.is_finite() && plan.content.y.is_finite());
        assert!(plan.content.width.is_finite() && plan.content.width >= 0.0);
        assert!(plan.content.height.is_finite() && plan.content.height >= 0.0);
    }
}

#[cfg(test)]
mod trailing_overlap_tests {
    use super::*;

    fn rect(x: f64, y: f64, w: f64, h: f64) -> MonitorRect {
        MonitorRect::without_id(x, y, w, h)
    }

    /// Why the right-hand arm measures the trailing overlap rather than
    /// `pill.right() - window.right()`.
    ///
    /// The symmetric overhang is not interchangeable, and measuring it shows why: it is
    /// already at 1.0 on the first pixel of contact and stays there -- the jump to full
    /// deformation on first contact. The overlap form ramps with penetration and only
    /// reaches full contact when the band is used up.
    ///
    /// Leaving through the same edge is the other half: while the pill still
    /// overlaps the window it holds full contact, and the symmetric form is what
    /// would sag there.
    #[test]
    fn the_trailing_overlap_ramps_instead_of_saturating_on_first_contact() {
        let window = rect(0.0, 0.0, 400.0, 600.0);
        let band = 50.0;
        let width = 120.0;
        let symmetric =
            |pill: MonitorRect| ((pill.right() - window.right()).max(0.0) / band).min(1.0);
        // (penetration, what the overlap arm reads, what the symmetric arm reads)
        //
        // The overlap arm now ramps from the approach ceiling rather than from zero, so
        // 0.10 and 0.40 become the same values remapped onto 0.06..1. The symmetric
        // column is the arm this test exists to reject and is unchanged.
        let ramp = |t: f64| approach_at_touch() + (1.0 - approach_at_touch()) * t;
        let table = [
            (5.0, ramp(0.10), 1.00),
            (20.0, ramp(0.40), 1.00),
            (100.0, 1.00, 0.40),
        ];
        for (penetration, expect_current, expect_symmetric) in table {
            let pill = rect(window.right() - penetration, 100.0, width, 32.0);
            let current = horizontal_depth(pill, window, band).0;
            assert!(
                (current - expect_current).abs() < 1e-12,
                "overlap arm at {penetration}: {current}"
            );
            assert!(
                (symmetric(pill) - expect_symmetric).abs() < 1e-12,
                "symmetric arm at {penetration}: {}",
                symmetric(pill)
            );
        }
    }
}

/// The feature is switchable off, and off has to mean the pill it was before.
#[cfg(test)]
mod feature_toggle_tests {
    use super::*;

    /// A contact that is visibly deforming, so "off" is a real change and not a
    /// comparison between two idle states.
    fn pressed() -> WindowContact {
        WindowContact {
            depth_x: 1.0,
            depth_y: 0.0,
            toward_x: PRESS_RIGHT,
            toward_y: 0,
        }
    }

    /// Drive the rig until the depth has settled, so the springs are not mid-flight.
    fn settled(rig: &mut BoundaryRig) {
        for _ in 0..600 {
            rig.advance(200.0, 1.0 / 60.0, false);
        }
    }

    #[test]
    fn the_feature_is_on_before_anything_pushes_a_preference() {
        // A desktop older than the preference, or one that never sends it, must get
        // the feature rather than silently losing it.
        assert!(BoundaryRig::new().enabled());
        assert!(BoundaryRig::default().enabled());
    }

    #[test]
    fn switching_the_feature_off_returns_the_rig_to_its_identity() {
        let mut rig = BoundaryRig::new();
        rig.set_target(pressed());
        settled(&mut rig);
        assert!(
            rig.influence() != BoundaryInfluence::at_rest(),
            "the rig has to deform first"
        );
        // The lean is measured from travel, and it springs back to zero when the travel
        // stops -- so it is sampled twice and advanced once, not settled.
        rig.note_travel(0.0, 0.0, 1.0 / 60.0);
        rig.note_travel(480.0, 0.0, 1.0 / 60.0);
        rig.advance(200.0, 1.0 / 60.0, false);
        assert!(rig.lean() != (0.0, 0.0), "the rig has to lean first");

        rig.set_enabled(false);

        assert_eq!(rig.influence(), BoundaryInfluence::at_rest());
        assert_eq!(rig.lean(), (0.0, 0.0));
    }

    #[test]
    fn switching_the_feature_back_on_resumes_the_shape_it_had() {
        // The measurement is deliberately not cleared while the feature is off, so a
        // user toggling it back on sees the contact they are still in, not a pill that
        // has to be dragged into an edge again.
        let mut rig = BoundaryRig::new();
        rig.set_target(pressed());
        settled(&mut rig);
        let while_on = rig.influence();

        rig.set_enabled(false);
        settled(&mut rig); // springs keep running while the feature is hidden
        rig.set_enabled(true);

        assert_eq!(rig.influence(), while_on);
    }

    #[test]
    fn a_hidden_lean_does_not_keep_asking_for_frames() {
        // The pill repaints because `needs_frame` says so, and that reads `leaning`.
        // A lean spring still running behind a disabled feature must not schedule
        // frames for a tilt that is not drawn.
        let mut rig = BoundaryRig::new();
        rig.note_travel(300.0, 0.0, 1.0 / 60.0);
        rig.advance(200.0, 1.0 / 60.0, false);
        rig.set_enabled(false);
        assert!(!rig.leaning());
    }

    #[test]
    fn hidden_depth_motion_does_not_request_frames_but_still_advances() {
        let mut rig = BoundaryRig::new();
        rig.set_target(pressed());
        rig.advance(200.0, 1.0 / 60.0, false);
        assert!(rig.animating(), "fixture needs a moving depth spring");
        rig.mark_painted();

        rig.set_enabled(false);
        assert!(
            rig.needs_frame(),
            "disabling must erase the painted deformation"
        );
        rig.mark_painted();
        assert!(!rig.needs_paint());
        assert!(rig.animating(), "the hidden spring is still moving");
        assert!(!rig.needs_frame(), "hidden motion must not request redraws");

        let depth_before = rig.depth_x.get();
        for _ in 0..10 {
            rig.advance(200.0, 1.0 / 60.0, false);
            assert!(
                !rig.needs_frame(),
                "hidden ticks cannot open the redraw gate"
            );
        }
        assert_ne!(
            rig.depth_x.get(),
            depth_before,
            "hidden spring must still advance"
        );
        rig.set_target(WindowContact::NONE);
        assert!(rig.animating(), "a changed target is also pending motion");
        assert!(!rig.needs_frame(), "a hidden pending target is not visible");

        rig.set_enabled(true);
        assert!(
            rig.needs_frame(),
            "re-enabling must expose the current pose or pending target"
        );
        assert!(
            rig.needs_paint(),
            "the hidden spring progressed before re-enabling"
        );
        rig.mark_painted();
        assert!(
            rig.needs_frame(),
            "the visible pending target still needs animation"
        );
        settled(&mut rig);
        assert!(
            rig.needs_frame(),
            "the final settled pose still needs a paint"
        );
        rig.mark_painted();
        assert!(
            !rig.needs_frame(),
            "a painted settled rig stops requesting frames"
        );
    }

    #[test]
    fn switching_off_restores_the_exact_body_the_feature_had_not_touched() {
        // The painted plan after switching off must match one that never saw contact.
        let laid_out = (40.0, 40.0, 120.0, 32.0);
        let plan_for = |rig: &BoundaryRig| {
            let (lean_x, lean_y) = rig.lean();
            let transform = pill_transform((1.0, 1.0), rig.influence()).with_lean(lean_x, lean_y);
            body_plan_for(transform, laid_out, 0.0, 0.0, false).expect("a plan")
        };

        let untouched = plan_for(&BoundaryRig::new());

        let mut pressed_rig = BoundaryRig::new();
        pressed_rig.set_target(pressed());
        settled(&mut pressed_rig);
        let while_on = plan_for(&pressed_rig);
        assert!(
            while_on.body != untouched.body,
            "the contact has to move the body, or this proves nothing"
        );

        pressed_rig.set_enabled(false);
        let while_off = plan_for(&pressed_rig);
        assert_eq!(
            while_off.body, untouched.body,
            "the body rect is not the base one"
        );
        assert_eq!(
            while_off.outline.points(),
            untouched.outline.points(),
            "the painted silhouette is not the base one"
        );
    }

    #[test]
    fn the_toggle_leaves_the_monitor_crossing_alone() {
        // The monitor seam predates this feature and is a different source. Off must
        // not take it with it, or turning off window boundaries would also stop the
        // pill responding to a display edge.
        let mut crossing = crate::deform::CrossingDeform::default();
        // Seed on one monitor, then cross onto the next so a pulse is live.
        let frame = |cx: f64, now: f64| crate::deform::CrossingFrame {
            // The monitor origin is what names the monitor, so crossing is a change
            // here as well as in the pill centre.
            monitor_x: if cx >= 1920.0 { 1920.0 } else { 0.0 },
            monitor_y: 0.0,
            monitor_width: 1920.0,
            monitor_height: 1080.0,
            pill_cx: cx,
            pill_cy: 500.0,
            now,
            dt: 1.0 / 60.0,
            stiffness: 170.0,
            reduced_motion: false,
        };
        // The pulse fires on the frame the pill is seen over the *next* monitor, so
        // the seed and the crossing have to be two different monitors.
        crossing.advance(&frame(1900.0, 0.0));
        // 100 px across the seam in one frame is the fling the deform tests use.
        let out = crossing.advance(&frame(2000.0, 1.0 / 60.0));
        assert!(
            out.triggered,
            "the seam has to fire for this to test anything"
        );
        let seam = crossing.scales();
        assert!(
            seam != (1.0, 1.0),
            "the seam has to be deforming for this to test anything: {seam:?}"
        );

        let mut rig = BoundaryRig::new();
        rig.set_target(pressed());
        settled(&mut rig);
        rig.set_enabled(false);

        struct Renderer {
            rig: std::cell::RefCell<BoundaryRig>,
            crossing: std::cell::RefCell<crate::deform::CrossingDeform>,
        }
        impl BodyRenderer for Renderer {
            fn boundary_rig(&self) -> &std::cell::RefCell<BoundaryRig> {
                &self.rig
            }
            fn crossing_deform(&self) -> &std::cell::RefCell<crate::deform::CrossingDeform> {
                &self.crossing
            }
            fn inflate(&self) -> f64 {
                0.0
            }
            fn typing(&self) -> bool {
                false
            }
        }
        assert_eq!(rig.influence(), BoundaryInfluence::at_rest());
        let state = Renderer {
            rig: std::cell::RefCell::new(rig),
            crossing: std::cell::RefCell::new(crossing),
        };
        // Drive the same prologue the platform renderers use, not a separate transform.
        let (painted, plan) = frame_for(&state, (40.0, 40.0, 120.0, 32.0), 0.0).unwrap();
        assert_eq!((painted.scale_x, painted.scale_y), seam);
        assert!((plan.width - 120.0 * seam.0).abs() < 1e-9);
        assert!((plan.height - 32.0 * seam.1).abs() < 1e-9);
    }
}
