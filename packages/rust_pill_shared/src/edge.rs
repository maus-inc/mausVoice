//! Edge behaviour shared by the three pill renderers.
//!
//! There are two lines and one gap between them. A settled pill rests
//! [`EDGE_REST_GAP`] from every exposed work-area edge. A held drag may push
//! into that gap, because the pointer can reach the boundary and the window has
//! to keep following it, until the window is [`EDGE_DRAG_FLOOR`] from the edge.
//! The last pixels of that travel are a rubber band, so the pill keeps moving
//! with the hand and gives less and less of it. While held, the window stays
//! on that map; after release it settles back to the resting line.
//!
//! Both maps are functions of position, never of speed. A press that begins
//! inside the band anchors its held map to the displayed origin, so re-grabbing
//! during release does not remap that origin and jump. For a given press, the
//! map has no time-dependent state. The maps are not integrators, so they are
//! frame-rate independent by construction: no
//! substeps, stall clamping, or snap thresholds. An earlier field compressed
//! its pull on a fast fling, keyed to the pointer's speed. That made the map
//! depend on history rather than position, and two defects followed. A held
//! pill crept inward on its own the moment the sample ring's velocity estimate
//! decayed, up to `EDGE_REST_GAP` away from a pointer that had not moved, so
//! the grab point slid out from under the cursor. A slow drag and a fast fling
//! to the same pointer position also landed the pill in two different places.
//! Both break the contract that the pill follows the pointer, so the
//! resistance is distance only and every approach to the same point within a
//! gesture maps to one origin.
//!
//! The maps run on the window origin against bounds already adjusted for the
//! visible pill footprint; an origin on a bound places the pill edge at the
//! work-area edge without footprint math here. During a drag, adjacent-monitor
//! seams replace only the connected edge's work-area bound with a center-
//! crossing plane. Other exposed edges keep their work-area limits, so a
//! side-by-side crossing cannot escape past a top or bottom panel. Releasing
//! ends the seam exception: settling uses work-area bounds and returns the
//! pill fully on-screen.

/// Resting gap from each exposed work-area edge, in logical pixels. This is
/// where the window belongs and where the release settle puts it back.
pub const EDGE_REST_GAP: f64 = 12.0;
/// Closest a held drag may travel to a work-area edge, in logical pixels. The
/// pointer can reach the boundary, so the window has to be allowed nearer than
/// [`EDGE_REST_GAP`] or the last few pixels of pointer travel would move
/// nothing. Six pixels is the measured compromise: the window gets to 6.22px
/// on the boundary, close enough that the pill visibly reaches the edge, and
/// far enough that it never looks like it is being swallowed by it.
pub const EDGE_DRAG_FLOOR: f64 = 6.0;
const MONITOR_SEAM_TOLERANCE: f64 = 1.0;

/// Work-area size in the platform's drag space, plus which sides are exposed.
/// The maps read the bounds and the mask, so these sizes only reach
/// [`EdgeWork::active`], which turns both maps off for a dead work area and
/// leaves the hard clamp in charge.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct EdgeWork {
    pub width: f64,
    pub height: f64,
    pub edges: EdgeMask,
}

impl EdgeWork {
    pub fn active(&self) -> bool {
        self.width.is_finite() && self.height.is_finite() && self.width > 0.0 && self.height > 0.0
    }

    pub const fn all(width: f64, height: f64) -> Self {
        Self {
            width,
            height,
            edges: EdgeMask::ALL,
        }
    }
}

/// Which sides of the current monitor are exposed desktop edges.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EdgeMask {
    pub left: bool,
    pub right: bool,
    pub top: bool,
    pub bottom: bool,
}

// `ALL` rather than "all closed": a mask that defaulted to nothing would silently
// disable every screen edge wherever a caller forgot to set it, which is the one
// failure this type exists to prevent.
impl Default for EdgeMask {
    fn default() -> Self {
        Self::ALL
    }
}

impl EdgeMask {
    pub const ALL: Self = Self {
        left: true,
        right: true,
        top: true,
        bottom: true,
    };

    /// Convert between y-up and y-down coordinates, preserving horizontal sides.
    pub const fn flipped_y(self) -> Self {
        Self {
            left: self.left,
            right: self.right,
            top: self.bottom,
            bottom: self.top,
        }
    }
}

/// A monitor rectangle in the platform's absolute drag-coordinate space.
///
/// `id` is the display's stable token ([`crate::layout::display_identity`]) when
/// the platform can supply one, and `None` when it cannot. It is part of the
/// rectangle because every caller that builds one from a live monitor is also
/// the place that can name it, and pairing them here means a caller cannot
/// accidentally publish geometry with the wrong display's name attached.
///
/// It is deliberately *not* part of equality or of the edge math: two rects with
/// the same geometry describe the same drag region whatever their tokens are,
/// and code that compared them with `==` before this field existed should keep
/// comparing geometry. `==` does that; [`MonitorRect::same_geometry`] names it
/// when the intent is worth spelling out.
#[derive(Debug, Clone, Copy, Default)]
pub struct MonitorRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub id: Option<u64>,
}

/// Geometry only, as the type documents.
///
/// This has to be written out rather than derived: a derived `PartialEq` would
/// compare `id` too, which silently breaks every `contains` / `==` check that
/// holds a geometry-only rectangle (built by `without_id`) against a snapshot of
/// named ones. On Windows that made a pill's own monitor look absent from its own
/// topology, so the neighbouring monitors were dropped and seam crossing stopped
/// working.
impl PartialEq for MonitorRect {
    fn eq(&self, other: &Self) -> bool {
        self.same_geometry(*other)
    }
}

impl MonitorRect {
    /// A rectangle with no stable token, which is all a geometry-only caller has.
    pub fn without_id(x: f64, y: f64, width: f64, height: f64) -> Self {
        Self {
            x,
            y,
            width,
            height,
            id: None,
        }
    }

    /// Whether two rects cover exactly the same area, ignoring their tokens.
    pub fn same_geometry(self, other: Self) -> bool {
        self.x == other.x
            && self.y == other.y
            && self.width == other.width
            && self.height == other.height
    }

    pub fn right(self) -> f64 {
        self.x + self.width
    }
    pub fn bottom(self) -> f64 {
        self.y + self.height
    }

    fn valid(self) -> bool {
        self.x.is_finite()
            && self.y.is_finite()
            && self.width.is_finite()
            && self.height.is_finite()
            && self.width > 0.0
            && self.height > 0.0
            && self.right().is_finite()
            && self.bottom().is_finite()
    }
}

/// Per-frame drag area. Shared sides use the full monitor edge and disable
/// edge resistance; adapters shift those bounds to the pill-center crossing
/// plane. Exposed sides retain their work-area bounds even when a
/// perpendicular shared seam is open.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DragRegion {
    pub bounds: MonitorRect,
    pub edge_mask: EdgeMask,
}

