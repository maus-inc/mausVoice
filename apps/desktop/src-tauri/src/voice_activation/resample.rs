use std::f32::consts::PI;

/// Band-limited resampling with a windowed-sinc low-pass filter, so downsampling
/// does not fold frequencies above the target Nyquist back into the speech band.
///
/// Linear interpolation has no stopband, and decimating 48 kHz to 16 kHz that
/// way folds everything above 8 kHz into the band the recogniser and the voice
/// activity detector rely on, which corrupts the fricatives (s, f, th) that
/// phrase matching depends on. This mirrors the windowed-sinc resampler in
/// `packages/rust_transcription/src/audio.rs`; the two crates are separate
/// processes, so the sidecar implementation cannot be reused directly.
///
/// Resampling runs per capture block, so each call filters its own block edges.
/// The block-boundary error is under one percent of signal RMS for the block
/// sizes the tap delivers, far smaller than the aliasing it removes.
pub fn resample_band_limited(input: &[f32], from: u32, to: u32) -> Vec<f32> {
    if input.is_empty() || from == 0 || to == 0 || from == to {
        return input.to_vec();
    }
    let ratio = from as f64 / to as f64;
    let source_ratio = ratio.max(1.0);
    // Cut off just below the target Nyquist (0.95 of it) so the transition band
    // ends before it. In cycles per source sample.
    let cutoff = (0.5 / source_ratio * 0.95) as f32;
    let radius = (8.0 * source_ratio).ceil() as isize;
    let out_len = ((input.len() as f64) / ratio).round().max(1.0) as usize;
    let last = input.len() as isize - 1;
    let mut output = Vec::with_capacity(out_len);
    for index in 0..out_len {
        let center = index as f64 * ratio;
        let base = center.floor() as isize;
        let frac = (center - base as f64) as f32;
        let mut weighted = 0.0_f32;
        let mut weight_sum = 0.0_f32;
        for k in -radius..=radius {
            let source_index = base + k;
            if source_index < 0 || source_index > last {
                continue;
            }
            let distance = k as f32 - frac;
            let window_position = (distance.abs() / radius as f32).clamp(0.0, 1.0);
            let argument = 2.0 * cutoff * distance;
            let sinc = sinc_at(argument);
            let window = 0.5 * (1.0 + (PI * window_position).cos());
            let weight = 2.0 * cutoff * sinc * window;
            weighted += input[source_index as usize] * weight;
            weight_sum += weight;
        }
        let value = if weight_sum.abs() > f32::EPSILON {
            weighted / weight_sum
        } else {
            0.0
        };
        output.push(value);
    }
    output
}

/// Maps a sample position from one capture rate to another, rounded to the
/// nearest sample.
///
/// A boundary recorded on one stream is a count of that stream's samples. A
/// reopen at a different rate reads it against the new stream's counters, so
/// the position has to be expressed in the new rate first, or the trim drops
/// the wrong span.
pub fn scale_sample_position(position: u64, from: u32, to: u32) -> u64 {
    if from == 0 || to == 0 || from == to {
        return position;
    }
    let scaled = u128::from(position) * u128::from(to);
    let rounded = scaled + u128::from(from) / 2;
    u64::try_from(rounded / u128::from(from)).unwrap_or(u64::MAX)
}

/// The normalized sinc of `argument`, with `sinc(0) = 1`.
fn sinc_at(argument: f32) -> f32 {
    if argument.abs() < f32::EPSILON {
        1.0
    } else {
        (PI * argument).sin() / (PI * argument)
    }
}

#[cfg(test)]
mod tests {
    use super::{resample_band_limited, scale_sample_position};

    fn rms(samples: &[f32]) -> f32 {
        if samples.is_empty() {
            return 0.0;
        }
        let sum: f32 = samples.iter().map(|s| s * s).sum();
        (sum / samples.len() as f32).sqrt()
    }

    fn tone(freq: f32, rate: u32, len: usize) -> Vec<f32> {
        let step = 2.0 * std::f32::consts::PI * freq / rate as f32;
        (0..len).map(|i| (step * i as f32).sin()).collect()
    }

    #[test]
    fn same_rate_is_a_copy() {
        let input = vec![0.1, 0.2, 0.3];
        assert_eq!(resample_band_limited(&input, 16_000, 16_000), input);
    }

    #[test]
    fn downsampling_reduces_the_length() {
        let input = vec![0.5; 48_000];
        let output = resample_band_limited(&input, 48_000, 16_000);
        assert_eq!(output.len(), 16_000);
        // The normalized kernel preserves DC.
        assert!(output.iter().all(|sample| (*sample - 0.5).abs() < 1e-3));
    }

    #[test]
    fn empty_input_stays_empty() {
        assert!(resample_band_limited(&[], 48_000, 16_000).is_empty());
    }

    #[test]
    fn one_sample_does_not_panic() {
        assert_eq!(resample_band_limited(&[0.3], 48_000, 16_000).len(), 1);
    }

    #[test]
    fn upsampling_doubles_the_length() {
        // An 8 kHz capture device upsamples to the 16 kHz the sidecar needs.
        let output = resample_band_limited(&tone(1_000.0, 8_000, 8_000), 8_000, 16_000);
        assert_eq!(output.len(), 16_000);
        let interior = &output[100..output.len() - 100];
        assert!(
            rms(interior) > 0.6,
            "upsampled tone lost: rms={}",
            rms(interior)
        );
    }

    #[test]
    fn passband_tone_survives() {
        // 1 kHz is well inside the 8 kHz target band.
        let output = resample_band_limited(&tone(1_000.0, 48_000, 48_000), 48_000, 16_000);
        let interior = &output[100..output.len() - 100];
        assert!(
            rms(interior) > 0.6,
            "passband tone lost: rms={}",
            rms(interior)
        );
    }

    #[test]
    fn stopband_tone_is_attenuated_instead_of_folded() {
        // 14 kHz is above the 8 kHz target Nyquist. Decimating without a filter
        // folds it to 2 kHz at full amplitude; the low-pass must remove it.
        let output = resample_band_limited(&tone(14_000.0, 48_000, 48_000), 48_000, 16_000);
        let interior = &output[100..output.len() - 100];
        assert!(
            rms(interior) < 0.1,
            "aliased tone was not attenuated: rms={}",
            rms(interior)
        );
    }
    #[test]
    fn a_sample_position_scales_with_the_capture_rate() {
        // 1_000 samples at 48 kHz is 20.8 ms, which is sample 333 at 16 kHz.
        assert_eq!(scale_sample_position(1_000, 48_000, 16_000), 333);
        // Upsampling a 16 kHz position lands three times further along.
        assert_eq!(scale_sample_position(333, 16_000, 48_000), 999);
        // A same-rate or unknown-rate position is unchanged.
        assert_eq!(scale_sample_position(1_000, 48_000, 48_000), 1_000);
        assert_eq!(scale_sample_position(1_000, 0, 48_000), 1_000);
    }
}
