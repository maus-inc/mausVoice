use crate::voice_activation::phrase::Sensitivity;

const FRAME_MS: u32 = 20;

#[derive(Debug, Clone, PartialEq)]
pub struct SpeechSegment {
    pub start_sample: u64,
    pub samples: Vec<f32>,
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
        }
    }

    /// Feeds a block of samples and returns every segment that closed while
    /// consuming it. A block can span more than one speech/silence transition
    /// under load, so every closed segment is returned rather than only the last.
    pub fn push(&mut self, samples: &[f32], absolute_start: u64) -> Vec<SpeechSegment> {
        if self.pending.is_empty() {
            self.pending_start = absolute_start;
        }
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

    pub fn reset(&mut self) {
        self.pending.clear();
        self.pre_roll.clear();
        self.segment.clear();
        self.in_speech = false;
        self.speech_run = 0;
        self.silence_run = 0;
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
            self.in_speech = false;
            self.speech_run = 0;
            self.silence_run = 0;
            self.pre_roll.clear();
            return Some(SpeechSegment {
                start_sample: start,
                samples: segment,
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