/// Reusable list of the other displays around the one the pill is on.
///
/// The seam resolver runs once per frame while a drag is held, and the three
/// renderers each used to rebuild this list with a fresh `Vec` on every frame.
/// The list belongs to the renderer's state instead, and [`NeighborBuffer::refill`]
/// replaces its contents in place, so a drag allocates nothing per frame once
/// the buffer has grown to the widest arrangement it has seen. A renderer that
/// does not own one of these cannot keep that promise.
#[derive(Debug, Default, Clone)]
pub struct NeighborBuffer {
    rects: Vec<MonitorRect>,
}

impl NeighborBuffer {
    /// Empty the list for a frame, keeping its allocation.
    ///
    /// This is the form for a platform that reads one display at a time and
    /// cannot describe the arrangement as one slice, which is what GDK and
    /// Cocoa both hand a renderer.
    pub fn clear(&mut self) {
        self.rects.clear();
    }

    /// Append one display. [`NeighborBuffer::refill`] is the bulk form.
    pub fn push(&mut self, monitor: MonitorRect) {
        self.rects.push(monitor);
    }

    /// Replace the contents with every topology entry except `current` and
    /// return the list to hand to [`drag_region`] or [`SeamTracker::resolve`].
    ///
    /// Excluding `current` is what the seam code wants, and it is done here so
    /// the renderers do not each carry their own copy of the rule. A rectangle
    /// whose geometry is missing or dead is dropped by the seam code itself, so
    /// it is not filtered here.
    pub fn refill(&mut self, current: MonitorRect, topology: &[MonitorRect]) -> &[MonitorRect] {
        self.rects.clear();
        self.rects.extend(
            topology
                .iter()
                .copied()
                .filter(|monitor| *monitor != current),
        );
        &self.rects
    }

    pub fn as_slice(&self) -> &[MonitorRect] {
        &self.rects
    }

    pub fn len(&self) -> usize {
        self.rects.len()
    }

    pub fn is_empty(&self) -> bool {
        self.rects.is_empty()
    }
}

/// Resolve which sides of a monitor connect to another monitor at the current
/// pill-center coordinate. This stateless form is useful for parked placement;
/// held drags should use [`SeamTracker`] to keep partial-overlap seams stable.
pub fn drag_region(
    monitor: MonitorRect,
    work_area: MonitorRect,
    neighbors: &[MonitorRect],
    seam_point: (f64, f64),
) -> DragRegion {
    let exposed = exposed_edges(monitor, neighbors, seam_point);
    region_for_edges(monitor, work_area, exposed)
}

fn exposed_edges(
    monitor: MonitorRect,
    neighbors: &[MonitorRect],
    seam_point: (f64, f64),
) -> EdgeMask {
    EdgeMask {
        left: !has_neighbor(monitor, neighbors, seam_point, Side::Left),
        right: !has_neighbor(monitor, neighbors, seam_point, Side::Right),
        top: !has_neighbor(monitor, neighbors, seam_point, Side::Top),
        bottom: !has_neighbor(monitor, neighbors, seam_point, Side::Bottom),
    }
}

fn region_for_edges(monitor: MonitorRect, work_area: MonitorRect, exposed: EdgeMask) -> DragRegion {
    if !monitor.valid() || !work_area.valid() {
        let bounds = if work_area.valid() {
            work_area
        } else if monitor.valid() {
            monitor
        } else {
            MonitorRect::without_id(0.0, 0.0, 0.0, 0.0)
        };
        return DragRegion {
            bounds,
            edge_mask: EdgeMask::ALL,
        };
    }

    // Expand only the connected edge to the monitor boundary. Keeping every
    // exposed edge on the work area preserves panel/taskbar clearance even
    // when a perpendicular shared seam is open.
    let left = if exposed.left { work_area.x } else { monitor.x };
    let right = if exposed.right {
        work_area.right()
    } else {
        monitor.right()
    };
    let top = if exposed.top { work_area.y } else { monitor.y };
    let bottom = if exposed.bottom {
        work_area.bottom()
    } else {
        monitor.bottom()
    };
    // The derived bounds are a slice of the monitor, so they keep its token: a
    // caller that reads the drag region's display identity must not lose it here.
    DragRegion {
        bounds: MonitorRect {
            x: left,
            y: top,
            width: (right - left).max(0.0),
            height: (bottom - top).max(0.0),
            id: monitor.id,
        },
        edge_mask: exposed,
    }
}

/// Maximum release margin as a fraction of the shorter monitor span along a
/// shared edge. The actual margin is capped at one quarter of the overlap, so
/// the latch scales with platform coordinate units without swallowing short
/// shared segments.
pub const SEAM_HYSTERESIS_FRACTION: f64 = 0.10;

/// Per-drag partial-seam latch. Once a side opens near an overlap endpoint it
/// stays open while the center travels beyond that endpoint, then releases
/// only after the center returns by a fraction of the adjacent monitors' span.
/// A source-monitor change, removal of the latched neighbor, or new drag resets
/// the latch.
#[derive(Debug, Clone, Default)]
pub struct SeamTracker {
    monitor: Option<MonitorRect>,
    neighbors: [Option<MonitorRect>; 4],
}

impl SeamTracker {
    pub fn reset(&mut self) {
        self.monitor = None;
        self.neighbors = [None; 4];
    }

    pub fn resolve(
        &mut self,
        monitor: MonitorRect,
        work_area: MonitorRect,
        neighbors: &[MonitorRect],
        seam_point: (f64, f64),
    ) -> DragRegion {
        if !monitor.valid()
            || !work_area.valid()
            || !seam_point.0.is_finite()
            || !seam_point.1.is_finite()
        {
            self.reset();
            return drag_region(monitor, work_area, neighbors, seam_point);
        }
        if self.monitor != Some(monitor) {
            self.reset();
            self.monitor = Some(monitor);
        }

        let mut exposed = exposed_edges(monitor, neighbors, seam_point);
        for (index, side) in [Side::Left, Side::Right, Side::Top, Side::Bottom]
            .into_iter()
            .enumerate()
        {
            let coordinate = match side {
                Side::Left | Side::Right => seam_point.1,
                Side::Top | Side::Bottom => seam_point.0,
            };
            if let Some(latched) = self.neighbors[index] {
                if !neighbors.contains(&latched) {
                    self.neighbors[index] = None;
                    continue;
                }
                let Some((start, end)) = neighbor_interval(monitor, latched, side) else {
                    self.neighbors[index] = None;
                    continue;
                };
                let margin = seam_hysteresis_margin(monitor, latched, side, start, end);
                if coordinate >= start + margin && coordinate <= end - margin {
                    self.neighbors[index] = None;
                } else {
                    set_side(&mut exposed, side, false);
                }
            } else if !side_is_exposed(exposed, side) {
                if let Some(neighbor) = neighbors.iter().copied().find(|neighbor| {
                    neighbor_interval(monitor, *neighbor, side).is_some_and(|(start, end)| {
                        let margin = seam_hysteresis_margin(monitor, *neighbor, side, start, end);
                        coordinate <= start + margin || coordinate >= end - margin
                    })
                }) {
                    self.neighbors[index] = Some(neighbor);
                }
            }
        }

        region_for_edges(monitor, work_area, exposed)
    }
}

