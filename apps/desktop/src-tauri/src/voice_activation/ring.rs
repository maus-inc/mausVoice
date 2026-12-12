//! Bounded device-rate audio retained for the wake seed.
//!
//! The sidecar detects the phrase, so the desktop no longer holds the detected
//! segment. It still needs the speech that followed the phrase, and that audio
//! must come from the same capture timeline the recorder will use. This ring
//! keeps a short window of capture-rate samples and slices it by absolute sample
//! index.

use std::collections::VecDeque;

pub struct DetectionRing {
    capacity: usize,
    blocks: VecDeque<(u64, Vec<f32>)>,
    total: usize,
}

impl DetectionRing {
    pub fn new(sample_rate: u32, seconds: f32) -> Self {
        let capacity = ((f64::from(sample_rate) * f64::from(seconds)) - 1e-6)
            .ceil()
            .max(1.0) as usize;
        Self {
            capacity,
            blocks: VecDeque::new(),
            total: 0,
        }
    }

    pub fn push(&mut self, samples: &[f32], offset: u64) {
        if samples.is_empty() {
            return;
        }
        self.blocks.push_back((offset, samples.to_vec()));
        self.total += samples.len();
        while self.total > self.capacity {
            let Some((block_start, block)) = self.blocks.front_mut() else {
                break;
            };
            let excess = self.total - self.capacity;
            if block.len() <= excess {
                self.total -= block.len();
                self.blocks.pop_front();
            } else {
                block.drain(..excess);
                *block_start += excess as u64;
                self.total -= excess;
            }
        }
    }

    pub fn slice(&self, start: u64, end: u64) -> Vec<f32> {
        let mut out = Vec::new();
        let mut next = start;
        for (block_start, block) in &self.blocks {
            let block_end = block_start.saturating_add(block.len() as u64);
            let from = start.max(*block_start);
            let to = end.min(block_end);
            if from < to {
                // A block can be missing when the bounded tap queue dropped it,
                // and the first retained block can start after `start`. Fill
                // either hole with silence so the retained audio keeps its
                // absolute timeline and the first returned sample stays `start`
                // instead of being spliced across the gap.
                if from > next {
                    out.resize(out.len() + (from - next) as usize, 0.0);
                }
                let begin = (from - *block_start) as usize;
                let finish = (to - *block_start) as usize;
                out.extend_from_slice(&block[begin..finish]);
                next = to;
            }
        }
        out
    }

    /// Whether every sample in `[start, end)` is present in a retained block.
    /// A block dropped by the bounded tap queue leaves a hole that `slice` fills
    /// with silence. That padding keeps the timeline aligned but is not evidence
    /// that the user was silent, so silence detection must reject it.
    pub fn covered(&self, start: u64, end: u64) -> bool {
        if start >= end {
            return true;
        }
        let mut next = start;
        for (block_start, block) in &self.blocks {
            let block_end = block_start.saturating_add(block.len() as u64);
            if block_end <= next {
                continue;
            }
            if *block_start > next {
                // A hole sits before this block.
                return false;
            }
            next = next.max(block_end);
            if next >= end {
                return true;
            }
        }
        next >= end
    }
}

#[cfg(test)]
mod tests {
    use super::DetectionRing;

    #[test]
    fn slices_across_blocks() {
        let mut ring = DetectionRing::new(1_000, 0.010);
        ring.push(&[1.0, 2.0], 0);
        ring.push(&[3.0, 4.0], 2);
        ring.push(&[5.0, 6.0], 4);
        assert_eq!(ring.slice(2, 6), vec![3.0, 4.0, 5.0, 6.0]);
    }

    #[test]
    fn fills_a_dropped_block_with_silence() {
        let mut ring = DetectionRing::new(1_000, 0.010);
        ring.push(&[1.0, 2.0], 0);
        // The block covering samples 2..4 was dropped by the bounded tap queue.
        ring.push(&[5.0, 6.0], 4);
        assert_eq!(ring.slice(0, 6), vec![1.0, 2.0, 0.0, 0.0, 5.0, 6.0]);
    }

    #[test]
    fn pads_a_missing_head_so_the_slice_keeps_its_origin() {
        let mut ring = DetectionRing::new(1_000, 0.010);
        // The blocks covering samples 0..4 were dropped by the bounded tap queue.
        ring.push(&[5.0, 6.0], 4);
        assert_eq!(ring.slice(0, 6), vec![0.0, 0.0, 0.0, 0.0, 5.0, 6.0]);
        assert!(!ring.covered(0, 6));
    }

    #[test]
    fn covered_rejects_a_padded_hole() {
        let mut ring = DetectionRing::new(1_000, 0.010);
        ring.push(&[1.0, 2.0], 0);
        ring.push(&[5.0, 6.0], 4);
        // 0..2 and 4..6 are real, 2..4 is padding.
        assert!(ring.covered(0, 2));
        assert!(ring.covered(4, 6));
        assert!(!ring.covered(0, 6));
        assert!(!ring.covered(1, 5));
        // An empty range is trivially covered.
        assert!(ring.covered(3, 3));
    }

    #[test]
    fn an_evicted_head_is_padded_instead_of_shifted() {
        let mut ring = DetectionRing::new(1_000, 0.004);
        ring.push(&[1.0, 2.0], 0);
        ring.push(&[3.0, 4.0], 2);
        ring.push(&[5.0, 6.0], 4);
        // Capacity is four samples, so 0..2 was evicted. The window still starts
        // at the requested sample, with the evicted head as silence, so a caller
        // that records `start` as the origin is not shifted.
        assert_eq!(ring.slice(0, 6), vec![0.0, 0.0, 3.0, 4.0, 5.0, 6.0]);
        assert_eq!(ring.slice(2, 6), vec![3.0, 4.0, 5.0, 6.0]);
    }

    #[test]
    fn partial_eviction_keeps_the_absolute_offset() {
        let mut ring = DetectionRing::new(1_000, 0.004);
        ring.push(&[1.0, 2.0, 3.0], 0);
        ring.push(&[4.0, 5.0, 6.0], 3);
        assert_eq!(ring.slice(2, 6), vec![3.0, 4.0, 5.0, 6.0]);
    }

    #[test]
    fn a_clip_outside_the_window_is_empty() {
        let mut ring = DetectionRing::new(1_000, 0.002);
        ring.push(&[1.0, 2.0], 0);
        assert!(ring.slice(2, 4).is_empty());
    }
}
