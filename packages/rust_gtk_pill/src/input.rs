use gtk::cairo;
use gtk::gdk;
use std::cell::{Cell, RefCell};

use crate::ipc::{self, OutMessage, Phase};

use crate::constants::*;
use crate::draw::{pill_hit_box, pill_position, tooltip_rendered_origin};
use crate::state::{rect_contains, rect_contains_padded, ClickAction, PillState};

pub(crate) fn is_over_pill_area(state: &PillState, x: f64, y: f64) -> bool {
    let (ox, oy) = state.content_offset();
    let x = x - ox;
    let y = y - oy;
    let dw = state.draw_width.get();
    let dh = state.draw_height.get();

    if state.owns_panel() || state.panel_open_t.get() > 0.1 {
        return rect_contains(x, y, 0.0, 0.0, dw, dh);
    }

    // Pill area with hysteresis and anticipatory padding: entry is
    // HOVER_ENTRY_PAD so the dwell+spring start before the cursor touches
    // the pill edge, exit is HOVER_EXIT_PAD so the pill does not collapse
    // on edge dither. See rust_pill_shared::{PILL_EXPAND_STIFFNESS,
    // hover::{HOVER_ENTRY_PAD, HOVER_EXIT_PAD, ARM_DWELL}} — pads live
    // in the shared crate so all three renderers cannot drift.
    // Clicks are separate: `is_on_pill_at` checks the unpadded rect, so
    // the 16/32 px pad only affects hover intent.
    let pad = if state.hovered.get() {
        rust_pill_shared::hover::HOVER_EXIT_PAD
    } else {
        rust_pill_shared::hover::HOVER_ENTRY_PAD
    };
    let (px, py, pw, ph) = pill_position(state, dw, dh);
    if rect_contains_padded(x, y, px, py, pw, ph, pad) {
        return true;
    }

    // Tooltip: same helper the draw code uses, so the hit box always covers
    // the painted tooltip (including after a Wayland drag).
    if state.tooltip_opacity() >= TOOLTIP_VISIBLE_T {
        let tooltip_w = state.tooltip_width.get();
        let (tooltip_x, tooltip_y) = tooltip_rendered_origin(
            px,
            py,
            pw,
            ph,
            tooltip_w,
            state.tooltip_t.get(),
            state.selector_placement.borrow().blend(),
        );
        if rect_contains(x, y, tooltip_x, tooltip_y, tooltip_w, TOOLTIP_HEIGHT) {
            return true;
        }
    }

    // Pause / cancel side controls (live pill geometry, matching draw code)
    if state.phase.get() != Phase::Idle
        && rust_pill_shared::controls::over_side_control(x, y, (px, py, pw, ph), CANCEL_BUTTON_SIZE)
    {
        return true;
    }

    false
}

pub(crate) fn is_on_pill_at(state: &PillState, x: f64, y: f64) -> bool {
    let (ox, oy) = state.presented_content_offset.get();
    let x = x - ox;
    let y = y - oy;

    if state.owns_panel() || state.panel_open_t.get() > 0.1 {
        return false;
    }

    // Press eligibility and click dispatch both use the published layout
    // region; boundary deformation does not change interaction geometry.
    let regions = state.click_regions.borrow();
    let on_body = regions
        .iter()
        .any(|region| matches!(region.action, ClickAction::Pill) && region.contains(x, y));
    if !on_body {
        return false;
    }
    // A control or banner painted over the body is not the body.
    for region in regions.iter().rev() {
        if matches!(region.action, ClickAction::Pill) {
            continue;
        }
        if region.contains(x, y) {
            return false;
        }
    }
    true
}

thread_local! {
    // The cursor the window is showing, so a burst of motion events does not
    // re-set the same one on every frame.
    static DRAG_CURSOR: Cell<DragCursorKind> = const { Cell::new(DragCursorKind::None) };
}

/// Which cursor the pointer position asks for.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum DragCursorKind {
    /// No hand: the pointer is in the padded hover region but not on the body.
    None,
    /// The open hand: the body is a drag handle and nothing is held.
    Grab,
    /// The closed hand: the body is held, wherever the pointer happens to be.
    Grabbing,
}

impl DragCursorKind {
    /// The name GDK knows this cursor by, or `None` for the default arrow.
    fn name(self) -> Option<&'static str> {
        match self {
            DragCursorKind::None => None,
            DragCursorKind::Grab => Some("grab"),
            DragCursorKind::Grabbing => Some("grabbing"),
        }
    }
}

/// Select a cursor from the unheld body offer or the held gesture's ownership.
fn drag_cursor_for(
    on_body: bool,
    held: bool,
    held_can_drag: bool,
    draggable: bool,
) -> DragCursorKind {
    if held {
        if held_can_drag {
            DragCursorKind::Grabbing
        } else {
            DragCursorKind::None
        }
    } else if on_body && draggable {
        DragCursorKind::Grab
    } else {
        DragCursorKind::None
    }
}

/// Forgets the cached cursor. A realized window starts with none, and so does a
/// reparented one, so the next event has to name the cursor again.
pub(crate) fn forget_drag_cursor() {
    DRAG_CURSOR.with(|state| state.set(DragCursorKind::None));
}

/// Names a cursor over the pill so the body reads as something to pick up:
/// a hand that is open at rest and closes while the pill is held.
///
/// The window's input shape is the hover region, which is padded past the body
/// so a dwell can start before the edge, so the cursor cannot be set on the
/// window once and left there: the padding would show a hand over transparent
/// canvas. Callers pass the pointer's own position, and the window gets a hand
/// only over the undeformed interaction body, or while a held gesture can drag.
fn set_drag_cursor(
    gdk_window: &gdk::Window,
    on_body: bool,
    held: bool,
    held_can_drag: bool,
    draggable: bool,
) {
    let wanted = drag_cursor_for(on_body, held, held_can_drag, draggable);
    DRAG_CURSOR.with(|cache| {
        update_drag_cursor(
            cache,
            wanted,
            |name| gdk::Cursor::from_name(&gdk_window.display(), name),
            |cursor| gdk_window.set_cursor(cursor),
        );
    });
}

/// Cache only the cursor actually installed on the window.
fn update_drag_cursor<C>(
    cache: &Cell<DragCursorKind>,
    wanted: DragCursorKind,
    lookup: impl FnOnce(&str) -> Option<C>,
    apply: impl FnOnce(Option<&C>),
) {
    if cache.get() == wanted {
        return;
    }
    let cursor = wanted.name().and_then(lookup);
    apply(cursor.as_ref());
    // A failed lookup installs the default, so recording the old cursor would
    // incorrectly skip a later attempt to restore it.
    cache.set(if cursor.is_some() {
        wanted
    } else {
        DragCursorKind::None
    });
}

/// Whether a press on the body could become a drag right now.
///
/// Named for what the cursor is asking -- "is a drag on offer" -- and defined once,
/// in the module that owns the press. A second copy here would be the fourth place
/// that answers it, and Windows already keeps this exact name for this exact reason.
fn drag_is_available(state: &PillState) -> bool {
    crate::pill::drag_available(state)
}

