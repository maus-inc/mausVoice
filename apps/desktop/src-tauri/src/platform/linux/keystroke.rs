//! Why a keystroke tool did not confirm the chord it was asked to send.

use crate::platform::PasteTextError;

/// The outcome of a keystroke tool that did not confirm the chord.
///
/// A tool that never started posted nothing, so the text can be sent again. A
/// tool that ran and exited non-zero may have posted part of the chord before it
/// stopped, so its delivery is unconfirmed and a second attempt would duplicate
/// whatever landed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum KeystrokeFailure {
    NotStarted(String),
    Unconfirmed(String),
}

impl KeystrokeFailure {
    pub(crate) fn detail(self) -> String {
        match self {
            Self::NotStarted(detail) | Self::Unconfirmed(detail) => detail,
        }
    }

    pub(crate) fn into_paste_error(self) -> PasteTextError {
        match self {
            Self::NotStarted(detail) => PasteTextError::NothingDelivered(detail),
            Self::Unconfirmed(detail) => PasteTextError::DeliveryUnknown(detail),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::KeystrokeFailure;
    use crate::platform::PasteTextError;

    #[test]
    fn a_tool_that_never_started_is_a_clean_miss() {
        assert_eq!(
            KeystrokeFailure::NotStarted("wtype not found".into()).into_paste_error(),
            PasteTextError::NothingDelivered("wtype not found".into())
        );
    }

    #[test]
    fn a_tool_that_ran_and_failed_is_unconfirmed() {
        assert_eq!(
            KeystrokeFailure::Unconfirmed("xdotool exited 1".into()).into_paste_error(),
            PasteTextError::DeliveryUnknown("xdotool exited 1".into())
        );
    }

    #[test]
    fn the_copy_path_keeps_the_text_of_the_failure() {
        assert_eq!(
            KeystrokeFailure::Unconfirmed("ydotool exited 1".into()).detail(),
            "ydotool exited 1"
        );
    }
}
