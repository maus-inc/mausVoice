//! The circular loading indicator shared by the three native pills.
//!
//! `Circular` is an alternative to the `Verbatim` sweeping bar. It is a thin
//! low-opacity track with one brighter arc whose trailing end fades out, and
//! it sits in its own slot beside the stage text, never behind it.
//! `CircularOnly` draws the same arc centred in the pill with no stage text.
//! `TextOnly` draws the stage text alone, and `LineOnly` draws the sweeping
//! line alone, with no text. [`LoadingIndicatorStyle::presentation`] says
//! which parts each style draws.
//! All the geometry and timing live here so the GTK, macOS and Windows
//! renderers draw the same shape from one function. Each renderer only
//! supplies a [`RingPainter`], which keeps the three platforms from drifting
//! apart.
//!
//! See `docs/decisions/pill-circular-loading-arc.md` for why the arc, its
//! speed and its reduced-motion frame were chosen.

use std::f64::consts::{FRAC_PI_2, TAU};

use crate::{RingPainter, RingSegment};

/// The loading indicator style chosen in Appearance Settings, Pill.
///
/// Unknown or missing values resolve to `Verbatim`, the default for every
/// existing user, so a bad preference can never hide the loading state.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum LoadingIndicatorStyle {
    #[default]
    Verbatim,
    Circular,
    CircularOnly,
    TextOnly,
    LineOnly,
}

/// Which parts of the loading state a style draws. Renderers read this rather
/// than matching on the style, so a new style is one row in
/// [`LoadingIndicatorStyle::presentation`] and the three platforms agree.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LoadingPresentation {
    /// The sweeping line.
    pub bar: bool,
    /// The circular arc, which replaces the sweeping line.
    pub arc: bool,
    /// The stage text.
    pub stage_text: bool,
}

impl LoadingIndicatorStyle {
    /// Parses the wire value sent by the desktop side.
    pub fn from_wire(value: &str) -> Self {
        match value {
            "circular" => Self::Circular,
            "circular-only" => Self::CircularOnly,
            "text-only" => Self::TextOnly,
            "line-only" => Self::LineOnly,
            _ => Self::Verbatim,
        }
    }

    /// The parts of the loading state this style draws.
    pub fn presentation(self) -> LoadingPresentation {
        let (bar, arc, stage_text) = match self {
            Self::Verbatim => (true, false, true),
            Self::Circular => (false, true, true),
            Self::CircularOnly => (false, true, false),
            Self::TextOnly => (false, false, true),
            Self::LineOnly => (true, false, false),
        };
        LoadingPresentation {
            bar,
            arc,
            stage_text,
        }
    }

    /// The parts drawn when the stage label may be absent.
    ///
    /// `TextOnly` with no label would paint an empty pill, so it falls back to
    /// the sweeping bar. Every other style already draws what it promises.
    pub fn presentation_for(self, has_stage_text: bool) -> LoadingPresentation {
        let base = self.presentation();
        if !has_stage_text && base.stage_text && !base.bar && !base.arc {
            return LoadingPresentation {
                bar: true,
                arc: false,
                stage_text: false,
            };
        }
        if has_stage_text {
            base
        } else {
            LoadingPresentation {
                stage_text: false,
                ..base
            }
        }
    }

    /// True for both circular presentations, which share the arc and differ
    /// only in whether the stage text is drawn beside it.
    pub fn is_circular(self) -> bool {
        self.presentation().arc
    }

    /// Whether the stage text is drawn.
    pub fn shows_stage_text(self) -> bool {
        self.presentation().stage_text
    }
}

