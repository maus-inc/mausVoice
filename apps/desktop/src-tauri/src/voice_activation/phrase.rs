use std::time::Duration;

use serde::{Deserialize, Serialize};
use unicode_normalization::UnicodeNormalization;

/// The three user-facing sensitivity levels.
///
/// The UI never exposes engine parameters. Each level maps to a coherent set of
/// engine thresholds and timing guards here, so a user choosing "high" gets
/// more triggers and shorter cooldowns rather than a bare score they cannot
/// interpret.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "kebab-case")]
pub enum Sensitivity {
    Low,
    #[default]
    Balanced,
    High,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SensitivityProfile {
    /// Contextual boost applied to the phrase during decoding.
    pub boost: f32,
    /// Minimum acoustic score for a trigger.
    pub threshold: f32,
    /// Minimum confidence the adapter must report before the state machine acts.
    pub min_confidence: f32,
    pub wake_cooldown: Duration,
    pub stop_cooldown: Duration,
    /// Silence margin dropped on each side of a detected phrase.
    pub guard: Duration,
    /// RMS floor for a 20ms frame to count as speech.
    pub vad_threshold: f32,
    pub vad_min_speech_frames: u32,
    pub vad_end_silence_frames: u32,
    pub vad_max_frames: u32,
    pub vad_preroll_frames: u32,
}

impl Sensitivity {
    pub fn profile(self) -> SensitivityProfile {
        match self {
            Self::Low => SensitivityProfile {
                boost: 1.0,
                threshold: 0.55,
                min_confidence: 0.60,
                wake_cooldown: Duration::from_millis(2_500),
                stop_cooldown: Duration::from_millis(2_000),
                guard: Duration::from_millis(120),
                vad_threshold: 0.020,
                vad_min_speech_frames: 4,
                vad_end_silence_frames: 20,
                vad_max_frames: 150,
                vad_preroll_frames: 10,
            },
            Self::Balanced => SensitivityProfile {
                boost: 1.5,
                threshold: 0.45,
                min_confidence: 0.50,
                wake_cooldown: Duration::from_millis(1_500),
                stop_cooldown: Duration::from_millis(1_200),
                guard: Duration::from_millis(100),
                vad_threshold: 0.015,
                vad_min_speech_frames: 3,
                vad_end_silence_frames: 15,
                vad_max_frames: 150,
                vad_preroll_frames: 10,
            },
            Self::High => SensitivityProfile {
                boost: 2.2,
                threshold: 0.35,
                min_confidence: 0.40,
                wake_cooldown: Duration::from_millis(1_000),
                stop_cooldown: Duration::from_millis(800),
                guard: Duration::from_millis(80),
                vad_threshold: 0.010,
                vad_min_speech_frames: 2,
                vad_end_silence_frames: 12,
                vad_max_frames: 150,
                vad_preroll_frames: 10,
            },
        }
    }
}

pub const MIN_PHRASE_CHARS: usize = 2;
pub const MAX_PHRASE_CHARS: usize = 64;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PhraseError {
    EmptyStart,
    EmptyStop,
    NoLetters,
    SamePhrase,
    TooLong,
    TooShort,
}

/// Composes to NFC, lowercases, and replaces every run of non-word characters
/// with one space.
///
/// The detector compares text, so "Hey, Maus!" and "hey maus" must be the same
/// phrase, and a decomposed accent must match its precomposed spelling. Letters,
/// digits, apostrophes and hyphens are kept because they are part of words such
/// as "don't" and "start-stop"; every other character, including Unicode
/// punctuation, is a separator. This mirrors `normalizePhrase` in the renderer so
/// the two cannot disagree on smart quotes or en dashes.
pub fn normalize_phrase(input: &str) -> String {
    let composed: String = input.nfc().collect();
    let mut normalized = String::with_capacity(composed.len());
    let mut pending_space = false;
    for character in composed.chars() {
        let is_separator = !(character.is_alphanumeric() || character == '\'' || character == '-');
        if is_separator {
            pending_space = true;
        } else {
            if pending_space && !normalized.is_empty() {
                normalized.push(' ');
            }
            pending_space = false;
            normalized.extend(character.to_lowercase());
        }
    }
    normalized
}

/// Returns true when `phrase` appears in `text` as a whole run of words.
///
/// Both inputs are already normalized to space-separated lowercase words, so
/// matching token runs stops a single-word phrase such as "hey" from firing
/// inside "they" or "heyday". This mirrors the word-boundary rule the renderer
/// uses when it trims the phrases from a transcript.
pub fn phrase_detected(text: &str, phrase: &str) -> bool {
    let phrase_words: Vec<&str> = phrase.split_whitespace().collect();
    if phrase_words.is_empty() {
        return false;
    }
    let text_words: Vec<&str> = text.split_whitespace().collect();
    if text_words
        .windows(phrase_words.len())
        .any(|window| window == phrase_words.as_slice())
    {
        return true;
    }
    // CJK text has no spaces, so a CJK phrase is a single "word" and the run
    // match above never fires. Mirror the substring policy phrase_span_fraction
    // uses so detection and boundary placement agree.
    phrase.chars().any(is_cjk) && text.contains(phrase)
}

/// Character span of the first whole-word run matching `phrase`, as fractions
/// of `text`'s character length.
///
/// Both inputs are normalised to space-separated lowercase words. When only the
/// transcript text is available, this is how the worker places a phrase
/// boundary inside a speech segment instead of using the segment edges: the end
/// fraction is the end of the start phrase, the start fraction is the start of
/// the stop phrase. A phrase that fills the whole segment yields `(0.0, 1.0)`,
/// so the boundary matches the old segment edge in the common "pause around the
/// phrase" case and only improves the run-together case.
pub fn phrase_span_fraction(text: &str, phrase: &str) -> Option<(f64, f64)> {
    let total = text.chars().count();
    if total == 0 {
        return None;
    }
    let phrase_words: Vec<&str> = phrase.split_whitespace().collect();
    if phrase_words.is_empty() {
        return None;
    }
    let mut words: Vec<(&str, usize, usize)> = Vec::new();
    let mut char_pos = 0usize;
    let mut word_start_byte = None;
    let mut word_start_char = 0usize;
    for (byte_i, character) in text.char_indices() {
        if character.is_whitespace() {
            if let Some(start_byte) = word_start_byte.take() {
                words.push((&text[start_byte..byte_i], word_start_char, char_pos));
            }
        } else if word_start_byte.is_none() {
            word_start_byte = Some(byte_i);
            word_start_char = char_pos;
        }
        char_pos += 1;
    }
    if let Some(start_byte) = word_start_byte {
        words.push((&text[start_byte..], word_start_char, char_pos));
    }
    if phrase_words.len() > words.len() {
        return None;
    }
    for start in 0..=words.len() - phrase_words.len() {
        let window = &words[start..start + phrase_words.len()];
        if window
            .iter()
            .map(|word| word.0)
            .eq(phrase_words.iter().copied())
        {
            let begin = window[0].1;
            let end = window[window.len() - 1].2;
            return Some((begin as f64 / total as f64, end as f64 / total as f64));
        }
    }
    // CJK text has no spaces, so a CJK phrase is one "word" and the run match
    // above never fires. A substring match is safe there because CJK characters
    // are not part of a Latin word.
    if phrase.chars().any(is_cjk) {
        if let Some(byte_index) = text.find(phrase) {
            let begin = text[..byte_index].chars().count();
            let end = begin + phrase.chars().count();
            return Some((begin as f64 / total as f64, end as f64 / total as f64));
        }
    }
    None
}

fn is_cjk(character: char) -> bool {
    matches!(
        character as u32,
        0x3040..=0x30ff // Hiragana and Katakana
            | 0x3400..=0x4dbf // CJK Extension A
            | 0x4e00..=0x9fff // CJK Unified Ideographs
            | 0xac00..=0xd7af // Hangul Syllables
            | 0xf900..=0xfaff // CJK Compatibility Ideographs
            | 0x20000..=0x2fa1f // CJK Extension B and later
    )
}

/// Normalises both phrases and rejects configurations that cannot work.
pub fn validate_phrases(start: &str, stop: &str) -> Result<(String, String), PhraseError> {
    let start = normalize_phrase(start);
    let stop = normalize_phrase(stop);
    if start.is_empty() {
        return Err(PhraseError::EmptyStart);
    }
    if stop.is_empty() {
        return Err(PhraseError::EmptyStop);
    }
    if start.chars().count() < MIN_PHRASE_CHARS {
        return Err(PhraseError::TooShort);
    }
    if stop.chars().count() < MIN_PHRASE_CHARS {
        return Err(PhraseError::TooShort);
    }
    if start.chars().count() > MAX_PHRASE_CHARS || stop.chars().count() > MAX_PHRASE_CHARS {
        return Err(PhraseError::TooLong);
    }
    if !start.chars().any(char::is_alphanumeric) || !stop.chars().any(char::is_alphanumeric) {
        return Err(PhraseError::NoLetters);
    }
    if start == stop {
        return Err(PhraseError::SamePhrase);
    }
    Ok((start, stop))
}

#[cfg(test)]
mod tests {
    use super::{
        normalize_phrase, phrase_detected, phrase_span_fraction, validate_phrases, PhraseError,
        Sensitivity,
    };