fn side_is_exposed(edges: EdgeMask, side: Side) -> bool {
    match side {
        Side::Left => edges.left,
        Side::Right => edges.right,
        Side::Top => edges.top,
        Side::Bottom => edges.bottom,
    }
}

fn set_side(edges: &mut EdgeMask, side: Side, exposed: bool) {
    match side {
        Side::Left => edges.left = exposed,
        Side::Right => edges.right = exposed,
        Side::Top => edges.top = exposed,
        Side::Bottom => edges.bottom = exposed,
    }
}

fn neighbor_interval(
    monitor: MonitorRect,
    neighbor: MonitorRect,
    side: Side,
) -> Option<(f64, f64)> {
    if !monitor.valid() || !neighbor.valid() {
        return None;
    }
    let (touches_edge, start, end) = match side {
        Side::Left => (
            touches(neighbor.right(), monitor.x),
            monitor.y.max(neighbor.y),
            monitor.bottom().min(neighbor.bottom()),
        ),
        Side::Right => (
            touches(neighbor.x, monitor.right()),
            monitor.y.max(neighbor.y),
            monitor.bottom().min(neighbor.bottom()),
        ),
        Side::Top => (
            touches(neighbor.bottom(), monitor.y),
            monitor.x.max(neighbor.x),
            monitor.right().min(neighbor.right()),
        ),
        Side::Bottom => (
            touches(neighbor.y, monitor.bottom()),
            monitor.x.max(neighbor.x),
            monitor.right().min(neighbor.right()),
        ),
    };
    (touches_edge && end > start).then_some((start, end))
}

fn seam_hysteresis_margin(
    monitor: MonitorRect,
    neighbor: MonitorRect,
    side: Side,
    start: f64,
    end: f64,
) -> f64 {
    let shared_axis_span = match side {
        Side::Left | Side::Right => monitor.height.min(neighbor.height),
        Side::Top | Side::Bottom => monitor.width.min(neighbor.width),
    };
    (shared_axis_span * SEAM_HYSTERESIS_FRACTION).min((end - start) * 0.25)
}

#[derive(Clone, Copy)]
enum Side {
    Left,
    Right,
    Top,
    Bottom,
}

fn has_neighbor(
    monitor: MonitorRect,
    neighbors: &[MonitorRect],
    seam_point: (f64, f64),
    side: Side,
) -> bool {
    if !monitor.valid() || !seam_point.0.is_finite() || !seam_point.1.is_finite() {
        return false;
    }
    neighbors
        .iter()
        .copied()
        .filter(|neighbor| neighbor.valid())
        .any(|neighbor| match side {
            Side::Left => {
                touches(neighbor.right(), monitor.x)
                    && overlaps_at(
                        seam_point.1,
                        monitor.y,
                        monitor.bottom(),
                        neighbor.y,
                        neighbor.bottom(),
                    )
            }
            Side::Right => {
                touches(neighbor.x, monitor.right())
                    && overlaps_at(
                        seam_point.1,
                        monitor.y,
                        monitor.bottom(),
                        neighbor.y,
                        neighbor.bottom(),
                    )
            }
            Side::Top => {
                touches(neighbor.bottom(), monitor.y)
                    && overlaps_at(
                        seam_point.0,
                        monitor.x,
                        monitor.right(),
                        neighbor.x,
                        neighbor.right(),
                    )
            }
            Side::Bottom => {
                touches(neighbor.y, monitor.bottom())
                    && overlaps_at(
                        seam_point.0,
                        monitor.x,
                        monitor.right(),
                        neighbor.x,
                        neighbor.right(),
                    )
            }
        })
}

fn touches(a: f64, b: f64) -> bool {
    (a - b).abs() <= MONITOR_SEAM_TOLERANCE
}

fn overlaps_at(point: f64, a0: f64, a1: f64, b0: f64, b1: f64) -> bool {
    let overlap_start = a0.max(b0);
    let overlap_end = a1.min(b1);
    overlap_end > overlap_start
        && point >= overlap_start - MONITOR_SEAM_TOLERANCE
        && point <= overlap_end + MONITOR_SEAM_TOLERANCE
}

/// The resting position for one axis: never nearer an exposed edge than
/// [`EDGE_REST_GAP`].
///
/// This is the whole of the resting rule. A pill that is settled, or that has
/// been let go, sits on the line and nowhere nearer the boundary; a work area
/// too short to hold a line on both sides falls back to the hard clamp.
fn rest_axis_between_edges(pos: f64, min: f64, max: f64, rest_min: bool, rest_max: bool) -> f64 {
    if !pos.is_finite() || !min.is_finite() || !max.is_finite() {
        return pos;
    }
    // Reversed bounds are a work area narrower than the pill, which no clamp
    // can satisfy and which `f64::clamp` panics on. Collapse to the near edge.
    if max <= min {
        return min;
    }
    // A line needs one gap of room per exposed side. Where there is room for
    // less than that the line cannot exist, so the axis falls back to the hard
    // clamp instead of pushing the pill past the far edge to honour it. A span
    // that fits the gaps exactly does have room: two lines meet in the middle,
    // and one exposed side has its gap all the way along.
    let needed = match (rest_min, rest_max) {
        (true, true) => 2.0 * EDGE_REST_GAP,
        (true, false) | (false, true) => EDGE_REST_GAP,
        (false, false) => 0.0,
    };
    let span = max - min;
    if span < needed {
        return pos.clamp(min, max);
    }
    let mut out = pos;
    if rest_min {
        out = out.max(min + EDGE_REST_GAP);
    }
    if rest_max {
        out = out.min(max - EDGE_REST_GAP);
    }
    out.clamp(min, max)
}

/// One axis of the resting map, for tests and for callers that hold a single
/// dimension.
pub fn rest_axis(pos: f64, min: f64, max: f64) -> f64 {
    rest_axis_between_edges(pos, min, max, true, true)
}

/// Where a pill belongs: the clamped origin, rested on the line of every
/// exposed edge.
///
/// [`drag_point`] is the held map and this is the resting map. The held map can
/// travel to [`EDGE_DRAG_FLOOR`] from a worked edge, this one stops at
/// [`EDGE_REST_GAP`]; on release the settle covers the distance between them.
pub fn rest_point(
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
        rest_axis_between_edges(x, min_x, max_x, work.edges.left, work.edges.right),
        rest_axis_between_edges(y, min_y, max_y, work.edges.top, work.edges.bottom),
    )
}

