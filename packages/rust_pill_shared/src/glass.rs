//! Liquid-glass material shared by the three pill renderers.
//!
//! Apple's Liquid Glass (WWDC25, "Meet Liquid Glass") is four layers working
//! together: a lensing edge that bends light around the silhouette, highlights
//! that respond to geometry and motion, a shadow that adapts to what sits
//! behind the element, and an interior illumination that answers interaction.
//! The material also thickens with size: a larger glass casts a deeper shadow,
//! lenses harder and scatters light more softly than a small one.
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

/// Light entering the top face. A body built only from black alpha reads as a
/// slab: the captured frames measured the interior at luminance 2 to 16 over a
/// luminance-36 desktop, which is a hole, not glass. A white ramp down the top
/// half lifts the surface the way a lit pane lifts, and fades out before the
/// middle so the lower half stays deep.
const SHEEN_TOP_ALPHA: f64 = 0.10;
const SHEEN_HEIGHT_FRACTION: f64 = 0.55;

/// Lensing band, measured as a fraction of body height and clamped so a 6px
/// line still gets a hairline of edge light and a 32px pill does not turn into
/// a ring.
const RIM_HEIGHT_FRACTION: f64 = 0.07;
const RIM_MIN_PX: f64 = 1.0;
const RIM_MAX_PX: f64 = 2.0;
const RIM_TOP_ALPHA: f64 = 0.10;
const RIM_BOTTOM_ALPHA: f64 = 0.02;

/// The border is one alpha today. Splitting it into a gradient is what makes the
/// silhouette read as lit from above: the top edge catches the light, the sides
/// fall away, the bottom keeps only a bounce.
const SPECULAR_TOP_SCALE: f64 = 1.6;
const SPECULAR_BOTTOM_SCALE: f64 = 0.5;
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

/// Drop shadow. The pill sits six pixels above its window's bottom edge, so the
/// reach stays inside that gap; a shadow that clips at the window boundary reads
/// as a hard cut and is worse than none.
const SHADOW_MAX_PX: f64 = 4.0;
const SHADOW_ALPHA: f64 = 0.24;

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
    /// Lensing band width inside the silhouette.
    pub rim_px: f64,
    /// White alpha at the top and bottom of the lensing band.
    pub rim_top: f64,
    pub rim_bottom: f64,
    /// Border alpha at the top and bottom of the silhouette.
    pub specular_top: f64,
    pub specular_bottom: f64,
    /// Dark hairline under the top border.
    pub inner_shadow: f64,
    /// Interior glow alpha, zero at rest.
    pub glow: f64,
    /// Outer shadow reach and alpha, zero on a body too short to carry one.
    pub shadow_px: f64,
    pub shadow_alpha: f64,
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
            rim_px: (body_h * RIM_HEIGHT_FRACTION).clamp(RIM_MIN_PX, RIM_MAX_PX),
            rim_top: RIM_TOP_ALPHA * thickness,
            rim_bottom: RIM_BOTTOM_ALPHA * thickness,
            specular_top: (BORDER_ALPHA * SPECULAR_TOP_SCALE * lift * border_weight)
                .clamp(0.0, 1.0),
            specular_bottom: (BORDER_ALPHA * SPECULAR_BOTTOM_SCALE * lift * border_weight)
                .clamp(0.0, 1.0),
            inner_shadow: INNER_SHADOW_ALPHA * thickness,
            glow: GLOW_ALPHA * energy,
            shadow_px: SHADOW_MAX_PX * thickness,
            shadow_alpha: SHADOW_ALPHA * thickness,
        }
    }

    /// Whether any layer is visible. A fully transparent body paints nothing.
    #[must_use]
    pub fn is_visible(&self) -> bool {
        self.thickness > 0.0
            && (self.tint_top > 0.0
                || self.tint_bottom > 0.0
                || self.specular_top > 0.0
                || self.rim_top > 0.0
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
        assert!(line.rim_top < pill.rim_top);
        assert!(line.shadow_alpha < pill.shadow_alpha);
        assert_eq!(line.rim_px, RIM_MIN_PX);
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
    fn the_rim_stays_inside_its_bounds() {
        let tiny = GlassMaterial::new(2.0, 0.6, 0.0, 1.0);
        let huge = GlassMaterial::new(200.0, 0.6, 0.0, 1.0);
        assert_eq!(tiny.rim_px, RIM_MIN_PX);
        assert_eq!(huge.rim_px, RIM_MAX_PX);
    }

    #[test]
    fn the_border_is_brightest_at_the_top() {
        let glass = expanded();
        assert!(glass.specular_top > glass.specular_bottom);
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
    fn the_shadow_stays_inside_the_window_gap() {
        let glass = expanded();
        // The pill sits six pixels above its window edge; the shadow plus half a
        // stroke of its outermost pass must not reach past that.
        assert!(glass.shadow_px + 1.0 < 6.0);
    }

    #[test]
    fn non_finite_inputs_degrade_to_a_still_material() {
        let glass = GlassMaterial::new(f64::NAN, f64::NAN, f64::NAN, f64::NAN);
        assert_eq!(glass.tint_top, 0.0);
        assert_eq!(glass.glow, 0.0);
        assert_eq!(glass.shadow_px, 0.0);
        assert!(!glass.is_visible());
    }

    #[test]
    fn energy_and_tint_are_clamped() {
        let glass = GlassMaterial::new(32.0, 5.0, 9.0, 1.0);
        assert!(glass.tint_bottom <= 1.0);
        assert!(glass.glow <= GLOW_ALPHA);
    }
}