/// Time for the arc to complete one clockwise revolution, in milliseconds.
///
/// Starting benchmark from issue #412. Ding and Kyung (2026) place moderate
/// animation speeds at 2,000 to 2,500 ms per rotation, so this sits at the low
/// edge of that band. It is a starting point, not a measured optimum for this
/// 16 px arc; see `docs/decisions/pill-circular-loading-arc.md`.
pub const CIRCULAR_REVOLUTION_MS: f64 = 2000.0;
/// Outer diameter of the indicator in logical px. The pill is 32 px tall when
/// expanded, which leaves room above and below.
pub const CIRCULAR_DIAMETER: f64 = 16.0;
/// Stroke width of the track and the arc, in logical px.
pub const CIRCULAR_STROKE: f64 = 2.0;
/// Gap between the pill's end and the indicator's outer edge.
pub const CIRCULAR_EDGE_INSET: f64 = 9.0;
/// Gap between the indicator's outer edge and the stage text.
pub const CIRCULAR_TEXT_GAP: f64 = 6.0;
/// Track opacity. Kept low so the track reads as a groove, not a second ring.
pub const CIRCULAR_TRACK_ALPHA: f64 = 0.15;
/// Opacity at the arc's leading end. The trailing end fades to zero.
pub const CIRCULAR_ARC_ALPHA: f64 = 0.9;
/// Arc length as a fraction of one revolution (0.3 is roughly 108 degrees).
pub const CIRCULAR_ARC_SPAN_TURNS: f64 = 0.3;
/// Number of straight pieces the arc is split into so each can carry its own
/// opacity. Few pieces keep the round caps from overlapping into beads.
pub const CIRCULAR_ARC_SEGMENTS: usize = 6;
/// Number of points the track is stroked through. Twenty-four points keep the
/// circle visually round at this radius on a 2x display.
pub const CIRCULAR_TRACK_POINTS: usize = 24;
/// Arc angle, in turns, when reduced motion is active. The arc stays visible,
/// fixed at the top of the track, so the indicator never reads as stalled
/// and never moves.
pub const CIRCULAR_REDUCED_MOTION_TURN: f64 = 0.0;
/// Longest frame step the arc will take, in seconds. A stalled frame must not
/// make the arc jump ahead by a visible amount.
const MAX_STEP_SECONDS: f64 = 0.1;

/// Where the indicator and the stage text sit inside the pill.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct CircularLoadingLayout {
    /// Centre of the indicator in pill coordinates.
    pub cx: f64,
    pub cy: f64,
    /// Radius of the stroke's centre line.
    pub radius: f64,
    /// Horizontal extent the stage text may use, when there is stage text.
    pub text_left: f64,
    pub text_right: f64,
}

impl CircularLoadingLayout {
    /// Horizontal pixel budget for eliding the stage text.
    pub fn text_budget(&self) -> f64 {
        (self.text_right - self.text_left).max(0.0)
    }

    /// The stage text elided with an ellipsis to fit the text budget.
    ///
    /// Delegates to [`crate::stage_label::StageSlot`], so the trimming is the
    /// same as the verbatim bar's on every platform.
    pub fn fit_stage_text<F>(&self, stage: &str, measure: F) -> String
    where
        F: Fn(&str) -> f64,
    {
        crate::stage_label::StageSlot::beside_arc(self).fit(stage, measure)
    }

    /// Left edge for a run of `text_w` that is centred in the text region.
    pub fn stage_text_x(&self, text_w: f64) -> f64 {
        crate::stage_label::StageSlot::beside_arc(self).origin_x(text_w)
    }
}

/// Lays out the indicator for a pill whose top-left corner is `(rx, ry)`.
///
/// With stage text, the indicator takes the left end and the text is centred
/// in what remains. Without stage text, the indicator is centred in the pill.
/// The indicator never overlaps the text region, so the text is never drawn
/// behind the arc.
pub fn circular_loading_layout(
    rx: f64,
    ry: f64,
    pill_w: f64,
    pill_h: f64,
    has_stage_text: bool,
) -> CircularLoadingLayout {
    let radius = (CIRCULAR_DIAMETER - CIRCULAR_STROKE) * 0.5;
    let cy = ry + pill_h * 0.5;
    if has_stage_text {
        let slot_left = rx + CIRCULAR_EDGE_INSET;
        let cx = slot_left + CIRCULAR_DIAMETER * 0.5;
        CircularLoadingLayout {
            cx,
            cy,
            radius,
            text_left: slot_left + CIRCULAR_DIAMETER + CIRCULAR_TEXT_GAP,
            text_right: rx + pill_w - CIRCULAR_EDGE_INSET,
        }
    } else {
        CircularLoadingLayout {
            cx: rx + pill_w * 0.5,
            cy,
            radius,
            text_left: rx + CIRCULAR_EDGE_INSET,
            text_right: rx + pill_w - CIRCULAR_EDGE_INSET,
        }
    }
}

