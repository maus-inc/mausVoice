//! The waveform meter's geometry, shared by the three pill renderers.
//!
//! Each backend drew this itself, and the copies had drifted: macOS inset the wave
//! from the capsule's ends while GTK and Windows ran it edge to edge, so the same
//! meter was cut by the rounded caps on two platforms and not on the third. All
//! three also sized the amplitude from the pill's *full* height and then clipped
//! it, so a loud level put the peaks two to three pill-heights away from the
//! baseline. What survived the clip was a pair of near-vertical strokes crossing
//! in the middle, which reads as a scribble rather than as a level.
//!
//! One sampler now owns the geometry. The amplitude is bounded by the room a
//! stroke actually has between the baseline and the inside of the outline, the
//! level keeps its dynamics as a fraction of the meter's own scale, and both ends
//! keep the same inset on every platform. The sampler yields points, so a renderer
//! walks them with the path primitives it already has and a frame still allocates
//! nothing.

use crate::metrics::{MAX_AMPLITUDE, MIN_AMPLITUDE, STROKE_WIDTH, TAU};

/// One band of the meter. The three bands share a baseline and differ in how
/// fast they travel across the pill, how loudly they respond and how bright
/// they are, which is what makes them read as one ribbon rather than one line.
pub struct WaveConfig {
    pub frequency: f64,
    pub multiplier: f64,
    pub phase_offset: f64,
    pub opacity: f64,
}

/// The bands, brightest and loudest first, so the ribbon has a front edge.
pub const WAVE_CONFIGS: &[WaveConfig] = &[
    WaveConfig {
        frequency: 0.8,
        multiplier: 1.6,
        phase_offset: 0.0,
        opacity: 1.0,
    },
    WaveConfig {
        frequency: 1.0,
        multiplier: 1.35,
        phase_offset: 0.85,
        opacity: 0.78,
    },
    WaveConfig {
        frequency: 1.25,
        multiplier: 1.05,
        phase_offset: 1.7,
        opacity: 0.56,
    },
];

/// Fraction of the available room a full level fills. The remainder is the
/// headroom that keeps a peak from touching the outline, which is what makes a
/// loud take read as a filled meter rather than as a clipped one.
const PEAK_FILL: f64 = 0.85;

/// Clearance between a peak and the inside of the outline, in layout units.
/// One pixel of gap at 6x zoom still reads as the ribbon touching the border,
/// so the peaks stop short enough to leave air around the stroke.
const PEAK_CLEARANCE: f64 = 2.5;

/// Inset each end of the wave keeps from the capsule's edge, as a fraction of
/// the pill's height.
///
/// A quarter of the height is where the end cap still has three quarters of its
/// half-height, so the first and last crests sit inside the cap's curve instead
/// of being cut square by it. Both the inset and the amplitude scale with the
/// height, so the clearance holds at every pill size.
pub fn wave_inset(pill_h: f64) -> f64 {
    pill_h * 0.25
}

/// The capsule a meter is drawn into, plus the frame's own level and fade.
///
/// `level` is the meter's smoothed 0 to 1 loudness. `fade` is the hand-over to
/// the paused bar, which flattens the wave onto the baseline as it reaches zero.
pub struct WaveFrame {
    pub rx: f64,
    pub ry: f64,
    pub pill_w: f64,
    pub pill_h: f64,
    pub level: f64,
    pub fade: f64,
}

impl WaveFrame {
    /// Half-amplitude for one band. It can never put a stroke outside the
    /// capsule, at any level and any pill height.
    pub fn amplitude(&self, multiplier: f64) -> f64 {
        let factor = (self.level * multiplier).clamp(MIN_AMPLITUDE, MAX_AMPLITUDE);
        let room = ((self.pill_h - STROKE_WIDTH) / 2.0 - PEAK_CLEARANCE).max(0.5);
        let fill = (factor / MAX_AMPLITUDE).clamp(0.0, 1.0);
        let amplitude = (room * fill * PEAK_FILL).clamp(room.min(1.0), room);
        amplitude * self.fade.clamp(0.0, 1.0)
    }

