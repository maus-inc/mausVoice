//! Absolute-sample phrase boundaries.
//!
//! The detector reports where a phrase started and ended on the same absolute
//! sample timeline the capture callback uses. These helpers turn that span into
//! the audio range transcription may see. They clamp to the recording, so a
//! detection that arrives before the recording started or after it ended can
//! never produce an out-of-range slice.

/// First sample that may reach transcription after a start phrase ending at
/// `phrase_end`, plus a silence guard.
pub fn keep_after(
    phrase_end: u64,
    guard_samples: u64,
    recording_start: u64,
    recording_end: u64,
) -> u64 {
    phrase_end
        .saturating_add(guard_samples)
        .clamp(recording_start, recording_end)
}

/// One past the last sample that may reach transcription before a stop phrase
/// starting at `phrase_start`, minus a silence guard.
pub fn keep_before(
    phrase_start: u64,
    guard_samples: u64,
    recording_start: u64,
    recording_end: u64,
) -> u64 {
    phrase_start
        .saturating_sub(guard_samples)
        .clamp(recording_start, recording_end)
}

/// Drops the samples before `keep_from` from a recording that began at
/// `recording_start`.
pub fn trim_leading(samples: &[f32], recording_start: u64, keep_from: u64) -> &[f32] {
    let drop = keep_from.saturating_sub(recording_start) as usize;
    &samples[drop.min(samples.len())..]
}

/// Drops the samples at or after `keep_to` from a recording that began at
/// `recording_start`.
pub fn trim_trailing(samples: &[f32], recording_start: u64, keep_to: u64) -> &[f32] {
    let keep = keep_to.saturating_sub(recording_start) as usize;
    &samples[..keep.min(samples.len())]
}

#[cfg(test)]
mod tests {
    use super::{keep_after, keep_before, trim_leading, trim_trailing};

    #[test]
    fn start_boundary_keeps_the_guard_then_the_speech() {
        assert_eq!(keep_after(1_000, 100, 500, 4_000), 1_100);
        assert_eq!(keep_after(1_000, 0, 500, 4_000), 1_000);
    }

    #[test]
    fn boundaries_clamp_to_the_recording() {
        assert_eq!(keep_after(100, 100, 500, 4_000), 500);
        assert_eq!(keep_after(9_000, 0, 500, 4_000), 4_000);
        assert_eq!(keep_before(100, 500, 500, 4_000), 500);
        assert_eq!(keep_before(9_000, 0, 500, 4_000), 4_000);
    }

    #[test]
    fn stop_boundary_drops_the_guard_before_the_phrase() {
        assert_eq!(keep_before(2_000, 100, 500, 4_000), 1_900);
    }

    #[test]
    fn trim_helpers_map_absolute_to_relative() {
        let samples = [0.0, 1.0, 2.0, 3.0, 4.0];
        assert_eq!(trim_leading(&samples, 10, 12), &[2.0, 3.0, 4.0]);
        assert_eq!(trim_trailing(&samples, 10, 13), &[0.0, 1.0, 2.0]);
        assert_eq!(trim_leading(&samples, 10, 0), &samples[..]);
        assert_eq!(trim_trailing(&samples, 10, 99), &samples[..]);
        assert!(trim_leading(&samples, 10, 99).is_empty());
    }
}
