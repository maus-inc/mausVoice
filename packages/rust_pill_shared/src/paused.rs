//! The paused mark: two bars that say "held", not "working".
//!
//! Paused used to be painted as the loading line, static and dimmed. The two
//! states then shared one picture, so a glance at the pill could not tell a
//! transcription in progress from a recording the user had stopped. A state
//! needs its own mark: the loading line sweeps, and paused shows the universal
//! pause glyph, the same pair of bars the pill's own pause control draws.
//!
//! The geometry lives here so the three backends walk one set of rectangles
//! rather than re-deriving proportions from a height.

/// One bar of the paused mark, in the capsule's own space.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Bar {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// The two bars, plus the corner radius that rounds their ends to match the
/// capsule's own language.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PausedMark {
    pub bars: [Bar; 2],
    pub radius: f64,
}

/// Bar height as a fraction of the capsule height.
const BAR_HEIGHT_FRAC: f64 = 0.46;
/// Bar width as a fraction of the capsule height.
const BAR_WIDTH_FRAC: f64 = 0.15;
/// Gap between the bars, as a fraction of the capsule height.
const BAR_GAP_FRAC: f64 = 0.16;
/// Paint alpha for the bars at full crossfade. The ribbon peaks near 0.9, so a
/// paused mark slightly under it reads as the same material at rest.
pub const PAUSED_BAR_ALPHA: f64 = 0.8;

impl PausedMark {
    /// The mark centred in a capsule at `(x, y, w, h)`.
    ///
    /// Bars scale with height, not width, so the mark keeps its weight as the
    /// pill grows out of the idle sliver and as it deforms under a drag.
    pub fn for_capsule(x: f64, y: f64, w: f64, h: f64) -> Self {
        let bar_h = h * BAR_HEIGHT_FRAC;
        let bar_w = h * BAR_WIDTH_FRAC;
        let gap = h * BAR_GAP_FRAC;
        let total = bar_w * 2.0 + gap;
        let left = x + (w - total) / 2.0;
        let top = y + (h - bar_h) / 2.0;
        Self {
            bars: [
                Bar {
                    x: left,
                    y: top,
                    w: bar_w,
                    h: bar_h,
                },
                Bar {
                    x: left + bar_w + gap,
                    y: top,
                    w: bar_w,
                    h: bar_h,
                },
            ],
            radius: bar_w / 2.0,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const CAPSULE: (f64, f64, f64, f64) = (240.0, 100.0, 120.0, 32.0);

    fn mark() -> PausedMark {
        PausedMark::for_capsule(CAPSULE.0, CAPSULE.1, CAPSULE.2, CAPSULE.3)
    }

    #[test]
    fn the_mark_is_centred_in_the_capsule() {
        let m = mark();
        let first = m.bars[0];
        let last = m.bars[1];
        let centre = (first.x + last.x + last.w) / 2.0;
        assert!((centre - (CAPSULE.0 + CAPSULE.2 / 2.0)).abs() < 1e-9);
        let v_centre = first.y + first.h / 2.0;
        assert!((v_centre - (CAPSULE.1 + CAPSULE.3 / 2.0)).abs() < 1e-9);
    }

    #[test]
    fn the_bars_are_symmetric_and_equal() {
        let m = mark();
        let [a, b] = m.bars;
        assert_eq!((a.w, a.h, a.y), (b.w, b.h, b.y));
        let left_gap = a.x - CAPSULE.0;
        let right_gap = CAPSULE.0 + CAPSULE.2 - (b.x + b.w);
        assert!((left_gap - right_gap).abs() < 1e-9);
    }

    #[test]
    fn the_mark_stays_inside_the_capsule() {
        let m = mark();
        for bar in m.bars {
            assert!(bar.x > CAPSULE.0 + CAPSULE.3 / 2.0);
            assert!(bar.x + bar.w < CAPSULE.0 + CAPSULE.2 - CAPSULE.3 / 2.0);
            assert!(bar.y > CAPSULE.1);
            assert!(bar.y + bar.h < CAPSULE.1 + CAPSULE.3);
        }
    }

    #[test]
    fn the_bars_never_touch_each_other() {
        let m = mark();
        assert!(m.bars[0].x + m.bars[0].w < m.bars[1].x);
    }

    #[test]
    fn the_mark_scales_with_height_so_it_reads_the_same_at_any_pill_size() {
        let small = PausedMark::for_capsule(0.0, 0.0, 60.0, 16.0);
        let large = PausedMark::for_capsule(0.0, 0.0, 240.0, 64.0);
        let ratio = large.bars[0].h / small.bars[0].h;
        assert!((ratio - 4.0).abs() < 1e-9);
        assert!((large.radius / small.radius - 4.0).abs() < 1e-9);
    }
}