    /// The samples of one band, from the left inset to the right inset.
    ///
    /// The points come back in the caller's own coordinate space. The iterator
    /// borrows nothing from a heap buffer: it is the same `move` arithmetic the
    /// three renderers used to inline.
    pub fn points<'a>(
        &'a self,
        config: &'a WaveConfig,
        phase: f64,
    ) -> impl Iterator<Item = (f64, f64)> + 'a {
        let amplitude = self.amplitude(config.multiplier);
        let inset = wave_inset(self.pill_h);
        let wave_w = (self.pill_w - inset * 2.0).max(1.0);
        let baseline = self.ry + self.pill_h / 2.0;
        let segments = (wave_w / 2.0).max(72.0) as usize;
        let (rx, frequency) = (self.rx, config.frequency);
        (0..=segments).map(move |i| {
            let t = i as f64 / segments as f64;
            let theta = frequency * t * TAU + phase;
            (rx + inset + wave_w * t, baseline + amplitude * theta.sin())
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const HEIGHTS: [f64; 4] = [6.0, 12.0, 32.0, 48.0];

    fn frame(pill_h: f64, level: f64) -> WaveFrame {
        WaveFrame {
            rx: 100.0,
            ry: 0.0,
            pill_w: 120.0,
            pill_h,
            level,
            fade: 1.0,
        }
    }

    #[test]
    fn a_full_level_never_puts_a_stroke_outside_the_capsule() {
        for pill_h in HEIGHTS {
            for config in WAVE_CONFIGS {
                let peak = frame(pill_h, 1.0).amplitude(config.multiplier);
                assert!(
                    peak + STROKE_WIDTH / 2.0 <= pill_h / 2.0,
                    "h={pill_h} freq={} peak={peak} escapes the outline",
                    config.frequency
                );
            }
        }
    }

    #[test]
    fn the_crests_clear_the_end_caps_at_a_full_level() {
        // The capsule's cap is a half-circle of radius h/2 centred h/2 in from
        // the end, so the first crest has to fit inside its curve.
        for pill_h in HEIGHTS {
            let frame = frame(pill_h, 1.0);
            let inset = wave_inset(pill_h);
            let radius = pill_h / 2.0;
            let cap_half_height = (radius * radius - (radius - inset).powi(2)).max(0.0).sqrt();
            let peak = frame.amplitude(WAVE_CONFIGS[0].multiplier) + STROKE_WIDTH / 2.0;
            assert!(
                peak <= cap_half_height,
                "h={pill_h} peak={peak} exceeds the cap's {cap_half_height}"
            );
        }
    }

    #[test]
    fn a_full_level_still_fills_most_of_the_capsule() {
        let peak = frame(32.0, 1.0).amplitude(WAVE_CONFIGS[0].multiplier);
        let room = (32.0 - STROKE_WIDTH) / 2.0 - PEAK_CLEARANCE;
        assert!(
            peak > room * 0.8,
            "a loud take has to read as loud: peak={peak} room={room}"
        );
    }

    #[test]
    fn the_wave_keeps_both_ends_off_the_caps() {
        for pill_h in HEIGHTS {
            let frame = frame(pill_h, 1.0);
            let points: Vec<_> = frame.points(&WAVE_CONFIGS[0], 0.0).collect();
            let first = points.first().copied().unwrap().0;
            let last = points.last().copied().unwrap().0;
            let inset = wave_inset(pill_h);
            assert!(
                (first - (frame.rx + inset)).abs() < 1e-9,
                "left end at {first}"
            );
            assert!(
                (last - (frame.rx + frame.pill_w - inset)).abs() < 1e-9,
                "right end at {last}"
            );
            assert!(inset > 0.0);
        }
    }

    #[test]
    fn every_sample_stays_inside_the_capsule_at_every_level() {
        for pill_h in HEIGHTS {
            for level in [0.0, 0.05, 0.3, 0.62, 0.9, 1.0] {
                for config in WAVE_CONFIGS {
                    for (_, y) in frame(pill_h, level).points(config, 1.1) {
                        assert!(
                            y >= -1e-9 && y <= pill_h + 1e-9,
                            "h={pill_h} level={level} y={y} leaves the pill"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn a_silent_meter_stays_within_a_pixel_of_the_baseline() {
        // The one-pixel floor keeps the stroke visible at silence instead of
        // letting it vanish, so silence reads as a flat line rather than as an
        // empty pill.
        let pill_h = 32.0;
        let centre = pill_h / 2.0;
        for (_, y) in frame(pill_h, 0.0).points(&WAVE_CONFIGS[0], 0.7) {
            assert!(
                (y - centre).abs() <= 1.0 + 1e-9,
                "y={y} drifted off the baseline"
            );
        }
    }

    #[test]
    fn a_louder_level_draws_a_taller_wave() {
        let quiet = frame(32.0, 0.2).amplitude(1.6);
        let loud = frame(32.0, 0.8).amplitude(1.6);
        assert!(loud > quiet, "quiet={quiet} loud={loud}");
    }

    #[test]
    fn the_fade_flattens_the_wave_towards_the_baseline() {
        let mut faded = frame(32.0, 0.9);
        let full = faded.amplitude(1.6);
        faded.fade = 0.5;
        assert!((faded.amplitude(1.6) - full / 2.0).abs() < 1e-9);
        faded.fade = 0.0;
        assert_eq!(faded.amplitude(1.6), 0.0);
    }

    #[test]
    fn the_sample_count_follows_the_wave_width() {
        let mut frame = frame(32.0, 0.5);
        let narrow = frame.points(&WAVE_CONFIGS[0], 0.0).count();
        frame.pill_w = 300.0;
        let wide = frame.points(&WAVE_CONFIGS[0], 0.0).count();
        assert!(wide > narrow, "narrow={narrow} wide={wide}");
        assert!(narrow >= 73);
    }
}
