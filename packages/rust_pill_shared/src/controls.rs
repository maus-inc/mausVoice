//! Where the pause and cancel controls sit around the pill body.
//!
//! Each pill crate paints the same two side controls at the same offsets, so
//! the arithmetic lives here once. The crates keep their own painting and input
//! code -- cairo on Linux, `CGContext` on macOS, Direct2D on Windows -- and all
//! three read the size, the offsets and the fill from this module, so they
//! cannot drift apart on where a control lands or how bright it is.
//!
//! The controls must sit fully outside the pill body: any overlap would let a
//! control's click region swallow presses meant for the pill itself, which is
//! what starts and stops dictation.

/// The empty ring of pill body a control must leave free on its inner edge.
///
/// Zero would place the controls flush against the pill, where a one-pixel
/// rounding difference could let one steal the other's clicks. Small enough
/// that the pair still reads as attached to the pill.
pub const CONTROL_EDGE_GAP: f64 = 6.0;

/// Diameter of the pause/resume and cancel controls, in logical pixels.
///
/// 24 is the pointer target floor in WCAG 2.2 (2.5.8, Target Size Minimum) and
/// the smallest size a circle can carry a glyph and still be hit reliably. The
/// pair used to be 18, which read as two dots beside the pill and asked for
/// more precision than the pill body itself.
pub const CONTROL_SIZE: f64 = 24.0;

const _: () = assert!(
    CONTROL_SIZE >= 24.0,
    "CONTROL_SIZE is below the WCAG 2.5.8 target size minimum"
);

/// Fill brightness of a control at rest, and while the pointer is over it.
///
/// One pair of values for both controls: they are the same class of control, so
/// the pause button and the cancel button used to differ (0.52 against 0.46)
/// for no reason a person could read. Only the glyph tells them apart.
const CONTROL_REST: f64 = 0.52;
const CONTROL_HOVER: f64 = 0.72;

/// Fill alpha for a control, given whether the pointer is over it.
///
/// Hover is feedback the control owes on every platform. Windows tracked the
/// pointer already; Linux and macOS brightened nothing, so the same control
/// answered the hand differently depending on the desktop.
pub fn control_alpha(over: bool) -> f64 {
    if over {
        CONTROL_HOVER
    } else {
        CONTROL_REST
    }
}

/// Top-left corner of the pause/resume control, which sits left of the pill.
///
/// The control is vertically centred on the pill body, so it keeps its optical
/// weight as the pill changes height between states.
pub fn pause_origin(pill_x: f64, pill_y: f64, pill_h: f64, size: f64) -> (f64, f64) {
    let x = pill_x - CONTROL_EDGE_GAP - size;
    let y = pill_y + (pill_h - size) / 2.0;
    (x, y)
}

/// Top-left corner of the cancel control, which sits right of the pill.
///
/// Shares [`pause_origin`]'s vertical centring so both controls read as one row
/// no matter which pill state is showing.
pub fn cancel_origin(pill_x: f64, pill_y: f64, pill_w: f64, pill_h: f64, size: f64) -> (f64, f64) {
    let x = pill_x + pill_w + CONTROL_EDGE_GAP;
    let y = pill_y + (pill_h - size) / 2.0;
    (x, y)
}

#[cfg(test)]
mod tests {
    use super::*;

    const PILL: (f64, f64, f64, f64) = (240.0, 100.0, 120.0, 32.0);
    // The shipped size, not a copy of it, so the case fails if the target
    // ever shrinks back under the floor the module documents.
    const SIZE: f64 = CONTROL_SIZE;

    fn origins() -> ((f64, f64), (f64, f64)) {
        (
            pause_origin(PILL.0, PILL.1, PILL.3, SIZE),
            cancel_origin(PILL.0, PILL.1, PILL.2, PILL.3, SIZE),
        )
    }

    #[test]
    fn controls_sit_outside_the_pill_body() {
        let ((px, _), (cx, _)) = origins();
        assert!(px + SIZE <= PILL.0, "pause overlaps the pill body");
        assert!(cx >= PILL.0 + PILL.2, "cancel overlaps the pill body");
    }

    #[test]
    fn controls_never_overlap_each_other() {
        let ((px, _), (cx, _)) = origins();
        assert!(px + SIZE < cx, "the two controls collide");
    }

    #[test]
    fn both_controls_are_centred_on_the_pill() {
        let ((_, py), (_, cy)) = origins();
        assert_eq!(py, cy, "both controls share a baseline");
        let pill_centre = PILL.1 + PILL.3 / 2.0;
        assert!((py + SIZE / 2.0 - pill_centre).abs() < f64::EPSILON);
    }
}

#[cfg(test)]
mod control_alpha_tests {
    use super::*;

    #[test]
    fn hover_is_brighter_than_rest() {
        let rest = control_alpha(false);
        let hover = control_alpha(true);
        assert_eq!(rest, CONTROL_REST);
        assert_eq!(hover, CONTROL_HOVER);
        assert!(hover > rest);
    }
}

/// Whether a pointer sample lies over a control painted at `(x, y)`.
///
/// The sample arrives in the window's own space and the paint is translated by
/// the canvas offset, so the offset is applied here once instead of in each
/// renderer. A renderer with no offset passes `(0.0, 0.0)`.
pub fn pointer_over_control(
    pointer: Option<(f64, f64)>,
    offset: (f64, f64),
    x: f64,
    y: f64,
    size: f64,
) -> bool {
    let Some((px, py)) = pointer else {
        return false;
    };
    let (ox, oy) = offset;
    crate::window::rect_contains(px - ox, py - oy, x, y, size, size)
}

