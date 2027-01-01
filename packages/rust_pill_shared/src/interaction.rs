//! What a click on the pill means, and where it landed.
//!
//! Each backend draws its own chrome, but the actions a control can carry and
//! the hit test over them are the same everywhere. The desktop decides what to
//! do with an action; this module only names it, records the identity it was
//! drawn for and answers whether a point is inside a region.

use std::cell::Cell;

use crate::messages::OutMessage;
use crate::review_actions::{
    close_assistant_with, insert_review_with, open_in_new_with, resolve_permission_with,
    send_haptic, send_review_decision_with,
};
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

/// Whether a region carries one of the two side controls.
///
/// The cursor asks this to put a hand over a button. Windows already answered it
/// from the drawn regions; Linux and macOS offered the body's cursor rule only,
/// so the same button showed the desktop's default arrow on two of the three.
impl ClickAction {
    pub fn is_side_control(&self) -> bool {
        matches!(
            self,
            ClickAction::PauseDictation
                | ClickAction::ResumeDictation
                | ClickAction::CancelDictation
        )
    }
}

/// The topmost control under a pointer sample, if any.
///
/// The drawn regions are the authority: they are the rectangles the paint used,
/// so a control that moved with the pill or grew on entrance answers from where
/// it actually is. The point arrives in the window's space and the regions are
/// stored in the canvas's, so the offset is applied here once.
pub fn control_under_pointer(
    regions: &[ClickRegion],
    pointer: (f64, f64),
    offset: (f64, f64),
) -> Option<&ClickAction> {
    let (px, py) = (pointer.0 - offset.0, pointer.1 - offset.1);
    regions
        .iter()
        .rev()
        .find(|region| region.contains(px, py))
        .map(|region| &region.action)
        .filter(|action| action.is_side_control())
}