/// Soft travel past the resting line, used while a drag is held.
///
/// A held drag reaches the boundary with the pointer, so the resting gap cannot be a
/// wall: the window is allowed into the gap and the resistance grows. The curve is
/// `reach * tanh(t / reach)`, where `t` is how far past the resting line the window
/// wants to be and `reach` is the gap minus [`EDGE_DRAG_FLOOR`].
///
/// The slope at the resting line is 1, so the handover from free tracking has no kink,
/// and the travel never reaches `reach`, so the window approaches the edge
/// asymptotically and never touches it.
fn drag_side(pos: f64, edge: f64, dir: f64) -> f64 {
    let reach = EDGE_REST_GAP - EDGE_DRAG_FLOOR;
    let rest_line = edge - dir * EDGE_REST_GAP;
    let past = (rest_line - pos) * -dir;
    if past <= 0.0 {
        return pos;
    }
    let travelled = reach * (past / reach).tanh();
    rest_line + dir * travelled
}

fn drag_axis_between_edges(pos: f64, min: f64, max: f64, ease_min: bool, ease_max: bool) -> f64 {
    if !pos.is_finite() || !min.is_finite() || !max.is_finite() {
        return pos;
    }
    // Reversed bounds are a work area narrower than the pill, which no clamp can
    // satisfy and which `f64::clamp` panics on. Collapse to the near edge, as the
    // resting map does.
    if max <= min {
        return min;
    }
    // The map is measured from a resting line one gap inside each exposed edge,
    // so it needs one gap of room per side. Below that the two lines cross and
    // "which edge is nearer" flips on a sub-pixel move, which throws the window
    // across the work area. Where the room is not there, the hard clamp is the
    // honest answer -- the same trade [`rest_axis_between_edges`] makes.
    if !edge_band_fits(min, max, ease_min, ease_max) {
        return pos.clamp(min, max);
    }
    let from_min = pos - min;
    let from_max = max - pos;
    match (ease_min, ease_max) {
        (true, true) if from_min < from_max => drag_side(pos, min, -1.0),
        (true, true) => drag_side(pos, max, 1.0),
        (true, false) => drag_side(pos, min, -1.0),
        (false, true) => drag_side(pos, max, 1.0),
        (false, false) => pos,
    }
}

fn edge_band_fits(min: f64, max: f64, low: bool, high: bool) -> bool {
    let needed = match (low, high) {
        (true, true) => 2.0 * EDGE_REST_GAP,
        (true, false) | (false, true) => EDGE_REST_GAP,
        (false, false) => 0.0,
    };
    max - min >= needed
}

/// The held-drag target for a clamped window origin: free in the middle of the
/// work area, and soft against an enabled edge, where it may travel to
/// [`EDGE_DRAG_FLOOR`] from the boundary. [`rest_point`] is the resting map,
/// which stops at [`EDGE_REST_GAP`]; after release the settle moves between
/// the displayed held position and the resting target.
pub fn drag_point(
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
        drag_axis_between_edges(x, min_x, max_x, work.edges.left, work.edges.right),
        drag_axis_between_edges(y, min_y, max_y, work.edges.top, work.edges.bottom),
    )
}

/// Map a held request while preserving an already-displayed grab inside an edge band.
///
/// Away from the grabbed edge, tracking is direct until the normal map resumes;
/// toward it, a position-only curve starts at the displayed origin and approaches
/// the same floor. A new press outside a band uses the ordinary map unchanged.
pub(crate) fn drag_point_from(
    x: f64,
    y: f64,
    bounds: (f64, f64, f64, f64),
    work: Option<EdgeWork>,
    origin: Option<(f64, f64)>,
) -> (f64, f64) {
    let (Some(work), Some((ox, oy))) = (work.filter(EdgeWork::active), origin) else {
        return drag_point(x, y, bounds, work);
    };
    let (min_x, min_y, max_x, max_y) = bounds;
    (
        drag_axis_from(x, ox, min_x, max_x, work.edges.left, work.edges.right),
        drag_axis_from(y, oy, min_y, max_y, work.edges.top, work.edges.bottom),
    )
}

fn drag_axis_from(pos: f64, origin: f64, min: f64, max: f64, low: bool, high: bool) -> f64 {
    let fallback = || drag_axis_between_edges(pos, min, max, low, high);
    if !pos.is_finite() || !origin.is_finite() || !min.is_finite() || !max.is_finite() || max <= min
    {
        return fallback();
    }
    if !edge_band_fits(min, max, low, high) {
        return fallback();
    }
    if low
        && origin >= min + EDGE_DRAG_FLOOR
        && origin < min + EDGE_REST_GAP
        && pos <= min + EDGE_REST_GAP
    {
        return drag_from_low_edge(pos, origin, min);
    }
    if high
        && origin <= max - EDGE_DRAG_FLOOR
        && origin > max - EDGE_REST_GAP
        && pos >= max - EDGE_REST_GAP
    {
        return -drag_from_low_edge(-pos, -origin, -max);
    }
    fallback()
}

fn drag_from_low_edge(pos: f64, origin: f64, edge: f64) -> f64 {
    if pos >= origin {
        return pos;
    }
    let reach = origin - edge - EDGE_DRAG_FLOOR;
    if reach <= 0.0 {
        return origin;
    }
    origin - reach * ((origin - pos) / reach).tanh()
}

#[cfg(test)]
mod tests {
    use super::*;

    const MIN: f64 = 0.0;
    const MAX: f64 = 1920.0;

    #[test]
    fn cocoa_vertical_seams_remain_open_after_conversion_for_parked_pressure() {
        use crate::boundary::masked_edge_pressure;
        let display = MonitorRect::without_id(0.0, 0.0, 1000.0, 800.0);
        let above = MonitorRect::without_id(0.0, 800.0, 1000.0, 800.0);
        let below = MonitorRect::without_id(0.0, -800.0, 1000.0, 800.0);
        let top_pill = MonitorRect::without_id(400.0, 0.0, 120.0, 30.0);
        let bottom_pill = MonitorRect::without_id(400.0, 770.0, 120.0, 30.0);
        for (neighbor, open_is_top) in [(above, true), (below, false)] {
            let cocoa_mask = drag_region(display, display, &[neighbor], (460.0, 400.0)).edge_mask;
            let top_down_mask = cocoa_mask.flipped_y();
            assert_eq!(top_down_mask.flipped_y(), cocoa_mask);
            let top = masked_edge_pressure(top_pill, display, top_down_mask)
                .axes()
                .1
                 .0;
            let bottom = masked_edge_pressure(bottom_pill, display, top_down_mask)
                .axes()
                .1
                 .0;
            if open_is_top {
                assert_eq!(top, 0.0, "the upper shared seam is not a wall");
                assert!(bottom > 0.0, "the exposed floor remains a wall");
            } else {
                assert!(top > 0.0, "the exposed ceiling remains a wall");
                assert_eq!(bottom, 0.0, "the lower shared seam is not a wall");
            }
        }
    }

