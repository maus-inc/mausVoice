//! Where the pause and cancel controls sit around the pill body.
//!
//! Each pill crate paints the same two side controls at the same offsets, so
//! the arithmetic lives here once. The crates keep their own painting and input
//! code -- cairo on Linux, `CGContext` on macOS, Direct2D on Windows -- and all
//! three read the size, the offsets, the tones and the glyph from this module,
//! so they cannot drift apart on where a control lands, how bright it is, or
//! which way its marks point.
//!
//! The controls must sit fully outside the pill body: any overlap would let a
//! control's click region swallow presses meant for the pill itself, which is
//! what starts and stops dictation.

use crate::metrics::BORDER_ALPHA;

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

/// Fill brightness of a control at rest, under the pointer, and under a press.
///
/// One set of values for both controls: they are the same class of control, so
/// the pause button and the cancel button used to differ (0.52 against 0.46)
/// for no reason a person could read. Only the glyph tells them apart.
///
/// Pressed is darker than rest rather than brighter than hover, because the
/// press is the one moment the control has to look pushed in.
///
/// The whole ladder sits dark because the discs float outside the capsule, over
/// whatever desktop is behind them, and a white glyph only reads on a fill it
/// is dark enough against. The bright pair this replaced (0.52 and 0.72) failed
/// that: at 0.72 the fill is 184 on screen, 1.98:1 against a white desktop, so a
/// hovered disc nearly vanished on a pale wallpaper and took its glyph with it.
/// Hover is the ceiling, not a taste call: 0.46 paints 117 and leaves the glyph
/// 4.61:1, and anything brighter drops under the 4.5:1 a thin white stroke
/// needs. `a_white_glyph_keeps_its_contrast_in_every_state` holds the number.
const CONTROL_REST: f64 = 0.36;
const CONTROL_HOVER: f64 = 0.46;
const CONTROL_PRESSED: f64 = 0.24;

/// Rim alpha for a control under the pointer, against [`BORDER_ALPHA`] at rest.
///
/// The rim is the second thing the hand reads, beside the fill: the keyboard
/// disc beside the pill already answers a hover this way, so the pair of side
/// controls speaks the same language instead of relying on a tone shift alone.
pub const CONTROL_BORDER_ACTIVE: f64 = 0.5;

/// How far a held control shrinks, as a fraction of its painted size.
///
/// The pill's own press dip gives 3% before the drag inflation takes over. The
/// controls take twice that and no inflation follows, so the whole of the
/// movement reads as the control giving way under a finger.
const CONTROL_PRESS_SCALE: f64 = 0.94;

/// Fill alpha for a control, given whether the pointer is over it and whether
/// the button is down on it.
///
/// Hover is feedback the control owes on every platform. Windows tracked the
/// pointer already; Linux and macOS brightened nothing, so the same control
/// answered the hand differently depending on the desktop. A press outranks
/// the hover it starts from, and a press that has slid off the control paints
/// as rest again: the gesture is no longer a press on this control.
pub fn control_alpha(over: bool, pressed: bool) -> f64 {
    // The `over` conjunction is part of the rule, not of one caller's arithmetic:
    // a press that has slid off the control is a gesture somewhere else, and it
    // painted as pressed for as long as only `control_paint` applied this.
    if over && pressed {
        CONTROL_PRESSED
    } else if over {
        CONTROL_HOVER
    } else {
        CONTROL_REST
    }
}

/// The live state a control answers.
///
/// Named fields rather than two more positional bools, because the backend that
/// passed its body latch here instead of the press latch painted a control with
/// no press feedback at all, and an argument list cannot stop that.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ControlInput {
    /// The raw press latch. A press on a control sets this and never the body's
    /// `pointer_down`, so that flag here reads as "never pressed".
    pub button_held: bool,
    /// The desktop asked for reduced motion, so the press keeps its tone and
    /// drops the shrink that gives it away as movement.
    pub reduced_motion: bool,
}

/// The scale a control paints at, given whether the button is down on it.
///
/// A step, not a ramp: no curve, no duration. At 24 logical pixels the 6%
/// shrink is 1.4 pixels, so an eased version would be travel nobody can see,
/// paid for with a press clock per control and a redraw on every frame the
/// button is held. A control that snaps answers the hand on the frame the event
/// paints, and one that eases in over 200 ms reads as a machine catching up.
///
/// Reduced motion keeps the tone and drops this scale, which is the only part of
/// the press that moves.
pub fn control_press_scale(pressed: bool, reduced_motion: bool) -> f64 {
    if pressed && !reduced_motion {
        CONTROL_PRESS_SCALE
    } else {
        1.0
    }
}

