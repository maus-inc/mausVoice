//! Ordered-pair model for the pill and the style selector.
//!
//! The selector sits above the pill by default and moves below it when the
//! headroom above the pill drops under the selector height plus
//! [`PLACEMENT_GAP`]. Switching back needs [`PLACEMENT_HYSTERESIS`] extra
//! pixels, so hovering near the boundary never flaps the selector up and
//! down. The side change animates through the shared [`spring_01`] curve as
//! a 0..1 blend, and platforms derive the painted origin and the hit region
//! from that blend every frame. The old slot fades out before the new slot
//! fades in; the selector never travels through the pill. Hit paths use the
//! same opacity so a hidden transition cannot leave invisible click targets.
//!
//! Platforms own the headroom measurement (pill top minus work-area top in
//! their logical pixels) and feed it in; this module owns the decision, the
//! blend, and the origin math, so all three pills place the selector alike
//! and stay testable without a display. Selection state is untouched: only
//! geometry moves, never the style fields.
//!
//! [`spring_01`]: crate::spring::spring_01

use std::cell::Cell;

use crate::spring::spring_01;

/// Resting gap between the pill edge and the selector, in logical pixels.
pub const PLACEMENT_GAP: f64 = 6.0;
/// Extra headroom needed before the selector moves back above, in logical
/// pixels. Stops rapid order changes near the boundary.
pub const PLACEMENT_HYSTERESIS: f64 = 20.0;

/// Extra headroom between the below slot and the window bottom, in logical
/// pixels. Keeps antialiased edges inside the window.
pub const BELOW_SLOT_MARGIN: f64 = 4.0;

/// Which side of the pill the selector sits on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SelectorSide {
    Above,
    Below,
}

/// One frame of input to [`SelectorPlacement::advance`].
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PlacementFrame {
    /// Pill top minus work-area top in the platform's logical pixels.
    pub space_above: f64,
    /// Selector height in the platform's logical pixels.
    pub tooltip_h: f64,
    /// Spring stiffness for the side-change blend. Platforms pass the same
    /// stiffness their fade transitions use.
    pub stiffness: f64,
    /// Seconds since the previous frame. Clamped internally.
    pub dt: f64,
    /// True when the OS asks for reduced motion. The side snaps instead of
    /// blending; placement itself is unaffected.
    pub reduced_motion: bool,
}

/// One frame of output from [`SelectorPlacement::advance`].
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PlacementOutput {
    pub side: SelectorSide,
    /// 0.0 is fully above, 1.0 fully below. Feed it to [`tooltip_origin`]
    /// and [`tooltip_opacity`] for matching paint and input visibility.
    pub blend: f64,
}

/// Shared selector-placement state machine. See the module docs for the
/// feeding contract.
#[derive(Debug, Clone)]
pub struct SelectorPlacement {
    side: SelectorSide,
    blend: Cell<f64>,
    blend_vel: Cell<f64>,
    /// The blend the last drawn frame used, so a reduced-motion jump can be told from
    /// a selector that is simply resting where it already is.
    last_blend: Cell<f64>,
}

impl Default for SelectorPlacement {
    fn default() -> Self {
        Self::new()
    }
}

impl SelectorPlacement {
    pub fn new() -> Self {
        Self {
            side: SelectorSide::Above,
            blend: Cell::new(0.0),
            blend_vel: Cell::new(0.0),
            last_blend: Cell::new(0.0),
        }
    }

    pub fn side(&self) -> SelectorSide {
        self.side
    }

    pub fn blend(&self) -> f64 {
        self.blend.get()
    }

    /// Current blend velocity. The redraw gate reads it to keep painting
    /// while a side change is still animating.
    /// Whether the blend moved this frame without a spring, which nothing else sees.
    ///
    /// `blend_velocity` is the frame-gate's evidence that the selector is travelling,
    /// and under reduced motion it is always zero: `advance` writes `blend` straight to
    /// its target. A work-area change can therefore move a visible selector from above
    /// the idle pill to below it, leave the velocity at zero, leave every other repaint
    /// term settled, and the gate decides there is nothing new to show -- so the selector
    /// stays at the old position until some unrelated event repaints. Reporting the jump
    /// as "moved" is what asks for that frame.
    pub fn jumped(&self) -> bool {
        self.blend.get() != self.last_blend.get()
    }

