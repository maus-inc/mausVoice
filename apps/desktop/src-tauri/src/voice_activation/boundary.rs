//! Absolute-sample phrase boundaries.
//!
//! The detector reports where a phrase started and ended on the same absolute
//! sample timeline the capture callback uses, in the capture device's sample
//! rate. These helpers turn that span into the audio range transcription may
//! see, and map it onto a recording buffer that began at `recording_start`.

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

/// Sentinel for "keep every sample", used where a stop or halt has no trim
/// position. It is a real `u64::MAX`, so it must never enter arithmetic that
/// assumes a sample position.
pub const KEEP_ALL: u64 = u64::MAX;

/// How many samples lie between `recording_start` and `position`, saturating at
/// zero and narrowing to a buffer index. Both trim directions use this one
/// conversion so a change to the offset or narrowing policy applies to both.
fn relative_offset(recording_start: u64, position: u64) -> usize {
    position.saturating_sub(recording_start) as usize
}

/// How many leading samples to drop from a recording that began at
/// `recording_start` to reach `keep_from`.
pub fn leading_drop(recording_start: u64, keep_from: u64) -> usize {
    relative_offset(recording_start, keep_from)
}

/// How many samples to keep from a recording that began at `recording_start`
/// to stop at `keep_to`.
pub fn trailing_keep(recording_start: u64, keep_to: u64) -> usize {
    relative_offset(recording_start, keep_to)
}

/// Drops the samples before `keep_from` from a recording that began at
/// `recording_start`.
pub fn trim_leading(samples: &[f32], recording_start: u64, keep_from: u64) -> &[f32] {
    &samples[leading_drop(recording_start, keep_from).min(samples.len())..]
}

/// Drops the samples at or after `keep_to` from a recording that began at
/// `recording_start`.
pub fn trim_trailing(samples: &[f32], recording_start: u64, keep_to: u64) -> &[f32] {
    &samples[..trailing_keep(recording_start, keep_to).min(samples.len())]
}

#[cfg(test)]
mod tests {
    use super::{keep_before, leading_drop, trailing_keep, trim_leading, trim_trailing};

    #[test]
    fn stop_boundary_drops_the_guard_before_the_phrase() {
        assert_eq!(keep_before(2_000, 100, 500, 4_000), 1_900);
        assert_eq!(keep_before(2_000, 0, 500, 4_000), 2_000);
    }

    #[test]
    fn stop_boundary_clamps_to_the_recording() {
        assert_eq!(keep_before(100, 500, 500, 4_000), 500);
        assert_eq!(keep_before(9_000, 0, 500, 4_000), 4_000);
    }

    #[test]
    fn drop_and_keep_counts_are_relative_to_the_recording() {
        assert_eq!(leading_drop(10, 12), 2);
        assert_eq!(leading_drop(10, 0), 0);
        assert_eq!(trailing_keep(10, 13), 3);
        assert_eq!(trailing_keep(10, 0), 0);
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