/// What one control paints with: its fill brightness, its rim and its scale.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ControlPaint {
    pub alpha: f64,
    /// Rim alpha. The rim is what keeps the disc's own edge visible where the
    /// fill and the desktop are close in tone, which a floating control cannot
    /// rule out and a white glyph cannot fix.
    pub border: f64,
    pub scale: f64,
}

/// The paint for a control at `(x, y)`, from the pointer sample and its button.
///
/// The three renderers ask this one question rather than each deciding hover and
/// press for themselves, because a control that answers the hand differently on
/// two desktops is the defect this module exists to stop.
pub fn control_paint(
    pointer: Option<(f64, f64)>,
    offset: (f64, f64),
    x: f64,
    y: f64,
    size: f64,
    input: ControlInput,
) -> ControlPaint {
    let over = pointer_over_control(pointer, offset, x, y, size);
    let pressed = over && input.button_held;
    ControlPaint {
        alpha: control_alpha(over, pressed),
        border: control_border_alpha(over),
        scale: control_press_scale(pressed, input.reduced_motion),
    }
}

/// Rim alpha for a control the pointer is over, and for one it is not.
pub fn control_border_alpha(over: bool) -> f64 {
    if over {
        CONTROL_BORDER_ACTIVE
    } else {
        BORDER_ALPHA
    }
}

/// Radius of a control's disc, in logical pixels.
///
/// One pixel inside the target box, so the rim has a pixel to sit in and the
/// antialiased edge never falls outside the region that answers a click. The
/// three crates used to disagree here: two painted an 11 pixel radius and GTK
/// painted 12, which filled the box edge to edge.
pub fn disc_radius(size: f64) -> f64 {
    size / 2.0 - 1.0
}

/// The marks inside a control, in logical pixels from the disc's centre.
///
/// Widths and offsets rather than shapes, because each crate strokes with its
/// own API. The proportions are the ones the pill has always painted: a pause
/// pair 13% wide and 42% tall, a cancel cross reaching 3.5 at a 24 pixel
/// control, and a resume triangle 4 tall with its tip 3 forward of the centre
/// and its back edge 1.4 behind. Windows carried its own copies of three of
/// these and had drifted a half pixel short on the cross, so the marks now come
/// from here as well.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ControlGlyph {
    /// Half the width of one pause bar.
    pub bar_half_width: f64,
    /// Half the height of one pause bar.
    pub bar_half_height: f64,
    /// Centre of a pause bar, left and right of the disc's centre.
    pub bar_offset: f64,
    /// Reach of a cancel arm, measured on each axis from the centre.
    pub cross_arm: f64,
    /// Half the height of the resume triangle.
    pub play_half_height: f64,
    /// X offset of the triangle's back edge. Negative, left of the centre.
    pub play_back_x: f64,
    /// X offset of the triangle's tip. Positive, right of the centre.
    pub play_tip_x: f64,
    /// Stroke width for the cross.
    pub cross_stroke: f64,
    /// Stroke width for the triangle.
    pub play_stroke: f64,
}

