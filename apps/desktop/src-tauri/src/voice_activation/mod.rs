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
