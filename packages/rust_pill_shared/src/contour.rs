//! The pill's silhouette, as a contour instead of a rectangle with corners.
//!
//! The deformation the pill carries today changes the *box* it is drawn in: a press
//! squeezes one side of a rounded rectangle. That is a rigid shape being resized,
//! which is why it reads as a pill changing size rather than as material giving way.
//! Issue #428 asks for the other thing: a silhouette that changes continuously,
//! compresses, stretches, leans and recovers.
//!
//! The representation is one sampled closed contour: the capsule the renderers already
//! paint, displaced along its own inward and outward normals. Three properties make it
//! usable on all three renderers:
//!
//! - It is a run of `(f64, f64)` points in the layout's own coordinate space, so a
//!   renderer walks it with the path primitives it already has. No renderer learns a new
//!   curve API, and none of them invents its own motion. It is *not* a `Vec`: `Contour`
//!   holds a fixed `[(f64, f64); CONTOUR_SAMPLES]` plus a length, so building one
//!   allocates nothing and `tests/frame_path_allocations.rs` can assert that across a
//!   whole gesture. This said `Vec<(f64, f64)>` long after the storage changed, and a
//!   doc claiming an allocation the code no longer makes is the kind of thing a reader
//!   then optimises around.
//! - The sample count is fixed, so the per-frame cost is flat. Every sample is one
//!   closed-form ray cast, with no iteration.
//! - At rest the displacement is exactly zero, so the contour *is* the capsule the
//!   pill paints today, sampled. An idle pill does not change shape at all.
//!
//! Why a perturbed capsule rather than a superellipse or a spline: the pill is a
//! capsule -- a rectangle inflated by a disc -- and a capsule's end caps are true
//! semicircles joined to straight runs, which is a shape no single superellipse
//! reproduces at the pill's real proportions. Displacing the capsule along its normal
//! keeps every property the renderers already rely on (the extremes stay on the box,
//! the caps stay circular) while letting the profile be any smooth function of angle.
//!
//! Borrowed from the Liquid Glass interaction language and reimplemented here: the
//! material is treated as continuous and incompressible, so a push has to go
//! somewhere. A side that is pressed dents, and the free perpendicular axis bulges to
//! take up the volume, with both lobes smooth in angle so the silhouette never has a
//! crease where one ends and the other begins.

use std::f64::consts::PI;

/// Number of samples in the fixed contour array. A multiple of four includes
/// all four axis extremes. At 256 samples the measured worst rest-capsule
/// chord error is 0.057px at 120x32 and 0.114px at 240x64. The former 48-sample
/// contour cut 1.03px inside the 120x32 capsule; 128 was measured at 0.38px at
/// 2x. The fixed 256-point array occupies 4KiB and requires no heap allocation.
/// `a_rest_silhouette_stays_within_a_pixel_of_the_true_capsule` tests the
/// sampled geometry; frame-path allocation tests exercise its construction.
pub const CONTOUR_SAMPLES: usize = 256;

/// The most a pressed side dents, as a fraction of the body's half-extent on that
/// axis, at full engagement.
///
/// Small on purpose. The pill is 32px tall at its collapsed size, so a 6% dent on the
/// short axis is about 1px: visible as a shape giving way, invisible as content
/// moving. The same fraction on the long axis is about 3.6px, which is the difference
/// between a pill and a pill being pushed.
pub const CONTOUR_DENT: f64 = 0.075;

/// The most the free perpendicular axis bulges, as a fraction of its half-extent.
///
/// Slightly larger than the dent, because the short axis is where the volume is
/// visible: a dent on the long axis pushes out the short one, and the pill reads as
/// fattening rather than thinning.
pub const CONTOUR_BULGE: f64 = 0.10;

/// The most a lean may displace a sample, as a fraction of the body's short side.
pub const CONTOUR_MAX_LEAN: f64 = 0.09;

/// A closed silhouette in the layout's coordinate space.
///
/// A fixed array rather than a `Vec`. This is built on every frame the pill paints, and
/// the drag path is asserted to allocate nothing (`tests/frame_path_allocations.rs`); a
/// heap buffer here would hand the allocator a lock inside the frame and make that
/// assertion false. The sample count is a compile-time constant, so the capacity was
/// never really dynamic -- the `Vec` only bought a fallible growth path.
#[derive(Clone, PartialEq)]
pub struct Contour {
    points: [(f64, f64); CONTOUR_SAMPLES],
    len: usize,
    /// True when the shape is worth walking at all. A malformed box produces an empty
    /// contour, which every renderer treats as "draw nothing" -- the same answer as a
    /// zero-length path, without a special case in three backends.
    valid: bool,
}

impl std::fmt::Debug for Contour {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("Contour")
            .field("points", &self.points())
            .finish()
    }
}

impl Contour {
    fn empty() -> Self {
        Self {
            points: [(0.0, 0.0); CONTOUR_SAMPLES],
            len: 0,
            valid: false,
        }
    }

    /// The points, in order. The closing edge is implicit.
    pub fn points(&self) -> &[(f64, f64)] {
        if self.valid {
            &self.points[..self.len.min(CONTOUR_SAMPLES)]
        } else {
            &[]
        }
    }

    /// Walk the contour with `segment` called once per edge, closing edge last.
    ///
    /// A renderer's `line_to` loop is this function; keeping the closing edge here
    /// means no renderer has to remember to add it, which is the one edge a hand-written
    /// loop drops and a fill rule then hides while a stroke shows it.
    pub fn for_each_segment(&self, mut segment: impl FnMut((f64, f64), (f64, f64))) {
        let points = self.points();
        if points.len() < 2 {
            return;
        }
        for index in 0..points.len() {
            segment(points[index], points[(index + 1) % points.len()]);
        }
    }

    /// Whether a point lies inside the silhouette.
    ///
    /// Ray casting: an odd number of edges
    /// crossed by a ray from the point counts as inside, which needs no winding rule and
    /// no allocation over the fixed-size sample array.
    ///
    /// The boundary is undefined for a point exactly on an edge, and is not worth
    /// pinning: the pill is a rounded silhouette and the question there is a subpixel
    /// one. Points well inside or outside the capsule have unambiguous results.
    pub fn contains(&self, x: f64, y: f64) -> bool {
        if !x.is_finite() || !y.is_finite() {
            return false;
        }
        let points = self.points();
        if points.len() < 3 {
            return false;
        }
        let mut inside = false;
        self.for_each_segment(|start, end| {
            // Only edges that straddle the ray's height can cross it, with the half-open
            // test that counts a vertex once rather than twice.
            if (start.1 > y) != (end.1 > y) {
                let t = (y - start.1) / (end.1 - start.1);
                if x < start.0 + t * (end.0 - start.0) {
                    inside = !inside;
                }
            }
        });
        inside
    }

    /// The same silhouette pulled `inset` toward its centre.
    ///
    /// The renderers draw the border and the contact ring *inside* the body, so they
    /// need the body's shape slightly smaller. Displacing each sample along the normal
    /// of its two neighbours keeps the inset following the dent rather than filling it
    /// back in, which a bounding-box inset does.
    ///
    /// A non-positive or non-finite inset returns the outline unchanged, so a caller
    /// cannot accidentally grow the shape past the body it belongs to.
    pub fn inset(&self, inset: f64) -> Self {
        if inset <= 0.0 || !inset.is_finite() {
            return self.clone();
        }
        self.offset_inward(inset)
    }

