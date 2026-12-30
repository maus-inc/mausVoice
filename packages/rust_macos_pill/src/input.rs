use crate::ipc::{self, OutMessage, Phase};

use crate::constants::*;
use crate::draw::{pill_position, tooltip_rendered_origin};
use crate::gfx;
use crate::state::{ClickAction, ClickRegion, PillState};

/// Geometry used by AppKit hit routing and click dispatch for the latest draw.
#[derive(Debug, Clone, Copy)]
pub(crate) struct PresentedHitGeometry {
    mapping: rust_pill_shared::surface::HitMapping,
    panel: bool,
    size: (f64, f64),
    pill_area_width: f64,
    tooltip: Option<(f64, f64, f64, f64)>,
    side_controls: Option<(f64, f64, f64, f64)>,
}

impl PresentedHitGeometry {
    fn local_point(self, x: f64, y: f64) -> (f64, f64) {
        let (x, y) = self.mapping.canvas_point(x, y);
        let (ox, oy) = self.mapping.offset();
        (x - ox, y - oy)
    }

    fn contains(self, x: f64, y: f64) -> bool {
        let (dw, dh) = self.size;
        if self.panel {
            return x >= 0.0 && x <= dw && y >= 0.0 && y <= dh;
        }
        let hit_x = (dw - self.pill_area_width) / 2.0;
        if x >= hit_x && x <= hit_x + self.pill_area_width && y >= dh - PILL_AREA_HEIGHT && y <= dh
        {
            return true;
        }
        if let Some((tx, ty, tw, th)) = self.tooltip {
            if x >= tx && x <= tx + tw && y >= ty && y <= ty + th {
                return true;
            }
        }
        self.side_controls.is_some_and(|pill| {
            rust_pill_shared::controls::over_side_control(x, y, pill, CANCEL_BUTTON_SIZE)
        })
    }
}

pub(crate) fn capture_presented_hit_geometry(state: &PillState) {
    let dw = state.draw_width.get();
    let dh = state.draw_height.get();
    let tooltip = if state.tooltip_opacity() > 0.1 {
        let regions = state.click_regions.borrow();
        let mut selector = regions.iter().filter(|r| {
            matches!(
                r.action,
                ClickAction::StyleBackward | ClickAction::StyleForward
            )
        });
        selector.next().map(|first| {
            let (mut left, mut top, mut right, mut bottom) =
                (first.x, first.y, first.x + first.w, first.y + first.h);
            for r in selector {
                left = left.min(r.x);
                top = top.min(r.y);
                right = right.max(r.x + r.w);
                bottom = bottom.max(r.y + r.h);
            }
            (left, top, right - left, bottom - top)
        })
    } else {
        None
    };
    state.presented_hit_geometry.set(Some(PresentedHitGeometry {
        mapping: rust_pill_shared::surface::HitMapping::new(state.ui_scale, state.content_offset()),
        panel: state.owns_panel() || state.panel_open_t.get() > 0.1,
        size: (dw, dh),
        pill_area_width: gfx::lerp(MIN_PILL_WIDTH, EXPANDED_PILL_WIDTH, state.expand_t.get()),
        tooltip,
        side_controls: (state.phase.get() != Phase::Idle && state.hovered.get())
            .then(|| pill_position(state, dw, dh)),
    }));
}

fn has_flash_action_at(state: &PillState, x: f64, y: f64) -> bool {
    // A toast can carry a reject button with no accept button, and the draw
    // code paints and registers that button from the reject label alone. This
    // used to require `flash_action`, which left a reject-only toast's drawn
    // button unclickable: the banner was there, the region was registered, and
    // `hit_test` refused the point. The shared predicate takes either button,
    // so macOS cannot drift from the platforms that got this right.
    if !rust_pill_shared::flash_banner_is_clickable(
        state.flash_action.borrow().is_some(),
        state.flash_reject_action.borrow().is_some(),
        state.flash_t.get(),
    ) {
        return false;
    }
    // Check against the actual click regions registered by the draw code,
    // since the flash can be wider than the draw area (it extends into the
    // content-offset margins). The FlashAction region has exact coordinates.
    let regions = state.click_regions.borrow();
    regions.iter().any(|r| {
        matches!(
            r.action,
            ClickAction::FlashAction { .. } | ClickAction::FlashReject { .. }
        ) && r.contains(x, y)
    })
}

/// A23: Dispatch haptic/audio feedback to the desktop process.
fn send_haptic(kind: &str) {
    ipc::send(&OutMessage::HapticFeedback {
        kind: kind.to_string(),
    });
}

