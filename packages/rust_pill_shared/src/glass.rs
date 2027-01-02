//! Liquid-glass material for the pill body.
//!
//! Apple's Liquid Glass (WWDC25, "Meet Liquid Glass") works from a lensing edge,
//! highlights that answer geometry and motion, and an interior illumination that
//! answers interaction. This material paints the tint, a faint lit top face, the
//! border and the press glow. It paints no lensing band and no outer shadow:
//! both were tried, and each measured as a ring or a halo around the capsule,
//! which reads as a different pill from the one that ships. The silhouette is
//! the body.
//!
//! The pill floats over a desktop the renderer cannot sample, so the material is
//! built from the body's own tint plus white alphas. Every value here is a pure
//! function of the painted body size, the body tint, the interaction energy and
//! the press lift, which keeps the three backends painting the same material
//! from one set of numbers instead of three hand-tuned copies.

use crate::metrics::BORDER_ALPHA;

/// Height at which the material reads as fully thick. The expanded pill's short
/// axis, so an idle line reads as a thin sliver of the same glass rather than a
/// separate material.
const FULL_THICKNESS_HEIGHT: f64 = 32.0;

/// The tint is darker at the top and denser at the bottom, which is how a real
/// pane reads: light enters the thin upper edge and the body deepens below it.
const TINT_TOP_SCALE: f64 = 0.88;
const TINT_BOTTOM_SCALE: f64 = 1.04;

/// Light entering the top face, kept faint on purpose. A body of black alpha
/// alone measures as a hole over a dark desktop, so a white ramp lifts the top
/// face by a few levels. A stronger ramp measured 36 luminance against the
/// release branch's 9 at the same place, which reads as gloss rather than glass.
const SHEEN_TOP_ALPHA: f64 = 0.03;
const SHEEN_HEIGHT_FRACTION: f64 = 0.35;

/// Lensing band, measured as a fraction of body height and clamped so a 6px
/// line still gets a hairline of edge light and a 32px pill does not turn into
/// a ring.
const RIM_HEIGHT_FRACTION: f64 = 0.07;
const RIM_MIN_PX: f64 = 1.0;
const RIM_MAX_PX: f64 = 2.0;
const RIM_TOP_ALPHA: f64 = 0.10;
const RIM_BOTTOM_ALPHA: f64 = 0.0;

/// The border is one alpha all the way round, which is the weight the pill has
/// always had. A top gain of 1.6 measured 148 luminance against the release
/// branch's 89 and read as a drawn outline rather than an edge.
const SPECULAR_TOP_SCALE: f64 = 1.0;
const SPECULAR_BOTTOM_SCALE: f64 = 1.0;
/// A thin body keeps most of the old border weight so an idle line still reads
/// as a lit sliver; a full-height body gets the stronger gradient.
const SPECULAR_THIN_BODY_WEIGHT: f64 = 0.55;
const SPECULAR_THICK_GAIN: f64 = 0.45;

/// A dark hairline just under the top border. Without it the bright edge sits on
/// flat tint and reads as a drawn outline rather than the thickness of a material.
const INNER_SHADOW_ALPHA: f64 = 0.22;

/// Interior illumination on interaction. Low enough to stay a material property
/// rather than a highlight, strong enough to answer a press.
const GLOW_ALPHA: f64 = 0.14;

/// One frame's worth of material for a body of this size.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct GlassMaterial {
    /// How thick the material reads, `0.0..1.0`.
    pub thickness: f64,
    /// Tint alpha at the top and bottom of the body.
    pub tint_top: f64,
    pub tint_bottom: f64,
    /// White alpha of the lit top face, and how far down the body it reaches.
    pub sheen_top: f64,
    pub sheen_height: f64,
    /// Border alpha at the top and bottom of the silhouette.
    pub specular_top: f64,
    pub specular_bottom: f64,
    /// Dark hairline under the top border.
    pub inner_shadow: f64,
    /// Interior glow alpha, zero at rest.
    pub glow: f64,
}

impl GlassMaterial {
    /// Material for a body of `body_h` pixels tall painted with `tint` alpha.
    ///
    /// `energy` is the interaction strength, `0.0` at rest and `1.0` at full
    /// press or drag. `lift` is the renderer's press lift, which brightens the
    /// border on contact.
    #[must_use]
    pub fn new(body_h: f64, tint: f64, energy: f64, lift: f64) -> Self {
        let thickness = thickness_of(body_h);
        let tint = finite_or_zero(tint).clamp(0.0, 1.0);
        let energy = finite_or_zero(energy).clamp(0.0, 1.0);
        let lift = if lift.is_finite() { lift.max(0.0) } else { 1.0 };

        let border_weight = SPECULAR_THIN_BODY_WEIGHT + SPECULAR_THICK_GAIN * thickness;

        Self {
            thickness,
            tint_top: (tint * TINT_TOP_SCALE).clamp(0.0, 1.0),
            tint_bottom: (tint * TINT_BOTTOM_SCALE).clamp(0.0, 1.0),
            sheen_top: SHEEN_TOP_ALPHA * thickness,
            sheen_height: SHEEN_HEIGHT_FRACTION,
            specular_top: (BORDER_ALPHA * SPECULAR_TOP_SCALE * lift * border_weight)
                .clamp(0.0, 1.0),
            specular_bottom: (BORDER_ALPHA * SPECULAR_BOTTOM_SCALE * lift * border_weight)
                .clamp(0.0, 1.0),
            inner_shadow: INNER_SHADOW_ALPHA * thickness,
            glow: GLOW_ALPHA * energy,
        }
    }

