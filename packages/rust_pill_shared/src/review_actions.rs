//! Review and entry actions shared by the three pill backends.
//!
//! Every backend builds the same messages and makes the same decision about
//! which one a click means, so the message shapes and the decisions have one
//! owner here. The sink is a parameter so each backend keeps its own transport,
//! and so a decision can be tested without a live desktop pipe.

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

/// Submit the entry on behalf of the control the user can see.
///
/// A rejected replacement frame leaves the previous button on screen, so the
/// backend answers `owner_current` from the owner it presented, and the
/// submission is dropped when that owner has since changed.
pub fn submit_presented_entry(
    entry_text: &RefCell<String>,
    review_id: Option<&str>,
    owner_current: bool,
    send: impl FnOnce(&OutMessage) -> bool,
) -> bool {
    owner_current && submit_entry_inner(entry_text, review_id, send)
}

/// Close the panel, answering the pending review first.
///
/// Closing while a transcript is under review is a cancel decision, not a
/// silent dismissal: the desktop needs an answer to release the queued reviews.
/// A Close drawn for an earlier review does nothing, because the click is
/// dropped and the next frame offers the current button.
pub fn close_assistant_with(
    pending: Option<&str>,
    drawn_for: Option<&str>,
    mut send: impl FnMut(&OutMessage) -> bool,
) {
    if !crate::interaction::drawn_for_pending(pending, drawn_for) {
        return;
    }
    match pending {
        Some(review_id) => {
            send_review_decision_with(review_id, "cancel", None, &mut send);
        }
        None => {
            send(&OutMessage::AssistantClose);
        }
    }
}

/// Insert the reviewed transcript exactly as the user left it.
///
/// An empty entry has nothing to insert, so the card stays up.
pub fn insert_review_with(review_id: &str, text: &str, send: impl FnOnce(&OutMessage) -> bool) {
    if !text.trim().is_empty() {
        send_review_decision_with(review_id, "insert", Some(text.to_string()), send);
    }
}

/// Open the reviewed transcript in a new conversation, or the current one when
/// no review is pending.
///
/// The desktop receives this exact edit and settles the review only after its
/// caller confirms it is durable.
pub fn open_in_new_with(
    pending: Option<&str>,
    conversation: Option<&str>,
    text: &str,
    mut send: impl FnMut(&OutMessage) -> bool,
) {
    let Some(review_id) = pending else {
        if let Some(conversation_id) = conversation {
            send(&OutMessage::OpenConversation {
                conversation_id: conversation_id.to_string(),
            });
        }
        send(&OutMessage::AssistantClose);
        return;
    };
    send_review_decision_with(review_id, "open", Some(text.to_string()), send);
}

/// Answer a permission request the user acted on.
pub fn resolve_permission_with(
    permission_id: &str,
    status: &str,
    always_allow: bool,
    send: impl FnOnce(&OutMessage) -> bool,
) {
    send(&OutMessage::ResolvePermission {
        permission_id: permission_id.to_string(),
        status: status.to_string(),
        always_allow,
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    fn sink(sent: &RefCell<Vec<OutMessage>>) -> impl FnMut(&OutMessage) -> bool + '_ {
        move |message| {
            sent.borrow_mut().push(message.clone());
            true
        }
    }

    fn decisions(sent: &RefCell<Vec<OutMessage>>) -> Vec<String> {
        sent.borrow()
            .iter()
            .map(|message| match message {
                OutMessage::ReviewDecision { action, .. } => action.clone(),
                OutMessage::AssistantClose => "close".to_string(),
                _ => "other".to_string(),
            })
            .collect()
    }

    #[test]
    fn a_stale_owner_sends_nothing_and_keeps_the_text() {
        let entry = RefCell::new("typed".to_string());
        let sent = submit_presented_entry(&entry, Some("r1"), false, |_| {
            panic!("a stale owner must not send")
        });
        assert!(!sent);
        assert_eq!(entry.borrow().as_str(), "typed");
    }

    #[test]
    fn a_current_owner_sends_and_clears_the_entry() {
        let entry = RefCell::new("typed".to_string());
        let sent = RefCell::new(Vec::new());
        assert!(submit_presented_entry(
            &entry,
            Some("r1"),
            true,
            sink(&sent)
        ));
        assert_eq!(decisions(&sent), vec!["insert"]);
        assert!(entry.borrow().is_empty());
    }

    #[test]
    fn a_close_answers_the_pending_review() {
        let sent = RefCell::new(Vec::new());
        close_assistant_with(Some("r1"), Some("r1"), sink(&sent));
        assert_eq!(decisions(&sent), vec!["cancel"]);
    }

    #[test]
    fn a_close_drawn_for_a_replaced_review_does_nothing() {
        let sent = RefCell::new(Vec::new());
        close_assistant_with(Some("r2"), Some("r1"), sink(&sent));
        assert!(sent.borrow().is_empty());
    }

    #[test]
    fn a_close_without_a_review_dismisses_the_panel() {
        let sent = RefCell::new(Vec::new());
        close_assistant_with(None, None, sink(&sent));
        assert_eq!(decisions(&sent), vec!["close"]);
    }

    #[test]
    fn an_empty_insert_keeps_the_card_up() {
        let sent = RefCell::new(Vec::new());
        insert_review_with("r1", "   ", sink(&sent));
        assert!(sent.borrow().is_empty());
        insert_review_with("r1", "  hello  ", sink(&sent));
        assert_eq!(decisions(&sent), vec!["insert"]);
    }

    #[test]
    fn opening_in_new_answers_the_review_or_the_conversation() {
        let sent = RefCell::new(Vec::new());
        open_in_new_with(Some("r1"), None, "text", sink(&sent));
        assert_eq!(decisions(&sent), vec!["open"]);

        let sent = RefCell::new(Vec::new());
        open_in_new_with(None, Some("c1"), "", sink(&sent));
        assert_eq!(decisions(&sent), vec!["other", "close"]);
    }

    #[test]
    fn a_permission_answer_carries_its_identity() {
        let sent = RefCell::new(Vec::new());
        resolve_permission_with("p1", "allowed", true, sink(&sent));
        assert_eq!(sent.borrow().len(), 1);
    }
}