/// Report a review decision back to the desktop. The id travels with the
/// decision so a late click on a card that has already been replaced is
/// discarded instead of applied to the next transcript.
pub(crate) fn send_review_decision(review_id: &str, action: &str, text: Option<String>) -> bool {
    ipc::send(&OutMessage::ReviewDecision {
        review_id: review_id.to_string(),
        action: action.to_string(),
        text,
    })
}

/// Whether the entry field has to be emptied because the mirror already is.
///
/// The mirror is `state.entry_text`; the field is the `NSTextField` the user is looking at.
/// They are separate objects and clearing one does not clear the other, which is the whole
/// of the defect this predicate now covers: a send cleared the mirror, the Send-button click
/// never told the field, and the sent text stayed on screen.
///
/// The second half of the condition is the one with teeth. A non-empty mirror must never
/// cause a clear, because that is the user's typing. `control_text_did_change` mirrors every
/// keystroke into `entry_text`, so an empty mirror means something emptied it rather than
/// that it fell behind -- and the Windows pill relies on the same invariant for its own
/// reconciliation.
pub(crate) fn entry_should_be_cleared(state_text: &str, widget_text: &str) -> bool {
    state_text.is_empty() && !widget_text.is_empty()
}

/// Send whatever the entry holds.
///
/// While a transcript is under review the entry holds that transcript, so
/// submitting it is the insert decision and carries any edit the user made.
/// Otherwise it is a message for the assistant. An empty entry sends nothing,
/// because there is nothing to insert or say.
///
/// Returns true when something was sent, so the caller can clear the platform
/// text control only then.
pub(crate) fn submit_entry(state: &PillState) -> bool {
    let owner = *state.presented_owner.borrow();
    let review_id = state.pending_review_id();
    submit_entry_with(
        &state.entry_text,
        review_id.as_deref(),
        owner,
        state.is_typing(),
        state.entry_generation.get(),
        ipc::send,
    )
}

fn submit_entry_with(
    entry: &std::cell::RefCell<String>,
    review_id: Option<&str>,
    owner: rust_pill_shared::surface::PresentedOwner,
    is_typing: bool,
    entry_generation: Option<u64>,
    send: impl FnOnce(&OutMessage) -> bool,
) -> bool {
    if !owner.owns_editor(is_typing, entry_generation) {
        return false;
    }
    // Preserve surrounding whitespace; trim only to decide whether text exists.
    let text = entry.borrow().clone();
    if text.trim().is_empty() {
        return false;
    }
    let message = match review_id {
        Some(review_id) => OutMessage::ReviewDecision {
            review_id: review_id.to_string(),
            action: "insert".to_string(),
            text: Some(text),
        },
        None => OutMessage::TypedMessage { text },
    };
    if send(&message) {
        entry.borrow_mut().clear();
        true
    } else {
        false
    }
}