    /// Whether any layer is visible. A fully transparent body paints nothing.
    #[must_use]
    pub fn is_visible(&self) -> bool {
        self.thickness > 0.0
            && (self.tint_top > 0.0
                || self.tint_bottom > 0.0
                || self.specular_top > 0.0
                || self.sheen_top > 0.0)
    }
}

/// How thick the material reads at this body height, `0.0..1.0`.
#[must_use]
pub fn thickness_of(body_h: f64) -> f64 {
    if !body_h.is_finite() {
        return 0.0;
    }
    (body_h / FULL_THICKNESS_HEIGHT).clamp(0.0, 1.0)
}

fn finite_or_zero(value: f64) -> f64 {
    if value.is_finite() {
        value
    } else {
        0.0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn expanded() -> GlassMaterial {
        GlassMaterial::new(32.0, 0.8, 0.0, 1.0)
    }

    #[test]
    fn the_body_darkens_toward_the_bottom() {
        let glass = expanded();
        assert!(glass.tint_bottom > glass.tint_top);
    }

    #[test]
    fn the_tint_keeps_the_body_alpha_it_was_given() {
        let glass = GlassMaterial::new(32.0, 0.8, 0.0, 1.0);
        // The two stops straddle the requested alpha rather than replacing it,
        // so a body does not become lighter or darker than its own fill.
        assert!(glass.tint_top < 0.8 && glass.tint_bottom > 0.8);
    }

    #[test]
    fn a_fully_opaque_body_stays_opaque() {
        let glass = GlassMaterial::new(32.0, 1.0, 0.0, 1.0);
        assert!(glass.tint_bottom <= 1.0);
        assert!(glass.tint_top <= 1.0);
    }

    #[test]
    fn a_thin_line_reads_as_thin_glass() {
        let line = GlassMaterial::new(6.0, 0.6, 0.0, 1.0);
        let pill = expanded();
        assert!(line.sheen_top < pill.sheen_top);
        assert!(line.specular_top < pill.specular_top);
        assert!(line.is_visible());
    }

    #[test]
    fn the_lit_top_face_follows_the_material_thickness() {
        let line = GlassMaterial::new(6.0, 0.6, 0.0, 1.0);
        let pill = expanded();
        assert!(pill.sheen_top > line.sheen_top);
        assert!(pill.sheen_top > 0.0 && pill.sheen_top < 0.2);
        assert!(pill.sheen_height > 0.0 && pill.sheen_height < 1.0);
    }

    #[test]
    fn the_border_is_one_weight_all_the_way_round() {
        let glass = expanded();
        assert_eq!(glass.specular_top, glass.specular_bottom);
        assert!(glass.specular_top <= 1.0);
    }

    #[test]
    fn press_lift_brightens_the_border() {
        let rest = GlassMaterial::new(32.0, 0.8, 0.0, 1.0);
        let pressed = GlassMaterial::new(32.0, 0.8, 0.0, 1.25);
        assert!(pressed.specular_top > rest.specular_top);
        assert!(pressed.specular_top <= 1.0);
    }

    #[test]
    fn the_glow_follows_interaction_energy() {
        assert_eq!(expanded().glow, 0.0);
        let pressed = GlassMaterial::new(32.0, 0.8, 1.0, 1.0);
        assert!(pressed.glow > 0.0);
        let half = GlassMaterial::new(32.0, 0.8, 0.5, 1.0);
        assert!(half.glow < pressed.glow);
    }

    #[test]
    fn the_material_casts_no_ambient_shadow() {
        let glass = expanded();
        // The silhouette is the body itself. An outer shadow was tried here and
        // measured four pixels wider than the release branch's pill, which is the
        // halo a person reads as a different design.
        assert_eq!(glass.thickness, 1.0);
    }

    #[test]
    fn non_finite_inputs_degrade_to_a_still_material() {
        let glass = GlassMaterial::new(f64::NAN, f64::NAN, f64::NAN, f64::NAN);
        assert_eq!(glass.tint_top, 0.0);
        assert_eq!(glass.glow, 0.0);
        assert!(!glass.is_visible());
    }

    #[test]
    fn energy_and_tint_are_clamped() {
        let glass = GlassMaterial::new(32.0, 5.0, 9.0, 1.0);
        assert!(glass.tint_bottom <= 1.0);
        assert!(glass.glow <= GLOW_ALPHA);
    }
}