    /// Equality is geometry, so a geometry-only rectangle matches a named one.
    ///
    /// The Windows seam code holds a `without_id` rectangle for the pill's own
    /// monitor and looks it up in a snapshot where every monitor carries a token.
    /// If `==` compared the token, nothing would ever match, the pill's monitor
    /// would look absent from its own topology, and the neighbours that make
    /// crossing a seam possible would be thrown away.
    #[test]
    fn equality_ignores_the_display_token() {
        let geometry_only = MonitorRect::without_id(0.0, 0.0, 1920.0, 1080.0);
        let named = MonitorRect {
            id: Some(7),
            ..geometry_only
        };
        assert_eq!(
            geometry_only, named,
            "the same rectangle is the same display"
        );
        assert!(geometry_only.same_geometry(named));

        let moved = MonitorRect {
            id: Some(7),
            ..MonitorRect::without_id(1.0, 0.0, 1920.0, 1080.0)
        };
        assert_ne!(
            geometry_only, moved,
            "different geometry is a different display"
        );
    }
    const DIM: f64 = 1920.0;

    #[test]
    fn a_regrab_map_is_monotone_and_gives_open_seams_direct_tracking() {
        let bounds = (0.0, 0.0, 1000.0, 800.0);
        let mut work = EdgeWork::all(1000.0, 800.0);
        let origin = Some((8.0, 400.0));
        let mut last = f64::NEG_INFINITY;
        for step in 0..=1000 {
            let x = f64::from(step) / 10.0;
            let mapped = drag_point_from(x, 400.0, bounds, Some(work), origin).0;
            assert!(
                mapped >= last - 1e-12,
                "reversed at {x}: {last} -> {mapped}"
            );
            assert!(mapped >= EDGE_DRAG_FLOOR, "crossed floor at {x}: {mapped}");
            if x >= 8.0 {
                assert!(
                    (mapped - x).abs() < 1e-9,
                    "free travel must preserve the grab"
                );
            }
            last = mapped;
        }
        work.edges.left = false;
        for x in [0.0, 4.0, 8.0, 12.0, 50.0] {
            assert_eq!(drag_point_from(x, 400.0, bounds, Some(work), origin).0, x);
        }
        assert_eq!(
            drag_point_from(0.0, 400.0, bounds, None, origin),
            (0.0, 400.0)
        );
        // A normal rest-line press retains the ordinary map.
        let rest_origin = Some((EDGE_REST_GAP, 400.0));
        let work = Some(EdgeWork::all(1000.0, 800.0));
        for x in [0.0, 4.0, 8.0, 12.0, 50.0] {
            assert_eq!(
                drag_point_from(x, 400.0, bounds, work, rest_origin),
                drag_point(x, 400.0, bounds, work)
            );
        }
        // A narrow axis cannot support the two edge gaps and stays hard-clamped.
        let narrow = (0.0, 0.0, 8.0, 800.0);
        assert_eq!(
            drag_point_from(2.0, 400.0, narrow, work, Some((7.0, 400.0))).0,
            2.0
        );
    }

    #[test]
    fn a_regrab_can_start_at_the_floor_and_on_a_negative_origin_monitor() {
        let bounds = (-1600.0, -900.0, -600.0, -100.0);
        let work = Some(EdgeWork::all(1000.0, 800.0));
        for gap in [
            EDGE_DRAG_FLOOR,
            EDGE_DRAG_FLOOR + 1e-9,
            8.0,
            EDGE_REST_GAP - 1e-9,
        ] {
            let origin = (-1600.0 + gap, -500.0);
            let held = drag_point_from(origin.0, origin.1, bounds, work, Some(origin));
            assert_eq!(
                held, origin,
                "the displayed origin {origin:?} must not be remapped"
            );
            let pressed = drag_point_from(-1600.0, origin.1, bounds, work, Some(origin));
            assert!(pressed.0 >= -1600.0 + EDGE_DRAG_FLOOR);
        }
        // When an external move or a changed work area already put the origin
        // past the floor, holding both continuity and the floor is impossible.
        // The normal hard constraint takes precedence over that invalid anchor.
        let invalid = (-1595.0, -500.0);
        assert_eq!(
            drag_point_from(invalid.0, invalid.1, bounds, work, Some(invalid)),
            drag_point(invalid.0, invalid.1, bounds, work)
        );
    }

    #[test]
    fn the_drag_map_leaves_the_resting_line_with_unit_slope() {
        let line = EDGE_REST_GAP;
        let step = 0.01;
        let near = drag_axis(EDGE_REST_GAP - step);
        let slope = (line - near) / step;
        assert!(
            (slope - 1.0).abs() < 1e-6,
            "the drag map left the resting line at a slope of {slope}"
        );
        assert_eq!(drag_axis(line + 5.0), line + 5.0);
    }

    #[test]
    fn the_drag_map_can_reach_very_close_to_the_edge_without_touching_it() {
        // The pointer can reach the boundary, so the map has to let the window
        // follow it as far as the floor: at a pointer on the edge the window
        // sits about 6px inside it, never on it and never past the floor.
        let at_edge = drag_axis(0.0);
        assert!(
            at_edge >= EDGE_DRAG_FLOOR,
            "the window reached {at_edge}, past the floor"
        );
        assert!(
            at_edge < EDGE_REST_GAP,
            "the window stayed at the resting gap instead of travelling"
        );
        assert!(
            at_edge <= EDGE_DRAG_FLOOR + 0.5,
            "the window stopped {at_edge}px from the edge, which is not close"
        );
    }

    #[test]
    fn the_drag_map_is_monotone_and_never_crosses_the_resting_line() {
        let mut previous = f64::NEG_INFINITY;
        for step in 0..=2000 {
            let pos = step as f64 * 0.01;
            let mapped = drag_axis(pos);
            assert!(
                mapped >= previous - 1e-12,
                "the drag map reversed at {pos}: {previous} -> {mapped}"
            );
            assert!(
                mapped <= EDGE_REST_GAP.max(pos) + 1e-12,
                "the drag map pushed past the resting line at {pos}"
            );
            previous = mapped;
        }
    }

    /// One axis of the held map over the test work area, min edge only.
    fn drag_axis(pos: f64) -> f64 {
        drag_axis_between_edges(pos, MIN, MAX, true, false)
    }

    #[test]
    fn a_settled_pill_sits_on_the_resting_line() {
        assert_eq!(rest_axis(MIN, MIN, MAX), MIN + EDGE_REST_GAP);
        assert_eq!(rest_axis(MAX, MIN, MAX), MAX - EDGE_REST_GAP);
        assert_eq!(rest_axis(MIN + 500.0, MIN, MAX), MIN + 500.0);
    }

