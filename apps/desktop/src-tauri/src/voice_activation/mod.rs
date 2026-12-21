//! Offline voice activation: start/stop phrase detection and dictation handoff.
//!
//! The module is split so the correctness-critical pieces are pure and testable
//! without a microphone, a model, or a running app:
//!
//! - [`phrase`] normalises and validates the configured phrases and maps the
//!   three user-facing sensitivity levels onto timing guards. The detector
//!   thresholds themselves live in the sidecar.
//! - [`boundary`] turns a detected phrase's absolute sample span into the exact
//!   audio range that may reach transcription, so the command never leaks.
//! - [`state`] is the lifecycle machine, including cooldowns and duplicate
//!   suppression.
//!
//! The engine adapter and the Tauri commands live beside these and only call
//! into them.

/// Locks a mutex even after a panic poisoned it.
///
/// These mutexes guard access to the microphone and to lifecycle state shared
/// with the audio callback, not user data, so a panic in one holder must not
/// make every later status, start, stop or clip call panic too.
pub(crate) fn lock_or_recover<T>(mutex: &std::sync::Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    match mutex.lock() {
        Ok(guard) => guard,
        Err(poisoned) => {
            mutex.clear_poison();
            poisoned.into_inner()
        }
    }
}

/// The sidecar closes a segment at 30 s even mid-speech
/// (`packages/rust_transcription/src/voice_activation.rs`), so any ring that
/// must hold a whole utterance is sized from this.
pub(crate) const SIDECAR_HARD_MAX_SEGMENT_SECONDS: f32 = 30.0;

pub mod boundary;
pub mod client;
pub mod phrase;
pub mod resample;
pub mod ring;
pub mod sample;
pub mod service;
pub mod state;
pub mod worker;

pub use boundary::keep_before;
pub use phrase::{normalize_phrase, validate_phrases, PhraseError, Sensitivity};
pub use state::{Effect, UnavailableReason, VaEvent, VaState, VoiceActivationMachine};
