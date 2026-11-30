use std::collections::VecDeque;

/// A bounded rolling window of mono samples on an absolute timeline.
///
/// The detector runs a little behind live audio. When it confirms a phrase, the
/// speech that followed the phrase is already in this ring, so the handoff can
/// forward it instead of losing the opening words. Every sample carries an
/// absolute index, so a boundary reported by the detector maps onto the ring
/// without guessing.
#[derive(Debug)]
pub struct AudioRing {
    capacity: usize,
    samples: VecDeque<f32>,
    /// Absolute index of the oldest retained sample.
    start: u64,
    /// Absolute index the next pushed sample will receive.
    end: u64,
}

impl AudioRing {
    pub fn new(capacity: usize) -> Self {
        Self {
            capacity,
            samples: VecDeque::with_capacity(capacity.min(1 << 20)),
            start: 0,
            end: 0,
        }
    }

    pub fn capacity(&self) -> usize {
        self.capacity
    }

    pub fn len(&self) -> usize {
        self.samples.len()
    }

    pub fn is_empty(&self) -> bool {
        self.samples.is_empty()
    }

    /// Absolute index of the oldest retained sample.
    pub fn start_index(&self) -> u64 {
        self.start
    }

    /// Absolute index the next sample will receive.
    pub fn end_index(&self) -> u64 {
        self.end
    }

    /// Appends a block and returns the absolute index of its first sample.
    pub fn push(&mut self, block: &[f32]) -> u64 {
        let first = self.end;
        if self.capacity == 0 {
            self.end = self.end.saturating_add(block.len() as u64);
            self.start = self.end;
            return first;
        }
        for sample in block {
            if self.samples.len() == self.capacity {
                self.samples.pop_front();
                self.start = self.start.saturating_add(1);
            }
            self.samples.push_back(*sample);
        }
        self.end = self.end.saturating_add(block.len() as u64);
        first
    }

    /// Samples in `[from, to)`, clamped to what is still retained.
    ///
    /// An empty result means the requested audio has already rolled out of the
    /// window, which the caller must treat as a discontinuity rather than as
    /// silence.
    pub fn slice(&self, from: u64, to: u64) -> Vec<f32> {
        let from = from.max(self.start);
        let to = to.min(self.end);
        if from >= to {
            return Vec::new();
        }
        let offset = (from - self.start) as usize;
        let count = (to - from) as usize;
        self.samples
            .iter()
            .skip(offset)
            .take(count)
            .copied()
            .collect()
    }

    /// Everything retained at or after `from`.
    pub fn since(&self, from: u64) -> Vec<f32> {
        self.slice(from, self.end)
    }

    pub fn clear(&mut self) {
        self.samples.clear();
        self.start = self.end;
    }
}

#[cfg(test)]
mod tests {
    use super::AudioRing;

    #[test]
    fn push_tracks_absolute_indices() {
        let mut ring = AudioRing::new(8);
        assert_eq!(ring.push(&[1.0, 2.0]), 0);
        assert_eq!(ring.push(&[3.0]), 2);
        assert_eq!(ring.start_index(), 0);
        assert_eq!(ring.end_index(), 3);
        assert_eq!(ring.slice(1, 3), vec![2.0, 3.0]);
    }

    #[test]
    fn wraparound_drops_oldest_and_advances_start() {
        let mut ring = AudioRing::new(4);
        ring.push(&[1.0, 2.0, 3.0, 4.0]);
        ring.push(&[5.0, 6.0]);
        assert_eq!(ring.len(), 4);
        assert_eq!(ring.start_index(), 2);
        assert_eq!(ring.end_index(), 6);
        assert_eq!(ring.since(2), vec![3.0, 4.0, 5.0, 6.0]);
    }

    #[test]
    fn slice_clamps_to_retained_range() {
        let mut ring = AudioRing::new(4);
        ring.push(&[1.0, 2.0, 3.0, 4.0]);
        ring.push(&[5.0, 6.0]);
        assert_eq!(ring.slice(0, 3), vec![3.0]);
        assert_eq!(ring.slice(5, 99), vec![6.0]);
        assert!(ring.slice(0, 2).is_empty());
    }

    #[test]
    fn zero_capacity_keeps_nothing_but_still_advances() {
        let mut ring = AudioRing::new(0);
        assert_eq!(ring.push(&[1.0, 2.0, 3.0]), 0);
        assert!(ring.is_empty());
        assert_eq!(ring.end_index(), 3);
        assert_eq!(ring.start_index(), 3);
        assert_eq!(ring.push(&[4.0]), 3);
    }

    #[test]
    fn clear_resets_to_the_current_end() {
        let mut ring = AudioRing::new(4);
        ring.push(&[1.0, 2.0]);
        ring.clear();
        assert!(ring.is_empty());
        assert_eq!(ring.start_index(), 2);
        assert_eq!(ring.push(&[3.0]), 2);
    }
}
