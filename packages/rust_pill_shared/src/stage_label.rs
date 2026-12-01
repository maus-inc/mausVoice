//! The stage label on the loading pill, placed once for every renderer.
//!
//! The renderers differ in how they measure and paint text. They do not differ
//! in what is drawn: which label, how it is trimmed to its slot, where it sits
//! and how opaque it is. Those decisions live here so GTK, macOS and Windows
//! cannot drift apart.

use crate::loading_arc::CircularLoadingLayout;

/// Measured bounds of a label, as a renderer's font backend reports them.
///
/// Backends that position text by its top-left corner (Direct2D) set both
/// bearings to zero. Backends that position by baseline (Cairo, CoreGraphics)
/// pass the real bearings so [`StageLabel::baseline`] can convert.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LabelMetrics {
    pub width: f64,
    pub height: f64,
    pub x_bearing: f64,
    pub y_bearing: f64,
}

/// The horizontal run a label is trimmed to and centred in.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct StageSlot {
    pub left: f64,
    pub width: f64,
}

impl StageSlot {
    /// The centred slot across the verbatim bar. Its width is the bar's
    /// elision budget, and the label stays centred on the pill whatever that
    /// width is.
    pub fn bar(rx: f64, pill_w: f64, expanded_pill_w: f64) -> Self {
        let width = crate::loading_stage_text_budget(pill_w, expanded_pill_w);
        Self {
            left: rx + (pill_w - width) / 2.0,
            width,
        }
    }

    /// The run to the right of the arc, used by the circular style.
    pub fn beside_arc(layout: &CircularLoadingLayout) -> Self {
        Self {
            left: layout.text_left,
            width: layout.text_budget(),
        }
    }

    /// Left edge for a run of `text_w` centred in this slot.
    pub fn origin_x(&self, text_w: f64) -> f64 {
        self.left + (self.width - text_w) / 2.0
    }

    /// Trims `stage` with an ellipsis so it fits this slot.
    pub fn fit<F>(&self, stage: &str, measure: F) -> String
    where
        F: Fn(&str) -> f64,
    {
        crate::text_fit::elide_to_width(stage, self.width, "…", measure)
    }
}

/// A stage label ready to paint.
#[derive(Clone, Debug, PartialEq)]
pub struct StageLabel {
    /// The trimmed text.
    pub text: String,
    /// Bounds of `text` as the backend measured them.
    pub metrics: LabelMetrics,
    /// Left edge of the text box.
    pub left: f64,
    /// Top edge of the text box.
    pub top: f64,
    /// Opacity for this frame.
    pub alpha: f64,
}

impl StageLabel {
    /// Origin for backends that place text by baseline. The ink of the text
    /// starts at `left` and its box at `top`.
    pub fn baseline(&self) -> (f64, f64) {
        (
            self.left - self.metrics.x_bearing,
            self.top - self.metrics.y_bearing,
        )
    }
}

/// Trims `stage` to `slot`, measures it and centres it vertically in the pill
/// whose top edge is `pill_y` and height is `pill_h`.
///
/// Returns `None` when there is nothing to draw, or when `measure` cannot
/// measure the final text. A frame is then skipped rather than painted from a
/// guessed origin. Trimming treats an unmeasurable piece as zero width, so
/// only the final measurement decides whether the label is drawn.
pub fn place<M>(
    stage: &str,
    slot: StageSlot,
    pill_y: f64,
    pill_h: f64,
    expand_t: f64,
    measure: M,
) -> Option<StageLabel>
where
    M: Fn(&str) -> Option<LabelMetrics>,
{
    let stage = crate::active_stage_text(Some(stage))?;
    let text = slot.fit(stage, |s| measure(s).map_or(0.0, |m| m.width));
    let metrics = measure(&text)?;
    Some(StageLabel {
        left: slot.origin_x(metrics.width),
        top: pill_y + (pill_h - metrics.height) / 2.0,
        alpha: crate::loading_stage_text_alpha(expand_t),
        text,
        metrics,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A fixed-advance font: 6 px per character, 12 px tall, no bearings.
    fn fixed(s: &str) -> Option<LabelMetrics> {
        Some(LabelMetrics {
            width: s.chars().count() as f64 * 6.0,
            height: 12.0,
            x_bearing: 0.0,
            y_bearing: 0.0,
        })
    }

    #[test]
    fn bar_slot_centres_the_label_on_the_pill_whatever_the_budget() {
        let (rx, pill_w, expanded) = (100.0, 200.0, 300.0);
        let slot = StageSlot::bar(rx, pill_w, expanded);
        let budget = crate::loading_stage_text_budget(pill_w, expanded);
        assert_eq!(slot.width, budget);
        for w in [0.0, 40.0, budget] {
            let centred = rx + (pill_w - w) / 2.0;
            assert!((slot.origin_x(w) - centred).abs() < 1e-9, "width {w}");
        }
    }

    #[test]
    fn beside_arc_matches_the_circular_layout_origin() {
        let layout = crate::loading_arc::circular_loading_layout(0.0, 0.0, 240.0, 40.0, true);
        let slot = StageSlot::beside_arc(&layout);
        // Compare against the formula itself, not against stage_text_x, which
        // delegates to this same slot and so could never disagree with it.
        for w in [0.0, 30.0, 90.0] {
            let expected = layout.text_left + (layout.text_budget() - w) / 2.0;
            assert!((slot.origin_x(w) - expected).abs() < 1e-9, "width {w}");
        }
    }

    #[test]
    fn fit_elides_to_the_slot_width() {
        let slot = StageSlot {
            left: 0.0,
            width: 60.0,
        };
        let text = slot.fit("a stage label that is far too long", |s| {
            s.chars().count() as f64 * 6.0
        });
        assert!(text.chars().count() as f64 * 6.0 <= 60.0 + 1e-9);
        assert!(text.ends_with('…'));
    }

    #[test]
    fn place_trims_centres_and_uses_the_shared_alpha() {
        let slot = StageSlot {
            left: 10.0,
            width: 120.0,
        };
        let label = place("Sending", slot, 4.0, 40.0, 1.0, fixed).expect("measurable");
        assert_eq!(label.text, "Sending");
        assert_eq!(label.metrics.width, 42.0);
        assert!((label.left - (10.0 + (120.0 - 42.0) / 2.0)).abs() < 1e-9);
        assert!((label.top - (4.0 + (40.0 - 12.0) / 2.0)).abs() < 1e-9);
        assert_eq!(label.alpha, crate::loading_stage_text_alpha(1.0));
    }

    #[test]
    fn place_skips_blank_stage_text() {
        let slot = StageSlot {
            left: 0.0,
            width: 120.0,
        };
        assert!(place("   ", slot, 0.0, 40.0, 1.0, fixed).is_none());
    }

    #[test]
    fn place_skips_when_the_final_measure_fails() {
        let slot = StageSlot {
            left: 0.0,
            width: 120.0,
        };
        assert!(place("Sending", slot, 0.0, 40.0, 1.0, |_| None).is_none());
    }

    #[test]
    fn baseline_moves_the_box_origin_by_the_bearings() {
        let label = StageLabel {
            text: "x".into(),
            metrics: LabelMetrics {
                width: 8.0,
                height: 10.0,
                x_bearing: 1.5,
                y_bearing: -9.0,
            },
            left: 20.0,
            top: 5.0,
            alpha: 1.0,
        };
        assert_eq!(label.baseline(), (18.5, 14.0));
    }
}
