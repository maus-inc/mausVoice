//! Edge repulsion shared by the three pill renderers.
//!
//! Each monitor edge owns an activation band [`EDGE_BAND_FRACTION`] of the
//! work area deep. Outside the band the pill tracks 1:1; inside, a cubic ease
//! pulls it toward a [`EDGE_REST_GAP`] resting line. Matching slope at the
//! band boundary makes entry invisible, and monotonicity prevents reversal
//! or rebound.
//!
//! The ease is a pure function of distance, never of speed, and not an
//! integrator, so it is frame-rate independent by construction: no substeps,
//! stall clamping, or snap thresholds. The field used to compress its pull on
//! a fast fling, keyed to the pointer's speed. That made the map depend on
//! history rather than position, and two defects followed. A held pill crept
//! inward on its own the moment the sample ring's velocity estimate decayed,
//! up to `EDGE_REST_GAP` away from a pointer that had not moved, so the grab
//! point slid out from under the cursor. A slow drag and a fast fling to the
//! same pointer position also landed the pill in two different places. Both
//! break the contract that the pill follows the pointer, so the resistance is
//! distance only and every approach to the same point now maps to one origin.
//!
//! Easing runs on the window origin against bounds already adjusted for the
//! visible pill footprint; an origin on a bound places the pill edge at the
//! work-area edge without footprint math here. During a drag, adjacent-monitor
//! seams replace only the connected edge's work-area bound with a center-
//! crossing plane. Other exposed edges keep their work-area limits, so a
//! side-by-side crossing cannot escape past a top or bottom panel. Releasing
//! ends the seam exception: settling uses work-area bounds and returns the
//! pill fully on-screen.

/// Band depth as a fraction of the work-area dimension on that axis.
pub const EDGE_BAND_FRACTION: f64 = 0.05;
/// Resting gap from each work-area edge, in logical pixels. Wherever the ease
/// is active it pulls the window no closer than this, so the visible pill keeps
/// its distance from the screen boundary at every approach speed. A work area
/// too small to hold a band falls back to the hard clamp, which can reach the
/// edge, and that fallback is the one case this gap does not describe.
pub const EDGE_REST_GAP: f64 = 12.0;
const MONITOR_SEAM_TOLERANCE: f64 = 1.0;

/// Work-area size in the platform's drag space. The band is a fraction of
/// these; non-finite or non-positive dimensions disable the ease and leave
/// the existing hard clamp in charge.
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

