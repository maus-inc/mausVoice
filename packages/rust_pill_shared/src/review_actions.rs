//! Review and entry actions shared by the GTK and Windows pills.
//!
//! Both pills build the same messages and make the same send-or-keep decision
//! for the entry text, so the message shape and the clear rule have one owner.

use std::cell::RefCell;

use crate::messages::{write_message, OutMessage};

/// Dispatch haptic/audio feedback to the desktop process.
pub fn send_haptic(kind: &str) {
    write_message(&OutMessage::HapticFeedback {
        kind: kind.to_string(),
    });
}

/// Report a review decision back to the desktop. The id travels with the
/// decision so a late click on a card that has already been replaced is
/// discarded instead of applied to the next transcript.
///
/// The sink is a parameter so the decision can be tested without a live desktop
/// pipe. It returns true when the message reached the desktop, which is what
/// lets a caller that owns the text clear its copy only then.
pub fn send_review_decision_with(
    review_id: &str,
    action: &str,
    text: Option<String>,
    send: impl FnOnce(&OutMessage) -> bool,
) -> bool {
    send(&OutMessage::ReviewDecision {
        review_id: review_id.to_string(),
        action: action.to_string(),
        text,
    })
}

/// [`send_review_decision_with`] over the desktop's pipe.
pub fn send_review_decision(review_id: &str, action: &str, text: Option<String>) -> bool {
    send_review_decision_with(review_id, action, text, write_message)
}

/// The body of a pill's `submit_entry`, with the entry and the sink as
/// parameters so the decision can be tested without a pill state or a live
/// desktop pipe.
///
/// The text goes out exactly as the user left it. Spacing at either end can be
/// deliberate when the transcript lands in a document, so trimming is only used
/// to decide whether there is anything to send. A failed write leaves the text
/// in the entry: the pipe it would be re-sent on is the one that just failed, so
/// the entry is the only remaining copy.
pub fn submit_entry_inner(
    entry_text: &RefCell<String>,
    review_id: Option<&str>,
    send: impl FnOnce(&OutMessage) -> bool,
) -> bool {
    let text = entry_text.borrow().clone();
    if text.trim().is_empty() {
        return false;
    }
    let sent = match review_id {
        Some(review_id) => send_review_decision_with(review_id, "insert", Some(text), send),
        None => send(&OutMessage::TypedMessage { text }),
    };
    if sent {
        *entry_text.borrow_mut() = String::new();
        true
    } else {
        false
    }
}