/// Advances the arc's angle by one frame, in turns, wrapping to `0.0..1.0`.
///
/// Time-based rather than per-frame, so the revolution takes
/// [`CIRCULAR_REVOLUTION_MS`] whatever the display rate. Under reduced motion
/// the angle is frozen at [`CIRCULAR_REDUCED_MOTION_TURN`]. Non-finite inputs
/// are treated as zero.
#[inline]
pub fn advance_circular_turn(current: f64, dt: f64, reduced_motion: bool) -> f64 {
    if reduced_motion {
        return CIRCULAR_REDUCED_MOTION_TURN;
    }
    let base = if current.is_finite() {
        current.rem_euclid(1.0)
    } else {
        0.0
    };
    let step_seconds = if dt.is_finite() && dt > 0.0 {
        dt.min(MAX_STEP_SECONDS)
    } else {
        0.0
    };
    (base + step_seconds / (CIRCULAR_REVOLUTION_MS / 1000.0)).rem_euclid(1.0)
}

/// Track and arc opacities, scaled by the pill's expansion.
///
/// `expand_t` is clamped to `0.0..=1.0`, and non-finite values map to zero,
/// so spring overshoot cannot push the indicator past its full opacity.
pub fn circular_loading_alphas(expand_t: f64) -> (f64, f64) {
    let expand = if expand_t.is_finite() {
        expand_t.clamp(0.0, 1.0)
    } else {
        0.0
    };
    (CIRCULAR_TRACK_ALPHA * expand, CIRCULAR_ARC_ALPHA * expand)
}

/// Head angle of the arc, in radians, measured clockwise from the top.
fn head_angle(turn: f64) -> f64 {
    let turn = if turn.is_finite() {
        turn.rem_euclid(1.0)
    } else {
        0.0
    };
    TAU * turn - FRAC_PI_2
}

/// Yields the arc as straight pieces, tail first, each one brighter than the
/// last so the head reads as the leading edge. Lazy, so drawing it allocates
/// nothing.
struct ArcSegments {
    cx: f64,
    cy: f64,
    radius: f64,
    tail: f64,
    step: f64,
    next_index: usize,
    rgb: (f64, f64, f64),
    arc_alpha: f64,
    width: f64,
}

impl Iterator for ArcSegments {
    type Item = RingSegment;

    fn next(&mut self) -> Option<RingSegment> {
        if self.next_index >= CIRCULAR_ARC_SEGMENTS {
            return None;
        }
        let k = self.next_index;
        self.next_index += 1;
        let a0 = self.tail + self.step * k as f64;
        let a1 = a0 + self.step;
        // The first piece is fully transparent and the last is `arc_alpha`, so
        // the tail really does fade out as the doc comment promises.
        let t_end = k as f64 / (CIRCULAR_ARC_SEGMENTS - 1) as f64;
        Some(RingSegment {
            x1: self.cx + self.radius * a0.cos(),
            y1: self.cy + self.radius * a0.sin(),
            x2: self.cx + self.radius * a1.cos(),
            y2: self.cy + self.radius * a1.sin(),
            rgba: [self.rgb.0, self.rgb.1, self.rgb.2, self.arc_alpha * t_end],
            width: self.width,
        })
    }
}

