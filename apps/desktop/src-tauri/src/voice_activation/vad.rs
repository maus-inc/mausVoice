use crate::voice_activation::phrase::Sensitivity;

const FRAME_MS: u32 = 20;

#[derive(Debug, Clone, PartialEq)]
pub struct SpeechSegment {
    pub start_sample: u64,
    pub samples: Vec<f32>,
    /// Samples at the start of `samples` before the voiced run that opened the
    /// gate, the leading pre-roll silence. The transcript starts after it, so a
    /// phrase position maps over the voiced span.
    pub voiced_start: u64,
    /// Samples at the end of `samples` that are the trailing silence which
    /// closed the segment. The transcript covers the voiced part only, so a
    /// phrase position maps over `samples.len() - voiced_start - trailing_silence`.
    pub trailing_silence: u64,
}

/// Splits a continuous stream into speech segments with a small pre-roll.
///
/// The pre-roll keeps the first syllable, which arrives before the energy gate
/// opens. A segment closes after sustained silence or at the maximum length, so
/// a long dictation cannot grow without bound.
pub struct Segmenter {
    frame_len: usize,
    threshold: f32,
    min_speech_frames: u32,
    end_silence_frames: u32,
    max_samples: usize,
    preroll_samples: usize,
    pending: Vec<f32>,
    pending_start: u64,
    pre_roll: Vec<f32>,
    in_speech: bool,
    speech_run: u32,
    silence_run: u32,
    segment: Vec<f32>,
    segment_start: u64,
    /// Offset within `segment` of the first voiced frame, so a phrase position
    /// maps over the spoken audio rather than the leading pre-roll silence.
    voiced_start: usize,
    /// Absolute index the next delivered block must start at for the stream to
    /// stay contiguous. A block that starts anywhere else means audio was
    /// dropped upstream and the timeline now has a hole.
    expected_next: u64,
    started: bool,
}

impl Segmenter {
    pub fn new(sample_rate: u32, sensitivity: Sensitivity) -> Self {
        let profile = sensitivity.profile();
        let frame_len = ((sample_rate as usize * FRAME_MS as usize) / 1000).max(1);
        Self {
            frame_len,
            threshold: profile.vad_threshold,
            min_speech_frames: profile.vad_min_speech_frames,
            end_silence_frames: profile.vad_end_silence_frames,
            max_samples: frame_len * profile.vad_max_frames as usize,
            preroll_samples: frame_len * profile.vad_preroll_frames as usize,
            pending: Vec::with_capacity(frame_len * 2),
            pending_start: 0,
            pre_roll: Vec::new(),
            in_speech: false,
            speech_run: 0,
            silence_run: 0,
            segment: Vec::new(),
            segment_start: 0,
            voiced_start: 0,
            expected_next: 0,
            started: false,
        }
    }

    /// Feeds a block of samples and returns every segment that closed while
    /// consuming it. A block can span more than one speech/silence transition
    /// under load, so every closed segment is returned rather than only the last.
    pub fn push(&mut self, samples: &[f32], absolute_start: u64) -> Vec<SpeechSegment> {
        if self.started && absolute_start != self.expected_next {
            // A block was dropped upstream, so the timeline has a hole. Discard
            // the partial window and any in-flight speech rather than emit a
            // segment whose absolute offsets claim samples it never received.
            self.clear_audio_state();
            self.pending_start = absolute_start;
        } else if self.pending.is_empty() {
            self.pending_start = absolute_start;
        }
        self.started = true;
        self.expected_next = absolute_start.saturating_add(samples.len() as u64);
        self.pending.extend_from_slice(samples);
        let mut emitted = Vec::new();
        while self.pending.len() >= self.frame_len {
            let frame: Vec<f32> = self.pending.drain(..self.frame_len).collect();
            let frame_start = self.pending_start;
            self.pending_start += self.frame_len as u64;
            if let Some(segment) = self.process_frame(&frame, frame_start) {
                emitted.push(segment);
            }
        }
        emitted
    }

    /// Clears the in-flight audio window without touching the input timeline, so
    /// a gap in the stream can drop partial speech while still tracking offsets.
    fn clear_audio_state(&mut self) {
        self.pending.clear();
        self.pre_roll.clear();
        self.segment.clear();
        self.in_speech = false;
        self.speech_run = 0;
        self.silence_run = 0;
        self.voiced_start = 0;
    }

    /// Drops every buffered sample and forgets the timeline, for a fresh start.
    pub fn reset(&mut self) {
        self.clear_audio_state();
        self.started = false;
    }

    fn process_frame(&mut self, frame: &[f32], frame_start: u64) -> Option<SpeechSegment> {
        let rms = (frame.iter().map(|s| s * s).sum::<f32>() / frame.len() as f32).sqrt();
        let voiced = rms >= self.threshold;

        if !self.in_speech {
            if voiced {
                self.speech_run += 1;
                if self.speech_run >= self.min_speech_frames {
                    self.in_speech = true;
                    self.silence_run = 0;
                    self.segment_start = frame_start.saturating_sub(self.pre_roll.len() as u64);
                    self.segment = std::mem::take(&mut self.pre_roll);
                    self.segment.extend_from_slice(frame);
                    // The frames counted by `speech_run` are the voiced run that
                    // opened the gate; everything before them in the pre-roll is
                    // leading silence the transcript will not cover.
                    self.voiced_start = self
                        .segment
                        .len()
                        .saturating_sub((self.speech_run as usize) * self.frame_len);
                } else {
                    self.push_pre_roll(frame);
                }
            } else {
                self.speech_run = 0;
                self.push_pre_roll(frame);
            }
            return None;
        }

        self.segment.extend_from_slice(frame);
        if voiced {
            self.silence_run = 0;
        } else {
            self.silence_run += 1;
        }
        if self.silence_run >= self.end_silence_frames || self.segment.len() >= self.max_samples {
            let segment = std::mem::take(&mut self.segment);
            let start = self.segment_start;
            let trailing_silence =
                (u64::from(self.silence_run) * self.frame_len as u64).min(segment.len() as u64);
            self.in_speech = false;
            self.speech_run = 0;
            self.silence_run = 0;
            self.pre_roll.clear();
            let voiced_start = self.voiced_start as u64;
            self.voiced_start = 0;
            return Some(SpeechSegment {
                start_sample: start,
                samples: segment,
                voiced_start,
                trailing_silence,
            });
        }
        None
    }