    #[test]
    fn normalization_is_case_and_spacing_insensitive() {
        assert_eq!(normalize_phrase("  Hey   MAUS! "), "hey maus");
        assert_eq!(normalize_phrase("Start, stop."), "start stop");
        assert_eq!(normalize_phrase("don't stop"), "don't stop");
        assert_eq!(normalize_phrase("start-stop"), "start-stop");
    }

    #[test]
    fn normalization_treats_decomposed_accents_as_precomposed() {
        assert_eq!(normalize_phrase("cafe\u{301}"), "café");
        assert_eq!(normalize_phrase("café"), "café");
    }

    #[test]
    fn normalization_treats_unicode_punctuation_as_separators() {
        assert_eq!(normalize_phrase("don\u{2019}t stop"), "don t stop");
        assert_eq!(normalize_phrase("start\u{2013}stop"), "start stop");
    }

    #[test]
    fn phrase_detection_matches_whole_words_only() {
        assert!(phrase_detected("hey maus open", "hey maus"));
        assert!(phrase_detected("ok hey maus", "hey maus"));
        assert!(phrase_detected("hey there", "hey"));
        assert!(!phrase_detected("they said heyday", "hey"));
        assert!(!phrase_detected("hey", "hey maus"));
        assert!(!phrase_detected("anything", ""));
    }

