use std::time::Duration;

use serde::{Deserialize, Serialize};
use unicode_normalization::UnicodeNormalization;

use crate::voice_activation::client::VoiceActivationToken;

/// The three user-facing sensitivity levels.
///
/// The UI never exposes engine parameters. The detector thresholds live in the
/// sidecar; the timing guards here keep the state machine in step with them.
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
    pub wake_cooldown: Duration,
    pub stop_cooldown: Duration,
    /// Silence margin dropped on each side of a detected phrase.
    pub guard: Duration,
}

impl Sensitivity {
    pub fn profile(self) -> SensitivityProfile {
        match self {
            Self::Low => SensitivityProfile {
                wake_cooldown: Duration::from_millis(2_500),
                stop_cooldown: Duration::from_millis(2_000),
                guard: Duration::from_millis(120),
            },
            Self::Balanced => SensitivityProfile {
                wake_cooldown: Duration::from_millis(1_500),
                stop_cooldown: Duration::from_millis(1_200),
                guard: Duration::from_millis(100),
            },
            Self::High => SensitivityProfile {
                wake_cooldown: Duration::from_millis(1_000),
                stop_cooldown: Duration::from_millis(800),
                guard: Duration::from_millis(80),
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
    /// One phrase contains the other as a whole-word run, so the detector
    /// would fire the stop inside the start (or the reverse).
    Overlap,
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
    normalize_with_map(input, 0).0
}

/// Normalize one token and keep, for every character it emits, the index of the
/// token that produced it. The phrase span uses this to turn a matched character
/// range back into token timestamps.
fn normalize_with_map(input: &str, token_index: usize) -> (String, Vec<usize>) {
    let composed: String = input.nfc().collect();
    let mut normalized = String::with_capacity(composed.len());
    let mut map = Vec::with_capacity(composed.len());
    let mut pending_space = false;
    for character in composed.chars() {
        let character = match character {
            '\u{2018}' | '\u{2019}' | '\u{02BC}' | '\u{FF07}' => '\'',
            // Map a dotted capital I before lowercasing: `to_lowercase` would
            // expand it to `i` plus a combining dot, which no longer matches.
            '\u{0130}' => 'i',
            other => other,
        };
        // Keep combining marks, as the renderer does. A Devanagari virama is not
        // alphabetic in Rust, so without this a phrase such as "क्" would lose a
        // character and fall below the minimum the renderer already accepted.
        let is_separator = !(character.is_alphanumeric()
            || character == '\''
            || character == '-'
            || unicode_normalization::char::is_combining_mark(character));
        if is_separator {
            pending_space = true;
            continue;
        }
        if pending_space && !normalized.is_empty() {
            normalized.push(' ');
            map.push(token_index);
        }
        pending_space = false;
        for lower in character.to_lowercase() {
            normalized.push(lower);
            map.push(token_index);
        }
    }
    (normalized, map)
}

/// Returns true when `phrase` appears in `text` on a word boundary.
///
/// Both inputs are normalized to space-separated lowercase words. A phrase must
/// sit on a word edge, so a single-word phrase such as "hey" does not fire inside
/// "they" or "heyday", while a CJK character counts as an edge. This mirrors the
/// word-boundary rule the renderer uses when it trims the phrases.
pub fn phrase_detected(text: &str, phrase: &str) -> bool {
    let phrase = normalize_phrase(phrase);
    if phrase.is_empty() {
        return false;
    }
    // `timed_spans` applies the same boundary policy the boundary placement
    // uses: the phrase must sit on a word edge, and a CJK character counts as
    // an edge. A Latin substring such as "hey" inside "they" is still rejected
    // because its neighbours are neither a space nor CJK.
    if !timed_spans(text, &phrase).is_empty() {
        return true;
    }
    // CJK text has no spaces, so a CJK phrase can still match with whitespace
    // removed on both sides when the transcript splits it differently.
    phrase.chars().any(is_cjk) && cjk_compact_span(text, &phrase).is_some()
}

/// Every boundary-valid occurrence of `phrase` in `text`, literal and compact,
/// ordered by character position. A CJK phrase can appear both as written and
/// with the spaces removed, so callers compare both forms before choosing a
/// span.
fn phrase_spans(text: &str, phrase: &str) -> Vec<(usize, usize)> {
    let mut spans = timed_spans(text, phrase);
    if phrase.chars().any(is_cjk) {
        spans.extend(cjk_compact_spans(text, phrase));
        spans.sort_unstable();
        spans.dedup();
    }
    spans
}

/// Character span of the first boundary-valid occurrence of `phrase`, as
/// fractions of `text`'s character length.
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
    let phrase = normalize_phrase(phrase);
    if phrase.is_empty() {
        return None;
    }
    // Share the boundary policy `phrase_detected` and `timed_spans` use, so a
    // CJK character beside the phrase is accepted here too.
    let (begin, end) = phrase_spans(text, &phrase).into_iter().next()?;
    Some((begin as f64 / total as f64, end as f64 / total as f64))
}

/// Character span of a CJK phrase in `text`, ignoring whitespace on both sides.
///
/// CJK text has no spaces, so an ASR transcript can glue the phrase's words
/// together even when the configured phrase has a separator. Removing whitespace
/// from both sides lets `你好 世界` match `你好世界`. The returned offsets are
/// char positions in `text`, so the caller can convert them to fractions.
fn cjk_compact_span(text: &str, phrase: &str) -> Option<(usize, usize)> {
    cjk_compact_spans(text, phrase).into_iter().next()
}

fn is_latin_word_continuation(character: char) -> bool {
    !is_cjk(character) && (character.is_alphanumeric() || character == '\'' || character == '-')
}

/// A compact match removes the spaces between words, so a Latin phrase edge
/// must not swallow the rest of a Latin word that the removed space hid.
fn compact_edges_are_word_boundaries(text: &str, span: (usize, usize), phrase: &str) -> bool {
    let before = span
        .0
        .checked_sub(1)
        .and_then(|index| text.chars().nth(index));
    let after = text.chars().nth(span.1);
    let before_ok = phrase.chars().next().is_some_and(is_cjk)
        || before.is_none_or(|character| !is_latin_word_continuation(character));
    let after_ok = phrase.chars().next_back().is_some_and(is_cjk)
        || after.is_none_or(|character| !is_latin_word_continuation(character));
    before_ok && after_ok
}

/// Every compact occurrence of `phrase` in `text`, in order. A phrase can repeat
/// in one segment, and the first occurrence may fall before a caller's minimum
/// start, so callers that filter by position need all of them.
fn cjk_compact_spans(text: &str, phrase: &str) -> Vec<(usize, usize)> {
    let compact_phrase: String = phrase.split_whitespace().collect();
    if compact_phrase.is_empty() {
        return Vec::new();
    }
    let mut compact = String::with_capacity(text.len());
    let mut map: Vec<usize> = Vec::with_capacity(text.len());
    for (char_index, character) in text.chars().enumerate() {
        if character.is_whitespace() {
            continue;
        }
        let start = compact.len();
        compact.push(character);
        for _ in start..compact.len() {
            map.push(char_index);
        }
    }
    let mut spans = Vec::new();
    let mut from = 0;
    while from < compact.len() {
        let Some(offset) = compact[from..].find(&compact_phrase) else {
            break;
        };
        let byte_index = from + offset;
        let Some(begin) = map.get(byte_index).copied() else {
            break;
        };
        let end_byte = byte_index + compact_phrase.len();
        let Some(last) = map.get(end_byte.saturating_sub(1)).copied() else {
            break;
        };
        let span = (begin, last + 1);
        if compact_edges_are_word_boundaries(text, span, &compact_phrase) {
            spans.push(span);
        }
        from = byte_index
            + compact[byte_index..]
                .chars()
                .next()
                .map_or(1, char::len_utf8);
    }
    spans
}

/// Builds the normalised text for a token run and the char-to-token map used to
/// recover token timestamps from a character span.
fn build_token_text(tokens: &[VoiceActivationToken]) -> (String, Vec<usize>) {
    let mut text = String::new();
    let mut token_map: Vec<usize> = Vec::new();
    for (index, token) in tokens.iter().enumerate() {
        // sherpa-onnx replaces the SentencePiece marker with an ordinary space
        // before returning tokens, so both forms mark a new word.
        let starts_word =
            token.text.starts_with('\u{2581}') || token.text.starts_with(char::is_whitespace);
        if starts_word && !text.is_empty() {
            text.push(' ');
            token_map.push(index);
        }
        let (normalized, map) = normalize_with_map(&token.text, index);
        text.push_str(&normalized);
        token_map.extend(map);
    }
    (text, token_map)
}

/// Maps a character span over the built text onto the token timestamps it covers.
fn token_span(
    tokens: &[VoiceActivationToken],
    token_map: &[usize],
    span: (usize, usize),
) -> Option<(f32, f32)> {
    let (start_char, end_char) = span;
    let first = tokens.get(*token_map.get(start_char)?)?;
    let last = tokens.get(*token_map.get(end_char.saturating_sub(1))?)?;
    Some((first.start, last.end.max(first.start)))
}

/// Locate a phrase in the recogniser's timed tokens and return its start and end
/// in seconds relative to the segment.
///
/// The recogniser reports subword pieces, so the phrase is matched against the
/// normalized token text with word boundaries preserved. The matched character
/// range maps to the first and last token's timestamps. `None` means the tokens
/// do not contain the phrase, and the caller falls back to the text position
/// estimate.
pub fn phrase_span_tokens(tokens: &[VoiceActivationToken], phrase: &str) -> Option<(f32, f32)> {
    let phrase = normalize_phrase(phrase);
    if phrase.is_empty() {
        return None;
    }
    let (text, token_map) = build_token_text(tokens);
    let span = phrase_spans(&text, &phrase).into_iter().next();
    token_span(tokens, &token_map, span?)
}

/// Like `phrase_span_tokens`, but returns the first span that starts at or after
/// `min_start_seconds`, so a stop phrase that follows the wake in the same
/// segment is found even when an earlier stop precedes the wake.
pub fn phrase_span_tokens_after(
    tokens: &[VoiceActivationToken],
    phrase: &str,
    min_start_seconds: f32,
) -> Option<(f32, f32)> {
    let phrase = normalize_phrase(phrase);
    if phrase.is_empty() {
        return None;
    }
    let (text, token_map) = build_token_text(tokens);
    let spans = phrase_spans(&text, &phrase);
    spans
        .into_iter()
        .filter_map(|span| token_span(tokens, &token_map, span))
        .find(|span| span.0 >= min_start_seconds)
}

fn timed_spans(text: &str, phrase: &str) -> Vec<(usize, usize)> {
    let mut spans = Vec::new();
    let mut search_from = 0;
    while let Some(offset) = text[search_from..].find(phrase) {
        let start = search_from + offset;
        let end = start + phrase.len();
        let before = text[..start].chars().next_back();
        let after = text[end..].chars().next();
        let before_ok = start == 0 || before == Some(' ') || before.is_some_and(is_cjk);
        let after_ok = after.is_none_or(|character| character == ' ' || is_cjk(character));
        if before_ok && after_ok {
            spans.push((text[..start].chars().count(), text[..end].chars().count()));
        }
        search_from = start + text[start..].chars().next().map_or(1, char::len_utf8);
    }
    spans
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
    if phrase_detected(&start, &stop) || phrase_detected(&stop, &start) {
        return Err(PhraseError::Overlap);
    }
    Ok((start, stop))
}

#[cfg(test)]
mod tests {
    use super::{
        cjk_compact_spans, normalize_phrase, phrase_detected, phrase_span_fraction,
        phrase_span_tokens, timed_spans, validate_phrases, PhraseError, Sensitivity,
        VoiceActivationToken,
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
    fn normalization_keeps_combining_marks_the_renderer_keeps() {
        // A virama is a combining mark, not alphabetic, so a plain alphanumeric
        // filter would drop it and shrink the phrase below the renderer minimum.
        assert_eq!(normalize_phrase("क्").chars().count(), 2);
        assert_eq!(normalize_phrase("हिन्दी").chars().count(), 6);
    }

    #[test]
    fn normalization_treats_curly_apostrophes_as_apostrophes() {
        assert_eq!(normalize_phrase("don\u{2019}t stop"), "don't stop");
        assert_eq!(normalize_phrase("don\u{02BC}t stop"), "don't stop");
    }

    #[test]
    fn normalization_treats_other_unicode_punctuation_as_separators() {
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
        assert!(phrase_detected("你好世界", "你好 世界"));
        assert!(!phrase_detected("hello world", "你好"));
    }

    #[test]
    fn phrase_detection_matches_a_latin_phrase_glued_to_cjk() {
        assert!(phrase_detected("hey maus你好", "hey maus"));
        assert!(phrase_detected("hey maus 你好", "hey maus"));
        assert!(!phrase_detected("hey mouse你好", "hey maus"));
    }

    #[test]
    fn phrase_detection_matches_a_latin_phrase_after_cjk() {
        assert!(phrase_detected("你好stop listening", "stop listening"));
        assert!(phrase_detected("好的hey maus", "hey maus"));
        assert!(!phrase_detected("你好stopping", "stop"));
    }

    #[test]
    fn phrase_span_fraction_starts_after_cjk_glued_to_the_phrase() {
        let (start, end) = phrase_span_fraction("你好stop listening", "stop listening").unwrap();
        assert!((start - 2.0 / 16.0).abs() < 1e-9);
        assert!((end - 1.0).abs() < 1e-9);
    }

    #[test]
    fn cjk_compact_spans_returns_every_occurrence() {
        assert_eq!(cjk_compact_spans("停止停止", "停止"), vec![(0, 2), (2, 4)]);
    }

    #[test]
    fn cjk_compact_spans_keeps_overlapping_occurrences() {
        assert_eq!(cjk_compact_spans("你好好好", "好好"), vec![(1, 3), (2, 4)]);
    }

    #[test]
    fn cjk_compact_spans_rejects_a_latin_word_continuation() {
        assert_eq!(cjk_compact_spans("你好good morning", "你好go"), Vec::new());
        assert_eq!(cjk_compact_spans("你好go morning", "你好go"), vec![(0, 4)]);
        assert_eq!(cjk_compact_spans("good你好", "go你好"), Vec::new());
        assert_eq!(cjk_compact_spans("go你好", "go你好"), vec![(0, 4)]);
    }

    #[test]
    fn phrase_detection_rejects_a_compact_cjk_phrase_inside_a_latin_word() {
        assert!(!phrase_detected("你好good morning", "你好go"));
        assert!(phrase_detected("你好go now", "你好go"));
    }

    #[test]
    fn timed_spans_keeps_overlapping_occurrences() {
        assert_eq!(timed_spans("hey hey hey", "hey hey"), vec![(0, 7), (4, 11)]);
    }

    #[test]
    fn phrase_span_fraction_ends_at_the_latin_phrase_before_cjk() {
        let (start, end) = phrase_span_fraction("hey maus你好", "hey maus").unwrap();
        assert_eq!(start, 0.0);
        // "hey maus" ends at char 8 of 10; the trailing CJK is kept.
        assert!((end - 0.8).abs() < 1e-9);
    }

    #[test]
    fn phrase_span_tokens_accepts_cjk_glued_to_the_phrase() {
        let tokens = vec![
            VoiceActivationToken {
                text: "\u{2581}hey".to_string(),
                start: 0.0,
                end: 0.2,
            },
            VoiceActivationToken {
                text: "\u{2581}maus你好".to_string(),
                start: 0.2,
                end: 0.6,
            },
        ];
        assert_eq!(phrase_span_tokens(&tokens, "hey maus"), Some((0.0, 0.6)));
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
        assert_eq!(
            phrase_span_fraction("你好世界", "你好 世界"),
            Some((0.0, 1.0))
        );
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
    fn normalization_matches_the_renderer_on_dotted_capital_i() {
        // The renderer maps U+0130 to `i` before lowercasing, so a phrase with
        // it still matches a plain `i` in a transcript. Rust must agree.
        assert_eq!(normalize_phrase("\u{0130}stanbul"), "istanbul");
        assert_eq!(normalize_phrase("HEY \u{0130}"), "hey i");
    }

    #[test]
    fn validation_rejects_phrases_that_contain_each_other() {
        // The stop phrase would fire inside the start phrase's audio.
        assert_eq!(
            validate_phrases("computer", "computer please"),
            Err(PhraseError::Overlap)
        );
        assert_eq!(
            validate_phrases("hey maus now", "maus now"),
            Err(PhraseError::Overlap)
        );
        // A shared word that is not a whole-word run is not an overlap.
        assert_eq!(
            validate_phrases("hey maus", "they stop"),
            Ok(("hey maus".into(), "they stop".into()))
        );
    }

    #[test]
    fn validation_returns_normalized_phrases() {
        assert_eq!(
            validate_phrases("  Hey Maus ", " Stop Now! "),
            Ok(("hey maus".to_string(), "stop now".to_string()))
        );
    }

    #[test]
    fn higher_sensitivity_shortens_cooldowns_and_guard() {
        let low = Sensitivity::Low.profile();
        let balanced = Sensitivity::Balanced.profile();
        let high = Sensitivity::High.profile();
        assert!(high.wake_cooldown < balanced.wake_cooldown);
        assert!(balanced.wake_cooldown < low.wake_cooldown);
        assert!(high.stop_cooldown < balanced.stop_cooldown);
        assert!(high.guard < balanced.guard);
    }

    #[test]
    fn phrase_span_tokens_maps_words_to_timestamps() {
        let tokens = vec![
            VoiceActivationToken {
                text: "\u{2581}hey".to_string(),
                start: 0.0,
                end: 0.2,
            },
            VoiceActivationToken {
                text: "\u{2581}maus".to_string(),
                start: 0.2,
                end: 0.5,
            },
            VoiceActivationToken {
                text: "\u{2581}write".to_string(),
                start: 0.6,
                end: 0.9,
            },
        ];
        assert_eq!(phrase_span_tokens(&tokens, "hey maus"), Some((0.0, 0.5)));
    }

    #[test]
    fn phrase_span_tokens_joins_subword_pieces() {
        let tokens = vec![
            VoiceActivationToken {
                text: "\u{2581}he".to_string(),
                start: 0.0,
                end: 0.2,
            },
            VoiceActivationToken {
                text: "llo".to_string(),
                start: 0.2,
                end: 0.4,
            },
        ];
        assert_eq!(phrase_span_tokens(&tokens, "hello"), Some((0.0, 0.4)));
    }

    #[test]
    fn phrase_span_tokens_rejects_a_word_inside_another() {
        let tokens = vec![VoiceActivationToken {
            text: "\u{2581}they".to_string(),
            start: 0.0,
            end: 0.3,
        }];
        assert_eq!(phrase_span_tokens(&tokens, "hey"), None);
    }

    #[test]
    fn phrase_span_tokens_keeps_ordinary_leading_spaces_as_boundaries() {
        let tokens = vec![
            VoiceActivationToken {
                text: " stop".to_string(),
                start: 0.0,
                end: 0.2,
            },
            VoiceActivationToken {
                text: " listening".to_string(),
                start: 0.2,
                end: 0.4,
            },
        ];
        assert_eq!(
            phrase_span_tokens(&tokens, "stop listening"),
            Some((0.0, 0.4))
        );
    }

    #[test]
    fn phrase_span_tokens_matches_compact_cjk_phrases() {
        let tokens = vec![
            VoiceActivationToken {
                text: "你好".to_string(),
                start: 0.0,
                end: 0.2,
            },
            VoiceActivationToken {
                text: "世界".to_string(),
                start: 0.2,
                end: 0.4,
            },
        ];
        assert_eq!(phrase_span_tokens(&tokens, "你好"), Some((0.0, 0.2)));
    }

    #[test]
    fn phrase_span_tokens_prefers_the_earliest_cjk_match() {
        let tokens = vec![
            VoiceActivationToken {
                text: "你".to_string(),
                start: 0.0,
                end: 0.1,
            },
            VoiceActivationToken {
                text: "好".to_string(),
                start: 0.1,
                end: 0.2,
            },
            VoiceActivationToken {
                text: "世界".to_string(),
                start: 0.2,
                end: 1.0,
            },
            VoiceActivationToken {
                text: "你好".to_string(),
                start: 1.0,
                end: 1.2,
            },
        ];
        assert_eq!(phrase_span_tokens(&tokens, "你好"), Some((0.0, 0.2)));
    }

    #[test]
    fn phrase_span_fraction_prefers_the_earliest_cjk_match() {
        assert_eq!(
            phrase_span_fraction("你 好 世界 你好", "你好"),
            Some((0.0, 3.0 / 9.0))
        );
    }
}