/// The state half of a missed-release backstop, shared by the three renderers.
///
/// Answers the raw press latch, not `pointer_down`. A press that began on a side
/// control never sets that flag, because every rule that reads `pointer_down` is
/// about dragging the body, so a guard on it leaves the control painted as held
/// after a release event that never arrived.
///
/// Returns true when a latch was open and the physical button now reads up,
/// having cleared it, so the caller runs its own drag teardown and cursor probe.
/// A still-held button and an idle pill are both no-ops, which makes this safe to
/// call every frame.
pub fn take_missed_release(button_held: &Cell<bool>, primary_button_down: bool) -> bool {
    if primary_button_down || !button_held.replace(false) {
        return false;
    }
    true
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

/// The permission card button at `index` counted from the right, and the x the
/// button before it starts at. The three backends drew the same three buttons in
/// the same order, so the mapping lives here once.
pub fn permission_button(
    perm_id: &str,
    index: usize,
    x: f64,
    y: f64,
    w: f64,
    height: f64,
    gap: f64,
) -> (ClickRegion, f64) {
    let action = match index {
        0 => ClickAction::PermissionDeny(perm_id.to_owned()),
        1 => ClickAction::PermissionAllow(perm_id.to_owned()),
        _ => ClickAction::PermissionAlwaysAllow(perm_id.to_owned()),
    };
    (ClickRegion::rect(x, y, w, height, action), x - gap)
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

/// Whether a release may run `action`, given where its press began.
///
/// The pill body and its side controls are separate targets, and a release that
/// crossed from one to the other must not fire the other. The case this stops is
/// the expensive one: a press on Cancel, slid off and released over the body, used
/// to start dictation, so a cancelled gesture became a recording. The reverse is
/// the same rule, which is why a press on the body no longer pauses or cancels on
/// release over a control: a button answers only the press that began on it.
///
/// Regions that are neither the body nor a side control keep the release point's
/// own answer, because their press origin is not classified here.
pub fn release_may_run(began_on_body: bool, action: &ClickAction) -> bool {
    if action.is_side_control() {
        return !began_on_body;
    }
    if matches!(action, ClickAction::Pill) {
        return began_on_body;
    }
    true
}

/// Dispatch the click that landed at `(x, y)` in the region space.
///
/// The backends differ only in how they reach the local point, so the walk from
/// the topmost drawn region down to the first that contains it lives here. The
/// regions are the ones the last painted frame published, newest last, which is
/// why the walk runs in reverse.
///
/// `began_on_body` is where the press that this release ends started. A release
/// that crosses between the body and a side control is dropped rather than run.
pub fn click_at<H: ClickHost + ?Sized>(
    host: &H,
    regions: &[ClickRegion],
    x: f64,
    y: f64,
    began_on_body: bool,
) {
    for region in regions.iter().rev() {
        if region.contains(x, y) {
            if !release_may_run(began_on_body, &region.action) {
                return;
            }
            dispatch_click(host, &region.action);
            return;
        }
    }
}

/// What a click needs from the state it acts on.
///
/// The backends differ only in how they hold this state and how they reach the
/// desktop, so a backend answers these and the decision below stays here.
pub trait ClickHost {
    fn has_pending_review(&self) -> bool;
    fn is_loading(&self) -> bool;
    fn assistant_active(&self) -> bool;
    fn entry_text(&self) -> String;
    fn pending_review_id(&self) -> Option<String>;
    fn conversation_id(&self) -> Option<String>;
    fn send(&self, message: &OutMessage);
    fn switch_style(&self, direction: &str);
    fn submit_send_button(&self);
    fn dismiss_flash(&self, token: &str, generation: u64, reject: bool);
    /// Only the Windows backend draws a native entry control, so focusing one
    /// does nothing anywhere else.
    fn focus_entry(&self) {}
}

/// Emit a backend's `ClickHost` implementation from one definition.
///
/// All three impls were byte-identical apart from the phase path and Windows'
/// extra `focus_entry`, and this is the trait that decides what a click does:
/// the copy that drifts is the one that sends the wrong message or drops a
/// review. A backend supplies its loading test and any method only it has.
#[macro_export]
macro_rules! impl_click_host {
    ($ty:ty, $phase:ty) => {
        $crate::impl_click_host!($ty, $phase, {});
    };
    ($ty:ty, $phase:ty, { $($extra:tt)* }) => {
        impl $crate::interaction::ClickHost for $ty {
            fn has_pending_review(&self) -> bool {
                self.assistant_review.borrow().is_some()
            }

            fn is_loading(&self) -> bool {
                self.phase.get() == <$phase>::Loading
            }

            fn assistant_active(&self) -> bool {
                self.assistant_active.get()
            }

            fn entry_text(&self) -> ::std::string::String {
                entry_text(self)
            }

            fn pending_review_id(&self) -> ::core::option::Option<::std::string::String> {
                pending_review_id(self)
            }

            fn conversation_id(&self) -> ::core::option::Option<::std::string::String> {
                self.assistant_conversation_id.borrow().clone()
            }

            fn send(&self, message: &$crate::messages::OutMessage) {
                ipc::send(message);
            }

            fn switch_style(&self, direction: &str) {
                switch_style(direction);
            }

            fn submit_send_button(&self) {
                submit_send_button(self);
            }

            fn dismiss_flash(&self, token: &str, generation: u64, reject: bool) {
                dismiss_flash(self, token, generation, reject);
            }

            $($extra)*
        }
    };
}

/// What a click means, in one place for all three backends.
pub fn dispatch_click<H: ClickHost + ?Sized>(host: &H, action: &ClickAction) {
    let forward = |message: &OutMessage| {
        host.send(message);
        true
    };
    match action {
        ClickAction::Pill => {
            // A pending review owns the pill surface: the transcript must be
            // answered (or cancelled) before a body click can start dictation
            // or an assistant turn again.
            if host.has_pending_review() {
                return;
            }
            // Loading owns the current operation; another body click must not
            // emit feedback or start a second action.
            if !crate::can_emit_interaction_feedback(true, host.is_loading()) {
                return;
            }
            // The recording chime owns the pill-body click. The desktop plays
            // start and stop clips for the same event, so a thock here doubled
            // the sound.
            if host.assistant_active() {
                host.send(&OutMessage::AgentTalk);
            } else {
                host.send(&OutMessage::Click);
            }
        }
        ClickAction::StyleForward => host.switch_style("forward"),
        ClickAction::StyleBackward => host.switch_style("backward"),
        ClickAction::AssistantClose { review } => {
            let pending = host.pending_review_id();
            close_assistant_with(pending.as_deref(), review.as_deref(), forward);
        }
        ClickAction::ReviewInsert(id) => {
            let text = host.entry_text();
            insert_review_with(id, &text, forward);
        }
        ClickAction::ReviewCopy(id) => {
            let text = host.entry_text();
            send_review_decision_with(id, "copy", Some(text), forward);
        }
        ClickAction::ReviewEdit(id) => {
            let text = host.entry_text();
            send_review_decision_with(id, "edit", Some(text), forward);
        }
        ClickAction::ReviewCancel(id) => {
            send_review_decision_with(id, "cancel", None, forward);
        }
        ClickAction::OpenInNew => {
            let pending = host.pending_review_id();
            let conversation = host.conversation_id();
            let text = host.entry_text();
            open_in_new_with(pending.as_deref(), conversation.as_deref(), &text, forward);
        }
        ClickAction::KeyboardButton => host.send(&OutMessage::EnableTypeMode),
        ClickAction::CancelDictation => {
            send_haptic("deep");
            host.send(&OutMessage::CancelDictation);
        }
        // Pause and resume are presses on the pill like any other, and the
        // settings copy promises the click on a press. Only macOS sent it.
        ClickAction::PauseDictation => {
            send_haptic("press");
            host.send(&OutMessage::PauseDictation);
        }
        ClickAction::ResumeDictation => {
            send_haptic("press");
            host.send(&OutMessage::ResumeDictation);
        }
        ClickAction::PermissionAllow(id) => {
            resolve_permission_with(id, "allowed", false, forward);
        }
        ClickAction::PermissionDeny(id) => {
            resolve_permission_with(id, "denied", false, forward);
        }
        ClickAction::PermissionAlwaysAllow(id) => {
            resolve_permission_with(id, "allowed", true, forward);
        }
        ClickAction::SendButton { review } => {
            let pending = host.pending_review_id();
            if drawn_for_pending(pending.as_deref(), review.as_deref()) {
                host.submit_send_button();
            }
        }
        ClickAction::FlashAction { token, generation } => {
            host.dismiss_flash(token, *generation, false);
        }
        ClickAction::FlashReject { token, generation } => {
            host.dismiss_flash(token, *generation, true);
        }
        ClickAction::InputField => host.focus_entry(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    use std::cell::{Cell, RefCell};

    /// The four crossings between the pill body and a side control, through the
    /// same walk the three renderers call.
    ///
    /// The body and the discs are separate targets. A release that crossed from
    /// one to the other must fire neither: a press on Cancel slid off and released
    /// over the body used to start dictation, so a cancelled gesture became a
    /// recording, and a press on the body released over Pause used to pause.
    #[test]
    fn a_release_fires_only_the_target_its_press_began_on() {
        let body = ClickRegion::rect(0.0, 0.0, 200.0, 80.0, ClickAction::Pill);
        let pause = ClickRegion::rect(210.0, 28.0, 24.0, 24.0, ClickAction::PauseDictation);
        let regions = vec![body, pause];
        let on_body = (100.0, 40.0);
        let on_pause = (222.0, 40.0);

        // Body press, body release.
        let host = FakeHost::default();
        click_at(&host, &regions, on_body.0, on_body.1, true);
        assert!(
            matches!(host.sent.borrow().as_slice(), [OutMessage::Click]),
            "a body press released on the body is the body's click"
        );

        // Body press, control release.
        let host = FakeHost::default();
        click_at(&host, &regions, on_pause.0, on_pause.1, true);
        assert!(
            host.sent.borrow().is_empty(),
            "a press on the body must not pause or cancel on release over a disc"
        );

        // Control press, control release.
        let host = FakeHost::default();
        click_at(&host, &regions, on_pause.0, on_pause.1, false);
        assert!(
            matches!(host.sent.borrow().as_slice(), [OutMessage::PauseDictation]),
            "a disc press released on its disc fires that disc"
        );

        // Control press, body release.
        let host = FakeHost::default();
        click_at(&host, &regions, on_body.0, on_body.1, false);
        assert!(
            host.sent.borrow().is_empty(),
            "a cancelled disc gesture must not become a recording"
        );
    }

    /// A missed release clears a control press without touching a live drag, and
    /// the four arms are the whole rule.
    ///
    /// The regression this pins is the reason the function exists: all three
    /// backstops once gated on `pointer_down`, which a control press never sets,
    /// so a lost release left a disc painted as held on every platform.
    #[test]
    fn a_missed_release_answers_the_press_latch_and_not_the_body_flag() {
        let held = Cell::new(true);
        assert!(take_missed_release(&held, false));
        assert!(
            !held.get(),
            "the latch must be cleared by the call that took it"
        );

        let idle = Cell::new(false);
        assert!(
            !take_missed_release(&idle, false),
            "an idle pill owes no teardown"
        );
        assert!(!idle.get());

        let dragging = Cell::new(true);
        assert!(
            !take_missed_release(&dragging, true),
            "a button still down is a live gesture, not a missed release"
        );
        assert!(dragging.get(), "a live press must keep its latch");

        let cleared = Cell::new(false);
        assert!(
            !take_missed_release(&cleared, false),
            "a second tick after the teardown is a no-op"
        );
    }

    #[derive(Default)]
    struct FakeHost {
        pending: Option<String>,
        loading: bool,
        assistant: bool,
        text: String,
        conversation: Option<String>,
        sent: RefCell<Vec<OutMessage>>,
        styles: RefCell<Vec<String>>,
        submitted: Cell<bool>,
        focused: Cell<bool>,
        flashes: RefCell<Vec<(String, u64, bool)>>,
    }

    impl FakeHost {
        fn with_pending(review: &str) -> Self {
            Self {
                pending: Some(review.to_string()),
                ..Self::default()
            }
        }

        fn labels(&self) -> Vec<String> {
            self.sent
                .borrow()
                .iter()
                .map(|message| match message {
                    OutMessage::Click => "click",
                    OutMessage::AgentTalk => "talk",
                    OutMessage::PauseDictation => "pause",
                    OutMessage::ResumeDictation => "resume",
                    OutMessage::CancelDictation => "cancel",
                    OutMessage::ReviewDecision { action, .. } => action,
                    _ => "other",
                })
                .map(str::to_string)
                .collect()
        }
    }

    impl ClickHost for FakeHost {
        fn has_pending_review(&self) -> bool {
            self.pending.is_some()
        }
        fn is_loading(&self) -> bool {
            self.loading
        }
        fn assistant_active(&self) -> bool {
            self.assistant
        }
        fn entry_text(&self) -> String {
            self.text.clone()
        }
        fn pending_review_id(&self) -> Option<String> {
            self.pending.clone()
        }
        fn conversation_id(&self) -> Option<String> {
            self.conversation.clone()
        }
        fn send(&self, message: &OutMessage) {
            self.sent.borrow_mut().push(message.clone());
        }
        fn switch_style(&self, direction: &str) {
            self.styles.borrow_mut().push(direction.to_string());
        }
        fn submit_send_button(&self) {
            self.submitted.set(true);
        }
        fn dismiss_flash(&self, token: &str, generation: u64, reject: bool) {
            self.flashes
                .borrow_mut()
                .push((token.to_string(), generation, reject));
        }
        fn focus_entry(&self) {
            self.focused.set(true);
        }
    }

    #[test]
    fn a_body_click_is_held_by_a_pending_review() {
        let host = FakeHost::with_pending("r1");
        dispatch_click(&host, &ClickAction::Pill);
        assert!(host.sent.borrow().is_empty());
    }

    #[test]
    fn a_body_click_is_held_while_loading() {
        let host = FakeHost {
            loading: true,
            ..FakeHost::default()
        };
        dispatch_click(&host, &ClickAction::Pill);
        assert!(host.sent.borrow().is_empty());
    }

    #[test]
    fn a_body_click_starts_or_hands_off() {
        let host = FakeHost::default();
        dispatch_click(&host, &ClickAction::Pill);
        assert_eq!(host.labels(), vec!["click"]);

        let host = FakeHost {
            assistant: true,
            ..FakeHost::default()
        };
        dispatch_click(&host, &ClickAction::Pill);
        assert_eq!(host.labels(), vec!["talk"]);
    }

    #[test]
    fn a_review_button_answers_the_review_it_was_drawn_for() {
        let mut host = FakeHost::with_pending("r2");
        host.text = "edited".to_string();
        dispatch_click(&host, &ClickAction::ReviewInsert("r1".to_string()));
        assert_eq!(host.labels(), vec!["insert"]);

        let host = FakeHost::with_pending("r2");
        dispatch_click(
            &host,
            &ClickAction::SendButton {
                review: Some("r1".to_string()),
            },
        );
        assert!(!host.submitted.get());
    }

    #[test]
    fn pause_and_resume_are_presses() {
        let host = FakeHost::default();
        dispatch_click(&host, &ClickAction::PauseDictation);
        dispatch_click(&host, &ClickAction::ResumeDictation);
        assert_eq!(host.labels(), vec!["pause", "resume"]);
    }

    #[test]
    fn an_entry_click_focuses_the_native_control() {
        let host = FakeHost::default();
        dispatch_click(&host, &ClickAction::InputField);
        assert!(host.focused.get());
    }

    #[test]
    fn a_flash_click_carries_its_token() {
        let host = FakeHost::default();
        dispatch_click(
            &host,
            &ClickAction::FlashReject {
                token: "t1".to_string(),
                generation: 7,
            },
        );
        assert_eq!(
            host.flashes.borrow().as_slice(),
            &[("t1".to_string(), 7, true)]
        );
    }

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
    #[test]
    fn permission_buttons_count_from_the_right_and_carry_the_permission_id() {
        let (deny, next_x) = permission_button("p1", 0, 100.0, 20.0, 80.0, 26.0, 6.0);
        assert_eq!((deny.x, deny.y, deny.w, deny.h), (100.0, 20.0, 80.0, 26.0));
        assert_eq!(next_x, 94.0);
        assert!(matches!(deny.action, ClickAction::PermissionDeny(ref id) if id == "p1"));

        let (allow, _) = permission_button("p1", 1, 100.0, 20.0, 80.0, 26.0, 6.0);
        assert!(matches!(allow.action, ClickAction::PermissionAllow(ref id) if id == "p1"));

        let (always, _) = permission_button("p1", 2, 100.0, 20.0, 80.0, 26.0, 6.0);
        assert!(matches!(always.action, ClickAction::PermissionAlwaysAllow(ref id) if id == "p1"));
    }
}
