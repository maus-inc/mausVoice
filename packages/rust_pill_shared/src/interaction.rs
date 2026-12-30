//! What a click on the pill means, and where it landed.
//!
//! Each backend draws its own chrome, but the actions a control can carry and
//! the hit test over them are the same everywhere. The desktop decides what to
//! do with an action; this module only names it, records the identity it was
//! drawn for and answers whether a point is inside a region.

use crate::window::rect_contains;

/// A control a region carries.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ClickAction {
    Pill,
    StyleForward,
    StyleBackward,
    /// The review the button was drawn for (`None` when drawn without one). A
    /// click applies only while that is still the pending review.
    AssistantClose {
        review: Option<String>,
    },
    OpenInNew,
    KeyboardButton,
    CancelDictation,
    PauseDictation,
    ResumeDictation,
    PermissionAllow(String),
    PermissionDeny(String),
    PermissionAlwaysAllow(String),
    /// Review-before-insert decisions. The id identifies the reviewed
    /// transcript so a decision can never be applied to a newer one.
    ReviewInsert(String),
    ReviewCopy(String),
    ReviewEdit(String),
    ReviewCancel(String),
    /// Owned like `AssistantClose`: a Send drawn for one review must not submit
    /// the text of a review that replaced it.
    SendButton {
        review: Option<String>,
    },
    /// The native entry control. Only the Windows backend has one.
    InputField,
    /// The token and generation name the toast the button was drawn for, so a
    /// region left from a replaced toast cannot dismiss the one on screen.
    FlashAction {
        token: String,
        generation: u64,
    },
    FlashReject {
        token: String,
        generation: u64,
    },
}

/// One rectangular control, in window pixels.
#[derive(Debug, Clone)]
pub struct ClickRegion {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub action: ClickAction,
}

impl ClickRegion {
    /// A rectangular region: every control the pill draws.
    pub fn rect(x: f64, y: f64, w: f64, h: f64, action: ClickAction) -> Self {
        Self { x, y, w, h, action }
    }

    /// The pre-existing rectangular interaction footprint.
    pub fn contains(&self, px: f64, py: f64) -> bool {
        rect_contains(px, py, self.x, self.y, self.w, self.h)
    }
}

/// Whether a control drawn for `drawn_for` still answers the pending review.
///
/// A review can be replaced between the paint that registered the region and
/// the click that lands on it. The click is dropped and the next frame offers
/// the current control, so a decision never lands on a review the user did not
/// see.
pub fn drawn_for_pending(pending: Option<&str>, drawn_for: Option<&str>) -> bool {
    pending == drawn_for
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_region_answers_only_points_inside_it() {
        let region = ClickRegion::rect(10.0, 10.0, 100.0, 50.0, ClickAction::Pill);
        assert!(region.contains(10.0, 10.0));
        assert!(region.contains(60.0, 35.0));
        assert!(!region.contains(9.0, 35.0));
        assert!(!region.contains(60.0, 61.0));
    }

    #[test]
    fn a_click_answers_the_review_it_was_drawn_for() {
        assert!(drawn_for_pending(Some("a"), Some("a")));
        assert!(!drawn_for_pending(Some("a"), Some("b")));
        assert!(!drawn_for_pending(Some("a"), None));
        assert!(drawn_for_pending(None, None));
        assert!(!drawn_for_pending(None, Some("a")));
    }

    #[test]
    fn a_review_owned_button_keeps_its_identity() {
        let region = ClickRegion::rect(
            0.0,
            0.0,
            10.0,
            10.0,
            ClickAction::AssistantClose {
                review: Some("r1".into()),
            },
        );
        assert_eq!(
            region.action,
            ClickAction::AssistantClose {
                review: Some("r1".into())
            }
        );
    }
}