/// Names the cursor for the pointer at `(mx, my)`, reading the button from the
/// pill's own state.
///
/// Every entry and movement path asks the same rule. The button, pending
/// press and armed drag are distinct states: a pending eligible press already
/// closes the hand, whereas a click-only or refused press must not promise motion.
pub(crate) fn refresh_drag_cursor(gdk_window: &gdk::Window, state: &PillState, mx: f64, my: f64) {
    // The same question the press itself asks. `is_on_pill_at` answers "is the point
    // on the body"; it does not answer "may the body move", and during a take or a
    // review the body is still a body and still matches. The cursor promised a drag
    // the press delivered as a click that stops or resumes the take.
    set_drag_cursor(
        gdk_window,
        is_on_pill_at(state, mx, my),
        state.pointer_down.get(),
        rust_pill_shared::held_drag_cursor(
            state.dragging.get(),
            state.long_press_active.get(),
            state.press_arm.get(),
            drag_is_available(state),
        ),
        drag_is_available(state),
    );
}

#[cfg(test)]
mod cursor_tests {
    use super::*;

    #[test]
    fn cursor_tracks_the_gesture_not_just_the_pointer_location() {
        for on_body in [false, true] {
            assert_eq!(
                drag_cursor_for(on_body, true, true, true),
                DragCursorKind::Grabbing
            );
            assert_eq!(
                drag_cursor_for(on_body, true, true, false),
                DragCursorKind::Grabbing
            );
            assert_eq!(
                drag_cursor_for(on_body, true, false, true),
                DragCursorKind::None
            );
            assert_eq!(
                drag_cursor_for(on_body, true, false, false),
                DragCursorKind::None
            );
        }
        assert_eq!(
            drag_cursor_for(true, false, false, true),
            DragCursorKind::Grab
        );
        assert_eq!(
            drag_cursor_for(false, false, false, true),
            DragCursorKind::None
        );
        assert_eq!(
            drag_cursor_for(true, false, false, false),
            DragCursorKind::None
        );
    }

    #[test]
    fn a_failed_theme_lookup_does_not_leave_the_old_cursor_cached() {
        let cache = Cell::new(DragCursorKind::None);
        let mut applied = Vec::new();
        update_drag_cursor(
            &cache,
            DragCursorKind::Grab,
            |_| Some("grab"),
            |c| applied.push(c.copied()),
        );
        update_drag_cursor(
            &cache,
            DragCursorKind::Grabbing,
            |_| None::<&str>,
            |c| applied.push(c.copied()),
        );
        assert_eq!(
            cache.get(),
            DragCursorKind::None,
            "failure installed the default cursor"
        );
        update_drag_cursor(
            &cache,
            DragCursorKind::Grab,
            |_| Some("grab"),
            |c| applied.push(c.copied()),
        );
        assert_eq!(applied, [Some("grab"), None, Some("grab")]);
        // A missing grabbing cursor must also be retried when the theme changes.
        update_drag_cursor(
            &cache,
            DragCursorKind::Grabbing,
            |_| None::<&str>,
            |c| applied.push(c.copied()),
        );
        update_drag_cursor(
            &cache,
            DragCursorKind::Grabbing,
            |_| Some("grabbing"),
            |c| applied.push(c.copied()),
        );
        assert_eq!(applied.last(), Some(&Some("grabbing")));
    }

    #[test]
    fn every_kind_but_none_names_a_cursor_gdk_knows() {
        assert_eq!(DragCursorKind::Grab.name(), Some("grab"));
        assert_eq!(DragCursorKind::Grabbing.name(), Some("grabbing"));
        assert_eq!(DragCursorKind::None.name(), None);
    }
}