    #[test]
    fn phrase_detection_matches_cjk_substrings() {
        assert!(phrase_detected("你好世界", "你好"));
        assert!(phrase_detected("请说停止吧", "停止"));
        assert!(!phrase_detected("hello world", "你好"));
    }

    #[test]
    fn phrase_span_fraction_locates_a_phrase_within_text() {
        assert_eq!(
            phrase_span_fraction("hey maus", "hey maus"),
            Some((0.0, 1.0))
        );
        let (start, end) = phrase_span_fraction("hey maus write notes", "hey maus").unwrap();
        assert!(start.abs() < 1e-9);
        assert!(end > 0.0 && end < 0.5);
        let (start, _) = phrase_span_fraction("write notes stop", "stop").unwrap();
        assert!(start > 0.5 && start < 1.0);
        assert_eq!(phrase_span_fraction("hello world", "stop"), None);
    }

    #[test]
    fn phrase_span_fraction_matches_cjk_without_spaces() {
        let (start, end) = phrase_span_fraction("你好世界", "你好").unwrap();
        assert_eq!(start, 0.0);
        assert!((end - 0.5).abs() < 1e-9);
        assert_eq!(phrase_span_fraction("你好世界", "世界"), Some((0.5, 1.0)));
    }

    #[test]
    fn validation_rejects_empty_short_same_and_long_phrases() {
        assert_eq!(validate_phrases("  ", "stop"), Err(PhraseError::EmptyStart));
        assert_eq!(validate_phrases("go", "  "), Err(PhraseError::EmptyStop));
        assert_eq!(validate_phrases("a", "stop"), Err(PhraseError::TooShort));
        assert_eq!(validate_phrases("---", "stop"), Err(PhraseError::NoLetters));
        assert_eq!(
            validate_phrases("hey maus", "---"),
            Err(PhraseError::NoLetters)
        );
        assert_eq!(
            validate_phrases("hey maus", "Hey, Maus!"),
            Err(PhraseError::SamePhrase)
        );
        let long = "a".repeat(super::MAX_PHRASE_CHARS + 1);
        assert_eq!(validate_phrases(&long, "stop"), Err(PhraseError::TooLong));
    }

    #[test]
    fn validation_returns_normalized_phrases() {
        assert_eq!(
            validate_phrases("  Hey Maus ", " Stop Now! "),
            Ok(("hey maus".to_string(), "stop now".to_string()))
        );
    }

    #[test]
    fn higher_sensitivity_lowers_thresholds_and_cooldowns() {
        let low = Sensitivity::Low.profile();
        let balanced = Sensitivity::Balanced.profile();
        let high = Sensitivity::High.profile();
        assert!(high.threshold < balanced.threshold);
        assert!(balanced.threshold < low.threshold);
        assert!(high.min_confidence < balanced.min_confidence);
        assert!(high.wake_cooldown < low.wake_cooldown);
    }
}