#[cfg(test)]
mod pointer_over_control_tests {
    use super::*;

    const CONTROL: (f64, f64) = (10.0, 52.0);

    #[test]
    fn a_sample_inside_the_control_answers_true() {
        assert!(pointer_over_control(
            Some((CONTROL.0 + 12.0, CONTROL.1 + 12.0)),
            (0.0, 0.0),
            CONTROL.0,
            CONTROL.1,
            CONTROL_SIZE
        ));
    }

    #[test]
    fn the_canvas_offset_is_applied_before_the_hit_test() {
        // A window whose canvas starts 40 across and 30 down. The control is
        // painted at (60, 94) inside the canvas, so its centre is (72, 106)
        // there and (112, 136) in window coordinates.
        let offset = (40.0, 30.0);
        let painted = (60.0, 94.0);
        let centre_in_window = Some((72.0 + offset.0, 106.0 + offset.1));
        assert!(pointer_over_control(
            centre_in_window,
            offset,
            painted.0,
            painted.1,
            CONTROL_SIZE
        ));
        // The same sample without the offset must miss, or the offset is being
        // ignored and hover lands wherever the window happens to be.
        assert!(!pointer_over_control(
            centre_in_window,
            (0.0, 0.0),
            painted.0,
            painted.1,
            CONTROL_SIZE
        ));
    }

    #[test]
    fn no_sample_yet_is_never_hover() {
        assert!(!pointer_over_control(
            None,
            (0.0, 0.0),
            CONTROL.0,
            CONTROL.1,
            CONTROL_SIZE
        ));
    }
}

/// Whether a point falls inside either side control.
///
/// The draw and input layers both ask this, so hit-testing can never drift
/// away from where the controls are actually painted: both callers work from
/// the same [`pause_origin`] and [`cancel_origin`] this module returns.
pub fn over_side_control(x: f64, y: f64, pill: (f64, f64, f64, f64), size: f64) -> bool {
    let (pill_x, pill_y, pill_w, pill_h) = pill;
    let (px, py) = pause_origin(pill_x, pill_y, pill_h, size);
    let (cx, cy) = cancel_origin(pill_x, pill_y, pill_w, pill_h, size);
    let inside = |ox: f64, oy: f64| x >= ox && x <= ox + size && y >= oy && y <= oy + size;
    inside(px, py) || inside(cx, cy)
}

#[cfg(test)]
mod over_side_control_tests {
    use super::*;

    const PILL: (f64, f64, f64, f64) = (240.0, 100.0, 120.0, 32.0);
    const SIZE: f64 = 18.0;

    #[test]
    fn both_controls_answer_a_click_on_their_centre() {
        let (px, py) = pause_origin(PILL.0, PILL.1, PILL.3, SIZE);
        let (cx, cy) = cancel_origin(PILL.0, PILL.1, PILL.2, PILL.3, SIZE);
        assert!(over_side_control(
            px + SIZE / 2.0,
            py + SIZE / 2.0,
            PILL,
            SIZE
        ));
        assert!(over_side_control(
            cx + SIZE / 2.0,
            cy + SIZE / 2.0,
            PILL,
            SIZE
        ));
    }

    #[test]
    fn the_pill_body_itself_is_not_a_side_control() {
        let centre = (PILL.0 + PILL.2 / 2.0, PILL.1 + PILL.3 / 2.0);
        assert!(!over_side_control(centre.0, centre.1, PILL, SIZE));
    }

    #[test]
    fn the_gap_between_a_control_and_the_pill_is_dead_space() {
        let (px, _) = pause_origin(PILL.0, PILL.1, PILL.3, SIZE);
        let in_gap = px + SIZE + CONTROL_EDGE_GAP / 2.0;
        assert!(!over_side_control(
            in_gap,
            PILL.1 + PILL.3 / 2.0,
            PILL,
            SIZE
        ));
    }

    /// The hit-test must answer from the same origins the painters use, not
    /// from an offset of its own. Drift the two apart by one pixel on any side
    /// and this fails, which the centre-only checks above cannot see.
    #[test]
    fn every_edge_of_each_control_is_hit_tested_where_it_is_painted() {
        let (px, py) = pause_origin(PILL.0, PILL.1, PILL.3, SIZE);
        let (cx, cy) = cancel_origin(PILL.0, PILL.1, PILL.2, PILL.3, SIZE);
        for (ox, oy) in [(px, py), (cx, cy)] {
            let corners = [
                (ox, oy),
                (ox + SIZE, oy),
                (ox, oy + SIZE),
                (ox + SIZE, oy + SIZE),
            ];
            for (hx, hy) in corners {
                assert!(
                    over_side_control(hx, hy, PILL, SIZE),
                    "painted corner ({hx}, {hy}) must be clickable"
                );
            }
            let outside = [
                (ox - 1.0, oy + SIZE / 2.0),
                (ox + SIZE + 1.0, oy + SIZE / 2.0),
                (ox + SIZE / 2.0, oy - 1.0),
                (ox + SIZE / 2.0, oy + SIZE + 1.0),
            ];
            for (hx, hy) in outside {
                assert!(
                    !over_side_control(hx, hy, PILL, SIZE),
                    "one pixel outside the painted control at ({hx}, {hy}) must miss"
                );
            }
        }
    }
}