/// Paints the track and the arc in one frame through a backend's primitives.
///
/// `rgb` is the ink colour, usually the same white the bar uses. `expand_t`
/// fades the whole indicator in with the pill. The stage text is drawn by the
/// caller, in the rectangle [`CircularLoadingLayout`] reports.
pub fn paint_circular_loading<P: RingPainter>(
    painter: &mut P,
    layout: &CircularLoadingLayout,
    turn: f64,
    expand_t: f64,
    rgb: (f64, f64, f64),
) {
    let (track_alpha, arc_alpha) = circular_loading_alphas(expand_t);
    if track_alpha <= 0.0 {
        return;
    }

    painter.set_round_caps();
    painter.begin_stroke([rgb.0, rgb.1, rgb.2, track_alpha], CIRCULAR_STROKE);
    for i in 0..=CIRCULAR_TRACK_POINTS {
        // The track starts at the top, the same origin the arc head uses.
        let a = -FRAC_PI_2 + TAU * i as f64 / CIRCULAR_TRACK_POINTS as f64;
        let x = layout.cx + layout.radius * a.cos();
        let y = layout.cy + layout.radius * a.sin();
        if i == 0 {
            painter.move_to(x, y);
        } else {
            painter.line_to(x, y);
        }
    }
    painter.stroke();

    let head = head_angle(turn);
    let span = TAU * CIRCULAR_ARC_SPAN_TURNS;
    painter.shaded_segments(ArcSegments {
        cx: layout.cx,
        cy: layout.cy,
        radius: layout.radius,
        tail: head - span,
        step: span / CIRCULAR_ARC_SEGMENTS as f64,
        next_index: 0,
        rgb,
        arc_alpha,
        width: CIRCULAR_STROKE,
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Default)]
    struct Recorder {
        strokes: Vec<[f64; 4]>,
        points: usize,
        segments: Vec<RingSegment>,
        /// Ordered log of calls, so a test can check what came before what.
        events: Vec<&'static str>,
    }

    impl RingPainter for Recorder {
        fn begin_stroke(&mut self, rgba: [f64; 4], _width: f64) {
            self.events.push("begin_stroke");
            self.strokes.push(rgba);
        }
        fn move_to(&mut self, _x: f64, _y: f64) {
            self.points += 1;
        }
        fn line_to(&mut self, _x: f64, _y: f64) {
            self.points += 1;
        }
        fn stroke(&mut self) {}
        fn set_round_caps(&mut self) {
            self.events.push("set_round_caps");
        }
        fn fill_circle(&mut self, _cx: f64, _cy: f64, _r: f64, _rgba: [f64; 4]) {}
        fn shaded_segments<I: Iterator<Item = RingSegment>>(&mut self, segments: I) {
            self.segments.extend(segments);
        }
    }

    #[test]
    fn circular_only_is_circular_without_stage_text() {
        assert_eq!(
            LoadingIndicatorStyle::from_wire("circular-only"),
            LoadingIndicatorStyle::CircularOnly
        );
        assert!(LoadingIndicatorStyle::CircularOnly.is_circular());
        assert!(!LoadingIndicatorStyle::CircularOnly.shows_stage_text());
        assert!(LoadingIndicatorStyle::Circular.is_circular());
        assert!(LoadingIndicatorStyle::Circular.shows_stage_text());
        assert!(!LoadingIndicatorStyle::Verbatim.is_circular());
        assert!(LoadingIndicatorStyle::Verbatim.shows_stage_text());
        assert_eq!(
            LoadingIndicatorStyle::from_wire("Circular-Only"),
            LoadingIndicatorStyle::Verbatim
        );
    }

    #[test]
    fn text_only_and_line_only_parse_from_their_wire_values() {
        assert_eq!(
            LoadingIndicatorStyle::from_wire("text-only"),
            LoadingIndicatorStyle::TextOnly
        );
        assert_eq!(
            LoadingIndicatorStyle::from_wire("line-only"),
            LoadingIndicatorStyle::LineOnly
        );
        assert_eq!(
            LoadingIndicatorStyle::from_wire("Line-Only"),
            LoadingIndicatorStyle::Verbatim
        );
    }

    #[test]
    fn presentation_says_which_parts_each_style_draws() {
        let p = |style: LoadingIndicatorStyle| {
            let p = style.presentation();
            (p.bar, p.arc, p.stage_text)
        };
        assert_eq!(p(LoadingIndicatorStyle::Verbatim), (true, false, true));
        assert_eq!(p(LoadingIndicatorStyle::Circular), (false, true, true));
        assert_eq!(p(LoadingIndicatorStyle::CircularOnly), (false, true, false));
        assert_eq!(p(LoadingIndicatorStyle::TextOnly), (false, false, true));
        assert_eq!(p(LoadingIndicatorStyle::LineOnly), (true, false, false));
    }

    #[test]
    fn text_only_without_a_label_falls_back_to_the_bar() {
        let fallback = LoadingIndicatorStyle::TextOnly.presentation_for(false);
        assert!(
            fallback.bar,
            "an empty text-only pill must still show loading"
        );
        assert!(!fallback.arc);
        assert!(!fallback.stage_text);
        let labelled = LoadingIndicatorStyle::TextOnly.presentation_for(true);
        assert!(!labelled.bar && !labelled.arc && labelled.stage_text);
    }

    #[test]
    fn styles_keep_their_shape_without_a_label() {
        let verbatim = LoadingIndicatorStyle::Verbatim.presentation_for(false);
        assert_eq!(
            (verbatim.bar, verbatim.arc, verbatim.stage_text),
            (true, false, false)
        );
        let circular = LoadingIndicatorStyle::Circular.presentation_for(false);
        assert!(circular.arc && !circular.stage_text);
        let line_only = LoadingIndicatorStyle::LineOnly.presentation_for(false);
        assert_eq!(
            (line_only.bar, line_only.arc, line_only.stage_text),
            (true, false, false)
        );
    }

    #[test]
    fn text_only_and_line_only_are_not_circular() {
        assert!(!LoadingIndicatorStyle::TextOnly.is_circular());
        assert!(!LoadingIndicatorStyle::LineOnly.is_circular());
        assert!(LoadingIndicatorStyle::TextOnly.shows_stage_text());
        assert!(!LoadingIndicatorStyle::LineOnly.shows_stage_text());
    }

    #[test]
    fn style_defaults_to_verbatim_for_missing_and_invalid_values() {
        assert_eq!(
            LoadingIndicatorStyle::from_wire("circular"),
            LoadingIndicatorStyle::Circular
        );
        assert_eq!(
            LoadingIndicatorStyle::from_wire("verbatim"),
            LoadingIndicatorStyle::Verbatim
        );
        assert_eq!(
            LoadingIndicatorStyle::from_wire(""),
            LoadingIndicatorStyle::Verbatim
        );
        assert_eq!(
            LoadingIndicatorStyle::from_wire("Circular"),
            LoadingIndicatorStyle::Verbatim
        );
        assert_eq!(
            LoadingIndicatorStyle::from_wire("spinner"),
            LoadingIndicatorStyle::Verbatim
        );
        assert_eq!(
            LoadingIndicatorStyle::default(),
            LoadingIndicatorStyle::Verbatim
        );
    }

    #[test]
    fn one_revolution_takes_the_benchmark_time() {
        let frame = 1.0 / 60.0;
        let frames = (CIRCULAR_REVOLUTION_MS / 1000.0 / frame).round() as usize;
        let mut turn = 0.0;
        for _ in 0..frames {
            turn = advance_circular_turn(turn, frame, false);
        }
        assert!(
            turn.min(1.0 - turn) < 1e-6,
            "turn after one revolution was {turn}"
        );
    }

    #[test]
    fn reduced_motion_freezes_the_arc() {
        assert_eq!(
            advance_circular_turn(0.7, 1.0 / 60.0, true),
            CIRCULAR_REDUCED_MOTION_TURN
        );
        assert_eq!(
            advance_circular_turn(0.0, 5.0, true),
            CIRCULAR_REDUCED_MOTION_TURN
        );
    }

    #[test]
    fn stalled_or_invalid_frames_do_not_jump_the_arc() {
        let stalled = advance_circular_turn(0.2, 10.0, false);
        let expected = advance_circular_turn(0.2, MAX_STEP_SECONDS, false);
        assert!((stalled - expected).abs() < 1e-12);
        assert_eq!(advance_circular_turn(0.2, f64::NAN, false), 0.2);
        assert_eq!(advance_circular_turn(0.2, -1.0, false), 0.2);
        let nan_turn = advance_circular_turn(f64::NAN, 0.0, false);
        assert!((0.0..1.0).contains(&nan_turn));
    }

    #[test]
    fn layout_puts_the_indicator_beside_the_text_and_never_over_it() {
        for &(w, h) in &[(120.0, 32.0), (80.0, 32.0), (56.0, 32.0)] {
            let layout = circular_loading_layout(0.0, 0.0, w, h, true);
            let outer_right = layout.cx + CIRCULAR_DIAMETER * 0.5;
            assert!(
                layout.text_left >= outer_right,
                "text overlaps indicator at width {w}"
            );
            assert!(layout.text_right <= w, "text leaves the pill at width {w}");
            assert!(layout.text_budget() >= 0.0);
            assert!((layout.cy - h * 0.5).abs() < 1e-12);
        }
    }

    #[test]
    fn layout_centres_the_indicator_without_stage_text() {
        let layout = circular_loading_layout(10.0, 0.0, 120.0, 32.0, false);
        assert!((layout.cx - 70.0).abs() < 1e-12);
    }

    #[test]
    fn indicator_stays_inside_the_expanded_pill() {
        let layout = circular_loading_layout(0.0, 0.0, 120.0, 32.0, true);
        let outer = layout.radius + CIRCULAR_STROKE * 0.5;
        assert!(layout.cx - outer >= 0.0);
        assert!(layout.cy - outer >= 0.0);
        assert!(layout.cy + outer <= 32.0);
    }

    #[test]
    fn alphas_scale_with_expansion_and_clamp() {
        assert_eq!(circular_loading_alphas(0.0), (0.0, 0.0));
        let (track, arc) = circular_loading_alphas(1.0);
        assert!((track - CIRCULAR_TRACK_ALPHA).abs() < 1e-12);
        assert!((arc - CIRCULAR_ARC_ALPHA).abs() < 1e-12);
        assert_eq!(circular_loading_alphas(3.0), (track, arc));
        assert_eq!(circular_loading_alphas(f64::NAN), (0.0, 0.0));
    }

    #[test]
    fn round_caps_are_requested_before_the_first_stroke() {
        let layout = circular_loading_layout(0.0, 0.0, 120.0, 32.0, true);
        let mut rec = Recorder::default();
        paint_circular_loading(&mut rec, &layout, 0.25, 1.0, (1.0, 1.0, 1.0));
        assert_eq!(
            rec.events.first(),
            Some(&"set_round_caps"),
            "{:?}",
            rec.events
        );
        assert_eq!(
            rec.events
                .iter()
                .filter(|e| **e == "set_round_caps")
                .count(),
            1,
            "{:?}",
            rec.events
        );
    }

    #[test]
    fn stage_text_is_centred_in_the_text_region() {
        let layout = circular_loading_layout(0.0, 0.0, 200.0, 32.0, true);
        let budget = layout.text_budget();
        assert!(budget > 0.0);
        let text_w = 40.0;
        let x = layout.stage_text_x(text_w);
        assert!((x - (layout.text_left + (budget - text_w) / 2.0)).abs() < 1e-12);
        assert!(
            x >= layout.text_left,
            "text must not start left of its region"
        );
        assert!(
            x + text_w <= layout.text_left + budget + 1e-9,
            "a centred run must stay inside the region"
        );
    }

    #[test]
    fn stage_text_is_elided_to_the_budget_before_placement() {
        let layout = circular_loading_layout(0.0, 0.0, 200.0, 32.0, true);
        let budget = layout.text_budget();
        // A monospace-like measure: every char is 10px wide.
        let measure = |s: &str| s.chars().count() as f64 * 10.0;
        let long = "x".repeat(200);
        let fitted = layout.fit_stage_text(&long, measure);
        let fitted_w = measure(fitted.as_str());
        assert!(fitted_w <= budget, "fitted width {fitted_w} over {budget}");
        assert!(
            fitted.ends_with('…'),
            "elided text should end with an ellipsis"
        );
        assert_eq!(layout.fit_stage_text("Sending", measure), "Sending");
    }

    #[test]
    fn arc_brightens_toward_its_leading_end() {
        let layout = circular_loading_layout(0.0, 0.0, 120.0, 32.0, true);
        let mut rec = Recorder::default();
        paint_circular_loading(&mut rec, &layout, 0.25, 1.0, (1.0, 1.0, 1.0));
        assert_eq!(rec.segments.len(), CIRCULAR_ARC_SEGMENTS);
        let alphas: Vec<f64> = rec.segments.iter().map(|s| s.rgba[3]).collect();
        assert!(alphas.windows(2).all(|w| w[0] < w[1]), "alphas {alphas:?}");
        assert_eq!(alphas[0], 0.0, "the tail must reach zero opacity");
        let last = *alphas.last().unwrap();
        assert!((last - CIRCULAR_ARC_ALPHA).abs() < 1e-12);
    }

    #[test]
    fn track_is_one_stroke_and_the_arc_stays_on_the_track_circle() {
        let layout = circular_loading_layout(0.0, 0.0, 120.0, 32.0, true);
        let mut rec = Recorder::default();
        paint_circular_loading(&mut rec, &layout, 0.6, 1.0, (1.0, 1.0, 1.0));
        assert_eq!(rec.strokes.len(), 1);
        assert_eq!(rec.points, CIRCULAR_TRACK_POINTS + 1);
        for s in &rec.segments {
            let d = ((s.x1 - layout.cx).powi(2) + (s.y1 - layout.cy).powi(2)).sqrt();
            assert!((d - layout.radius).abs() < 1e-9);
        }
    }

    #[test]
    fn nothing_is_painted_when_the_pill_is_collapsed() {
        let layout = circular_loading_layout(0.0, 0.0, 120.0, 32.0, true);
        let mut rec = Recorder::default();
        paint_circular_loading(&mut rec, &layout, 0.0, 0.0, (1.0, 1.0, 1.0));
        assert!(rec.strokes.is_empty());
        assert!(rec.segments.is_empty());
    }
}
