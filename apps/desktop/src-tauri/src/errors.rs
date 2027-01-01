use cpal::SampleFormat;

#[derive(thiserror::Error, Debug)]
pub enum RecordingError {
    #[error("already recording")]
    AlreadyRecording,
    #[error("no input device")]
    InputDeviceUnavailable,
    #[error("stream config: {0}")]
    StreamConfig(String),
    #[error("stream build: {0}")]
    StreamBuild(String),
    #[error("recording release is unconfirmed: {0}")]
    ReleaseUncertain(String),
    #[error("stream play: {0}")]
    StreamPlay(String),
    #[error("not recording")]
    NotRecording,
    #[error("audio capture callback failed")]
    CaptureFailed,
    #[error("unsupported format: {0:?}")]
    UnsupportedFormat(SampleFormat),
}

/// Why a platform paste did not deliver the text.
///
/// Simulated typing can stop after it has already injected a prefix, so a caller
/// that re-sends the whole text after that kind of failure types the prefix
/// twice. A keystroke or a character can also be posted with its delivery
/// unconfirmed, which is the same hazard with less information. The kinds
/// therefore take different recovery paths, and the number of characters that
/// landed travels with the partial case.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PasteTextError {
    /// The field received none of the text, so a retry is safe.
    NothingDelivered(String),
    /// A keystroke or character was posted and its delivery was not confirmed.
    /// Re-sending the text could duplicate whatever arrived.
    DeliveryUnknown(String),
    /// Typing landed this many characters before it stopped.
    PartialTyping { typed: usize, detail: String },
}

impl PasteTextError {
    /// Classifies a failed typing attempt. A run that typed nothing leaves the
    /// text retryable; a run that typed a prefix does not.
    pub fn from_typing_attempt(typed: usize, detail: String) -> Self {
        if typed == 0 {
            Self::NothingDelivered(detail)
        } else {
            Self::PartialTyping { typed, detail }
        }
    }

    /// The diagnostic detail, for a log or a log-bound error message.
    pub fn detail(&self) -> &str {
        match self {
            Self::NothingDelivered(detail)
            | Self::DeliveryUnknown(detail)
            | Self::PartialTyping { detail, .. } => detail,
        }
    }
}

impl std::fmt::Display for PasteTextError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NothingDelivered(detail) => formatter.write_str(detail),
            Self::DeliveryUnknown(detail) => {
                write!(formatter, "{detail} (delivery unconfirmed)")
            }
            Self::PartialTyping { typed, detail } => {
                write!(formatter, "{detail} (after {typed} characters)")
            }
        }
    }
}

/// Why a paste did not deliver the text, in the shape the renderer routes on.
///
/// A partial delivery is not a failure the renderer may retry: the field holds
/// a prefix, and sending the full text again types that prefix twice. The two
/// kinds therefore cross the boundary instead of one string that reads the same
/// for both.
#[derive(Debug, Clone, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PasteError {
    pub kind: PasteErrorKind,
    /// The reason, for a log or a tool error. Not shown in a notification.
    pub detail: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum PasteErrorKind {
    /// The field received none of the text, so the caller may try again.
    NothingDelivered,
    /// Text may have landed: simulated typing typed a prefix, or a posted
    /// keystroke went unconfirmed. Re-sending would duplicate what arrived.
    PartialTyping,
}

impl PasteError {
    pub(crate) fn nothing_delivered(detail: impl Into<String>) -> Self {
        Self {
            kind: PasteErrorKind::NothingDelivered,
            detail: detail.into(),
        }
    }
}

impl From<PasteTextError> for PasteError {
    fn from(error: PasteTextError) -> Self {
        // An unconfirmed delivery joins the partial kind on purpose. The renderer
        // routes both as "assume it arrived and never re-send", which is the only
        // safe direction when the field may already hold the text, and the detail
        // still says which of the two happened.
        let kind = match error {
            PasteTextError::NothingDelivered(_) => PasteErrorKind::NothingDelivered,
            PasteTextError::DeliveryUnknown(_) | PasteTextError::PartialTyping { .. } => {
                PasteErrorKind::PartialTyping
            }
        };
        // The display form carries what the kind cannot: the typed count, or the
        // fact that the delivery went unconfirmed.
        Self {
            kind,
            detail: error.to_string(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{PasteError, PasteErrorKind, PasteTextError};

    #[test]
    fn an_unconfirmed_delivery_is_never_routed_as_retryable() {
        let error: PasteError =
            PasteTextError::DeliveryUnknown("keystroke unconfirmed".into()).into();

        assert_eq!(error.kind, PasteErrorKind::PartialTyping);
        assert!(error.detail.contains("unconfirmed"));
    }

    #[test]
    fn nothing_delivered_stays_retryable() {
        let error: PasteError = PasteTextError::NothingDelivered("clipboard failed".into()).into();

        assert_eq!(error.kind, PasteErrorKind::NothingDelivered);
    }

    #[test]
    fn a_partial_typing_count_survives_the_boundary() {
        let error: PasteError = PasteTextError::from_typing_attempt(3, "stopped".into()).into();

        assert_eq!(error.kind, PasteErrorKind::PartialTyping);
        assert!(error.detail.contains("after 3 characters"));
    }
}