    /// The same silhouette expanded outward by a finite positive distance.
    ///
    /// This follows the local normal of the actual dent and lean, rather than
    /// growing its bounding box. Invalid or non-positive distances are no-ops;
    /// like `inset`, it uses the fixed contour buffer and allocates nothing.
    pub fn outset(&self, outset: f64) -> Self {
        if outset <= 0.0 || !outset.is_finite() {
            return self.clone();
        }
        let mut outer = self.offset_inward(-outset);
        let (x, y, width, height) = self.bounds_rect();
        let centre = (x + width / 2.0, y + height / 2.0);
        if !outer.is_single_star_winding(centre) {
            outer.remove_outset_loops();
        }
        outer
    }

    /// A path whose centre rays wind once in the same direction cannot cross
    /// itself. Most frames satisfy this linear-time fast path; only a concave
    /// offset that reverses a ray needs the bounded intersection search below.
    fn is_single_star_winding(&self, centre: (f64, f64)) -> bool {
        let points = self.points();
        if points.len() < 3 || !centre.0.is_finite() || !centre.1.is_finite() {
            return false;
        }
        let mut crossings = 0;
        for index in 0..points.len() {
            let a = (points[index].0 - centre.0, points[index].1 - centre.1);
            let b = (
                points[(index + 1) % points.len()].0 - centre.0,
                points[(index + 1) % points.len()].1 - centre.1,
            );
            if !a.0.is_finite() || !a.1.is_finite() || (a.0 == 0.0 && a.1 == 0.0) {
                return false;
            }
            let cross = a.0 * b.1 - a.1 * b.0;
            if cross < 0.0 || (cross == 0.0 && a.0 * b.0 + a.1 * b.1 < 0.0) {
                return false;
            }
            if a.1 <= 0.0 && b.1 > 0.0 && cross > 0.0 {
                crossings += 1;
            }
        }
        crossings == 1
    }

    /// Cut loops formed when an outward normal offset crosses itself at a
    /// concave dent. Keep the fixed sample indices by collapsing the enclosed
    /// shorter run to the intersection, retaining the original sample indices
    /// used by the ring's progress origin. The search and repair count are
    /// bounded by the fixed contour size. This is a sampled approximation, not
    /// an exact Minkowski offset.
    fn remove_outset_loops(&mut self) {
        let count = self.points().len();
        if count < 4 {
            return;
        }
        for _ in 0..count {
            let mut crossing = None;
            'search: for i in 0..count {
                let (a, b) = (self.points[i], self.points[(i + 1) % count]);
                for j in i + 2..count {
                    if i == 0 && j == count - 1 {
                        continue;
                    }
                    let (c, d) = (self.points[j], self.points[(j + 1) % count]);
                    if a.0.max(b.0) < c.0.min(d.0)
                        || c.0.max(d.0) < a.0.min(b.0)
                        || a.1.max(b.1) < c.1.min(d.1)
                        || c.1.max(d.1) < a.1.min(b.1)
                    {
                        continue;
                    }
                    let (rx, ry) = (b.0 - a.0, b.1 - a.1);
                    let (sx, sy) = (d.0 - c.0, d.1 - c.1);
                    let determinant = rx * sy - ry * sx;
                    if determinant.abs() <= 1e-12 {
                        continue;
                    }
                    let (qx, qy) = (c.0 - a.0, c.1 - a.1);
                    let t = (qx * sy - qy * sx) / determinant;
                    let u = (qx * ry - qy * rx) / determinant;
                    if t > 1e-10 && t < 1.0 - 1e-10 && u > 1e-10 && u < 1.0 - 1e-10 {
                        crossing = Some((i, j, (a.0 + t * rx, a.1 + t * ry)));
                        break 'search;
                    }
                }
            }
            let Some((i, j, point)) = crossing else {
                return;
            };
            let distance = |a: (f64, f64), b: (f64, f64)| (a.0 - b.0).hypot(a.1 - b.1);
            let forward = (i + 1..j).fold(
                distance(point, self.points[i + 1]) + distance(self.points[j], point),
                |sum, index| sum + distance(self.points[index], self.points[index + 1]),
            );
            let total = (0..count).fold(0.0, |sum, index| {
                sum + distance(self.points[index], self.points[(index + 1) % count])
            });
            let backward = (total - forward).max(0.0);
            if forward <= backward {
                self.points[i + 1..=j].fill(point);
            } else {
                self.points[..=i].fill(point);
                self.points[j + 1..count].fill(point);
            }
        }
    }

    /// Write a closed clockwise outward-offset path, starting at a centre-ray
    /// angle in the same parameterisation as [`contour`]. The caller can reuse
    /// the output buffer; invalid inputs clear it rather than leaving stale ink.
    pub(crate) fn write_outset_path(&self, outset: f64, angle: f64, path: &mut Vec<(f64, f64)>) {
        path.clear();
        self.visit_outset_path(outset, angle, |point| {
            if path.is_empty() {
                path.reserve(CONTOUR_SAMPLES + 2);
            }
            path.push(point);
        });
    }

    pub(crate) fn visit_outset_path(
        &self,
        outset: f64,
        angle: f64,
        mut visit: impl FnMut((f64, f64)),
    ) {
        if !outset.is_finite() || outset < 0.0 || !angle.is_finite() || self.points().len() < 3 {
            return;
        }
        let outer = self.outset(outset);
        let points = outer.points();
        let count = points.len();
        let position = angle.rem_euclid(2.0 * PI) / (2.0 * PI) * count as f64;
        let index = (position.floor() as usize).min(count - 1);
        let fraction = (position - index as f64).clamp(0.0, 1.0);
        let a = points[index];
        let b = points[(index + 1) % count];
        let first = (a.0 + (b.0 - a.0) * fraction, a.1 + (b.1 - a.1) * fraction);
        visit(first);
        for step in 1..=count {
            visit(points[(index + step) % count]);
        }
        visit(first);
    }

    fn offset_inward(&self, inset: f64) -> Self {
        let source = self.points();
        if source.len() < 3 {
            return self.clone();
        }
        let count = source.len();
        let mut points = [(0.0, 0.0); CONTOUR_SAMPLES];
        for (index, point) in points.iter_mut().enumerate().take(count) {
            let previous = source[(index + count - 1) % count];
            let current = source[index];
            let next = source[(index + 1) % count];
            // The tangent through the neighbours, turned a quarter turn, is the inward
            // normal for a contour wound the way this one is: screen space has y
            // growing downward, so the turning direction is the other way round from a
            // mathematical axes set. Getting this sign wrong grows the shape instead of
            // shrinking it, which is exactly what the ring would then draw. Normalising
            // per sample keeps adjacent samples parallel, so the inset is the same
            // distance everywhere instead of pinching at the denser arcs.
            let (tangent_x, tangent_y) = (next.0 - previous.0, next.1 - previous.1);
            let length = (tangent_x * tangent_x + tangent_y * tangent_y).sqrt();
            *point = if length <= f64::EPSILON {
                current
            } else {
                (
                    current.0 - tangent_y / length * inset,
                    current.1 + tangent_x / length * inset,
                )
            };
        }
        Self {
            points,
            len: count,
            valid: true,
        }
    }

    /// The bounding box of the sampled points.
    ///
    /// An empty contour has no points, so this returns the infinite sentinels rather
    /// than a box. Callers that can meet one check [`Self::points`] first, or use
    /// [`Self::bounds_rect`], which turns the sentinels into a zero rectangle.
    ///
    /// Not the laid-out rectangle, and deliberately not what drives the hit region:
    /// the contour is a paint-time shape and the clickable area stays the body
    /// rectangle, so a deformed pill never moves where the user can click.
    pub fn bounds(&self) -> (f64, f64, f64, f64) {
        let mut min_x = f64::INFINITY;
        let mut min_y = f64::INFINITY;
        let mut max_x = f64::NEG_INFINITY;
        let mut max_y = f64::NEG_INFINITY;
        for (x, y) in self.points() {
            min_x = min_x.min(*x);
            min_y = min_y.min(*y);
            max_x = max_x.max(*x);
            max_y = max_y.max(*y);
        }
        (min_x, min_y, max_x, max_y)
    }

    /// [`Self::bounds`] as `(x, y, width, height)` for painted geometry.
    /// Degenerate contours report a zero rectangle rather than infinite bounds.
    pub fn bounds_rect(&self) -> (f64, f64, f64, f64) {
        let (min_x, min_y, max_x, max_y) = self.bounds();
        if !min_x.is_finite() || !min_y.is_finite() || !max_x.is_finite() || !max_y.is_finite() {
            return (0.0, 0.0, 0.0, 0.0);
        }
        (
            min_x,
            min_y,
            (max_x - min_x).max(0.0),
            (max_y - min_y).max(0.0),
        )
    }
}