    fn push_pre_roll(&mut self, frame: &[f32]) {
        self.pre_roll.extend_from_slice(frame);
        if self.pre_roll.len() > self.preroll_samples {
            let excess = self.pre_roll.len() - self.preroll_samples;
            self.pre_roll.drain(..excess);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::Segmenter;
    use crate::voice_activation::phrase::Sensitivity;

    const RATE: u32 = 16_000;
    const FRAME: usize = 320;

    fn frame(amplitude: f32) -> Vec<f32> {
        vec![amplitude; FRAME]
    }

    #[test]
    fn silence_emits_nothing() {
        let mut segmenter = Segmenter::new(RATE, Sensitivity::Balanced);
        for index in 0..100 {
            assert!(segmenter.push(&frame(0.0), index * FRAME as u64).is_empty());
        }
    }

    #[test]
    fn a_gap_in_the_offset_timeline_discards_partial_speech() {
        let mut segmenter = Segmenter::new(RATE, Sensitivity::Balanced);
        // Open a speech segment and leave it in flight, with no trailing silence.
        for index in 0..12 {
            assert!(segmenter.push(&frame(0.4), index * FRAME as u64).is_empty());
        }
        // The next block starts after a hole of 5000 samples. The in-flight
        // speech must be dropped rather than emitted with a stale offset.
        let gap_start = 12 * FRAME as u64 + 5000;
        assert!(segmenter.push(&frame(0.4), gap_start).is_empty());
        // A fresh burst from the gap start must segment at or after the gap,
        // proving the pre-gap window was discarded.
        let mut segments = Vec::new();
        for step in 0..60u64 {
            let amplitude = if step < 8 { 0.4 } else { 0.0 };
            let abs = gap_start + (step + 1) * FRAME as u64;
            segments.extend(segmenter.push(&frame(amplitude), abs));
            if !segments.is_empty() {
                break;
            }
        }
        let segment = segments
            .into_iter()
            .next()
            .expect("fresh speech after a gap must still segment");
        assert!(segment.start_sample >= gap_start);
    }

    #[test]
    fn a_speech_burst_emits_one_segment_with_the_preroll() {
        let mut segmenter = Segmenter::new(RATE, Sensitivity::Balanced);
        let mut segments = Vec::new();
        for index in 0..60 {
            let amplitude = if (10..18).contains(&index) { 0.4 } else { 0.0 };
            segments.extend(segmenter.push(&frame(amplitude), index * FRAME as u64));
            if !segments.is_empty() {
                break;
            }
        }
        let segment = segments
            .into_iter()
            .next()
            .expect("speech must produce a segment");
        assert!(segment.samples.len() > 8 * FRAME);
        assert!(segment.start_sample < 10 * FRAME as u64);
    }

    #[test]
    fn a_segment_reports_the_trailing_silence_that_closed_it() {
        let mut segmenter = Segmenter::new(RATE, Sensitivity::Balanced);
        let mut segments = Vec::new();
        for index in 0..60 {
            let amplitude = if (10..18).contains(&index) { 0.4 } else { 0.0 };
            segments.extend(segmenter.push(&frame(amplitude), index * FRAME as u64));
            if !segments.is_empty() {
                break;
            }
        }
        let segment = segments.into_iter().next().expect("speech must segment");
        assert!(segment.trailing_silence > 0, "closed by silence");
        assert!(segment.trailing_silence < segment.samples.len() as u64);
        assert!(
            segment.voiced_start > 0,
            "pre-roll silence precedes the speech"
        );
        assert!(
            segment.voiced_start + segment.trailing_silence < segment.samples.len() as u64,
            "the voiced span must be non-empty"
        );
    }

    #[test]
    fn a_block_spanning_two_segments_returns_both() {
        let mut segmenter = Segmenter::new(RATE, Sensitivity::Balanced);
        let mut block = Vec::new();
        for _ in 0..3 {
            block.extend(frame(0.4));
        }
        for _ in 0..15 {
            block.extend(frame(0.0));
        }
        for _ in 0..3 {
            block.extend(frame(0.4));
        }
        for _ in 0..15 {
            block.extend(frame(0.0));
        }
        let segments = segmenter.push(&block, 0);
        assert_eq!(segments.len(), 2);
    }

    #[test]
    fn a_long_burst_is_capped() {
        let mut segmenter = Segmenter::new(RATE, Sensitivity::Balanced);
        let mut segments = Vec::new();
        for index in 0..400 {
            segments.extend(segmenter.push(&frame(0.5), index * FRAME as u64));
            if !segments.is_empty() {
                break;
            }
        }
        let segment = segments
            .into_iter()
            .next()
            .expect("a long burst must close at the cap");
        assert!(segment.samples.len() <= 150 * FRAME);
    }
}