    #[test]
    fn disabled_edge_remains_direct_while_the_opposite_edge_still_resists() {
        assert_eq!(rest_axis_between_edges(1.0, 0.0, MAX, false, true), 1.0);
        assert_eq!(
            rest_axis_between_edges(MAX - 1.0, 0.0, MAX, false, true),
            MAX - EDGE_REST_GAP
        );
        assert_eq!(
            rest_axis_between_edges(1.0, 0.0, MAX, true, false),
            EDGE_REST_GAP
        );
    }

    #[test]
    fn neighbor_buffer_excludes_the_current_display_and_reuses_its_allocation() {
        let current = MonitorRect::without_id(0.0, 0.0, 1920.0, 1080.0);
        let right = MonitorRect::without_id(1920.0, 0.0, 1920.0, 1080.0);
        let above = MonitorRect::without_id(200.0, -1080.0, 1280.0, 1080.0);
        let topology = [current, right, above];
        let mut buffer = NeighborBuffer::default();
        assert_eq!(
            buffer.refill(current, &topology),
            [right, above],
            "the display the pill is on is not its own neighbour"
        );
        let capacity = buffer.as_slice().as_ptr();
        for _ in 0..1_000 {
            buffer.refill(current, &topology);
        }
        assert_eq!(
            buffer.as_slice().as_ptr(),
            capacity,
            "refilling reallocated; the per-frame path would allocate"
        );
        assert_eq!(buffer.len(), 2);
        assert!(!buffer.is_empty());
        assert_eq!(buffer.refill(current, &[current]), &[] as &[MonitorRect]);
        assert!(buffer.is_empty());

        // The streaming form a platform uses when it reads one display at a
        // time must reuse the same allocation as the bulk one.
        let capacity = buffer.as_slice().as_ptr();
        for _ in 0..1_000 {
            buffer.clear();
            buffer.push(right);
            buffer.push(above);
        }
        assert_eq!(buffer.as_slice().as_ptr(), capacity);
        assert_eq!(buffer.as_slice(), [right, above]);
    }

    /// The SeamTracker and `drag_region` treat a rectangle that touches the
    /// monitored edge as a neighbour. A display touches none of its own edges,
    /// so passing the whole topology, itself included, resolves the same seams
    /// as passing the filtered list. That is what makes the buffer's filter an
    /// optimisation rather than a semantic, and it is why a caller that hands
    /// over every display still gets the right mask.
    #[test]
    fn a_display_is_never_its_own_seam_neighbor() {
        let current = MonitorRect::without_id(0.0, 0.0, 1920.0, 1080.0);
        let right = MonitorRect::without_id(1920.0, 0.0, 1280.0, 1080.0);
        let work = MonitorRect::without_id(0.0, 0.0, 1920.0, 1040.0);
        let with_self = drag_region(current, work, &[current, right], (1919.0, 800.0));
        let filtered = drag_region(current, work, &[right], (1919.0, 800.0));
        assert_eq!(with_self.edge_mask, filtered.edge_mask);
        assert_eq!(with_self.bounds, filtered.bounds);
        assert!(with_self.edge_mask.top);
        assert!(with_self.edge_mask.bottom);
        assert!(!with_self.edge_mask.right);
    }

    #[test]
    fn drag_region_opens_a_vertical_monitor_seam() {
        let top = full_hd();
        let bottom = MonitorRect { y: 1080.0, ..top };
        let work = MonitorRect {
            height: 1040.0,
            ..top
        };
        let region = drag_region(top, work, &[bottom], (900.0, 1039.0));
        assert_eq!(region.bounds.bottom(), 1080.0);
        assert!(!region.edge_mask.bottom);
        assert!(region.edge_mask.top);
        let point = rest_point(
            900.0,
            1075.0,
            (
                region.bounds.x,
                region.bounds.y,
                region.bounds.right(),
                region.bounds.bottom(),
            ),
            Some(EdgeWork {
                width: 1920.0,
                height: 1040.0,
                edges: region.edge_mask,
            }),
        );
        assert_eq!(point.1, 1075.0);
    }

    #[test]
    fn partial_monitor_seam_opens_only_where_the_neighbor_exists() {
        let current = MonitorRect {
            x: 0.0,
            y: 0.0,
            width: 1200.0,
            height: 1000.0,
            id: None,
        };
        let neighbor = MonitorRect {
            x: 1200.0,
            y: 200.0,
            width: 1000.0,
            height: 600.0,
            id: None,
        };
        let work = MonitorRect {
            width: 1180.0,
            ..current
        };
        let connected = drag_region(current, work, &[neighbor], (1190.0, 500.0));
        let near_seam = drag_region(current, work, &[neighbor], (1190.0, 800.5));
        let beyond_tolerance = drag_region(current, work, &[neighbor], (1190.0, 801.01));
        let exposed = drag_region(current, work, &[neighbor], (1190.0, 900.0));
        assert!(!connected.edge_mask.right);
        assert!(!near_seam.edge_mask.right);
        assert!(beyond_tolerance.edge_mask.right);
        assert!(exposed.edge_mask.right);
        assert_eq!(connected.bounds.right(), current.right());
        assert_eq!(exposed.bounds.right(), work.right());

        let corner_only = MonitorRect {
            x: 1200.0,
            y: 1000.0,
            ..neighbor
        };
        let corner = drag_region(current, work, &[corner_only], (1199.5, 1000.0));
        assert!(
            corner.edge_mask.right,
            "corner contact is not a traversable seam"
        );
    }

    #[test]
    fn a_shared_vertical_seam_preserves_exposed_top_and_bottom_workarea_bounds() {
        let (monitor, _, _) = crate::layout::tests::seam_fixture();
        let work = MonitorRect {
            x: 0.0,
            y: 40.0,
            width: 1180.0,
            height: 900.0,
            id: None,
        };
        let neighbor = MonitorRect {
            x: 1200.0,
            y: 0.0,
            width: 1000.0,
            height: 1000.0,
            id: None,
        };

        let region = drag_region(monitor, work, &[neighbor], (1190.0, 900.0));

        assert!(!region.edge_mask.right);
        assert!(region.edge_mask.top);
        assert!(region.edge_mask.bottom);
        assert_eq!(region.bounds.right(), monitor.right());
        assert_eq!(region.bounds.y, work.y);
        assert_eq!(region.bounds.bottom(), work.bottom());

        let seam_x = region.bounds.right() - 1.0;
        let (eased_x, eased_y) = drag_point(
            seam_x,
            region.bounds.y,
            (
                region.bounds.x,
                region.bounds.y,
                region.bounds.right(),
                region.bounds.bottom(),
            ),
            Some(EdgeWork {
                width: work.width,
                height: work.height,
                edges: region.edge_mask,
            }),
        );
        assert_eq!(
            eased_x, seam_x,
            "the shared side must not repel the crossing"
        );
        assert!(
            eased_y > work.y,
            "the exposed top edge must retain its safe gap"
        );
    }