impl EdgeMask {
    pub const ALL: Self = Self {
        left: true,
        right: true,
        top: true,
        bottom: true,
    };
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

/// Ease one axis toward its resting line. `pos` is the clamped window origin,
/// `min`/`max` the drag bounds, and `dim` the work-area size on this axis.
/// Returns a position inside `[min, max]`.
pub fn ease_axis(pos: f64, min: f64, max: f64, dim: f64) -> f64 {
    ease_axis_between_edges(pos, min, max, dim, true, true)
}

fn ease_axis_between_edges(
    pos: f64,
    min: f64,
    max: f64,
    dim: f64,
    ease_min: bool,
    ease_max: bool,
) -> f64 {
    if !pos.is_finite() || !min.is_finite() || !max.is_finite() {
        return pos;
    }
    let span = (max - min).max(0.0);
    let band = dim * EDGE_BAND_FRACTION;
    if !band.is_finite() || band <= EDGE_REST_GAP || band * 2.0 >= span {
        return pos;
    }
    let from_min = pos - min;
    let from_max = max - pos;
    let eased = match (ease_min, ease_max) {
        (true, true) if from_min < from_max => ease_side(pos, min, band, -1.0),
        (true, true) => ease_side(pos, max, band, 1.0),
        (true, false) => ease_side(pos, min, band, -1.0),
        (false, true) => ease_side(pos, max, band, 1.0),
        (false, false) => pos,
    };
    eased.clamp(min, min + span)
}

/// Ease against one edge. `edge` is the bounds value on that side, `dir` is
/// -1 for the minimum edge and +1 for the maximum edge.
fn ease_side(pos: f64, edge: f64, band: f64, dir: f64) -> f64 {
    // `dir` points out of the work area, so `e` is the distance inside either
    // edge band.
    let e = (edge - pos) * dir;
    if e < 0.0 || e >= band {
        return pos;
    }
    let rise = band - EDGE_REST_GAP;
    let transition = band.min(3.0 * rise);
    let start = band - transition;
    let s = ((e - start) / transition).clamp(0.0, 1.0);
    let rest =
        EDGE_REST_GAP + (3.0 * rise - transition) * s * s + (transition - 2.0 * rise) * s * s * s;
    edge - dir * rest
}

/// Ease a clamped window origin against the enabled work-area edges.
pub fn ease_point(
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
        ease_axis_between_edges(
            x,
            min_x,
            max_x,
            work.width,
            work.edges.left,
            work.edges.right,
        ),
        ease_axis_between_edges(
            y,
            min_y,
            max_y,
            work.height,
            work.edges.top,
            work.edges.bottom,
        ),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    const MIN: f64 = 0.0;
    const MAX: f64 = 1920.0;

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
    const BAND: f64 = DIM * EDGE_BAND_FRACTION;

    #[test]
    fn outside_the_band_tracks_raw() {
        assert_eq!(
            ease_axis(MIN + BAND + 50.0, MIN, MAX, DIM),
            MIN + BAND + 50.0
        );
        assert_eq!(ease_axis(MIN + BAND, MIN, MAX, DIM), MIN + BAND);
    }

    #[test]
    fn at_the_edge_rests_on_the_gap_line() {
        assert_eq!(ease_axis(MIN, MIN, MAX, DIM), MIN + EDGE_REST_GAP);
    }

    #[test]
    fn disabled_edge_remains_direct_while_the_opposite_edge_still_resists() {
        let x = ease_axis_between_edges(1.0, 0.0, MAX, DIM, false, true);
        assert_eq!(x, 1.0);
        let right = ease_axis_between_edges(MAX - 1.0, 0.0, MAX, DIM, false, true);
        assert!(right <= MAX - EDGE_REST_GAP && right > MAX - BAND);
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
        let point = ease_point(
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
        let (eased_x, eased_y) = ease_point(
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
    fn both_inner_edge_bands_preserve_the_resting_gap() {
        let left = ease_axis(MIN + 1.0, MIN, MAX, DIM);
        let right = ease_axis(MAX - 1.0, MIN, MAX, DIM);
        assert!(left >= MIN + EDGE_REST_GAP);
        assert!(right <= MAX - EDGE_REST_GAP);
        assert!((left + right - MIN - MAX).abs() < 1e-9);
        assert_eq!(ease_side(MIN - 1.0, MIN, BAND, -1.0), MIN - 1.0);
        assert_eq!(ease_side(MAX + 1.0, MAX, BAND, 1.0), MAX + 1.0);
    }

    #[test]
    fn ease_is_monotone_across_the_band() {
        let mut last = f64::NEG_INFINITY;
        for step in 0..=200 {
            let pos = MIN + BAND * step as f64 / 200.0;
            let eased = ease_axis(pos, MIN, MAX, DIM);
            assert!(eased >= last, "ease reversed at {pos}");
            assert!(
                (MIN..=MIN + BAND).contains(&eased),
                "ease left the band at {pos}"
            );
            last = eased;
        }
    }

    /// The map depends on position alone, so walking into the band and back out
    /// returns every position to the value it had on the way in. A map that
    /// also read speed failed this: the same pointer position resolved to two
    /// different origins depending on how fast the pointer got there, which is
    /// what let a held pill drift away from a stationary pointer.
    #[test]
    fn the_map_round_trips_without_reading_history() {
        let step = BAND / 400.0;
        let inward: Vec<f64> = (0..=400)
            .map(|i| ease_axis(MIN + BAND - step * f64::from(i), MIN, MAX, DIM))
            .collect();
        let outward: Vec<f64> = (0..=400)
            .rev()
            .map(|i| ease_axis(MIN + BAND - step * f64::from(i), MIN, MAX, DIM))
            .collect();
        let reversed: Vec<f64> = inward.iter().rev().copied().collect();
        assert_eq!(outward, reversed, "the same position mapped two ways");
    }

    /// The force cap, stated as the invariants the field guarantees. Inside the
    /// band the pill never resolves closer to the edge than the resting gap and
    /// never beyond the band boundary, and the pull displaces it by the band
    /// depth at most, which is five percent of the axis and not an unbounded
    /// inverse-distance term. This holds on every work-area size the renderers
    /// can report, which is what keeps a corner, where two bands overlap, from
    /// compounding the two pulls into a larger shove.
    #[test]
    fn the_ease_stays_inside_its_floor_and_band_at_every_size() {
        for dim in [241.0, 260.0, 300.0, 1080.0, 1920.0, 4320.0] {
            let band = dim * EDGE_BAND_FRACTION;
            let mut step = 0;
            while step <= 400 {
                let pos = band * f64::from(step) / 400.0;
                let eased = ease_axis(pos, 0.0, dim, dim);
                assert!(
                    (eased - pos).abs() <= band + 1e-9,
                    "dim {dim}, position {pos}: eased to {eased}, past the band cap"
                );
                assert!(
                    (EDGE_REST_GAP - 1e-9..=band + 1e-9).contains(&eased),
                    "dim {dim}, position {pos}: eased to {eased}, outside the field"
                );
                step += 1;
            }
            assert_eq!(
                ease_axis(dim * 0.5, 0.0, dim, dim),
                dim * 0.5,
                "dim {dim}: the middle of the work area must track raw"
            );
        }
    }

    #[test]
    fn right_edge_mirrors_left() {
        assert_eq!(ease_axis(MAX, MIN, MAX, DIM), MAX - EDGE_REST_GAP);
        assert_eq!(ease_axis(MAX - BAND, MIN, MAX, DIM), MAX - BAND);
        for offset in [1.0, 4.0, 20.0, 60.0] {
            let from_left = ease_axis(MIN + offset, MIN, MAX, DIM) - MIN;
            let from_right = MAX - ease_axis(MAX - offset, MIN, MAX, DIM);
            assert!(
                (from_left - from_right).abs() < 1e-9,
                "left {from_left} and right {from_right} do not mirror at {offset}"
            );
        }
    }

    /// Both edges land on the resting line at the boundary and nowhere closer.
    /// The pill keeps `EDGE_REST_GAP` from the work-area edge however hard the
    /// pointer is pushed past it, which is the force cap the field exists for.
    #[test]
    fn both_edges_stop_at_the_resting_line() {
        for (edge, overshoot) in [(MIN, -80.0), (MAX, 80.0)] {
            for position in [edge, edge + overshoot * 0.25, edge + overshoot] {
                let eased = ease_axis(position.clamp(MIN, MAX), MIN, MAX, DIM);
                let expected = if edge == MIN {
                    MIN + EDGE_REST_GAP
                } else {
                    MAX - EDGE_REST_GAP
                };
                assert!(
                    (eased - expected).abs() < 1e-9,
                    "position {position} eased to {eased}, expected {expected}"
                );
            }
        }
    }

    #[test]
    fn band_boundary_joins_raw_tracking_with_unit_slope() {
        let epsilon = 0.0001;
        for dim in [260.0, 300.0, 1920.0] {
            let band = dim * EDGE_BAND_FRACTION;
            let left = (ease_axis(band, 0.0, dim, dim) - ease_axis(band - epsilon, 0.0, dim, dim))
                / epsilon;
            let right = (ease_axis(dim - band + epsilon, 0.0, dim, dim)
                - ease_axis(dim - band, 0.0, dim, dim))
                / epsilon;
            assert!(
                (left - 1.0).abs() < 0.001,
                "left slope {left}, dimension {dim}"
            );
            assert!(
                (right - 1.0).abs() < 0.001,
                "right slope {right}, dimension {dim}"
            );
        }
    }

    #[test]
    fn narrow_bands_stay_monotone_and_keep_the_resting_gap() {
        for dim in [241.0, 260.0, 300.0, 359.0] {
            let band = dim * EDGE_BAND_FRACTION;
            let mut previous = EDGE_REST_GAP;
            for i in 0..=1000 {
                let result = ease_axis(band * i as f64 / 1000.0, 0.0, dim, dim);
                assert!(result >= previous - 1e-9);
                assert!(result >= EDGE_REST_GAP - 1e-9 && result <= band + 1e-9);
                previous = result;
            }
        }
    }

    #[test]
    fn tiny_work_area_falls_back_to_hard_clamp() {
        assert_eq!(ease_axis(100.0, 0.0, 200.0, 200.0), 100.0);
    }

    #[test]
    fn garbage_input_returns_position_untouched() {
        assert!(ease_axis(f64::NAN, MIN, MAX, DIM).is_nan());
        assert_eq!(ease_axis(100.0, MIN, MAX, f64::NAN), 100.0);
        assert_eq!(ease_axis(100.0, MIN, MAX, 0.0), 100.0);
        assert_eq!(ease_axis(100.0, MIN, MAX, -50.0), 100.0);
        assert_eq!(ease_axis(100.0, f64::NAN, MAX, DIM), 100.0);
        assert_eq!(ease_axis(100.0, MIN, f64::INFINITY, DIM), 100.0);
    }

    #[test]
    fn point_eases_corners_per_axis() {
        let (x, y) = ease_point(
            0.0,
            0.0,
            (MIN, MIN, MAX, MAX),
            Some(EdgeWork::all(DIM, DIM)),
        );
        assert_eq!((x, y), (MIN + EDGE_REST_GAP, MIN + EDGE_REST_GAP));
        let (x, y) = ease_point(
            500.0,
            500.0,
            (MIN, MIN, MAX, MAX),
            Some(EdgeWork::all(DIM, DIM)),
        );
        assert_eq!((x, y), (500.0, 500.0));
    }

    #[test]
    fn point_without_work_size_is_identity() {
        assert_eq!(ease_point(4.0, 4.0, (MIN, MIN, MAX, MAX), None), (4.0, 4.0));
        let dead = EdgeWork::all(0.0, DIM);
        assert_eq!(
            ease_point(4.0, 4.0, (MIN, MIN, MAX, MAX), Some(dead)),
            (4.0, 4.0)
        );
    }
}