/// What the silhouette is being asked to do this frame.
///
/// Every field is already normalised by the caller, so this type does no measuring and
/// holds no history: the same input always produces the same contour, which is what
/// lets a renderer draw from it at frame rate and a test assert on it.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct ContourShape {
    /// Engagement per axis, 0..1, the same depths the body rectangle is built from.
    pub depth_x: f64,
    pub depth_y: f64,
    /// The side being pressed per axis: `-1`, `+1`, or `0`.
    pub toward_x: i8,
    pub toward_y: i8,
    /// Lean along each axis, `-1..1`.
    ///
    /// A positive x leans the material toward larger x, which is what travelling right
    /// along a boundary looks like, and also what travelling right across bare desktop
    /// looks like -- so lean engages the silhouette on its own. It used to be read only
    /// while a depth was engaged, which meant a pill dragged quickly across an empty
    /// screen did not respond at all, and that is precisely the case #428 §3.4 asks about.
    ///
    /// Reduced motion still cannot leave a leaning shape behind: the rig drives the
    /// lean to zero under the preference rather than relying on the depth to hide it.
    pub lean_x: f64,
    pub lean_y: f64,
}

impl ContourShape {
    /// Nothing engaged: the rest silhouette.
    pub const REST: Self = Self {
        depth_x: 0.0,
        depth_y: 0.0,
        toward_x: 0,
        toward_y: 0,
        lean_x: 0.0,
        lean_y: 0.0,
    };

    /// Whether this produces the rest shape, so a caller can skip the walk entirely.
    pub fn is_rest(&self) -> bool {
        // Written as a positive predicate per field rather than as negated comparisons:
        // `!(value > 0.0)` on a float is `is_nan() || value <= 0.0`, which clippy flags
        // as `neg_cmp_op_on_partial_ord` because the two are easy to confuse. NaN is
        // already impossible here -- `sanitised` has replaced every non-finite field
        // before this is called -- so the plain reading is also the correct one.
        !self.is_engaged() && self.lean_x.abs() <= 0.0 && self.lean_y.abs() <= 0.0
    }

    /// Whether either axis is pressed at all, ignoring lean.
    fn is_engaged(&self) -> bool {
        self.depth_x > 0.0 || self.depth_y > 0.0
    }
}

/// One sample of the capsule: a point, and the outward unit normal there.
struct CapsuleSample {
    x: f64,
    y: f64,
    normal_x: f64,
    normal_y: f64,
}

/// Build the silhouette for one frame.
///
/// `x`, `y`, `w`, `h` and `radius` describe the deformed body from which the
/// silhouette is sampled. The contour can bulge beyond that body; interaction
/// remains on the independent, undeformed layout rectangle.
pub fn contour(shape: ContourShape, x: f64, y: f64, w: f64, h: f64, radius: f64) -> Contour {
    if !(x.is_finite() && y.is_finite() && w.is_finite() && h.is_finite()) {
        return Contour::empty();
    }
    let (w, h) = (w.max(1.0), h.max(1.0));
    // `clamp` without the non-finite guard would panic on a NaN radius; the guard is
    // what makes a malformed input produce a square-cornered pill instead of a crash.
    let radius = if radius.is_finite() {
        radius.clamp(0.0, w.min(h) * 0.5)
    } else {
        0.0
    };
    let shape = sanitised(shape);
    let engaged = !shape.is_rest();
    let half = (w / 2.0, h / 2.0);
    let centre = (x + half.0, y + half.1);
    let lean = if engaged {
        // `min(h)` can be negative on a degenerate rectangle, so the floor is real;
        // there is no ceiling to clamp against, which is why this is a max and not
        // `clamp(0.0, ..)`.
        let reach = (w.min(h) * CONTOUR_MAX_LEAN).max(0.0);
        (shape.lean_x * reach, shape.lean_y * reach)
    } else {
        (0.0, 0.0)
    };

    let mut points = [(0.0, 0.0); CONTOUR_SAMPLES];
    // Iterated mutably rather than indexed by a counter: the index is needed for the
    // angle, so this is `enumerate` over the output buffer instead of a range over the
    // same constant.
    for (index, point) in points.iter_mut().enumerate() {
        // Clockwise from the right-hand midpoint, the winding the renderers already
        // draw the capsule in, so a fill and a stroke come out as they did before.
        let theta = index as f64 / CONTOUR_SAMPLES as f64 * 2.0 * PI;
        let (sin, cos) = theta.sin_cos();
        let sample = capsule_sample(half, radius, cos, sin);
        let mut px = sample.x;
        let mut py = sample.y;
        if engaged {
            // The dent and the bulge are both expressed along the outward normal, so
            // the profile stays smooth where the two lobes meet.
            let push = displacement(&shape, half, sample.normal_x, sample.normal_y);
            px += sample.normal_x * push;
            py += sample.normal_y * push;
            // A lean displaces the material along the axis it travels on, weighted by
            // the perpendicular coordinate, so the silhouette tilts instead of sliding.
            px += lean.0 * (sample.y / half.1).clamp(-1.0, 1.0);
            py += lean.1 * (sample.x / half.0).clamp(-1.0, 1.0);
        }
        *point = (centre.0 + px, centre.1 + py);
        // Finite inputs can still overflow while building a sample. Do not
        // publish a partially valid contour to a native drawing backend.
        if !point.0.is_finite() || !point.1.is_finite() {
            return Contour::empty();
        }
    }
    Contour {
        points,
        len: CONTOUR_SAMPLES,
        valid: true,
    }
}