    #[test]
    fn a_shared_horizontal_seam_preserves_exposed_left_and_right_workarea_bounds() {
        let (monitor, _, _) = crate::layout::tests::seam_fixture();
        let work = MonitorRect {
            x: 40.0,
            y: 20.0,
            width: 1120.0,
            height: 960.0,
            id: None,
        };
        let neighbor = MonitorRect {
            x: 0.0,
            y: -800.0,
            width: 1200.0,
            height: 800.0,
            id: None,
        };

        let region = drag_region(monitor, work, &[neighbor], (600.0, 10.0));

        assert!(!region.edge_mask.top);
        assert!(region.edge_mask.left);
        assert!(region.edge_mask.right);
        assert_eq!(region.bounds.x, work.x);
        assert_eq!(region.bounds.right(), work.right());
        assert_eq!(region.bounds.y, monitor.y);
    }

    /// A 1920x1080 panel at the origin, which is what most of these tests mean by
    /// "a display".
    fn full_hd() -> MonitorRect {
        MonitorRect {
            x: 0.0,
            y: 0.0,
            width: 1920.0,
            height: 1080.0,
            id: None,
        }
    }

    #[test]
    fn partial_seam_latch_prevents_mask_flips_until_the_center_reenters() {
        let (monitor, work, neighbor) = crate::layout::tests::seam_fixture();
        let mut tracker = SeamTracker::default();

        let near_end = tracker.resolve(monitor, work, &[neighbor], (1190.0, 760.0));
        assert!(!near_end.edge_mask.right);
        let outside_overlap = tracker.resolve(monitor, work, &[neighbor], (1190.0, 900.0));
        assert!(!outside_overlap.edge_mask.right);
        assert_eq!(outside_overlap.bounds.right(), monitor.right());

        // Returning by the scale-relative hysteresis margin releases the latch,
        // but the naturally connected seam stays open. Leaving again re-arms it.
        let reentered = tracker.resolve(monitor, work, &[neighbor], (1190.0, 680.0));
        assert!(!reentered.edge_mask.right);
        let near_end_again = tracker.resolve(monitor, work, &[neighbor], (1190.0, 760.0));
        assert!(!near_end_again.edge_mask.right);
        let outside_again = tracker.resolve(monitor, work, &[neighbor], (1190.0, 900.0));
        assert!(!outside_again.edge_mask.right);

        let unplugged = tracker.resolve(monitor, work, &[], (1190.0, 900.0));
        assert!(unplugged.edge_mask.right);
        assert_eq!(unplugged.bounds.right(), work.right());
    }

    #[test]
    fn seam_hysteresis_is_capped_for_short_partial_overlaps() {
        let monitor = MonitorRect {
            x: 0.0,
            y: 0.0,
            width: 1920.0,
            height: 1080.0,
            id: None,
        };
        let neighbor = MonitorRect {
            x: 1920.0,
            y: 1070.0,
            width: 1280.0,
            height: 1000.0,
            id: None,
        };
        let (start, end) = neighbor_interval(monitor, neighbor, Side::Right).unwrap();

        assert_eq!(end - start, 10.0);
        assert_eq!(
            seam_hysteresis_margin(monitor, neighbor, Side::Right, start, end),
            2.5,
        );
    }

    #[test]
    fn seam_hysteresis_scales_with_the_monitor_coordinate_space() {
        let physical_monitor = MonitorRect {
            x: 0.0,
            y: 0.0,
            width: 1920.0,
            height: 1080.0,
            id: None,
        };
        let physical_neighbor = MonitorRect {
            x: 1920.0,
            y: 0.0,
            width: 1920.0,
            height: 1080.0,
            id: None,
        };
        let physical_margin = seam_hysteresis_margin(
            physical_monitor,
            physical_neighbor,
            Side::Right,
            0.0,
            1080.0,
        );

        let logical_monitor = MonitorRect {
            x: 0.0,
            y: 0.0,
            width: 960.0,
            height: 540.0,
            id: None,
        };
        let logical_neighbor = MonitorRect {
            x: 960.0,
            y: 0.0,
            width: 960.0,
            height: 540.0,
            id: None,
        };
        let logical_margin =
            seam_hysteresis_margin(logical_monitor, logical_neighbor, Side::Right, 0.0, 540.0);

        assert_eq!(physical_margin, 108.0);
        assert_eq!(logical_margin, 54.0);
        assert_eq!(physical_margin, logical_margin * 2.0);
    }

    #[test]
    fn release_from_a_shared_seam_uses_work_area_bounds() {
        let (monitor, _, _) = crate::layout::tests::seam_fixture();
        let work = MonitorRect {
            width: 1180.0,
            height: 900.0,
            ..monitor
        };
        let neighbor = MonitorRect {
            x: 1200.0,
            y: 0.0,
            width: 1000.0,
            height: 1000.0,
            id: None,
        };

        let held = drag_region(monitor, work, &[neighbor], (1190.0, 500.0));
        let released = drag_region(monitor, work, &[], (1190.0, 500.0));

        assert!(!held.edge_mask.right);
        assert_eq!(released.edge_mask, EdgeMask::ALL);
        assert_eq!(released.bounds, work);
    }

    #[test]
    fn edge_region_uses_work_area_on_exposed_sides() {
        let monitor = MonitorRect {
            x: 0.0,
            y: 0.0,
            width: 1920.0,
            height: 1080.0,
            id: None,
        };
        let work = MonitorRect {
            x: 0.0,
            y: 40.0,
            width: 1920.0,
            height: 1040.0,
            id: None,
        };
        let region = drag_region(monitor, work, &[], (900.0, 100.0));
        assert_eq!(region.bounds, work);
        assert_eq!(region.edge_mask, EdgeMask::ALL);
    }

    #[test]
    fn invalid_drag_region_inputs_return_finite_fallback_bounds() {
        let monitor = MonitorRect {
            x: -100.0,
            y: 20.0,
            width: 800.0,
            height: 600.0,
            id: None,
        };
        let invalid_work = MonitorRect {
            width: f64::NAN,
            ..monitor
        };
        let fallback = drag_region(monitor, invalid_work, &[], (0.0, 0.0));
        assert_eq!(fallback.bounds, monitor);
        assert_eq!(fallback.edge_mask, EdgeMask::ALL);

        let work = MonitorRect {
            x: 0.0,
            y: 0.0,
            width: 640.0,
            height: 480.0,
            id: None,
        };
        let invalid_monitor = MonitorRect {
            width: 0.0,
            ..monitor
        };
        let fallback = drag_region(invalid_monitor, work, &[], (0.0, 0.0));
        assert_eq!(fallback.bounds, work);

        let fallback = drag_region(invalid_monitor, invalid_work, &[], (0.0, 0.0));
        assert_eq!(fallback.bounds.x, 0.0);
        assert_eq!(fallback.bounds.y, 0.0);
        assert_eq!(fallback.bounds.width, 0.0);
        assert_eq!(fallback.bounds.height, 0.0);
    }