/// The marks for a control `size` logical pixels across.
pub fn control_glyph(size: f64) -> ControlGlyph {
    ControlGlyph {
        bar_half_width: size * 0.065,
        bar_half_height: size * 0.21,
        bar_offset: size * 0.13,
        cross_arm: size * 0.1458,
        play_half_height: size * 0.1667,
        play_back_x: -size * 0.0583,
        play_tip_x: size * 0.125,
        cross_stroke: size * 0.0625,
        play_stroke: size * 0.075,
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
mod control_contrast_tests {
    use super::*;

    /// WCAG relative luminance of an 8-bit grey level.
    fn luminance(level: f64) -> f64 {
        let c = level.clamp(0.0, 1.0);
        if c <= 0.03928 {
            c / 12.92
        } else {
            ((c + 0.055) / 1.055).powf(2.4)
        }
    }

    fn contrast(a: f64, b: f64) -> f64 {
        let (first, second) = (luminance(a), luminance(b));
        let (high, low) = if first > second {
            (first, second)
        } else {
            (second, first)
        };
        (high + 0.05) / (low + 0.05)
    }

    /// White paint over a grey fill, as a renderer composites it.
    fn rim_over(fill: f64, alpha: f64) -> f64 {
        alpha + (1.0 - alpha) * fill
    }

    fn tones() -> [(&'static str, f64, bool); 3] {
        [
            ("rest", CONTROL_REST, false),
            ("hover", CONTROL_HOVER, true),
            ("pressed", CONTROL_PRESSED, true),
        ]
    }

    /// Every tone leaves the white glyph readable.
    ///
    /// The glyph is a 1.5 pixel white stroke, so it is read like small text and
    /// takes the 4.5:1 floor rather than the 3:1 one for a solid graphic. The
    /// same number is the fill's contrast against a white desktop, which is the
    /// backdrop that broke the previous ladder: hover painted 184 and measured
    /// 1.98:1 there, so the disc and its glyph both nearly vanished.
    #[test]
    fn a_white_glyph_keeps_its_contrast_in_every_state() {
        for (name, tone, _) in tones() {
            let ratio = contrast(1.0, tone);
            assert!(
                ratio >= 4.5,
                "{name} fill {tone} leaves the white glyph at {ratio:.2}:1"
            );
        }
    }

    /// The rim keeps the disc's edge visible where the fill cannot.
    ///
    /// Read as a stack: white at the rim's alpha over the fill, against black.
    /// Pressed is the case that needs it, since a 0.24 fill on a black desktop is
    /// 1.93:1 on its own. The rim also has to stay clear of the fill it edges,
    /// or it is a second tone rather than an edge.
    #[test]
    fn the_rim_carries_the_edge_on_a_black_desktop() {
        for (name, tone, over) in tones() {
            let rim = rim_over(tone, control_border_alpha(over));
            let against_black = contrast(rim, 0.0);
            assert!(
                against_black >= 3.0,
                "{name} rim reads {against_black:.2}:1 against black"
            );
            assert!(
                contrast(rim, tone) > 1.5,
                "{name} rim does not separate from its own fill"
            );
        }
    }

    /// A control under the pointer brightens its rim, as the keyboard disc does.
    #[test]
    fn a_hovered_control_shows_a_stronger_rim() {
        assert_eq!(control_border_alpha(false), BORDER_ALPHA);
        assert_eq!(control_border_alpha(true), CONTROL_BORDER_ACTIVE);
        assert!(control_border_alpha(true) > control_border_alpha(false));
    }

    /// The marks fit inside the disc with room for their stroke.
    ///
    /// A bar or a triangle that reached the rim would read as a notch in the
    /// disc rather than as a mark, and the three crates would each clip it
    /// differently.
    #[test]
    fn the_marks_stay_inside_the_disc() {
        let radius = disc_radius(CONTROL_SIZE);
        let glyph = control_glyph(CONTROL_SIZE);

        let bar_reach = glyph.bar_offset + glyph.bar_half_width;
        let bar_rise = glyph.bar_half_height;
        let cross_corner = glyph.cross_arm + glyph.cross_stroke / 2.0;
        let play_reach = glyph.play_tip_x.max(glyph.play_back_x.abs()) + glyph.play_stroke / 2.0;

        for (name, across, up) in [
            ("bar", bar_reach, bar_rise),
            ("cross", cross_corner, cross_corner),
            (
                "play",
                play_reach,
                glyph.play_half_height + glyph.play_stroke / 2.0,
            ),
        ] {
            let distance = (across * across + up * up).sqrt();
            assert!(
                distance < radius,
                "the {name} mark reaches {distance:.2} of a {radius:.2} radius"
            );
        }
    }

    /// A control at another size still gets proportional marks, so a scale
    /// change cannot turn the three platforms into three different shapes.
    #[test]
    fn the_glyph_scales_with_the_control() {
        let small = control_glyph(CONTROL_SIZE);
        let large = control_glyph(CONTROL_SIZE * 2.0);
        assert!((large.bar_half_height - small.bar_half_height * 2.0).abs() < 1e-9);
        assert!((large.cross_arm - small.cross_arm * 2.0).abs() < 1e-9);
    }

    /// The resume mark points right, and every painter adds the offsets as given.
    ///
    /// The first version of this struct stored two positive magnitudes and two of
    /// the three crates subtracted them, so the triangle sat 2.8 pixels right of
    /// the disc's centre and overhung its rim. A signed pair removes the choice.
    #[test]
    fn the_play_mark_points_right() {
        let glyph = control_glyph(CONTROL_SIZE);
        assert!(glyph.play_back_x < 0.0, "the back edge sits left of centre");
        assert!(glyph.play_tip_x > 0.0, "the tip sits right of centre");
        assert!(glyph.play_tip_x - glyph.play_back_x > glyph.play_stroke);
        assert!(glyph.play_half_height > 0.0);
    }
}

#[cfg(test)]
mod control_alpha_tests {
    use super::*;

    #[test]
    fn hover_is_brighter_than_rest() {
        assert_eq!(control_alpha(false, false), CONTROL_REST);
        assert_eq!(control_alpha(true, false), CONTROL_HOVER);
        assert!(control_alpha(true, false) > control_alpha(false, false));
    }

    #[test]
    fn a_press_darkens_past_rest_and_outranks_hover() {
        assert_eq!(control_alpha(true, true), CONTROL_PRESSED);
        assert!(control_alpha(true, true) < control_alpha(false, false));
    }

    #[test]
    fn only_a_held_control_shrinks() {
        assert_eq!(control_press_scale(false, false), 1.0);
        assert!(control_press_scale(true, false) < 1.0);
    }

    /// The three tones are ordered and none of them is another's value.
    ///
    /// Pressed darker than rest darker than hover is the whole legibility rule: a
    /// press has to read as pushed in on a pale wallpaper and a dark one, and two
    /// states that paint the same value leave one of them unreadable. The ordering
    /// was checked by hand once, which is how pause and cancel ended up 0.06 apart.
    #[test]
    fn the_three_tones_are_strictly_ordered() {
        let rest = control_alpha(false, false);
        let hover = control_alpha(true, false);
        let pressed = control_alpha(true, true);
        assert!(pressed < rest, "a press must darken past rest");
        assert!(rest < hover, "hover must brighten past rest");
        assert!(pressed < hover);
        // A press outranks the hover it starts from, and a press that slid off the
        // control falls back to rest rather than to the hover it no longer has.
        assert_eq!(control_alpha(false, true), rest);
    }
}

#[cfg(test)]
mod control_paint_tests {
    use super::*;

    const CONTROL: (f64, f64) = (10.0, 52.0);

    fn paint(pointer: Option<(f64, f64)>, button_held: bool) -> ControlPaint {
        control_paint(
            pointer,
            (0.0, 0.0),
            CONTROL.0,
            CONTROL.1,
            CONTROL_SIZE,
            ControlInput {
                button_held,
                reduced_motion: false,
            },
        )
    }

    fn centre() -> Option<(f64, f64)> {
        Some((
            CONTROL.0 + CONTROL_SIZE / 2.0,
            CONTROL.1 + CONTROL_SIZE / 2.0,
        ))
    }

    #[test]
    fn a_held_pointer_over_the_control_paints_pressed() {
        let held = paint(centre(), true);
        assert_eq!(held.alpha, CONTROL_PRESSED);
        assert!(held.scale < 1.0);
    }

    #[test]
    fn the_button_held_elsewhere_leaves_the_control_at_rest() {
        let elsewhere = paint(Some((200.0, 10.0)), true);
        assert_eq!(elsewhere.alpha, CONTROL_REST);
        assert_eq!(elsewhere.scale, 1.0);
    }

    #[test]
    fn a_pointer_over_the_control_without_the_button_paints_hover() {
        let hovering = paint(centre(), false);
        assert_eq!(hovering.alpha, CONTROL_HOVER);
        assert_eq!(hovering.scale, 1.0);
    }

    #[test]
    fn no_pointer_sample_paints_rest() {
        assert_eq!(paint(None, false).alpha, CONTROL_REST);
    }

    /// The press answers on the frame the event paints: there is no clock in the
    /// call, so nothing can hold the tone back for a frame of ramp.
    ///
    /// The control's paint is a function of the live pointer and the press latch
    /// alone. An eased press would have to read a start time, which is the shape
    /// this test forbids: the same input has to answer the same tone however many
    /// times it is asked, with no time between.
    #[test]
    fn a_press_paints_pressed_from_its_first_frame() {
        let first = paint(centre(), true);
        assert_eq!(first.alpha, CONTROL_PRESSED);
        assert_eq!(first, paint(centre(), true));
        assert_eq!(
            first.scale, CONTROL_PRESS_SCALE,
            "the shrink is a step, not the start of a ramp"
        );
    }

    /// Reduced motion keeps the tone and drops the shrink, which is the only part
    /// of a press that moves.
    #[test]
    fn reduced_motion_paints_the_pressed_tone_without_the_shrink() {
        let still = control_paint(
            centre(),
            (0.0, 0.0),
            CONTROL.0,
            CONTROL.1,
            CONTROL_SIZE,
            ControlInput {
                button_held: true,
                reduced_motion: true,
            },
        );
        assert_eq!(still.alpha, CONTROL_PRESSED);
        assert_eq!(still.scale, 1.0);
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