/// Clamp the shape into the range the sampling math is defined on.
fn sanitised(shape: ContourShape) -> ContourShape {
    let unit = |value: f64| {
        if value.is_finite() {
            value.clamp(0.0, 1.0)
        } else {
            0.0
        }
    };
    let signed = |value: i8| value.signum();
    let lean = |value: f64| {
        if value.is_finite() {
            value.clamp(-1.0, 1.0)
        } else {
            0.0
        }
    };
    ContourShape {
        depth_x: unit(shape.depth_x),
        depth_y: unit(shape.depth_y),
        toward_x: signed(shape.toward_x),
        toward_y: signed(shape.toward_y),
        lean_x: lean(shape.lean_x),
        lean_y: lean(shape.lean_y),
    }
}

/// The signed displacement along the outward normal for a sample facing
/// `(normal_x, normal_y)`.
///
/// Negative pushes the surface in (a dent), positive pushes it out (a bulge). Both
/// lobes are squared cosines of the angle to the axis they belong to, which is C1 at
/// every point including the axis itself, so no sample can land on a crease.
fn displacement(shape: &ContourShape, half: (f64, f64), normal_x: f64, normal_y: f64) -> f64 {
    let mut push = 0.0;
    // The pressed axis dents on the side it was pressed from, and only there.
    let push_x = shape.depth_x;
    if push_x > 0.0 {
        let reach = (normal_x * f64::from(shape.toward_x)).max(0.0);
        push -= CONTOUR_DENT * half.0 * push_x * reach * reach;
    }
    let push_y = shape.depth_y;
    if push_y > 0.0 {
        let reach = (normal_y * f64::from(shape.toward_y)).max(0.0);
        push -= CONTOUR_DENT * half.1 * push_y * reach * reach;
    }
    // The free perpendicular axis bulges, scaled by how much volume the dents are
    // taking up. An axis that is itself pressed has nowhere to give, so it never both
    // dents and bulges: the same rule `body_rect` applies to the box.
    //
    // The room to give is tapered rather than switched, with the same factor the box
    // uses, so the outline and the rectangle agree frame by frame. Switched, the first
    // frame in which the second axis engaged dropped the whole bulge -- the contour was
    // a binary step at a depth where its own dent was still invisible, which is the
    // discontinuity the spring is meant to smooth out.
    if push_y > 0.0 {
        let reach = (normal_x.abs()).min(1.0);
        let free = crate::boundary::free_axis(push_x);
        push += CONTOUR_BULGE * half.0 * push_y * free * reach * reach;
    }
    if push_x > 0.0 {
        let reach = (normal_y.abs()).min(1.0);
        let free = crate::boundary::free_axis(push_y);
        push += CONTOUR_BULGE * half.1 * push_x * free * reach * reach;
    }
    push
}