    #[test]
    fn both_inner_edges_preserve_the_resting_gap() {
        let left = rest_axis(MIN + 1.0, MIN, MAX);
        let right = rest_axis(MAX - 1.0, MIN, MAX);
        assert!(left >= MIN + EDGE_REST_GAP);
        assert!(right <= MAX - EDGE_REST_GAP);
        assert!((left + right - MIN - MAX).abs() < 1e-9);
    }

    /// The resting map only ever moves a position away from an edge, never
    /// toward one, and never past the middle of the work area.
    #[test]
    fn the_resting_map_only_pushes_inward() {
        let mut previous = f64::NEG_INFINITY;
        for step in 0..=2000 {
            let pos = MIN + DIM * step as f64 / 2000.0;
            let rested = rest_axis(pos, MIN, MAX);
            assert!(rested >= previous, "the resting map reversed at {pos}");
            assert!(
                (rested - pos).abs() <= EDGE_REST_GAP + 1e-12,
                "the resting map moved {pos} by more than the gap, to {rested}"
            );
            assert!(
                (MIN + EDGE_REST_GAP - 1e-12..=MAX - EDGE_REST_GAP + 1e-12).contains(&rested),
                "the resting map left the resting range at {pos}: {rested}"
            );
            previous = rested;
        }
    }

    /// The map depends on position alone, so walking toward the edge and back
    /// returns every position to the value it had on the way in. A map that
    /// also read speed failed this: the same pointer position resolved to two
    /// different origins depending on how fast the pointer got there, which is
    /// what let a held pill drift away from a stationary pointer.
    #[test]
    fn the_map_round_trips_without_reading_history() {
        let step = DIM / 400.0;
        let positions: Vec<f64> = (0..=400).map(|i| MIN + step * f64::from(i)).collect();
        let forwards: Vec<f64> = positions
            .iter()
            .map(|&pos| rest_axis(pos, MIN, MAX))
            .collect();
        let backwards: Vec<f64> = positions
            .iter()
            .rev()
            .map(|&pos| rest_axis(pos, MIN, MAX))
            .collect();
        let reversed: Vec<f64> = backwards.iter().rev().copied().collect();
        assert_eq!(forwards, reversed, "the same position mapped two ways");
    }

    #[test]
    fn the_resting_line_holds_at_every_size() {
        for width in [24.0, 25.0, 300.0, 1080.0, 1920.0, 4320.0] {
            // A width too narrow to hold two lines keeps the hard clamp. A
            // width that fits them exactly has room, and both lines meet at the
            // middle, so the pill rests there whatever it is dragged to.
            let fits = width >= 2.0 * EDGE_REST_GAP;
            let expected_at_edge = if fits { EDGE_REST_GAP } else { 0.0 };
            assert_eq!(
                rest_axis(0.0, 0.0, width),
                expected_at_edge,
                "width {width}"
            );
            assert_eq!(
                rest_axis(width, 0.0, width),
                if fits { width - EDGE_REST_GAP } else { width },
                "width {width}"
            );
            assert_eq!(
                rest_axis(width * 0.5, 0.0, width),
                width * 0.5,
                "the middle of a {width}px axis must track the hand"
            );
        }
    }

    #[test]
    fn right_edge_mirrors_left() {
        for offset in [0.0, 1.0, 4.0, 20.0, 60.0, 300.0] {
            let from_left = rest_axis(MIN + offset, MIN, MAX) - MIN;
            let from_right = MAX - rest_axis(MAX - offset, MIN, MAX);
            assert!(
                (from_left - from_right).abs() < 1e-9,
                "left {from_left} and right {from_right} do not mirror at {offset}"
            );
        }
    }

    #[test]
    fn tiny_work_area_falls_back_to_hard_clamp() {
        assert_eq!(rest_axis(20.0, 0.0, 20.0), 20.0);
        assert_eq!(rest_axis_between_edges(20.0, 0.0, 20.0, true, false), 20.0);
    }

    #[test]
    fn garbage_input_returns_position_untouched() {
        assert!(rest_axis(f64::NAN, MIN, MAX).is_nan());
        assert_eq!(rest_axis(100.0, f64::NAN, MAX), 100.0);
        assert_eq!(rest_axis(100.0, MIN, f64::INFINITY), 100.0);
    }

    #[test]
    fn point_rests_corners_per_axis() {
        let (x, y) = rest_point(
            0.0,
            0.0,
            (MIN, MIN, MAX, MAX),
            Some(EdgeWork::all(DIM, DIM)),
        );
        assert_eq!((x, y), (MIN + EDGE_REST_GAP, MIN + EDGE_REST_GAP));
        let (x, y) = rest_point(
            500.0,
            500.0,
            (MIN, MIN, MAX, MAX),
            Some(EdgeWork::all(DIM, DIM)),
        );
        assert_eq!((x, y), (500.0, 500.0));
    }

    #[test]
    fn point_without_work_size_is_identity() {
        assert_eq!(rest_point(4.0, 4.0, (MIN, MIN, MAX, MAX), None), (4.0, 4.0));
        let dead = EdgeWork::all(0.0, DIM);
        assert_eq!(
            rest_point(4.0, 4.0, (MIN, MIN, MAX, MAX), Some(dead)),
            (4.0, 4.0)
        );
    }

    /// A work area narrower than the pill hands the resting map reversed
    /// bounds. `f64::clamp` panics on those, so the axis has to collapse to
    /// the near edge instead of asking it.
    #[test]
    fn reversed_bounds_collapse_instead_of_panicking() {
        assert!(rest_axis(5.0, 100.0, 50.0).is_finite());
        assert!(rest_axis(5.0, 100.0, 50.0) <= 100.0);
    }

    /// One exposed side in a work area with no room for the line still has to
    /// come back finite and inside the work area, rather than pushing the pill
    /// past the far edge to honour a line it cannot reach.
    #[test]
    fn one_exposed_side_in_a_narrow_work_area_stays_inside() {
        let rested = rest_axis_between_edges(3.0, 0.0, 8.0, true, false);
        assert!((0.0..=8.0).contains(&rested), "the axis left the work area");
        // The line cannot exist in an 8px work area, so the axis keeps the
        // position it came in with instead of being shoved to the far edge to
        // honour a line it cannot reach.
        assert!(
            rested < 7.0,
            "the axis was shoved to the far edge for a line that cannot fit"
        );
    }
}