/// A23: Dispatch haptic/audio feedback to the desktop process.
pub(crate) fn send_haptic(kind: &str) {
    ipc::send(&OutMessage::HapticFeedback {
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
    // Enter and the Send button both come here. A review replaced since the last
    // presented frame is not on screen yet, so its text must not go out.
    if !state.presented_owner.borrow().is_current() {
        return false;
    }
    submit_entry_inner(
        &state.entry_text,
        state.pending_review_id().as_deref(),
        ipc::send,
    )
}

/// Whether the entry widget has to be emptied because the mirror already is.
///
/// Extracted because the reconciliation runs on a frame tick and is otherwise invisible,
/// and because a test can check the DIRECTION that matters: a non-empty mirror must never
/// cause a clear, since that is the user's typing.
///
/// Windows had this inline and unconditional in its window procedure. It is safe only
/// because all three pills mirror every keystroke into `entry_text` -- here on
/// `connect_changed`, on macOS in `control_text_did_change`, on Windows in the `EN_CHANGE`
/// handler -- so an empty mirror means something emptied it, not that it fell behind.
pub(crate) fn entry_should_be_cleared(state_text: &str, widget_text: &str) -> bool {
    state_text.is_empty() && !widget_text.is_empty()
}

/// The body of [`submit_entry`], with the entry and the sink as parameters so
/// the decision can be tested without a `PillState` (which has no constructor)
/// or a live desktop pipe.
fn submit_entry_inner(
    entry_text: &RefCell<String>,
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
    // The presented regions may belong to a panel owner that has since changed. Such
    // a button was drawn for something no longer on screen, so it acts on nothing.
    if !state.presented_owner.borrow().is_current() {
        return;
    }
    let (ox, oy) = state.presented_content_offset.get();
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
                state.phase.get() == Phase::Loading,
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
        ClickAction::AssistantClose { review } => close_assistant(state, review.as_deref()),
        ClickAction::ReviewInsert(id) => insert_review(state, id),
        ClickAction::ReviewCopy(id) => {
            send_review_decision(id, "copy", Some(entry_text(state)));
        }
        ClickAction::ReviewEdit(id) => {
            send_review_decision(id, "edit", Some(entry_text(state)));
        }
        ClickAction::ReviewCancel(id) => {
            send_review_decision(id, "cancel", None);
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
        ClickAction::SendButton { review } => {
            if drawn_for_pending(state, review.as_deref()) {
                submit_send_button(state);
            }
        }
        ClickAction::FlashAction { token, generation } => {
            dismiss_flash(state, token, *generation, false)
        }
        ClickAction::FlashReject { token, generation } => {
            dismiss_flash(state, token, *generation, true)
        }
    }
}

fn entry_text(state: &PillState) -> String {
    state.entry_text.borrow().clone()
}

fn switch_style(direction: &str) {
    send_haptic("deep");
    ipc::send(&OutMessage::StyleSwitch {
        direction: direction.to_string(),
    });
}

/// Whether a button drawn for `drawn_for` still belongs to what is on screen:
/// the pending review it was drawn for, or no review at all for both.
pub(crate) fn drawn_for_pending(state: &PillState, drawn_for: Option<&str>) -> bool {
    drawn_for == pending_review_id(state).as_deref()
}

fn close_assistant(state: &PillState, drawn_for: Option<&str>) {
    // A Close drawn for an earlier review must not cancel the one that replaced
    // it. The click is dropped and the next frame offers the current button.
    if !drawn_for_pending(state, drawn_for) {
        return;
    }
    // Closing the panel while a transcript is under review is a cancel
    // decision, not a silent dismissal: the desktop needs an answer to release
    // the queued reviews.
    match pending_review_id(state) {
        Some(review_id) => {
            send_review_decision(&review_id, "cancel", None);
        }
        None => {
            ipc::send(&OutMessage::AssistantClose);
        }
    }
}

fn pending_review_id(state: &PillState) -> Option<String> {
    state
        .assistant_review
        .borrow()
        .as_ref()
        .map(|review| review.id.clone())
}

fn insert_review(state: &PillState, id: &str) {
    // The entry is the transcript, edits included, and it travels exactly as the
    // user left it. An empty one has nothing to insert, so the card simply stays
    // up.
    let text = entry_text(state);
    if !text.trim().is_empty() {
        send_review_decision(id, "insert", Some(text));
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
    // The desktop receives this exact edit and settles the review only after its
    // caller confirms it is durable.
    send_review_decision(&review_id, "open", Some(entry_text(state)));
}

fn resolve_permission(id: &str, status: &str, always_allow: bool) {
    ipc::send(&OutMessage::ResolvePermission {
        permission_id: id.to_string(),
        status: status.to_string(),
        always_allow,
    });
}

fn submit_send_button(state: &PillState) {
    // `submit_entry` returns whether the desktop took the message, and it
    // clears `state.entry_text` -- the MIRROR. The widget the user is looking
    // at is a different thing, and only the Enter path emptied it:
    //
    //     entry.connect_activate(|e| { if submit_entry(state) { e.set_text("") } })
    //
    // so clicking Send left the sent text on screen with the mirror empty.
    // `entry.connect_changed` keeps the two in step on every keystroke, which
    // is why nothing else noticed: after this clear they disagreed.
    //
    // Not harmless either. The review path recovers -- answering a review
    // changes the id, and `pill.rs` reloads the entry when it does -- but the
    // plain assistant path leaves the id alone, so nothing reloads and the
    // user can press Send again and send the same message twice.
    if submit_entry(state) {
        crate::pill::clear_entry();
    }
}

fn dismiss_flash(state: &PillState, token: &str, generation: u64, reject: bool) {
    let current = if reject {
        state.flash_reject_action.borrow()
    } else {
        state.flash_action.borrow()
    };
    if !rust_pill_shared::flash_banner::is_current_action(
        generation,
        state.flash_generation.get(),
        token,
        current.as_deref(),
    ) {
        return;
    }
    drop(current);
    rust_pill_shared::flash_banner::dismiss_flash(state, reject, |action| {
        ipc::send(&OutMessage::ToastAction {
            action: action.to_string(),
        });
    });
}

pub(crate) fn handle_scroll(state: &PillState, event: &gdk::EventScroll) {
    // A pending review makes the panel scrollable too. The card can sit below a
    // conversation, and its buttons have to be reachable. The compact test
    // mirrors the one the panel is drawn with.
    let has_review = state.assistant_review.borrow().is_some();
    let owns_panel = state.owns_panel();
    let is_compact = state.assistant_compact.get() && !has_review;
    if !owns_panel || is_compact {
        return;
    }

    let dy = match event.direction() {
        gdk::ScrollDirection::Up => -30.0,
        gdk::ScrollDirection::Down => 30.0,
        gdk::ScrollDirection::Smooth => {
            let (_, dy) = event.delta();
            dy * 30.0
        }
        _ => 0.0,
    };

    let current = state.scroll_offset.get();
    let max_scroll = (state.content_height.get() - state.viewport_height.get()).max(0.0);
    let new_offset = (current + dy).clamp(0.0, max_scroll);
    state.scroll_offset.set(new_offset);
    state.should_stick.set(max_scroll - new_offset <= 32.0);
}

/// Pure region math: build the input region from live pill geometry plus
/// the optional tooltip, with no `gdk::Window` and no `PillState`, so tests
/// can drive it with a non-zero drag offset and assert the moved pill and
/// both side controls stay clickable.
#[allow(clippy::too_many_arguments)]
fn build_input_region(
    ox: f64,
    oy: f64,
    pill_x: f64,
    pill_y: f64,
    pill_w: f64,
    pill_h: f64,
    tooltip_t: f64,
    tooltip_w: f64,
    blend: f64,
    include_side_controls: bool,
) -> cairo::Region {
    // Input shape must include the shared hover pad (16 px entry / 32 px
    // exit) so motion events outside the visual pill still reach the
    // window and `is_over_pill_area` can arm hover. Without this the
    // anticipatory 16 px zone in `rust_pill_shared::hover` is unreachable
    // on GTK — the pointer is outside the shaped window and no motion
    // event is delivered. Use the larger exit pad to cover both states.
    let pad = rust_pill_shared::hover::HOVER_EXIT_PAD;
    let pill_rect = cairo::RectangleInt::new(
        (ox + pill_x - pad).floor() as i32,
        (oy + pill_y - pad).floor() as i32,
        (pill_w + 2.0 * pad).ceil() as i32,
        (pill_h + 2.0 * pad).ceil() as i32,
    );

    let region = if rust_pill_shared::placement::tooltip_opacity(tooltip_t, blend)
        >= TOOLTIP_VISIBLE_T
        && tooltip_w > 0.0
    {
        // Same helper the draw code uses, so the region always covers the
        // painted tooltip. Centring on the pill rather than the window also
        // keeps them aligned horizontally once a drag moves the pill.
        let (tooltip_rx, tooltip_ry) =
            tooltip_rendered_origin(pill_x, pill_y, pill_w, pill_h, tooltip_w, tooltip_t, blend);
        let tooltip_rect = cairo::RectangleInt::new(
            (ox + tooltip_rx).floor() as i32,
            (oy + tooltip_ry).floor() as i32,
            tooltip_w.ceil() as i32,
            TOOLTIP_HEIGHT.ceil() as i32,
        );
        let r = cairo::Region::create_rectangle(&pill_rect);
        let _ = r.union_rectangle(&tooltip_rect);
        r
    } else {
        cairo::Region::create_rectangle(&pill_rect)
    };

    if include_side_controls {
        union_side_controls(&region, ox, oy, pill_x, pill_y, pill_w, pill_h);
    }
    region
}

/// Build the input region from live pill geometry plus the optional tooltip.
#[allow(clippy::too_many_arguments)]
fn input_region(
    state: &PillState,
    ox: f64,
    oy: f64,
    pill_x: f64,
    pill_y: f64,
    pill_w: f64,
    pill_h: f64,
) -> cairo::Region {
    let region = build_input_region(
        ox,
        oy,
        pill_x,
        pill_y,
        pill_w,
        pill_h,
        state.tooltip_t.get(),
        state.tooltip_width.get(),
        state.selector_placement.borrow().blend(),
        state.phase.get() != Phase::Idle,
    );
    union_flash_action(&region, state, ox, oy);
    region
}

/// The two routing shapes built from one successfully drawn frame. Hover can
/// switch between them without consulting geometry from a newer, failed frame.
#[derive(Debug)]
pub(crate) struct PresentedInputShape {
    pub(crate) idle: cairo::Region,
    pub(crate) expanded: cairo::Region,
    panel: bool,
}

fn expanded_input_region(state: &PillState) -> cairo::Region {
    let dw = state.draw_width.get();
    let dh = state.draw_height.get();
    let (ox, oy) = state.content_offset();
    if state.owns_panel() {
        let rect =
            cairo::RectangleInt::new(ox as i32, oy as i32, dw.ceil() as i32, dh.ceil() as i32);
        cairo::Region::create_rectangle(&rect)
    } else {
        // Follow the painted Wayland drag offset, but not the anticipation dip.
        let (pill_x, pill_y, pill_w, pill_h) = pill_hit_box(state, dw, dh);
        input_region(state, ox, oy, pill_x, pill_y, pill_w, pill_h)
    }
}

fn idle_input_region(state: &PillState) -> cairo::Region {
    let dw = state.draw_width.get();
    let dh = state.draw_height.get();
    let (ox, oy) = state.content_offset();
    let (pill_x, pill_y, pill_w, pill_h) = pill_position(state, dw, dh);
    let pad = rust_pill_shared::hover::HOVER_ENTRY_PAD;
    let rect = cairo::RectangleInt::new(
        (ox + pill_x - pad).floor() as i32,
        (oy + pill_y - pad).floor() as i32,
        (pill_w + 2.0 * pad).ceil() as i32,
        (pill_h + 2.0 * pad).ceil() as i32,
    );
    let region = cairo::Region::create_rectangle(&rect);
    union_flash_action(&region, state, ox, oy);
    region
}

pub(crate) fn capture_presented_input_shape(state: &PillState) {
    let shape = PresentedInputShape {
        idle: idle_input_region(state),
        expanded: expanded_input_region(state),
        panel: state.owns_panel(),
    };
    *state.presented_input_shape.borrow_mut() = Some(shape);
}

fn update_cached_input_region(
    cached: &RefCell<Option<cairo::Region>>,
    region: &cairo::Region,
    apply: impl FnOnce(&cairo::Region),
) {
    if cached.borrow().as_ref() == Some(region) && region.status().is_ok() {
        return;
    }
    apply(region);
    // Cairo regions are mutable through shared references. Keep an independent
    // snapshot so a later mutation cannot make a changed region look unchanged.
    let snapshot = region.status().is_ok().then(|| region.copy());
    *cached.borrow_mut() = snapshot.filter(|copy| copy.status().is_ok());
}

fn apply_input_region(gdk_window: &gdk::Window, state: &PillState, region: &cairo::Region) {
    update_cached_input_region(&state.applied_input_shape, region, |shape| {
        gdk_window.input_shape_combine_region(shape, 0, 0);
    });
}

pub(crate) fn set_expanded_input_region(gdk_window: &gdk::Window, state: &PillState) {
    if let Some(shape) = state.presented_input_shape.borrow().as_ref() {
        apply_input_region(gdk_window, state, &shape.expanded);
    } else {
        // Before the first paint, do not intercept clicks for an unseen frame.
        apply_input_region(gdk_window, state, &state.empty_input_shape);
    }
}

fn union_flash_action(region: &cairo::Region, state: &PillState, ox: f64, oy: f64) {
    if !rust_pill_shared::flash_banner_is_clickable(
        state.flash_action.borrow().is_some(),
        state.flash_reject_action.borrow().is_some(),
        state.flash_t.get(),
    ) {
        return;
    }
    // Use the click regions registered by draw code for exact coordinates
    let regions = state.click_regions.borrow();
    for r in regions.iter() {
        if matches!(
            r.action,
            ClickAction::FlashAction { .. } | ClickAction::FlashReject { .. }
        ) {
            let rect = cairo::RectangleInt::new(
                (ox + r.x) as i32,
                (oy + r.y) as i32,
                r.w.ceil() as i32,
                r.h.ceil() as i32,
            );
            let _ = region.union_rectangle(&rect);
        }
    }
}

fn union_side_controls(
    region: &cairo::Region,
    ox: f64,
    oy: f64,
    pill_x: f64,
    pill_y: f64,
    pill_w: f64,
    pill_h: f64,
) {
    // Both side controls use the same shared origins as the draw code, so
    // hit-testing can never drift away from where the controls are painted.
    // Callers pass the live pill_position() result so the controls follow
    // the pill after a Wayland/LayerShell drag.
    let (pause_x, pause_y) =
        rust_pill_shared::controls::pause_origin(pill_x, pill_y, pill_h, CANCEL_BUTTON_SIZE);
    let (cancel_x, cancel_y) = rust_pill_shared::controls::cancel_origin(
        pill_x,
        pill_y,
        pill_w,
        pill_h,
        CANCEL_BUTTON_SIZE,
    );
    let size = CANCEL_BUTTON_SIZE.ceil() as i32;
    for (bx, by) in [(pause_x, pause_y), (cancel_x, cancel_y)] {
        let btn_rect = cairo::RectangleInt::new(
            (ox + bx).floor() as i32,
            (oy + by).floor() as i32,
            size,
            size,
        );
        let _ = region.union_rectangle(&btn_rect);
    }
}

pub(crate) fn update_input_region(gdk_window: &gdk::Window, state: &PillState) {
    let hovered = state.hovered.get();
    let is_active = state.phase.get() != Phase::Idle;
    // A locate is the only reason this window is mapped, so nothing here was
    // meant to receive the click. Leaving the normal region installed would let
    // a click aimed at the app underneath land on the pill and start dictation.
    if rust_pill_shared::locate_is_the_only_reason_shown(
        state.visibility.get().into(),
        is_active,
        rust_pill_shared::answerable_surface_owns(
            state.owns_panel(),
            state.flash_visible.get(),
            state.flash_action.borrow().as_deref(),
            state.flash_reject_action.borrow().as_deref(),
        ),
        state.ring.locate_active(),
    ) {
        apply_input_region(gdk_window, state, &state.empty_input_shape);
        return;
    }
    if let Some(shape) = state.presented_input_shape.borrow().as_ref() {
        let region = if shape.panel || hovered || is_active {
            &shape.expanded
        } else {
            &shape.idle
        };
        apply_input_region(gdk_window, state, region);
    } else {
        apply_input_region(gdk_window, state, &state.empty_input_shape);
    }
}

#[cfg(test)]
mod entry_submit_tests {
    use super::*;
    use std::cell::RefCell;

    /// The entry is the user's only copy of what they typed. Clearing it after
    /// a write that never reached the desktop destroys text that cannot be
    /// recovered and cannot be re-sent, because the pipe it would be re-sent
    /// on is the one that just failed.
    #[test]
    fn a_failed_submit_keeps_the_entry_text() {
        let entry = RefCell::new("a typed message".to_string());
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
        let entry = RefCell::new("an edited transcript".to_string());
        let sent = submit_entry_inner(&entry, Some("review-7"), |_| false);
        assert!(!sent);
        assert_eq!(entry.borrow().as_str(), "an edited transcript");
    }

    /// The Send-button arm must empty the widget. STRUCTURAL, and labelled as such: there
    /// is no display here, so nothing can observe the widget, and deleting the
    /// `clear_entry()` call left all 41 tests in this crate green. That was measured, not
    /// assumed -- it is the same shape as every other "the function is tested but the call
    /// is not" gap this suite has produced.
    ///
    /// So the call is asserted on the source. It is the wrong instrument, and it is here
    /// because the alternative is a defect that can return silently: the send clears the
    /// mirror, the widget keeps showing the text, and every behavioural test still passes.
    /// The window is 1600 characters because the comment above the call is longer than
    /// smaller windows, which failed at baseline -- a structural assertion that fails at
    /// baseline is worse than none.
    #[test]
    fn the_send_button_arm_empties_the_widget() {
        let source =
            std::fs::read_to_string(format!("{}/src/input.rs", env!("CARGO_MANIFEST_DIR")))
                .expect("read this module's own source");
        // Search for the definition, not a call site, so the window is the body.
        let body = source
            .find("fn submit_send_button(state: &PillState) {")
            .expect("submit_send_button must exist");
        assert!(
            source[body..body + 1600].contains("clear_entry()"),
            "submit_send_button must call clear_entry(), or a sent message stays on \
             screen: submit_entry clears state.entry_text, which is the mirror, and \
             nothing else empties the gtk::Entry"
        );
    }

    /// `state.entry_text` is the MIRROR; the `gtk::Entry` is what the user reads. Clearing
    /// the first does not clear the second, which is how a Send-button click came to leave a
    /// sent message on screen.
    ///
    /// `a_successful_submit_clears_the_entry` below checks the mirror, and cannot see this:
    /// building a `gtk::Entry` needs a display, so the widget is not something a unit test
    /// here can assert against. These cover the condition the reconciliation is built from.
    /// What they do NOT cover is the Send-button arm actually calling `clear_entry`, or the
    /// widget actually emptying -- both need a display, and neither is checked here.
    #[test]
    fn clears_the_widget_only_when_the_mirror_is_already_empty() {
        // The defect: a send emptied the mirror and left the field showing it.
        assert!(super::entry_should_be_cleared("", "sent text"));
        // The direction that matters. A predicate that cleared on any difference would pass
        // the line above and wipe what the user is typing.
        assert!(!super::entry_should_be_cleared("being typed", "sent text"));
        assert!(!super::entry_should_be_cleared("being typed", ""));
        // Nothing to do.
        assert!(!super::entry_should_be_cleared("", ""));
    }

    #[test]
    fn a_successful_submit_clears_the_entry() {
        let entry = RefCell::new("a typed message".to_string());
        let sent = submit_entry_inner(&entry, None, |_| true);
        assert!(sent);
        assert!(entry.borrow().is_empty());
    }

    #[test]
    fn an_empty_entry_sends_nothing_and_is_never_cleared() {
        for text in ["", "   ", "\n\t "] {
            let entry = RefCell::new(text.to_string());
            let sent = submit_entry_inner(&entry, None, |_| true);
            assert!(!sent, "whitespace-only entry {text:?} must not be sent");
            assert_eq!(entry.borrow().as_str(), text);
        }
    }

    /// The two sends carry different messages, and both must travel the text
    /// exactly as the user left it — surrounding spacing can be deliberate
    /// when the transcript lands in a document.
    #[test]
    fn a_review_submit_sends_an_insert_decision_carrying_the_text() {
        let entry = RefCell::new("  spaced transcript  ".to_string());
        let sent_json = RefCell::new(None);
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
        let entry = RefCell::new("hello".to_string());
        let sent_json = RefCell::new(None);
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
}

#[cfg(test)]
mod input_region_tests {
    use super::*;
    use crate::draw::tooltip_origin;

    #[test]
    fn input_region_cache_skips_only_unchanged_submissions() {
        let cached = RefCell::new(None);
        let submissions = Cell::new(0);
        let submit = |region: &cairo::Region| {
            update_cached_input_region(&cached, region, |_| submissions.set(submissions.get() + 1));
        };
        let region = cairo::Region::create_rectangle(&cairo::RectangleInt::new(4, 5, 20, 10));
        let equivalent = cairo::Region::create_rectangle(&cairo::RectangleInt::new(4, 5, 20, 10));
        submit(&region);
        submit(&equivalent);
        assert_eq!(submissions.get(), 1);

        region
            .union_rectangle(&cairo::RectangleInt::new(30, 5, 4, 10))
            .unwrap();
        submit(&region);
        assert_eq!(
            submissions.get(),
            2,
            "in-place changes must reach the compositor"
        );

        let empty = cairo::Region::create();
        submit(&empty);
        submit(&empty);
        assert_eq!(submissions.get(), 3, "empty regions must also be cached");
        cached.borrow_mut().take();
        submit(&empty);
        assert_eq!(submissions.get(), 4, "a new surface needs the region again");
        submit(&equivalent);
        assert_eq!(
            submissions.get(),
            5,
            "leaving click-through must restore the region"
        );
    }

    #[test]
    fn selector_action_targets_follow_the_live_input_shape_between_paints() {
        let pill = (320.0, 140.0, 120.0, 32.0);
        let width = 160.0;
        for progress in [0.15, 0.5, 1.0] {
            for blend in [0.0, 0.5, 1.0] {
                let targets = crate::draw::selector_click_regions(pill, width, progress, blend);
                let region = build_input_region(
                    0.0, 0.0, pill.0, pill.1, pill.2, pill.3, progress, width, blend, false,
                );
                // Pill centre must always be inside the padded pill.
                assert!(region.contains_point(
                    (pill.0 + pill.2 / 2.0) as i32,
                    (pill.1 + pill.3 / 2.0) as i32
                ));
                for target in targets {
                    let x = target.x + target.w / 2.0;
                    let y = target.y + target.h / 2.0;
                    assert!(target.contains(x, y));
                    if rust_pill_shared::placement::tooltip_opacity(progress, blend)
                        >= TOOLTIP_VISIBLE_T
                    {
                        assert!(
                            region.contains_point(x.floor() as i32, y.floor() as i32),
                            "visible tooltip target should be inside region at progress={progress} blend={blend}"
                        );
                    } else {
                        // Hidden tooltip: the resting strip must still sit
                        // inside the input shape, so a click on where the
                        // tooltip will appear does not fall through to the
                        // window behind the pill.
                        //
                        // What is NOT claimed: that the strip is
                        // hover-reachable. The branch is only reached with the
                        // tooltip hidden, which means the pill is not hovered
                        // yet, so `is_over_pill_area` uses the
                        // HOVER_ENTRY_PAD (16 px) entry pad, not the 32 px
                        // exit pad. The target centre here is
                        // TOOLTIP_GAP (6) + TOOLTIP_HEIGHT/2 (12) = 18 px
                        // outside the pill edge, past that 16 px entry pad.
                        // So `is_over_pill_area` is false at this distance
                        // while `is_on_pill_at` is also false: the strip is
                        // input-shape coverage, not a live hover target.
                        let pad = rust_pill_shared::hover::HOVER_EXIT_PAD;
                        let in_pad =
                            rect_contains_padded(x, y, pill.0, pill.1, pill.2, pill.3, pad);
                        let in_pill = rect_contains(x, y, pill.0, pill.1, pill.2, pill.3);
                        if in_pad && !in_pill {
                            assert!(
                                region.contains_point(x.floor() as i32, y.floor() as i32),
                                "pad point should be in input shape even when tooltip hidden"
                            );
                        }
                    }
                }
            }
        }
    }

    /// After a non-X11 drag the pill is drawn at base position + offset.
    /// The input region must include the moved pill body and both side
    /// controls at that shifted geometry.
    #[test]
    fn shifted_pill_keeps_body_and_controls_clickable() {
        let (ox, oy) = (0.0f64, 0.0f64);
        // Base pill geometry (what pill_position returns before offset)
        let (base_x, base_y, base_w, base_h) = (240.0f64, 100.0f64, 120.0f64, 32.0f64);
        // Simulate a Wayland drag: non-zero drag_draw_offset_* shifted draw
        // position. pill_position() adds these on non-X11 backends.
        let offset_x = 80.0f64;
        let offset_y = 40.0f64;
        let pill_x = base_x + offset_x;
        let pill_y = base_y + offset_y;
        let pill_w = base_w;
        let pill_h = base_h;

        // Active phase -> side controls are part of the input region.
        let region = build_input_region(
            ox, oy, pill_x, pill_y, pill_w, pill_h, 0.0, 0.0, 0.0,  // no tooltip
            true, // include side controls
        );

        // Moved pill body centre must be inside the region.
        let pill_cx = (ox + pill_x + pill_w / 2.0) as i32;
        let pill_cy = (oy + pill_y + pill_h / 2.0) as i32;
        assert!(
            region.contains_point(pill_cx, pill_cy),
            "moved pill centre ({pill_cx},{pill_cy}) missing from input region"
        );

        // Both side controls (pause left, cancel right) must stay clickable.
        let (pause_x, pause_y) =
            rust_pill_shared::controls::pause_origin(pill_x, pill_y, pill_h, CANCEL_BUTTON_SIZE);
        let (cancel_x, cancel_y) = rust_pill_shared::controls::cancel_origin(
            pill_x,
            pill_y,
            pill_w,
            pill_h,
            CANCEL_BUTTON_SIZE,
        );
        let size = CANCEL_BUTTON_SIZE;
        for (cx, cy, label) in [
            (pause_x + size / 2.0, pause_y + size / 2.0, "pause"),
            (cancel_x + size / 2.0, cancel_y + size / 2.0, "cancel"),
        ] {
            assert!(
                region.contains_point((ox + cx) as i32, (oy + cy) as i32),
                "{label} control centre missing from shifted input region"
            );
        }
    }

    /// The visible tooltip must sit inside the input region, at rest and
    /// after a drag. These previously disagreed: the draw code anchored the
    /// tooltip to a fixed `pill_area_top` while the region followed the live
    /// `pill_y`, so the style selector could be painted outside its own input
    /// shape and stop receiving clicks.
    #[test]
    fn tooltip_stays_inside_region_when_pill_moves() {
        let (ox, oy) = (0.0f64, 0.0f64);
        let (base_x, base_y, pill_w, pill_h) = (240.0f64, 100.0f64, 120.0f64, 32.0f64);
        let tooltip_w = 160.0f64;

        for (offset_x, offset_y) in [(0.0, 0.0), (80.0, 40.0), (-60.0, -30.0)] {
            let pill_x = base_x + offset_x;
            let pill_y = base_y + offset_y;

            let region = build_input_region(
                ox, oy, pill_x, pill_y, pill_w, pill_h, 1.0, tooltip_w,
                0.0, // tooltip fully shown, above
                false,
            );

            // Every corner and the centre of the painted tooltip must be
            // covered, so the whole selector is clickable.
            let (tx, ty) =
                tooltip_rendered_origin(pill_x, pill_y, pill_w, pill_h, tooltip_w, 1.0, 0.0);
            let probes = [
                (tx + 1.0, ty + 1.0, "top-left"),
                (tx + tooltip_w - 1.0, ty + 1.0, "top-right"),
                (tx + tooltip_w / 2.0, ty + TOOLTIP_HEIGHT / 2.0, "centre"),
                (tx + 1.0, ty + TOOLTIP_HEIGHT - 1.0, "bottom-left"),
                (
                    tx + tooltip_w - 1.0,
                    ty + TOOLTIP_HEIGHT - 1.0,
                    "bottom-right",
                ),
            ];
            for (px, py, label) in probes {
                assert!(
                    region.contains_point((ox + px) as i32, (oy + py) as i32),
                    "tooltip {label} missing from region at offset ({offset_x},{offset_y})"
                );
            }
        }
    }

    /// The tooltip is centred on the pill and sits on the picked side of it.
    #[test]
    fn tooltip_origin_tracks_the_pill() {
        let (x0, y0) = tooltip_origin(240.0, 100.0, 120.0, 32.0, 160.0, 0.0);
        // Centred: pill centre 300 - half tooltip 80 = 220.
        assert_eq!(x0, 220.0);
        assert_eq!(y0, 100.0 - TOOLTIP_GAP - TOOLTIP_HEIGHT);

        // A drag shifts the tooltip by exactly the same delta as the pill.
        let (x1, y1) = tooltip_origin(240.0 + 80.0, 100.0 + 40.0, 120.0, 32.0, 160.0, 0.0);
        assert_eq!(x1 - x0, 80.0);
        assert_eq!(y1 - y0, 40.0);
    }

    /// Below the pill the tooltip hangs off the pill bottom instead.
    #[test]
    fn tooltip_origin_below_hangs_off_the_bottom() {
        let (x, y) = tooltip_origin(240.0, 100.0, 120.0, 32.0, 160.0, 1.0);
        assert_eq!(x, 220.0);
        assert_eq!(y, 100.0 + 32.0 + TOOLTIP_GAP);
    }

    /// Mid-animation the tooltip is painted a few pixels low. The region must
    /// follow, or the bottom edge of a fading-in tooltip is unclickable.
    #[test]
    fn partially_shown_tooltip_is_fully_inside_region() {
        let (ox, oy) = (0.0f64, 0.0f64);
        let (pill_x, pill_y, pill_w, pill_h) = (240.0f64, 100.0f64, 120.0f64, 32.0f64);
        let tooltip_w = 160.0f64;

        // 0.05 sits in the old dead zone: draw showed the tooltip from 0.01
        // while input ignored it until 0.1, so it was briefly unclickable.
        for tooltip_t in [0.05f64, 0.2, 0.5, 0.8, 1.0] {
            let region = build_input_region(
                ox, oy, pill_x, pill_y, pill_w, pill_h, tooltip_t, tooltip_w, 0.0, false,
            );

            let (tx, ty) =
                tooltip_rendered_origin(pill_x, pill_y, pill_w, pill_h, tooltip_w, tooltip_t, 0.0);
            let probes = [
                (tx + 1.0, ty + 1.0, "top-left"),
                (tx + tooltip_w - 1.0, ty + 1.0, "top-right"),
                (tx + tooltip_w / 2.0, ty + TOOLTIP_HEIGHT / 2.0, "centre"),
                (tx + 1.0, ty + TOOLTIP_HEIGHT - 1.0, "bottom-left"),
                (
                    tx + tooltip_w - 1.0,
                    ty + TOOLTIP_HEIGHT - 1.0,
                    "bottom-right",
                ),
            ];
            for (px, py, label) in probes {
                assert!(
                    region.contains_point((ox + px) as i32, (oy + py) as i32),
                    "tooltip {label} outside region at tooltip_t={tooltip_t}"
                );
            }
        }
    }

    /// Below the pill the region must cover the hung tooltip and stop
    /// claiming an unbounded strip above it. The 32 px hover pad
    /// (HOVER_EXIT_PAD) already claims the 30 px strip (TOOLTIP_GAP 6 +
    /// TOOLTIP_HEIGHT 24) directly above the pill with 2 px to spare, so the
    /// probe must be outside the pad to verify the tooltip does not create an
    /// unbounded above-strip.
    #[test]
    fn below_tooltip_sits_inside_region() {
        let (pill_x, pill_y, pill_w, pill_h) = (240.0f64, 100.0f64, 120.0f64, 32.0f64);
        let tooltip_w = 160.0f64;
        let region = build_input_region(
            0.0, 0.0, pill_x, pill_y, pill_w, pill_h, 1.0, tooltip_w, 1.0, false,
        );
        let (tx, ty) = tooltip_rendered_origin(pill_x, pill_y, pill_w, pill_h, tooltip_w, 1.0, 1.0);
        assert_eq!(ty, pill_y + pill_h + TOOLTIP_GAP);
        for (px, py, label) in [
            (tx + 1.0, ty + 1.0, "top-left"),
            (tx + tooltip_w - 1.0, ty + 1.0, "top-right"),
            (tx + tooltip_w / 2.0, ty + TOOLTIP_HEIGHT / 2.0, "centre"),
            (tx + 1.0, ty + TOOLTIP_HEIGHT - 1.0, "bottom-left"),
            (
                tx + tooltip_w - 1.0,
                ty + TOOLTIP_HEIGHT - 1.0,
                "bottom-right",
            ),
        ] {
            assert!(
                region.contains_point(px as i32, py as i32),
                "below tooltip {label} outside region"
            );
        }
        // Far above the pill, outside the 32 px hover pad, must not be claimed
        // when the tooltip hangs below. The 30 px strip (TOOLTIP_GAP 6 +
        // TOOLTIP_HEIGHT 24, 2 px inside the 32 px pad) directly above the
        // pill is intentionally inside the pad for anticipatory hover, so we
        // probe 50 px above to be outside.
        assert!(
            !region.contains_point((tx + tooltip_w / 2.0) as i32, (pill_y - 50.0) as i32),
            "far above strip must not claim input while the tooltip hangs below"
        );
    }

    /// Drawing and input must agree on when the tooltip exists, otherwise it
    /// is painted before it becomes clickable. With the 32 px hover pad the
    /// tooltip (TOOLTIP_GAP 6 + TOOLTIP_HEIGHT 24 = 30 px above the pill, 2 px
    /// inside the pad) sits inside the padded pill, so the hidden check must
    /// probe outside the pad.
    #[test]
    fn tooltip_enters_region_as_soon_as_it_is_drawn() {
        let (pill_x, pill_y, pill_w, pill_h) = (240.0f64, 100.0f64, 120.0f64, 32.0f64);
        let tooltip_w = 160.0f64;

        // Just visible: must already be in the region.
        let region = build_input_region(
            0.0,
            0.0,
            pill_x,
            pill_y,
            pill_w,
            pill_h,
            TOOLTIP_VISIBLE_T,
            tooltip_w,
            0.0,
            false,
        );
        let (tx, ty) = tooltip_rendered_origin(
            pill_x,
            pill_y,
            pill_w,
            pill_h,
            tooltip_w,
            TOOLTIP_VISIBLE_T,
            0.0,
        );
        assert!(
            region.contains_point(
                (tx + tooltip_w / 2.0) as i32,
                (ty + TOOLTIP_HEIGHT / 2.0) as i32
            ),
            "tooltip must be clickable as soon as it is drawn"
        );

        // Fully hidden: the region is the padded pill (pill + 32 px), not the
        // bare pill. The tooltip sits TOOLTIP_GAP (6) + TOOLTIP_HEIGHT (24) =
        // 30 px above the pill, 2 px inside the 32 px pad, so its centre is
        // inside the pad and would be inside even when hidden. Probe far
        // outside the pad to verify the hidden tooltip does not create an
        // unbounded claim.
        let hidden = build_input_region(
            0.0, 0.0, pill_x, pill_y, pill_w, pill_h, 0.0, tooltip_w, 0.0, false,
        );
        // Pill centre must always be inside, far outside must be outside.
        assert!(
            hidden.contains_point(
                (pill_x + pill_w / 2.0) as i32,
                (pill_y + pill_h / 2.0) as i32
            ),
            "padded pill centre must be inside even when tooltip hidden"
        );
        assert!(
            !hidden.contains_point((pill_x + pill_w / 2.0) as i32, (pill_y - 50.0) as i32),
            "far above pill (outside 32 px pad) must not be claimed when tooltip hidden"
        );
        // The tooltip rectangle itself is within the pad, so its centre is
        // intentionally inside the padded pill even when hidden — that is the
        // hover anticipatory zone, not a stray click-blocker.
    }

    /// The entry slide is greatest when the tooltip first appears and zero
    /// once it has settled.
    #[test]
    fn tooltip_entry_offset_decays_to_zero() {
        use crate::draw::tooltip_entry_offset;
        assert_eq!(tooltip_entry_offset(1.0), 0.0);
        assert!(tooltip_entry_offset(0.0) > tooltip_entry_offset(0.5));
        assert!(tooltip_entry_offset(0.5) > tooltip_entry_offset(1.0));
    }

    /// When the style switcher disappears the tooltip stops being painted, so
    /// its rectangle must leave the input region too. A stale positive width
    /// would keep an invisible click-blocker floating above the pill. With the
    /// 32 px hover pad the 160 px tooltip sits fully inside the padded pill,
    /// so we use a 300 px tooltip that extends beyond the pad to verify the
    /// cleared width truly removes the extra strip.
    #[test]
    fn cleared_tooltip_width_removes_the_rectangle_from_the_region() {
        let (pill_x, pill_y, pill_w, pill_h) = (240.0f64, 100.0f64, 120.0f64, 32.0f64);
        // 300 px tooltip extends 90 px beyond the pill on each side, which is
        // 58 px beyond the 32 px pad — enough to probe outside the pad.
        let measured_w = 300.0f64;

        // While the switcher exists the tooltip owns input above the pill,
        // including the strip beyond the pad.
        let with_tooltip = build_input_region(
            0.0, 0.0, pill_x, pill_y, pill_w, pill_h, 1.0, measured_w, 0.0, false,
        );
        let (tx, ty) =
            tooltip_rendered_origin(pill_x, pill_y, pill_w, pill_h, measured_w, 1.0, 0.0);
        // Probe near the right edge of the wide tooltip, beyond the 32 px pad.
        let probe = (
            (tx + measured_w - 2.0) as i32,
            (ty + TOOLTIP_HEIGHT / 2.0) as i32,
        );
        assert!(
            with_tooltip.contains_point(probe.0, probe.1),
            "a visible wide tooltip should own the beyond-pad strip"
        );

        // draw_tooltip() clears the width when the switcher goes away, even
        // though tooltip_t has not finished fading. The same point must fall
        // through to whatever is underneath (outside the pad).
        let cleared = build_input_region(
            0.0, 0.0, pill_x, pill_y, pill_w, pill_h, 1.0, 0.0, 0.0, false,
        );
        assert!(
            !cleared.contains_point(probe.0, probe.1),
            "an unpainted tooltip must not keep blocking clicks beyond the pad"
        );
        assert!(
            cleared.contains_point(
                (pill_x + pill_w / 2.0) as i32,
                (pill_y + pill_h / 2.0) as i32
            ),
            "the pill itself must stay clickable"
        );
        // Also verify the 160 px case: its centre is inside the pad, so it is
        // intentionally still inside the padded pill even when cleared — the
        // pad is the hover zone, not a stray blocker. The important check is
        // the beyond-pad strip above.
    }

    /// Without an offset the region still covers the pill body.
    #[test]
    fn unshifted_pill_body_is_in_region() {
        let (ox, oy) = (0.0f64, 0.0f64);
        let region = build_input_region(ox, oy, 240.0, 100.0, 120.0, 32.0, 0.0, 0.0, 0.0, false);
        assert!(
            region.contains_point(300, 116),
            "pill centre should be inside"
        );
    }

    /// The two hit tests deliberately disagree about the pad, and they are
    /// the predicates production uses: `rect_contains_padded` arms the
    /// anticipatory hover, `rect_contains` decides a pill click.
    ///
    /// Scope, stated precisely: this pins the pad/click split for a point 8 px
    /// above the pill. It does not drive `is_over_pill_area` or
    /// `is_on_pill_at` themselves, because those read `PillState` (hover flag,
    /// panel ownership, live click regions) and `PillState` has no
    /// constructor, so a test would have to duplicate its 50-field literal.
    /// The geometry each one hands to the shared helpers is pinned here.
    #[test]
    fn hover_pad_is_hover_only_not_click() {
        let (pill_x, pill_y, pill_w, pill_h) = (240.0f64, 100.0f64, 120.0f64, 32.0f64);
        let region = build_input_region(
            0.0, 0.0, pill_x, pill_y, pill_w, pill_h, 0.0, 0.0, 0.0, false,
        );
        let pad_point = (pill_x + pill_w / 2.0, pill_y - 8.0);
        let entry_pad = rust_pill_shared::hover::HOVER_ENTRY_PAD;
        // Hover arms: inside the padded rect, using the helper
        // `is_over_pill_area` calls.
        assert!(
            rect_contains_padded(
                pad_point.0,
                pad_point.1,
                pill_x,
                pill_y,
                pill_w,
                pill_h,
                entry_pad
            ),
            "8 px above pill should arm hover via the entry pad"
        );
        // Click does not: outside the unpadded rect, using the helper
        // `is_on_pill_at` calls. This is the guarantee that the wider hover
        // zone never swallows a click meant for the UI behind the pill.
        assert!(
            !rect_contains(pad_point.0, pad_point.1, pill_x, pill_y, pill_w, pill_h),
            "pad point must be outside the unpadded pill rect (not a ClickAction::Pill)"
        );
        // The input shape still has to cover the pad, otherwise GTK never
        // delivers the motion event and the hover arm above is unreachable.
        assert!(
            region.contains_point(pad_point.0 as i32, pad_point.1 as i32),
            "8 px above pill should be inside padded input shape (hover anticipatory zone)"
        );
        // Control: the pill body is inside both, so the helpers are not
        // simply rejecting everything above the pill.
        assert!(rect_contains(
            pill_x + pill_w / 2.0,
            pill_y + pill_h / 2.0,
            pill_x,
            pill_y,
            pill_w,
            pill_h
        ));
        assert!(
            region.contains_point(
                (pill_x + pill_w / 2.0) as i32,
                (pill_y + pill_h / 2.0) as i32
            ),
            "pill centre must be inside"
        );
    }

    /// The tooltip must fit inside the hover pad, otherwise it sits outside
    /// the zone that arms hover and the pill flickers as the tooltip
    /// approaches.
    ///
    /// This asserts the relationship, not the literals. Retuning
    /// TOOLTIP_HEIGHT or PLACEMENT_GAP is legitimate and must not fail here
    /// as long as the tooltip still fits. The pad values themselves are
    /// pinned once, in the crate that owns them, by
    /// `hover_pad_constants_are_sane` in rust_pill_shared.
    ///
    /// There is deliberately no assertion that TOOLTIP_GAP equals
    /// PLACEMENT_GAP. TOOLTIP_GAP is defined as PLACEMENT_GAP, so comparing the
    /// two is `assert_eq!(x, x)`: it passed on every platform and would keep
    /// passing if either side were renamed to something else entirely. The
    /// alias needs no defending, because nothing assigns to a `const`.
    #[test]
    fn tooltip_gap_plus_height_fits_within_hover_pad() {
        let pad = rust_pill_shared::hover::HOVER_EXIT_PAD;
        assert!(
            TOOLTIP_GAP + TOOLTIP_HEIGHT <= pad,
            "tooltip ({} px above the pill) must fit inside the {} px hover pad",
            TOOLTIP_GAP + TOOLTIP_HEIGHT,
            pad
        );
    }
}