    /// Retire the jump, once the frame it asked for has been requested.
    ///
    /// Called from the tick, after the repaint gate has been consulted -- never from
    /// `advance`, which runs *before* that gate. Retiring there would clear the only
    /// term asking for the frame, which is the bug this exists to prevent.
    pub fn note_drawn(&self) {
        self.last_blend.set(self.blend.get());
    }

    pub fn blend_velocity(&self) -> f64 {
        self.blend_vel.get()
    }

    /// Drop back to above with no animation. Used when the platform re-homes
    /// the pill (reset-position command) or otherwise moves the window
    /// itself.
    pub fn reset(&mut self) {
        self.side = SelectorSide::Above;
        self.blend.set(0.0);
        self.blend_vel.set(0.0);
    }

    /// Decide the side from this frame's headroom and ease the blend toward
    /// it. Reduced motion snaps the blend instead of easing it.
    pub fn advance(&mut self, frame: &PlacementFrame) -> PlacementOutput {
        self.side = decide_side(self.side, frame.space_above, frame.tooltip_h);
        let target = match self.side {
            SelectorSide::Above => 0.0,
            SelectorSide::Below => 1.0,
        };
        if frame.reduced_motion {
            self.blend.set(target);
            self.blend_vel.set(0.0);
        } else {
            spring_01(
                &self.blend,
                &self.blend_vel,
                target,
                frame.stiffness,
                frame.dt,
            );
        }
        PlacementOutput {
            side: self.side,
            blend: self.blend.get(),
        }
    }
}

/// Advance the selector placement and report whether the visible side or blend
/// changed this frame.
///
/// A reduced-motion snap sets the blend with zero velocity, so the redraw gate
/// cannot see it in [`SelectorPlacement::blend_velocity`]. Renderers repaint
/// when this returns true, which keeps a snapped selector from staying painted
/// while its hit region has already moved.
#[must_use]
pub fn advance_selector_placement(
    placement: &mut SelectorPlacement,
    frame: &PlacementFrame,
) -> bool {
    let before = (placement.side(), placement.blend());
    let output = placement.advance(frame);
    (output.side, output.blend) != before
}

/// Pick the selector side from the headroom above the pill.
///
/// Above wins by default and flips below once the space drops under the
/// selector height plus [`PLACEMENT_GAP`]. Coming back needs that plus
/// [`PLACEMENT_HYSTERESIS`], so one pixel of jitter at the line cannot flap
/// the order. Garbage in (non-finite or negative height) keeps the current
/// side instead of jumping.
pub fn decide_side(current: SelectorSide, space_above: f64, tooltip_h: f64) -> SelectorSide {
    if !space_above.is_finite() || !tooltip_h.is_finite() || tooltip_h < 0.0 {
        return current;
    }
    let needed = tooltip_h + PLACEMENT_GAP;
    match current {
        SelectorSide::Above => {
            if space_above < needed {
                SelectorSide::Below
            } else {
                SelectorSide::Above
            }
        }
        SelectorSide::Below => {
            if space_above >= needed + PLACEMENT_HYSTERESIS {
                SelectorSide::Above
            } else {
                SelectorSide::Below
            }
        }
    }
}

/// Extra window rows a platform keeps below the pill so the below slot fits
/// inside the window. Platforms add this to their window height once at
/// creation (not per flip) and leave content math untouched, so the pill
/// never moves and the blend animates inside room that is already there.
///
/// `const` so a platform can size its fixed drawing canvas at compile time from
/// the same formula, rather than restating the arithmetic in a constant.
pub const fn below_slot_extra(tooltip_h: f64) -> f64 {
    PLACEMENT_GAP + tooltip_h.max(0.0) + BELOW_SLOT_MARGIN
}