pub(crate) fn handle_click(state: &PillState, x: f64, y: f64) {
    // The drawn controls belong to an older review/session until the new draw.
    if !state.presented_owner.borrow().is_current() {
        return;
    }
    let Some(geometry) = state.presented_hit_geometry.get() else {
        return;
    };
    let (x, y) = geometry.local_point(x, y);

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

fn drawn_for_pending(state: &PillState, drawn_for: Option<&str>) -> bool {
    rust_pill_shared::interaction::drawn_for_pending(pending_review_id(state).as_deref(), drawn_for)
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
    // Only `state.entry_text` -- the mirror -- is cleared by `submit_entry`; the
    // NSTextField the user is looking at is not, and only the Enter path emptied
    // it (see `text_field_action` in `app.rs`). So a Send-button click left the
    // sent text on screen. The review path recovered because answering changes
    // the review id and the entry reloads; the plain assistant path did not, so
    // the same message could be sent twice.
    if submit_entry(state) {
        crate::app::set_entry_text("");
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
            send_haptic("press");
            ipc::send(&OutMessage::PauseDictation);
        }
        ClickAction::ResumeDictation => {
            send_haptic("press");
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
        // Only the Windows backend draws a native entry control.
        ClickAction::InputField => {}
    }
}

pub(crate) fn handle_scroll(state: &PillState, delta_y: f64) {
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
    let new_offset = (current - delta_y).clamp(0.0, max_scroll);
    state.scroll_offset.set(new_offset);
    state.should_stick.set(max_scroll - new_offset <= 32.0);
}

/// Returns true if the given point is on the pill body itself
/// (not on a button or interactive element). Used for long-press detection.
pub(crate) fn is_on_pill_at(state: &PillState, x: f64, y: f64) -> bool {
    let Some(geometry) = state.presented_hit_geometry.get() else {
        return false;
    };
    let (x, y) = geometry.local_point(x, y);
    if geometry.panel {
        return false;
    }

    // Press eligibility and click dispatch both use the published layout
    // region; boundary deformation does not change interaction geometry.
    let regions = state.click_regions.borrow();
    topmost_hit_is_body(&regions, x, y)
}

/// Match click dispatch's paint order: `handle_click` answers the topmost region that
/// contains the point, so a press may only be a body press when that same region is
/// the body. A control painted over the body takes the press; a control painted under
/// it does not obscure it. Asking "does any non-body region overlap" disagreed with
/// dispatch for the under-overlap case: the release clicked the body while the press
/// had been refused as a control, so the drag could never arm there. Windows already
/// asks this question, and this is the same rule.
fn topmost_hit_is_body(regions: &[ClickRegion], x: f64, y: f64) -> bool {
    regions
        .iter()
        .rev()
        .find(|region| region.contains(x, y))
        .is_some_and(|region| matches!(region.action, ClickAction::Pill))
}

/// Hover hit zone padding is shared (`rust_pill_shared::hover`) so the
/// three renderers keep one anticipatory entry (16 px) / hysteretic exit
/// (32 px) zone. The X pad doubles as the entry zone for hover-intent
/// (80 px = 48 px pill + 2 × 16 px) and the exit pad prevents flicker;
/// both axes share the same pads. See `PILL_EXPAND_STIFFNESS` and
/// `hover::ARM_DWELL` for companion timing.
///
/// Clicks are not affected: `is_on_pill_at` asks the `ClickAction::Pill`
/// region the previous frame registered, so the 16/32 px pad only influences
/// hover intent via `is_in_hover_zone`/`HoverIntent`. Widening hover never
/// swallows a click, and shrinking the painted body refuses one on the part
/// that is no longer drawn. The three platforms keep this separation
/// identically (Windows `check_hover` vs `WM_LBUTTONDOWN`, macOS
/// `update_hover` vs `mouse_down` gated on `is_on_pill_at`, GTK
/// `is_over_pill_area` vs `is_on_pill_at`).
pub(crate) fn is_in_hover_zone(state: &PillState, x: f64, y: f64) -> bool {
    let s = state.ui_scale;
    let (ox, oy) = state.content_offset();
    let x = x / s - ox;
    let y = y / s - oy;
    let dw = state.draw_width.get();
    let dh = state.draw_height.get();

    if state.owns_panel() || state.panel_open_t.get() > 0.1 {
        return x >= 0.0 && x <= dw && y >= 0.0 && y <= dh;
    }

    let currently_hovered = state.hovered.get();
    let pad = if currently_hovered {
        rust_pill_shared::hover::HOVER_EXIT_PAD
    } else {
        rust_pill_shared::hover::HOVER_ENTRY_PAD
    };

    let (pill_x, pill_y, pill_w, pill_h) = pill_position(state, dw, dh);
    if x >= pill_x - pad
        && x <= pill_x + pill_w + pad
        && y >= pill_y - pad
        && y <= pill_y + pill_h + pad
    {
        return true;
    }

    if currently_hovered {
        if state.tooltip_opacity() > 0.1 {
            let tooltip_w = state.tooltip_width.get();
            let blend = state.selector_placement.borrow().blend();
            let (tooltip_x, tooltip_y) = tooltip_rendered_origin(
                (pill_x, pill_y, pill_w, pill_h),
                tooltip_w,
                state.tooltip_t.get(),
                blend,
            );
            if x >= tooltip_x
                && x <= tooltip_x + tooltip_w
                && y >= tooltip_y
                && y <= tooltip_y + TOOLTIP_HEIGHT
            {
                return true;
            }
        }

        if state.phase.get() != Phase::Idle
            && rust_pill_shared::controls::over_side_control(
                x,
                y,
                (pill_x, pill_y, pill_w, pill_h),
                CANCEL_BUTTON_SIZE,
            )
        {
            return true;
        }
    }

    false
}

pub(crate) fn is_interactive_at(state: &PillState, x: f64, y: f64) -> bool {
    let Some(geometry) = state.presented_hit_geometry.get() else {
        return false;
    };
    let (x, y) = geometry.local_point(x, y);
    geometry.contains(x, y) || has_flash_action_at(state, x, y)
}

#[cfg(test)]
mod presented_entry_tests {
    use super::submit_entry_with;
    use rust_pill_shared::surface::PresentedOwner;
    use std::cell::RefCell;

    #[test]
    fn stale_editor_cannot_submit_or_overwrite_a_replacement_review() {
        let mut owner = PresentedOwner::default();
        owner.stage();
        owner.publish();
        let old_editor = owner.presented();
        let entry = RefCell::new("  replacement transcript  ".to_string());
        owner.changed();
        owner.stage();
        assert!(!submit_entry_with(
            &entry,
            Some("review-b"),
            owner,
            true,
            old_editor,
            |_| { panic!("a stale editor must not send") }
        ));
        assert_eq!(&*entry.borrow(), "  replacement transcript  ");
        owner.publish();
        assert!(!submit_entry_with(
            &entry,
            Some("review-b"),
            owner,
            true,
            old_editor,
            |_| { panic!("the field must be reloaded after the draw") }
        ));
        let current_editor = owner.presented();
        let mut sent = None;
        assert!(submit_entry_with(
            &entry,
            Some("review-b"),
            owner,
            true,
            current_editor,
            |msg| {
                sent = Some(serde_json::to_string(msg).unwrap());
                true
            }
        ));
        assert_eq!(
            sent.as_deref(),
            Some(
                r#"{"type":"review_decision","review_id":"review-b","action":"insert","text":"  replacement transcript  "}"#
            )
        );
        assert!(entry.borrow().is_empty());
    }

    #[test]
    fn failed_delivery_preserves_the_current_entry() {
        let mut owner = PresentedOwner::default();
        owner.stage();
        owner.publish();
        let entry = RefCell::new("keep me".to_string());
        assert!(!submit_entry_with(
            &entry,
            None,
            owner,
            true,
            owner.presented(),
            |_| false
        ));
        assert_eq!(&*entry.borrow(), "keep me");
    }
}

#[cfg(test)]
mod presented_hit_tests {
    use super::PresentedHitGeometry;
    use rust_pill_shared::surface::HitMapping;

    #[test]
    fn body_hit_follows_the_topmost_region_like_dispatch() {
        use super::{topmost_hit_is_body, ClickAction, ClickRegion};
        let body = || ClickRegion::rect(0.0, 0.0, 20.0, 20.0, ClickAction::Pill);
        let control = || {
            ClickRegion::rect(
                0.0,
                0.0,
                10.0,
                10.0,
                ClickAction::SendButton { review: None },
            )
        };
        // A control painted over the body takes the press, as it takes the click.
        assert!(!topmost_hit_is_body(&[body(), control()], 5.0, 5.0));
        // A control painted under the body does not obscure it.
        assert!(topmost_hit_is_body(&[control(), body()], 5.0, 5.0));
        // Outside the control the body is the body either way.
        assert!(topmost_hit_is_body(&[body(), control()], 15.0, 15.0));
        assert!(!topmost_hit_is_body(&[], 5.0, 5.0));
    }

    #[test]
    fn drawn_mapping_and_targets_survive_later_layout_changes() {
        let drawn = PresentedHitGeometry {
            mapping: HitMapping::new(2.0, (30.0, 12.0)),
            panel: false,
            size: (300.0, 120.0),
            pill_area_width: 100.0,
            tooltip: Some((100.0, 20.0, 100.0, 30.0)),
            side_controls: None,
        };
        // A later layout has moved the content and selector, but the visible frame
        // still owns its original transform and targets until another draw arrives.
        let next = PresentedHitGeometry {
            mapping: HitMapping::new(2.0, (70.0, 12.0)),
            tooltip: Some((160.0, 20.0, 100.0, 30.0)),
            ..drawn
        };
        let pointer = (2.0 * (30.0 + 110.0), 2.0 * (12.0 + 30.0));
        assert!(drawn.contains(
            drawn.local_point(pointer.0, pointer.1).0,
            drawn.local_point(pointer.0, pointer.1).1
        ));
        assert!(!next.contains(
            next.local_point(pointer.0, pointer.1).0,
            next.local_point(pointer.0, pointer.1).1
        ));
    }
}

#[cfg(test)]
mod entry_reconcile_tests {
    use super::entry_should_be_cleared;

    // These check the DIRECTION that matters. A predicate that cleared on any difference
    // would pass the first case and wipe the user's typing, so the non-empty-mirror cases
    // are the ones worth having.

    #[test]
    fn clears_a_field_the_mirror_says_is_already_empty() {
        assert!(entry_should_be_cleared("", "sent text"));
    }

    #[test]
    fn leaves_a_field_alone_when_the_mirror_still_has_text() {
        assert!(!entry_should_be_cleared("being typed", "sent text"));
        assert!(!entry_should_be_cleared("being typed", ""));
    }

    #[test]
    fn leaves_an_already_empty_field_alone() {
        assert!(!entry_should_be_cleared("", ""));
    }
}
