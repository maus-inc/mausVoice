use crate::ipc::{self, OutMessage};
use crate::state::{ClickAction, ClickRegion, PillState};

/// A23: Dispatch haptic/audio feedback to the desktop process.
pub(crate) fn send_haptic(kind: &str) {
    ipc::send(&OutMessage::HapticFeedback {
        kind: kind.to_string(),
    });
}

/// Report a review decision back to the desktop. The id travels with the
/// decision so a late click on a card that has already been replaced is
/// discarded instead of applied to the next transcript.
fn send_review_decision_with(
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
pub(crate) fn send_review_decision(review_id: &str, action: &str, text: Option<String>) -> bool {
    send_review_decision_with(review_id, action, text, ipc::send)
}

/// Send whatever the entry holds.
///
/// While a transcript is under review the entry holds that transcript, so
/// submitting it is the insert decision and carries any edit the user made.
/// Otherwise it is a message for the assistant. An empty entry sends nothing,
/// because there is nothing to insert or say.
///
/// Returns true when the message actually reached the desktop, so the caller
/// clears the platform text control only then. A failed write leaves the text
/// in the entry: the pipe it would be re-sent on is the one that just failed,
/// so the entry is the only remaining copy.
pub(crate) fn submit_entry(state: &PillState) -> bool {
    submit_presented_entry_with(state, ipc::send)
}

fn submit_presented_entry_with(state: &PillState, send: impl FnOnce(&OutMessage) -> bool) -> bool {
    // A rejected replacement frame leaves the previous button on screen.
    // Never submit the new owner's text from that old button or editor.
    if !state.presented_entry_is_current() {
        return false;
    }
    submit_entry_inner(
        &state.entry_text,
        state.pending_review_id().as_deref(),
        send,
    )
}

/// The body of [`submit_entry`], with the entry and the sink as parameters so
/// the decision can be tested without a `PillState` (which has no constructor)
/// or a live desktop pipe.
fn submit_entry_inner(
    entry_text: &std::cell::RefCell<String>,
    review_id: Option<&str>,
    send: impl FnOnce(&OutMessage) -> bool,
) -> bool {
    // Send the text exactly as the user left it. Spacing at either end can be
    // deliberate when the transcript lands in a document, so trimming is only
    // ever used to decide whether there is anything to send.
    let text = entry_text.borrow().clone();
    if text.trim().is_empty() {
        return false;
    }
    // The insert decision goes out through the one function that builds it, so
    // the message shape has a single owner: the desktop's action vocabulary
    // changes here and nowhere else.
    let sent = match review_id {
        Some(review_id) => send_review_decision_with(review_id, "insert", Some(text), send),
        None => send(&OutMessage::TypedMessage { text }),
    };
    // Cleared only when the desktop actually received it. This runs in the
    // entry's activate handler, so there is no retry here: a failed write
    // means the pipe is gone and nothing would consume one. That is exactly
    // why the text must stay — the one copy the user has cannot be re-sent
    // down a pipe that has just failed, so clearing it destroys it outright.
    if sent {
        *entry_text.borrow_mut() = String::new();
        true
    } else {
        false
    }
}

pub(crate) fn handle_click(state: &PillState, x: f64, y: f64) {
    // An old frame's buttons cannot act on a replacement panel or review.
    if !state.presented_owner.borrow().is_current() {
        return;
    }
    // No refresh here. The live regions are written by `publish_staged_regions`, and only
    // for a frame that reached the screen, so they already describe what the user can see.
    // Rebuilding them from the *current* layout before dispatch undid that: a frame that
    // moved the selector below the pill and was then rejected by `UpdateLayeredWindow`
    // still left the user looking at the selector above it, and a click on the arrow they
    // could see missed because the regions had been replaced with the rejected layout.
    let (ox, oy) = state.hit_content_offset();
    let x = x - ox;
    let y = y - oy;

    let regions = state.click_regions.borrow();
    for region in regions.iter().rev() {
        if region.contains(x, y) {
            dispatch_click(state, &region.action);
            return;
        }
    }
}

fn entry_text(state: &PillState) -> String {
    state.entry_text.borrow().clone()
}

fn pending_review_id(state: &PillState) -> Option<String> {
    state
        .assistant_review
        .borrow()
        .as_ref()
        .map(|review| review.id.clone())
}

fn switch_style(direction: &str) {
    send_haptic("deep");
    ipc::send(&OutMessage::StyleSwitch {
        direction: direction.to_string(),
    });
}

fn close_assistant(state: &PillState) {
    // Closing the panel while a transcript is under review is a cancel
    // decision, not a silent dismissal: the desktop needs an answer to release
    // the queued reviews.
    match pending_review_id(state) {
        Some(review_id) => {
            let _ = send_review_decision(&review_id, "cancel", None);
        }
        None => {
            let _ = ipc::send(&OutMessage::AssistantClose);
        }
    }
}

fn insert_review(state: &PillState, review_id: &str) {
    // The entry is the transcript, edits included, and it travels exactly as
    // the user left it. An empty one has nothing to insert, so the card simply
    // stays up.
    let text = entry_text(state);
    if !text.trim().is_empty() {
        send_review_decision(review_id, "insert", Some(text));
    }
}

fn open_in_new(state: &PillState) {
    let Some(review_id) = pending_review_id(state) else {
        if let Some(ref id) = *state.assistant_conversation_id.borrow() {
            ipc::send(&OutMessage::OpenConversation {
                conversation_id: id.clone(),
            });
        }
        ipc::send(&OutMessage::AssistantClose);
        return;
    };
    // The desktop receives this exact edit and settles the review only after
    // its caller confirms it is durable.
    let text = entry_text(state);
    send_review_decision(&review_id, "open", Some(text));
}

fn resolve_permission(permission_id: &str, status: &str, always_allow: bool) {
    ipc::send(&OutMessage::ResolvePermission {
        permission_id: permission_id.to_string(),
        status: status.to_string(),
        always_allow,
    });
}

fn submit_send_button(state: &PillState) {
    if submit_entry(state) {
        crate::pill::clear_edit_control();
    }
}

/// Answer the banner the click was painted on.
///
/// `token` comes from the hit region, not from current state. A banner can be
/// replaced between the paint that registered the region and the click that lands
/// on it, and reading the token at dispatch time answered the *current* banner:
/// a click on banner A's still-visible button sent banner B's action and dismissed
/// B before the user had seen it. The token and local generation identify the banner;
/// a region from an older banner does nothing rather than clearing the current one.
fn dismiss_flash(state: &PillState, token: String, generation: u64, reject: bool) {
    // The generation has to match as well as the token. A token comparison alone cannot
    // tell the presented toast from the one it replaced when both carry the same action,
    // and the region from the replaced toast survives until the next paint rebuilds the
    // regions -- so the click would dismiss the toast on screen before it was read.
    if generation != state.flash_generation.get() {
        return;
    }
    let current = if reject {
        state.flash_reject_action.borrow().clone()
    } else {
        state.flash_action.borrow().clone()
    };
    if current.as_deref() != Some(token.as_str()) {
        return;
    }
    rust_pill_shared::flash_banner::dismiss_flash(state, reject, |action| {
        ipc::send(&OutMessage::ToastAction {
            action: action.to_string(),
        });
    });
}

fn dispatch_click(state: &PillState, action: &ClickAction) {
    match action {
        ClickAction::Pill => {
            // A pending review owns the pill surface: the transcript must be
            // answered (or cancelled) before a body click can start dictation
            // or an assistant turn again.
            if state.assistant_review.borrow().is_some() {
                return;
            }
            // Loading owns the current operation; another body click must not
            // emit feedback or start a second action.
            if !rust_pill_shared::can_emit_interaction_feedback(
                true,
                state.phase.get() == crate::ipc::Phase::Loading,
            ) {
                return;
            }
            // The recording chime owns the pill-body click. The desktop side
            // plays start/stop clips for the same event, so emitting a thock
            // here doubled the sound.
            if state.assistant_active.get() {
                ipc::send(&OutMessage::AgentTalk);
            } else {
                ipc::send(&OutMessage::Click);
            }
        }
        ClickAction::StyleForward => switch_style("forward"),
        ClickAction::StyleBackward => switch_style("backward"),
        ClickAction::AssistantClose => close_assistant(state),
        ClickAction::ReviewInsert(id) => insert_review(state, id),
        ClickAction::ReviewCopy(id) => {
            send_review_decision(id, "copy", Some(entry_text(state)));
        }
        ClickAction::ReviewEdit(id) => {
            send_review_decision(id, "edit", Some(entry_text(state)));
        }
        ClickAction::ReviewCancel(id) => {
            let _ = send_review_decision(id, "cancel", None);
        }
        ClickAction::OpenInNew => open_in_new(state),
        ClickAction::KeyboardButton => {
            ipc::send(&OutMessage::EnableTypeMode);
        }
        ClickAction::CancelDictation => {
            send_haptic("deep");
            ipc::send(&OutMessage::CancelDictation);
        }
        ClickAction::PauseDictation => {
            ipc::send(&OutMessage::PauseDictation);
        }
        ClickAction::ResumeDictation => {
            ipc::send(&OutMessage::ResumeDictation);
        }
        ClickAction::PermissionAllow(id) => resolve_permission(id, "allowed", false),
        ClickAction::PermissionDeny(id) => resolve_permission(id, "denied", false),
        ClickAction::PermissionAlwaysAllow(id) => resolve_permission(id, "allowed", true),
        ClickAction::SendButton => submit_send_button(state),
        ClickAction::InputField => crate::pill::focus_edit_control(),
        ClickAction::FlashAction { token, generation } => {
            dismiss_flash(state, token.clone(), *generation, false)
        }
        ClickAction::FlashReject { token, generation } => {
            dismiss_flash(state, token.clone(), *generation, true)
        }
    }
}

/// Returns true if the given point is on the pill body itself
/// (not on a button or interactive element). Used for long-press detection.
pub(crate) fn is_on_pill_at(state: &PillState, x: f64, y: f64) -> bool {
    let (ox, oy) = state.hit_content_offset();
    let x = x - ox;
    let y = y - oy;

    if state.owns_panel() || state.panel_open_t.get() > 0.1 {
        return false;
    }

    // Press eligibility and click dispatch both use the published layout
    // region; boundary deformation does not change interaction geometry.
    let regions = state.click_regions.borrow();
    topmost_hit_is_body(&regions, x, y)
}

/// Match click dispatch's paint order: a control underneath the body does not
/// obscure it, while a control painted above it takes the press.
fn topmost_hit_is_body(regions: &[ClickRegion], x: f64, y: f64) -> bool {
    regions
        .iter()
        .rev()
        .find(|region| region.contains(x, y))
        .is_some_and(|region| matches!(region.action, ClickAction::Pill))
}

pub(crate) fn handle_scroll(state: &PillState, delta: f64) {
    // A pending review makes the panel scrollable too. The card can sit below a
    // conversation, and its buttons have to be reachable. The compact test
    // mirrors the one the panel is drawn with.
    let has_review = state.assistant_review.borrow().is_some();
    let owns_panel = state.owns_panel();
    let is_compact = state.assistant_compact.get() && !has_review;
    if !owns_panel || is_compact {
        return;
    }

    let current = state.scroll_offset.get();
    let max_scroll = (state.content_height.get() - state.viewport_height.get()).max(0.0);
    let new_offset = (current + delta).clamp(0.0, max_scroll);
    state.scroll_offset.set(new_offset);
    state.should_stick.set(max_scroll - new_offset <= 32.0);
}

#[cfg(test)]
mod tests {
    #[test]
    fn body_hit_follows_painted_order() {
        use super::{topmost_hit_is_body, ClickAction, ClickRegion};
        let body = ClickRegion::rect(0.0, 0.0, 20.0, 20.0, ClickAction::Pill);
        let control = ClickRegion::rect(0.0, 0.0, 10.0, 10.0, ClickAction::InputField);
        assert!(topmost_hit_is_body(
            &[control.clone(), body.clone()],
            5.0,
            5.0
        ));
        assert!(!topmost_hit_is_body(
            &[body.clone(), control.clone()],
            5.0,
            5.0
        ));
        assert!(topmost_hit_is_body(&[body, control], 15.0, 15.0));
        assert!(!topmost_hit_is_body(&[], 5.0, 5.0));
    }

    use super::*;
    use std::cell::RefCell;

    #[test]
    fn submitted_text_must_belong_to_the_presented_entry() {
        use crate::state::PresentedEditLayout;
        let state = PillState::default();
        let review = |id: &str| crate::ipc::PillReview {
            id: id.to_string(),
            text: String::new(),
            edit_label: None,
            insert_label: None,
            copy_label: None,
            cancel_label: None,
            hint: None,
        };
        *state.assistant_review.borrow_mut() = Some(review("a"));
        *state.entry_text.borrow_mut() = "first".into();
        state.presented_edit_layout.set(Some(PresentedEditLayout {
            x: 0.0,
            y: 0.0,
            width: 80.0,
            height: 20.0,
            alpha: 255,
        }));
        state.presented_owner.borrow_mut().stage();
        state.presented_owner.borrow_mut().publish();

        *state.assistant_review.borrow_mut() = Some(review("b"));
        *state.entry_text.borrow_mut() = "replacement".into();
        state.presented_owner.borrow_mut().changed();
        state.presented_owner.borrow_mut().stage(); // rejected upload
        assert!(!submit_presented_entry_with(&state, |_| panic!(
            "stale button sent"
        )));
        assert_eq!(state.entry_text.borrow().as_str(), "replacement");
        state.presented_owner.borrow_mut().publish();
        let sent = RefCell::new(None);
        assert!(submit_presented_entry_with(&state, |msg| {
            *sent.borrow_mut() = Some(serde_json::to_string(msg).unwrap());
            true
        }));
        assert_eq!(
            sent.borrow().as_deref(),
            Some(
                r#"{"type":"review_decision","review_id":"b","action":"insert","text":"replacement"}"#
            )
        );

        // A plain assistant message still submits when its own frame is accepted.
        *state.assistant_review.borrow_mut() = None;
        state.assistant_active.set(true);
        *state.assistant_input_mode.borrow_mut() = "type".into();
        *state.entry_text.borrow_mut() = "hello".into();
        state.presented_owner.borrow_mut().changed();
        assert!(!submit_presented_entry_with(&state, |_| panic!(
            "old review sent a message"
        )));
        state.presented_owner.borrow_mut().stage();
        state.presented_owner.borrow_mut().publish();
        assert!(submit_presented_entry_with(&state, |msg| {
            *sent.borrow_mut() = Some(serde_json::to_string(msg).unwrap());
            true
        }));
        assert_eq!(
            sent.borrow().as_deref(),
            Some(r#"{"type":"typed_message","text":"hello"}"#)
        );
    }

    /// The entry is the user's only copy of what they typed. Clearing it after
    /// a write that never reached the desktop destroys text that cannot be
    /// recovered and cannot be re-sent, because the pipe it would be re-sent
    /// on is the one that just failed.
    /// The desktop's action vocabulary has one owner, `send_review_decision_with`,
    /// so the insert decision's wire shape is pinned here rather than left to
    /// whichever caller happens to build it. The surrounding text travels exactly
    /// as the user left it, including spacing that can be deliberate when the
    /// transcript lands in a document.
    #[test]
    fn a_review_submit_sends_an_insert_decision_carrying_the_text() {
        let entry = std::cell::RefCell::new("  spaced transcript  ".to_string());
        let sent_json = std::cell::RefCell::new(None);
        let sent = submit_entry_inner(&entry, Some("review-9"), |msg| {
            *sent_json.borrow_mut() = Some(serde_json::to_string(msg).unwrap());
            true
        });
        assert!(sent);
        assert_eq!(
            sent_json.borrow().as_deref(),
            Some(
                r#"{"type":"review_decision","review_id":"review-9","action":"insert","text":"  spaced transcript  "}"#
            )
        );
        assert!(entry.borrow().is_empty());
    }

    #[test]
    fn a_plain_submit_sends_a_typed_message() {
        let entry = std::cell::RefCell::new("hello".to_string());
        let sent_json = std::cell::RefCell::new(None);
        let sent = submit_entry_inner(&entry, None, |msg| {
            *sent_json.borrow_mut() = Some(serde_json::to_string(msg).unwrap());
            true
        });
        assert!(sent);
        assert_eq!(
            sent_json.borrow().as_deref(),
            Some(r#"{"type":"typed_message","text":"hello"}"#)
        );
    }

    #[test]
    fn a_failed_submit_keeps_the_entry_text() {
        let entry = std::cell::RefCell::new("a typed message".to_string());
        let sent = submit_entry_inner(&entry, None, |_| false);
        assert!(!sent, "a failed write is not a send");
        assert_eq!(
            entry.borrow().as_str(),
            "a typed message",
            "the entry must survive a write the desktop never received"
        );
    }

    #[test]
    fn a_failed_review_submit_keeps_the_edited_transcript() {
        let entry = std::cell::RefCell::new("an edited transcript".to_string());
        let sent = submit_entry_inner(&entry, Some("review-7"), |_| false);
        assert!(!sent);
        assert_eq!(entry.borrow().as_str(), "an edited transcript");
    }

    #[test]
    fn a_successful_submit_clears_the_entry() {
        let entry = std::cell::RefCell::new("a typed message".to_string());
        let sent = submit_entry_inner(&entry, None, |_| true);
        assert!(sent);
        assert!(entry.borrow().is_empty());
    }

    #[test]
    fn an_entry_of_only_whitespace_sends_nothing() {
        let entry = std::cell::RefCell::new("   \n ".to_string());
        let sent = submit_entry_inner(&entry, None, |_| true);
        assert!(!sent, "there is nothing to say, so nothing is sent");
        assert_eq!(
            entry.borrow().as_str(),
            "   \n ",
            "and a submit that sent nothing must not clear the entry either"
        );
    }
}