/// Selector origin for a blend value: horizontally centred on the pill.
/// Switch slots only at the invisible midpoint of the fade, never interpolate
/// through the pill body. Use [`tooltip_opacity`] for both paint and input.
/// Platforms paint at this origin and build their hit region from it on the
/// same frame, so the clickable box tracks the animation exactly.
#[allow(clippy::too_many_arguments)]
pub fn tooltip_origin(
    pill_x: f64,
    pill_y: f64,
    pill_w: f64,
    pill_h: f64,
    tooltip_w: f64,
    tooltip_h: f64,
    gap: f64,
    blend: f64,
) -> (f64, f64) {
    let x = pill_x + (pill_w - tooltip_w) / 2.0;
    let above_y = pill_y - gap - tooltip_h;
    let below_y = pill_y + pill_h + gap;
    let t = normalized_blend(blend);
    (x, if t < 0.5 { above_y } else { below_y })
}

fn normalized_blend(blend: f64) -> f64 {
    if blend.is_finite() {
        blend.clamp(0.0, 1.0)
    } else {
        0.0
    }
}

/// Fade out in the old slot, switch while hidden, then fade into the new
/// slot. Multiply by the normal tooltip reveal; invalid progress is hidden.
/// Callers must use this opacity when deciding whether to expose hit regions.
pub fn tooltip_opacity(progress: f64, blend: f64) -> f64 {
    let progress = if progress.is_finite() {
        progress.clamp(0.0, 1.0)
    } else {
        0.0
    };
    progress * (2.0 * normalized_blend(blend) - 1.0).abs()
}

#[cfg(test)]
mod tests {
    use super::*;

    const H: f64 = 32.0;
    const NEEDED: f64 = H + PLACEMENT_GAP;

    fn frame(space_above: f64, dt: f64) -> PlacementFrame {
        PlacementFrame {
            space_above,
            tooltip_h: H,
            stiffness: 170.0,
            dt,
            reduced_motion: false,
        }
    }

    fn reduced(space_above: f64) -> PlacementFrame {
        PlacementFrame {
            reduced_motion: true,
            ..frame(space_above, 1.0 / 60.0)
        }
    }

    /// Under reduced motion the blend is written, not sprung, so `blend_velocity` stays
    /// zero. Without a separate term the repaint gate saw a settled selector and the pill
    /// kept drawing it on the side it used to be -- stale until an unrelated event.
    #[test]
    fn a_reduced_motion_side_change_reports_that_it_moved() {
        let mut placement = SelectorPlacement::new();
        let above = placement.advance(&reduced(500.0));
        assert_eq!(above.blend, 0.0);
        placement.note_drawn();
        assert!(!placement.jumped());

        // No headroom left: the selector flips below in a single frame, with no spring.
        let below = placement.advance(&reduced(0.0));
        assert_eq!(below.blend, 1.0);
        assert_eq!(
            placement.blend_velocity(),
            0.0,
            "reduced motion must not leave a velocity behind"
        );

        assert!(
            placement.jumped(),
            "the frame gate needs a term that sees a reduced-motion jump"
        );
        placement.note_drawn();
        assert!(
            !placement.jumped(),
            "retiring the jump must let a resting selector stop repainting"
        );
    }

    #[test]
    fn above_is_the_default_side() {
        let placement = SelectorPlacement::new();
        assert_eq!(placement.side(), SelectorSide::Above);
        let out = SelectorPlacement::new().advance(&frame(500.0, 1.0 / 60.0));
        assert_eq!(out.side, SelectorSide::Above);
        assert_eq!(out.blend, 0.0);
    }

    #[test]
    fn six_pixel_rendered_gap_matches_the_side_boundary() {
        assert_eq!(PLACEMENT_GAP, 6.0);
        let pill_top = H + 6.0;
        let (_, selector_top) =
            tooltip_origin(0.0, pill_top, 100.0, 12.0, 80.0, H, PLACEMENT_GAP, 0.0);
        assert_eq!(selector_top, 0.0);
        assert_eq!(
            decide_side(SelectorSide::Above, pill_top, H),
            SelectorSide::Above
        );
        assert_eq!(
            decide_side(SelectorSide::Above, pill_top - 0.25, H),
            SelectorSide::Below
        );
    }