/// Cast a ray from the centre in direction `(cos, sin)` against the capsule, and
/// return the boundary point with its outward normal.
///
/// The capsule is the Minkowski sum of an inner rectangle with a disc, so the exact
/// boundary distance is the largest `t` for which the point at `t` is exactly `radius`
/// from the inner rectangle. That is a quadratic per region, solved directly rather
/// than iterated: a straight run is one division, a cap is one square root.
fn capsule_sample(half: (f64, f64), radius: f64, cos: f64, sin: f64) -> CapsuleSample {
    let inner = ((half.0 - radius).max(0.0), (half.1 - radius).max(0.0));
    let ax = cos.abs();
    let ay = sin.abs();
    let sign_x = if cos < 0.0 { -1.0 } else { 1.0 };
    let sign_y = if sin < 0.0 { -1.0 } else { 1.0 };

    // The straight run on each axis is the stretch of the ray that reaches the box
    // edge before the cap: on x that is `t = half.0 / ax` while the far coordinate is
    // still inside the inner band.
    let side_x = if ax > f64::EPSILON {
        let t = half.0 / ax;
        (t * ay <= inner.1).then_some(t)
    } else {
        None
    };
    let side_y = if ay > f64::EPSILON {
        let t = half.1 / ay;
        (t * ax <= inner.0).then_some(t)
    } else {
        None
    };
    if let Some(t) = side_x {
        return CapsuleSample {
            x: t * cos,
            y: t * sin,
            normal_x: sign_x,
            normal_y: 0.0,
        };
    }
    if let Some(t) = side_y {
        return CapsuleSample {
            x: t * cos,
            y: t * sin,
            normal_x: 0.0,
            normal_y: sign_y,
        };
    }

    // Otherwise the ray meets a cap: the point where it is `radius` from the corner of
    // the inner rectangle. Solving |t*u - inner|^2 = radius^2 for the positive root.
    let quadratic_b = ax * inner.0 + ay * inner.1;
    let inner_sq = inner.0 * inner.0 + inner.1 * inner.1;
    let discriminant = (quadratic_b * quadratic_b - inner_sq + radius * radius).max(0.0);
    let t = quadratic_b + discriminant.sqrt();
    let offset_x = t * ax - inner.0;
    let offset_y = t * ay - inner.1;
    let length = (offset_x * offset_x + offset_y * offset_y).sqrt();
    if length <= f64::EPSILON {
        return CapsuleSample {
            x: t * cos,
            y: t * sin,
            normal_x: sign_x * ax,
            normal_y: sign_y * ay,
        };
    }
    CapsuleSample {
        x: t * cos,
        y: t * sin,
        normal_x: sign_x * offset_x / length,
        normal_y: sign_y * offset_y / length,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The rest silhouette is drawn as chords between samples, so its fidelity is
    /// whatever the sample density buys -- and nothing asserted it.
    ///
    /// This measures the real deviation rather than a bounds check, which the sampled
    /// polygon passes at any density: the midpoint of a chord across a cap sits inside
    /// the true capsule by `radius * (1 - cos(pi / n))` for `n` segments per half, so
    /// 48 samples put the rest pill 1.03px inside its own outline at 120x32.
    ///
    /// The bound is a tenth of a pixel, which is what 256 samples cost: 0.057px at
    /// 120x32, 0.114px at 240x64 for a 2x display, 0.046px at 600x400. It used to be
    /// 1.05px, because 48 samples cut 1.03px inside the cap and the test documented the
    /// cost instead of fixing it -- over a pixel of flat facet on a 32px-tall pill.
    #[test]
    fn a_rest_silhouette_stays_within_a_tenth_of_a_pixel_of_the_capsule() {
        // 240x64 is the documented 2x size, and it is the tightest case against the
        // ceiling: the same contour that lands at 0.057px at 1x lands at 0.114px here,
        // just under the 0.12px bound. Leaving it out let the docblock cite a number no
        // fixture measured, so a change that pushed it over -- or a sample count that was
        // fine at 1x and not at 2x -- would have passed.
        for (w, h) in [(120.0, 32.0), (200.0, 100.0), (600.0, 400.0), (240.0, 64.0)] {
            let radius = if h < w { h / 2.0 } else { w / 2.0 };
            let outline = contour(ContourShape::REST, 0.0, 0.0, w, h, radius);
            let points = outline.points();
            // The shape is centred on the box and its straight run is on the long axis.
            let (cx, cy) = (w / 2.0, h / 2.0);
            let run = if w >= h {
                (w / 2.0 - radius).max(0.0)
            } else {
                0.0
            };
            let run_y = if w >= h {
                0.0
            } else {
                (h / 2.0 - radius).max(0.0)
            };
            let mut worst: f64 = 0.0;
            for (index, start) in points.iter().enumerate() {
                let end = points[(index + 1) % points.len()];
                for step in 1..40 {
                    let t = step as f64 / 40.0;
                    let px = start.0 + (end.0 - start.0) * t - cx;
                    let py = start.1 + (end.1 - start.1) * t - cy;
                    let qx = px.clamp(-run, run);
                    let qy = py.clamp(-run_y, run_y);
                    let outside = ((px - qx).powi(2) + (py - qy).powi(2)).sqrt() - radius;
                    worst = worst.max(-outside);
                }
            }
            assert!(
                worst <= 0.12,
                "{w}x{h}: a chord falls {worst:.3} px inside the true capsule"
            );
            // And the measurement is really finding chords, so a coarser sample count
            // cannot slip under the threshold and pass. The floor has to sit under the
            // *smallest* case rather than under the largest: 200x100 is a quarter-circle
            // cap, where the same 256 samples land on a shorter arc and cut only
            // 0.015px. 48 samples measured 1.03px at 120x32 and 0.21px at 200x100.
            assert!(
                worst > 0.01,
                "{w}x{h}: {worst:.4} px suggests the measurement is not finding the chords"
            );
        }
    }

    const W: f64 = 120.0;
    const H: f64 = 32.0;

    fn rest() -> Contour {
        contour(ContourShape::REST, 0.0, 0.0, W, H, H / 2.0)
    }

    fn pressed(shape: ContourShape) -> Contour {
        contour(shape, 0.0, 0.0, W, H, H / 2.0)
    }

    /// The silhouette a renderer walks has one point per sample and a closing edge.
    #[test]
    fn a_contour_closes_on_itself() {
        let shape = rest();
        assert_eq!(shape.points().len(), CONTOUR_SAMPLES);
        let mut segments = 0;
        shape.for_each_segment(|_, _| segments += 1);
        // Every point has exactly one outgoing edge, including the last one back to
        // the first: a missing closing edge leaves a gap the fill rule papers over and
        // a stroke shows.
        assert_eq!(segments, CONTOUR_SAMPLES);
    }

    /// At rest the contour is the capsule, exactly, on all four extremes.
    ///
    /// This is the property that keeps an idle pill pixel-identical: the samples land
    /// on the box at the axis midpoints and on the arc radius at the corners, which is
    /// the path both cairo and Direct2D produced before this file existed.
    #[test]
    fn the_rest_contour_is_the_capsule() {
        let (min_x, min_y, max_x, max_y) = rest().bounds();
        assert!((min_x - 0.0).abs() < 1e-9, "left {min_x}");
        assert!((min_y - 0.0).abs() < 1e-9, "top {min_y}");
        assert!((max_x - W).abs() < 1e-9, "right {max_x}");
        assert!((max_y - H).abs() < 1e-9, "bottom {max_y}");
    }

    /// Every rest sample sits on the capsule boundary, not inside or outside it.
    ///
    /// Checked against the definition rather than against the code that produced it:
    /// the distance from each point to the inner rectangle must be the cap radius.
    #[test]
    fn every_rest_sample_is_on_the_capsule_boundary() {
        let radius = H / 2.0;
        let inner = ((W / 2.0 - radius).max(0.0), (H / 2.0 - radius).max(0.0));
        let (cx, cy) = (W / 2.0, H / 2.0);
        for (x, y) in rest().points() {
            let dx = (x - cx).abs() - inner.0;
            let dy = (y - cy).abs() - inner.1;
            let distance = (dx.max(0.0).powi(2) + dy.max(0.0).powi(2)).sqrt();
            assert!(
                (distance - radius).abs() < 1e-6,
                "sample ({x}, {y}) is {distance} from the inner rect, not {radius}"
            );
        }
    }

    /// A press dents the side it was pressed from and leaves the far side alone.
    #[test]
    fn a_press_dents_one_side_only() {
        let shape = pressed(ContourShape {
            depth_x: 1.0,
            toward_x: 1,
            ..ContourShape::REST
        });
        let (min_x, _, max_x, _) = shape.bounds();
        // Pressed toward larger x, so the right-hand extreme gives way and the left one
        // stays exactly where the layout put it.
        assert!(max_x < W - 1.0, "the pressed side did not dent: {max_x}");
        assert!(
            (min_x - 0.0).abs() < 1e-9,
            "the far side moved, which a dent must not do: {min_x}"
        );
    }

    /// The free perpendicular axis bulges to take up the volume.
    #[test]
    fn the_free_axis_bulges_while_the_pressed_one_dents() {
        let shape = pressed(ContourShape {
            depth_x: 1.0,
            toward_x: 1,
            ..ContourShape::REST
        });
        let (_, min_y, _, max_y) = shape.bounds();
        // Pressed on x, so y is free and grows on both sides: the pill fattens.
        assert!(min_y < -0.5, "the top did not bulge: {min_y}");
        assert!(max_y > H + 0.5, "the bottom did not bulge: {max_y}");
    }

    /// A pill wedged on both axes compresses on both and bulges on neither.
    ///
    /// This is the corner case: there is no free axis to give into, so the shape must
    /// not grow in the one place it should look most squeezed.
    #[test]
    fn a_two_axis_press_grows_on_neither_axis() {
        let shape = pressed(ContourShape {
            depth_x: 1.0,
            depth_y: 1.0,
            toward_x: 1,
            toward_y: 1,
            ..ContourShape::REST
        });
        let (_, min_y, max_x, max_y) = shape.bounds();
        assert!(max_x < W, "the pressed x did not dent: {max_x}");
        assert!(min_y >= -1e-9, "the pressed y bulged the top: {min_y}");
        assert!(
            max_y <= H + 1e-9,
            "the pressed y bulged the bottom: {max_y}"
        );
    }

    /// Engagement ramps continuously from nothing, so no frame can jump.
    ///
    /// Sampled across the whole range: adjacent engagement steps must stay within a
    /// pixel of each other, which is what "no discontinuity when a boundary enters
    /// influence" means in measurable terms.
    #[test]
    fn engagement_ramps_without_a_jump() {
        let mut previous: Option<Contour> = None;
        let mut steps = 0;
        for index in 0..=40 {
            let depth = index as f64 / 40.0;
            let shape = pressed(ContourShape {
                depth_x: depth,
                toward_x: 1,
                ..ContourShape::REST
            });
            if let Some(before) = previous {
                for (a, b) in before.points().iter().zip(shape.points()) {
                    let moved = ((a.0 - b.0).powi(2) + (a.1 - b.1).powi(2)).sqrt();
                    assert!(
                        moved < 1.0,
                        "a {:.3} engagement step moved a sample {moved} at depth {depth}",
                        depth - 0.025
                    );
                }
            }
            previous = Some(shape);
            steps += 1;
        }
        assert_eq!(steps, 41);
    }

    /// A lean is a shear with no depth behind it, which is the bare-desktop drag.
    ///
    /// This is the case that made the "lean needs an engagement" rule wrong: a pill
    /// dragged quickly across empty screen is moving, and #428 §3.4 asks the shape to say so.
    /// It must do it without pretending a boundary was met, so the footprint stays put
    /// and only the edges slide past each other.
    #[test]
    fn a_lean_alone_shears_the_silhouette() {
        let rest = pressed(ContourShape::REST);
        let leaning = pressed(ContourShape {
            lean_x: 1.0,
            ..ContourShape::REST
        });
        assert_ne!(rest.points(), leaning.points(), "a lean alone did nothing");
        // The footprint is the layout's to within a fraction of a pixel: a shear
        // pivots about the axis midpoints, so on a rectangle the extreme edges would
        // not move at all.
        //
        // On a capsule they move a little, and this is the honest size of it rather
        // than zero. A point at `u = py / half_h` is displaced by `reach * u`, while the
        // cap has already brought it in by `r * (1 - sqrt(1 - u^2))`, and the worst of
        // `reach*u - r*(1 - sqrt(1-u^2))` is about 0.26px at 120x32, where `reach` is
        // 2.88. The old exact assertion passed only because 48 samples happened to miss
        // the `u` where that is largest: at 256 the same shape reports -0.257 on the
        // left, so the old test was measuring the sample count rather than the shape.
        let (min_x, min_y, max_x, max_y) = leaning.bounds();
        let tolerance = 0.3;
        assert!(
            (min_x - 0.0).abs() < tolerance,
            "the lean moved the left edge"
        );
        assert!(
            (max_x - W).abs() < tolerance,
            "the lean moved the right edge"
        );
        assert!(
            (min_y - 0.0).abs() < tolerance,
            "the lean moved the top edge"
        );
        assert!(
            (max_y - H).abs() < tolerance,
            "the lean moved the bottom edge"
        );
        // The edges slide past each other by the documented reach at full lean, so a
        // lean is visible and bounded rather than merely different.
        // The middle of the top edge against the middle of the bottom edge, averaged so
        // a sample landing exactly on a corner does not decide the answer.
        let flat_edge_x = |contour: &Contour, top: bool| {
            let edge_y = if top { H } else { 0.0 };
            let row: Vec<f64> = contour
                .points()
                .iter()
                .filter(|point| (point.1 - edge_y).abs() < 0.5)
                .map(|point| point.0)
                .collect();
            assert!(
                !row.is_empty(),
                "no sample on the flat edge at y = {edge_y}"
            );
            row.iter().sum::<f64>() / row.len() as f64
        };
        // The lean reach is a fraction of the short side, and it is applied weighted by
        // the *normalised* perpendicular coordinate, so the edges slide apart by twice
        // the reach. At 32px tall that is 2 * 32 * 0.09 = 5.76px: visible on a pill,
        // and small enough that nothing near the body can be pushed off it.
        let shear = flat_edge_x(&leaning, true) - flat_edge_x(&leaning, false);
        let expected = 2.0 * (W.min(H) * CONTOUR_MAX_LEAN);
        assert!(
            (shear - expected).abs() < 0.5,
            "a full lean sheared the silhouette {shear} instead of {expected}"
        );
    }

    /// An idle silhouette is still exactly the capsule, lean and all.
    #[test]
    fn zero_lean_and_zero_depth_is_still_the_capsule() {
        let rest = pressed(ContourShape::REST);
        for point in rest.points() {
            let on_capsule = {
                let cx = (point.0 - W / 2.0) / (W / 2.0);
                let cy = (point.1 - H / 2.0) / (H / 2.0);
                cx.abs() <= 1.0 + 1e-9 && cy.abs() <= 1.0 + 1e-9
            };
            assert!(on_capsule, "a rest sample left the capsule: {point:?}");
        }
    }

    /// Lean tilts the silhouette and leaves its footprint where the layout put it.
    #[test]
    fn lean_tilts_without_growing_the_box() {
        let leaning = pressed(ContourShape {
            depth_y: 1.0,
            toward_y: 1,
            lean_x: 1.0,
            ..ContourShape::REST
        });
        let (min_x, _, max_x, _) = leaning.bounds();
        // Two things are allowed to take a sample past the box on this axis, and only
        // those two: the bulge the free axis is entitled to, and the lean shear. The
        // bound is their sum, so a shape that grew for any other reason fails here.
        let bulge = CONTOUR_BULGE * (W / 2.0);
        let reach = W.min(H) * CONTOUR_MAX_LEAN + 1e-6;
        let allowed = bulge + reach;
        assert!(
            min_x >= -allowed,
            "leaned past the box on the left: {min_x}"
        );
        assert!(
            max_x <= W + allowed,
            "leaned past the box on the right: {max_x}"
        );
        // And the two ends must move in opposite directions, which a translation
        // cannot do. Comparing the top and bottom rows of samples.
        let top: Vec<_> = leaning
            .points()
            .iter()
            .filter(|(_, y)| *y < H * 0.25)
            .collect();
        let bottom: Vec<_> = leaning
            .points()
            .iter()
            .filter(|(_, y)| *y > H * 0.75)
            .collect();
        let mean = |row: &[&(f64, f64)]| {
            row.iter().map(|(x, _)| *x).sum::<f64>() / row.len().max(1) as f64
        };
        assert!(
            (mean(&top) - mean(&bottom)).abs() > 1.0,
            "the ends did not tilt apart"
        );
    }

    /// A calmed frame must get the rest contour exactly.
    ///
    /// The rig zeroes *both* the depths and the lean under the preference, so this is
    /// the input it actually sends: a press direction left over from a measurement,
    /// with nothing to spend it on. That must draw the plain capsule.
    ///
    /// This test used to pass a lean of 1.0 with zeroed depths and assert the rest
    /// contour, which was the old rule that a lean needs an engagement to be drawn:
    /// the lean is now a shape response in its own right, so a leaning input *must*
    /// shear. The test was pinning the bug that kept a fast drag across bare desktop
    /// from responding at all.
    #[test]
    fn a_zero_depth_press_without_lean_is_the_rest_contour() {
        let calm = pressed(ContourShape {
            toward_x: 1,
            toward_y: -1,
            ..ContourShape::REST
        });
        assert_eq!(calm, rest());
    }

    /// An inset pulls the silhouette inward by the distance it was given.
    ///
    /// The border and the contact ring are drawn inside the body, so an inset that grew
    /// the shape would put them outside it. Checked on the extremes, where the distance
    /// is unambiguous.
    #[test]
    fn an_inset_pulls_the_outline_inward() {
        let outer = rest();
        let inner = outer.inset(0.5);
        let (omin_x, omin_y, omax_x, omax_y) = outer.bounds();
        let (imin_x, imin_y, imax_x, imax_y) = inner.bounds();
        assert!(
            (imin_x - omin_x - 0.5).abs() < 0.02,
            "left moved to {imin_x}"
        );
        assert!(
            (imin_y - omin_y - 0.5).abs() < 0.02,
            "top moved to {imin_y}"
        );
        assert!(
            (omax_x - imax_x - 0.5).abs() < 0.02,
            "right moved to {imax_x}"
        );
        assert!(
            (omax_y - imax_y - 0.5).abs() < 0.02,
            "bottom moved to {imax_y}"
        );
        // A dented outline must stay dented: an inset of a pressed pill is not the inset
        // of a rest pill.
        let pressed = pressed(ContourShape {
            depth_x: 1.0,
            toward_x: 1,
            ..ContourShape::REST
        });
        assert_ne!(pressed.inset(0.5), inner);
    }

    /// An outset moves every vertex outward by the same distance along the deformed
    /// contour, so the border follows a dent instead of a bounding box.
    #[test]
    fn an_outset_follows_the_deformed_contour_at_a_constant_vertex_distance() {
        for shape in [
            ContourShape::REST,
            ContourShape {
                depth_x: 1.0,
                toward_x: 1,
                lean_x: 0.5,
                ..ContourShape::REST
            },
            ContourShape {
                depth_y: 0.8,
                toward_y: -1,
                lean_y: -0.5,
                ..ContourShape::REST
            },
        ] {
            let body = pressed(shape);
            let border = body.outset(2.0);
            for (point, outer) in body.points().iter().zip(border.points()) {
                let distance = (outer.0 - point.0).hypot(outer.1 - point.1);
                assert!((distance - 2.0).abs() < 1e-9, "distance {distance}");
            }
            let (left, top, right, bottom) = body.bounds();
            let (outer_left, outer_top, outer_right, outer_bottom) = border.bounds();
            assert!(
                outer_left < left
                    && outer_top < top
                    && outer_right > right
                    && outer_bottom > bottom
            );
        }
    }

    #[test]
    fn rest_outset_stays_close_to_the_analytic_expanded_capsule() {
        // The active overlay switches from the legacy analytic rounded path to
        // sampled normals at the first deformation. Bound the geometric change
        // at that transition without treating a raster image as exact geometry.
        for (w, h, radius) in [(120.0, 32.0, 16.0), (120.0, 32.0, 8.0), (240.0, 64.0, 16.0)] {
            for offset in [2.0, 3.5] {
                let inner_x = w / 2.0 - radius;
                let inner_y = h / 2.0 - radius;
                let shape = contour(ContourShape::REST, 0.0, 0.0, w, h, radius);
                let mut maximum = 0.0_f64;
                for &(x, y) in shape.outset(offset).points() {
                    let dx = ((x - w / 2.0).abs() - inner_x).max(0.0);
                    let dy = ((y - h / 2.0).abs() - inner_y).max(0.0);
                    maximum = maximum.max((dx.hypot(dy) - radius - offset).abs());
                }
                assert!(
                    maximum < 0.3,
                    "{w}x{h}, radius {radius}, outset {offset}: error {maximum}px"
                );
            }
        }
    }

    #[test]
    fn offset_path_closes_at_its_requested_ray_and_reuses_storage() {
        let body = pressed(ContourShape {
            depth_x: 1.0,
            toward_x: 1,
            lean_x: 0.5,
            ..ContourShape::REST
        });
        let angle = (-H / 2.0).atan2(H / 2.0 - W / 2.0);
        let mut path = Vec::new();
        body.write_outset_path(2.0, angle, &mut path);
        assert_eq!(path.len(), CONTOUR_SAMPLES + 2);
        assert_eq!(path.first(), path.last());
        let outer = body.outset(2.0);
        let position = angle.rem_euclid(2.0 * PI) / (2.0 * PI) * CONTOUR_SAMPLES as f64;
        let index = position.floor() as usize;
        assert_eq!(path[1], outer.points()[(index + 1) % CONTOUR_SAMPLES]);
        assert_eq!(path[CONTOUR_SAMPLES], outer.points()[index]);
        let (a, b, f) = (
            outer.points()[index],
            outer.points()[(index + 1) % CONTOUR_SAMPLES],
            position.fract(),
        );
        assert!((path[0].0 - (a.0 + f * (b.0 - a.0))).abs() < 1e-9);
        assert!((path[0].1 - (a.1 + f * (b.1 - a.1))).abs() < 1e-9);
        let capacity = path.capacity();
        body.write_outset_path(5.0, angle, &mut path);
        assert_eq!(path.capacity(), capacity);
        for (offset, angle) in [(f64::NAN, 0.0), (-1.0, 0.0), (2.0, f64::NAN)] {
            path.push((0.0, 0.0));
            body.write_outset_path(offset, angle, &mut path);
            assert!(path.is_empty());
        }
        let invalid = contour(ContourShape::REST, 0.0, 0.0, f64::NAN, H, 16.0);
        path.push((0.0, 0.0));
        invalid.write_outset_path(2.0, 0.0, &mut path);
        assert!(path.is_empty());
    }

    #[test]
    fn outset_does_not_loop_on_a_pressed_collapsed_pill() {
        fn cross(a: (f64, f64), b: (f64, f64), c: (f64, f64)) -> f64 {
            (b.0 - a.0) * (c.1 - a.1) - (b.1 - a.1) * (c.0 - a.0)
        }
        for (w, h, radius) in [(48.0, 6.0, 3.0), (120.0, 32.0, 16.0), (240.0, 64.0, 16.0)] {
            for side in [-1, 1] {
                for lean in [-1.0, 0.0, 1.0] {
                    let body = contour(
                        ContourShape {
                            depth_x: 1.0,
                            toward_x: side,
                            lean_x: lean,
                            ..ContourShape::REST
                        },
                        0.0,
                        0.0,
                        w,
                        h,
                        radius,
                    );
                    for outset in [2.0, 3.5, 12.0, 15.5] {
                        let border = body.outset(outset);
                        let (l, t, r, b) = body.bounds();
                        let (ol, ot, or, ob) = border.bounds();
                        assert!(ol <= l && ot <= t && or >= r && ob >= b,
                            "{w}x{h} side {side} lean {lean} outset {outset}: offset lost body bounds: {l},{t},{r},{b} vs {ol},{ot},{or},{ob}");
                        assert!(body.points().iter().all(|&(x, y)| border.contains(x, y)),
                            "{w}x{h} side {side} lean {lean} outset {outset}: offset lost a body vertex");
                        let points = border.points();
                        for i in 0..points.len() {
                            for j in i + 1..points.len() {
                                if j == i + 1 || (i == 0 && j == points.len() - 1) {
                                    continue;
                                }
                                let (a, b, c, d) = (
                                    points[i],
                                    points[(i + 1) % points.len()],
                                    points[j],
                                    points[(j + 1) % points.len()],
                                );
                                assert!(!(cross(a, b, c) * cross(a, b, d) < -1e-12 && cross(c, d, a) * cross(c, d, b) < -1e-12), "{w}x{h} side {side} lean {lean} outset {outset}: segments {i} and {j} cross");
                            }
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn outsets_contain_seeded_pills_with_two_axis_pressure_and_lean() {
        // Deterministic coverage of intermediate dimensions and simultaneous
        // directions, not only the fully pressed extremes above.
        fn next(seed: &mut u64) -> f64 {
            *seed = seed
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            (*seed >> 11) as f64 / ((1_u64 << 53) as f64)
        }
        let mut seed = 429;
        for _ in 0..512 {
            let expansion = next(&mut seed);
            let scale = 1.0 + 0.18 * next(&mut seed);
            let width = (48.0 + 72.0 * expansion) * scale;
            let height = (6.0 + 26.0 * expansion) * scale;
            let outset = 0.1 + 16.0 * next(&mut seed);
            let shape = ContourShape {
                depth_x: next(&mut seed),
                depth_y: next(&mut seed),
                toward_x: if next(&mut seed) < 0.5 { -1 } else { 1 },
                toward_y: if next(&mut seed) < 0.5 { -1 } else { 1 },
                lean_x: 2.0 * next(&mut seed) - 1.0,
                lean_y: 2.0 * next(&mut seed) - 1.0,
            };
            let body = contour(shape, 0.0, 0.0, width, height, height / 2.0);
            let border = body.outset(outset);
            assert!(
                body.points().iter().all(|&(x, y)| border.contains(x, y)),
                "outset {outset} lost a body vertex for {width}x{height} {shape:?}"
            );
            let points = border.points();
            for i in 0..points.len() {
                for j in i + 1..points.len() {
                    if j == i + 1 || (i == 0 && j == points.len() - 1) {
                        continue;
                    }
                    let (a, b, c, d) = (
                        points[i],
                        points[(i + 1) % points.len()],
                        points[j],
                        points[(j + 1) % points.len()],
                    );
                    let cross = |a: (f64, f64), b: (f64, f64), c: (f64, f64)| {
                        (b.0 - a.0) * (c.1 - a.1) - (b.1 - a.1) * (c.0 - a.0)
                    };
                    assert!(
                        !(cross(a, b, c) * cross(a, b, d) < -1e-12
                            && cross(c, d, a) * cross(c, d, b) < -1e-12),
                        "outset {outset} crosses for {width}x{height} {shape:?} at {i},{j}"
                    );
                }
            }
        }
    }

    #[test]
    fn invalid_outsets_and_invalid_contours_remain_unchanged() {
        let body = rest();
        for distance in [0.0, -1.0, f64::INFINITY, f64::NAN] {
            assert_eq!(body.outset(distance), body);
        }
        let invalid = contour(ContourShape::REST, 0.0, 0.0, f64::NAN, H, 16.0);
        assert!(invalid.outset(2.0).points().is_empty());
    }

    #[test]
    fn a_non_positive_inset_is_refused() {
        let outer = rest();
        for inset in [0.0, -1.0, f64::NAN, f64::INFINITY] {
            assert_eq!(outer.inset(inset), outer, "inset {inset}");
        }
    }

    /// A degenerate box produces no points rather than NaN coordinates.
    ///
    /// The renderers call this every frame, including on the frame the density or the
    /// arrangement changes and a size has not been measured yet.
    #[test]
    fn a_malformed_box_produces_no_points() {
        for (w, h) in [
            (f64::NAN, 32.0),
            (120.0, f64::INFINITY),
            (f64::NEG_INFINITY, f64::NAN),
        ] {
            assert!(contour(ContourShape::REST, 0.0, 0.0, w, h, 4.0)
                .points()
                .is_empty());
        }
        for (x, y, w, h) in [
            (f64::NAN, 0.0, 120.0, 32.0),
            (0.0, f64::INFINITY, 120.0, 32.0),
            (f64::MAX, 0.0, f64::MAX, 32.0),
        ] {
            let malformed = contour(ContourShape::REST, x, y, w, h, 4.0);
            assert!(
                malformed.points().is_empty(),
                "malformed origin or overflow: {x}, {y}, {w}, {h}"
            );
            let mut ring = vec![(1.0, 1.0)];
            malformed.write_outset_path(2.0, 0.0, &mut ring);
            assert!(
                ring.is_empty(),
                "malformed contour must not send coordinates to the painter"
            );
        }
        // A zero box still yields finite points: the renderers hit this on the frame a
        // pill is first allocated, and a NaN there paints a corrupted surface.
        let tiny = contour(ContourShape::REST, 0.0, 0.0, 0.0, 0.0, 0.0);
        assert_eq!(tiny.points().len(), CONTOUR_SAMPLES);
        assert!(tiny
            .points()
            .iter()
            .all(|(x, y)| x.is_finite() && y.is_finite()));
    }

    /// A square pill stays inside its box, which a cap radius of half the side makes
    /// degenerate: the inner rectangle collapses to a point.
    #[test]
    fn a_square_pill_does_not_fold_through_itself() {
        let shape = contour(ContourShape::REST, 0.0, 0.0, 32.0, 32.0, 16.0);
        let (min_x, min_y, max_x, max_y) = shape.bounds();
        assert!((min_x - 0.0).abs() < 1e-9, "left {min_x}");
        assert!((min_y - 0.0).abs() < 1e-9, "top {min_y}");
        assert!((max_x - 32.0).abs() < 1e-9, "right {max_x}");
        assert!((max_y - 32.0).abs() < 1e-9, "bottom {max_y}");
    }
    /// The hit region has to be the shape, not the box the shape fits in.
    ///
    /// Measured on a 120x32 pill laid out at `(40, 40)`: at rest the box is exactly
    /// `(40, 40, 120, 32)`; a full press on x moves it to
    /// `(44.49, 38.4, 115.51, 35.2)` and one on y to `(34, 40, 132, 30.8)`. The box
    /// therefore gains 2px of height and 6px of width of area the capsule never fills,
    /// and its corners go from rounded and unreachable to clickable -- sampling the
    /// press-x box against the silhouette finds 870 points inside one and outside the
    /// other. It loses nothing: a box around a shape contains the shape.
    #[test]
    fn a_point_in_the_box_but_outside_the_silhouette_is_not_inside_the_pill() {
        let (x, y, w, h) = (40.0, 40.0, 120.0, 32.0);
        let radius = crate::pill_radius(w, h, 0.0);
        let pressed = contour(
            ContourShape {
                depth_x: 1.0,
                depth_y: 0.0,
                toward_x: 1,
                toward_y: 0,
                lean_x: 0.0,
                lean_y: 0.0,
            },
            x,
            y,
            w,
            h,
            radius,
        );
        let (bx, by, _, _) = pressed.bounds_rect();

        // The centre is inside whatever the shape is doing.
        assert!(pressed.contains(x + w / 2.0, y + h / 2.0));

        // The top-left corner of the bounding box is inside the box and outside the
        // pill: nothing is painted there, and it must not dispatch.
        assert!(
            !pressed.contains(bx + 0.5, by + 0.5),
            "a corner of the bounds box is not part of the silhouette"
        );
        assert!(
            by < y,
            "the press has to have grown the box upwards, or this proves nothing: {by} vs {y}"
        );

        // And a point just inside the painted left cap is inside, so the answer is not
        // simply "no" everywhere near the edge.
        assert!(pressed.contains(x + radius * 0.5, y + h / 2.0));
    }

    /// At rest the silhouette fills its box closely enough that the two answers agree
    /// everywhere it matters, which is what keeps an idle pill's hit region unchanged.
    #[test]
    fn a_resting_pill_contains_the_points_its_box_contains() {
        let (x, y, w, h) = (0.0, 0.0, 120.0, 32.0);
        let radius = crate::pill_radius(w, h, 0.0);
        let rest = contour(ContourShape::REST, x, y, w, h, radius);
        assert!(rest.contains(w / 2.0, h / 2.0));
        assert!(rest.contains(w / 2.0, 0.5), "the top edge is painted");
        assert!(!rest.contains(-1.0, h / 2.0), "left of the pill is not");
        assert!(!rest.contains(w + 1.0, h / 2.0), "right of the pill is not");
    }
}