    #[test]
    fn exact_fit_stays_above() {
        assert_eq!(
            decide_side(SelectorSide::Above, NEEDED, H),
            SelectorSide::Above
        );
    }

    #[test]
    fn one_pixel_short_flips_below() {
        assert_eq!(
            decide_side(SelectorSide::Above, NEEDED - 1.0, H),
            SelectorSide::Below
        );
    }

    #[test]
    fn hysteresis_holds_below_near_the_line() {
        assert_eq!(
            decide_side(SelectorSide::Below, NEEDED + PLACEMENT_HYSTERESIS - 1.0, H),
            SelectorSide::Below
        );
        assert_eq!(
            decide_side(SelectorSide::Below, NEEDED + PLACEMENT_HYSTERESIS, H),
            SelectorSide::Above
        );
    }

    #[test]
    fn repeated_threshold_crossings_end_on_the_right_side() {
        let mut side = SelectorSide::Above;
        for space in [NEEDED - 2.0, NEEDED + 1.0, NEEDED - 0.5, NEEDED + 100.0] {
            side = decide_side(side, space, H);
        }
        assert_eq!(side, SelectorSide::Above);
        let mut side = SelectorSide::Above;
        for _ in 0..50 {
            side = decide_side(side, NEEDED - 0.5, H);
            side = decide_side(side, NEEDED + 1.0, H);
        }
        assert_eq!(side, SelectorSide::Below);
    }

    #[test]
    fn negative_headroom_goes_below() {
        assert_eq!(
            decide_side(SelectorSide::Above, -40.0, H),
            SelectorSide::Below
        );
    }

    #[test]
    fn zero_height_selector_needs_only_the_gap() {
        assert_eq!(
            decide_side(SelectorSide::Above, PLACEMENT_GAP, 0.0),
            SelectorSide::Above
        );
        assert_eq!(
            decide_side(SelectorSide::Above, PLACEMENT_GAP - 1.0, 0.0),
            SelectorSide::Below
        );
    }

    #[test]
    fn garbage_input_keeps_the_current_side() {
        assert_eq!(
            decide_side(SelectorSide::Above, f64::NAN, H),
            SelectorSide::Above
        );
        assert_eq!(
            decide_side(SelectorSide::Below, f64::INFINITY, H),
            SelectorSide::Below
        );
        assert_eq!(
            decide_side(SelectorSide::Above, 500.0, f64::NAN),
            SelectorSide::Above
        );
        assert_eq!(
            decide_side(SelectorSide::Below, 500.0, -1.0),
            SelectorSide::Below
        );
    }

    #[test]
    fn reduced_motion_snaps_to_below_in_one_frame() {
        let mut placement = SelectorPlacement::new();
        let out = placement.advance(&PlacementFrame {
            reduced_motion: true,
            ..frame(0.0, 1.0 / 60.0)
        });
        assert_eq!(out.side, SelectorSide::Below);
        assert_eq!(out.blend, 1.0);
    }

    #[test]
    fn advance_selector_placement_reports_a_change_without_velocity() {
        let mut placement = SelectorPlacement::new();
        let mut frame = PlacementFrame {
            reduced_motion: true,
            ..frame(0.0, 0.02)
        };
        // A reduced-motion flip snaps the side with zero velocity, so the change
        // is visible only through the helper's return value.
        assert!(advance_selector_placement(&mut placement, &frame));
        assert_eq!(placement.blend_velocity(), 0.0);
        // The same frame repeats the same state and must not ask for a repaint.
        assert!(!advance_selector_placement(&mut placement, &frame));
        // A flip back to above changes the side again.
        frame.space_above = 200.0;
        assert!(advance_selector_placement(&mut placement, &frame));
        assert_eq!(placement.blend_velocity(), 0.0);
    }

    #[test]
    fn blend_eases_to_below_without_overshoot() {
        let mut placement = SelectorPlacement::new();
        let mut last = 0.0;
        for _ in 0..600 {
            let out = placement.advance(&frame(0.0, 1.0 / 60.0));
            assert!(out.blend >= last, "blend moved backwards");
            assert!(out.blend <= 1.0, "blend overshot below");
            last = out.blend;
            if out.blend == 1.0 {
                break;
            }
        }
        assert_eq!(placement.advance(&frame(0.0, 1.0 / 60.0)).blend, 1.0);
    }

    #[test]
    fn origin_centres_above_and_below() {
        let (x, y) = tooltip_origin(240.0, 100.0, 120.0, 32.0, 160.0, H, 6.0, 0.0);
        assert_eq!(x, 220.0);
        assert_eq!(y, 100.0 - 6.0 - H);
        let (x, y) = tooltip_origin(240.0, 100.0, 120.0, 32.0, 160.0, H, 6.0, 1.0);
        assert_eq!(x, 220.0);
        assert_eq!(y, 100.0 + 32.0 + 6.0);
    }

    #[test]
    fn midpoint_switches_slots_only_while_hidden() {
        let (_, bottom) = tooltip_origin(0.0, 100.0, 120.0, 32.0, 160.0, H, 6.0, 1.0);
        let (_, mid) = tooltip_origin(0.0, 100.0, 120.0, 32.0, 160.0, H, 6.0, 0.5);
        assert_eq!(mid, bottom);
        assert_eq!(tooltip_opacity(1.0, 0.5), 0.0);
    }

    #[test]
    fn selector_never_overlaps_the_pill_during_a_side_change() {
        for index in 0..=1000 {
            let blend = index as f64 / 1000.0;
            let (_, y) = tooltip_origin(0.0, 100.0, 120.0, 32.0, 160.0, H, 6.0, blend);
            assert!(y + H <= 100.0 || y >= 132.0, "overlap at {blend}");
        }
    }

    #[test]
    fn transition_opacity_preserves_endpoints_and_sanitizes_invalid_input() {
        for progress in [0.0, 0.1, 0.5, 1.0] {
            assert_eq!(tooltip_opacity(progress, 0.0), progress);
            assert_eq!(tooltip_opacity(progress, 1.0), progress);
            assert_eq!(tooltip_opacity(progress, 0.5), 0.0);
            assert_eq!(tooltip_opacity(progress, 0.25), progress * 0.5);
            assert_eq!(tooltip_opacity(progress, 0.75), progress * 0.5);
        }
        assert_eq!(tooltip_opacity(f64::NAN, 0.0), 0.0);
        assert_eq!(tooltip_opacity(f64::INFINITY, 1.0), 0.0);
        assert_eq!(tooltip_opacity(1.0, f64::NAN), 1.0);
    }

    #[test]
    fn origin_clamps_wild_blend_values() {
        let (_, top) = tooltip_origin(0.0, 100.0, 120.0, 32.0, 160.0, H, 6.0, 0.0);
        let (_, bottom) = tooltip_origin(0.0, 100.0, 120.0, 32.0, 160.0, H, 6.0, 1.0);
        assert_eq!(
            tooltip_origin(0.0, 100.0, 120.0, 32.0, 160.0, H, 6.0, -3.0).1,
            top
        );
        assert_eq!(
            tooltip_origin(0.0, 100.0, 120.0, 32.0, 160.0, H, 6.0, 9.0).1,
            bottom
        );
        assert_eq!(
            tooltip_origin(0.0, 100.0, 120.0, 32.0, 160.0, H, 6.0, f64::NAN).1,
            top
        );
    }

    #[test]
    fn below_slot_extra_covers_gap_height_and_margin() {
        assert_eq!(below_slot_extra(32.0), 6.0 + 32.0 + 4.0);
        assert_eq!(below_slot_extra(24.0), 6.0 + 24.0 + 4.0);
        assert_eq!(below_slot_extra(-5.0), 6.0 + 0.0 + 4.0);
    }

    #[test]
    fn reset_returns_to_above() {
        let mut placement = SelectorPlacement::new();
        placement.advance(&frame(0.0, 1.0 / 60.0));
        assert_eq!(placement.side(), SelectorSide::Below);
        placement.reset();
        assert_eq!(placement.side(), SelectorSide::Above);
        let out = placement.advance(&frame(500.0, 1.0 / 60.0));
        assert_eq!((out.side, out.blend), (SelectorSide::Above, 0.0));
    }
}
