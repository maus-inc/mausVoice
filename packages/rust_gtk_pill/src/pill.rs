use std::cell::{Cell, RefCell};
use std::rc::Rc;
use std::sync::mpsc::Receiver;
use std::time::{Duration, Instant};

use gtk::gdk;
use gtk::glib::{self, ControlFlow};
use gtk::prelude::*;
pub(crate) use rust_pill_shared::clock::monotonic_now as drag_clock_now;
use rust_pill_shared::flash_banner::CelebrationHost;
use rust_pill_shared::flash_banner::FlashHost;
use rust_pill_shared::flash_banner::{OutcomeTone, ToastContent, OUTCOME_DEFAULT_DURATION_MS};
use rust_pill_shared::restore::ParkedWindow;

use crate::constants::*;
use crate::ipc::{self, InMessage, OutMessage, Phase, Rect, ResetStrategy, Visibility};
use crate::state::{PillState, WindowMode};
use crate::{draw, input, layer_shell, x11};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Backend {
    LayerShell,
    X11,
    PlainWayland,
}

/// The value `x11_drag_applied` holds until a position has actually been applied.
///
/// Distinct from zero and from any negative origin, both of which are real places
/// on an X11 virtual screen.
pub(crate) const UNAPPLIED_ORIGIN: i32 = i32::MIN;

// Wayland cannot expose a portable absolute work area. This finite safety
// envelope replaces an unbounded clamp on every held/release frame.
const WAYLAND_DRAG_BOUNDS: rust_pill_shared::drag::DragBounds =
    rust_pill_shared::drag::DragBounds {
        min_x: -1e9,
        min_y: -1e9,
        max_x: 1e9,
        max_y: 1e9,
    };

/// Apply every message waiting on the channel before the frame steps.
///
/// Draining here, rather than from a separate glib source, keeps message order and
/// frame order the same: a phase that arrives mid-frame is applied on that frame,
/// never after the tick that follows it.
///
/// Dispatch only: each message has its own handler below. They used to be match
/// arms in a single body, which made seventeen unrelated decisions into one
/// function, so a change to, say, toast timing had to be read next to display
/// reconciliation.
fn drain_messages(
    receiver: &RefCell<Receiver<InMessage>>,
    state_tick: &Rc<PillState>,
    win_tick: &gtk::Window,
    entry_tick: &gtk::Entry,
    quit: &Rc<Cell<bool>>,
) {
    let rx = receiver.borrow();
    while let Ok(msg) = rx.try_recv() {
        state_tick.redraw.dirty.set(true);
        match msg {
            InMessage::Phase { phase, seq } => {
                // A phase change is a frame that is owed even when nothing is moving:
                // `Loading` to `Idle` zeroes every offset in place, so a settled pill
                // reports no motion and would keep the old loading frame on screen.
                if state_tick
                    .indicator
                    .apply_phase(phase, seq, reduced_motion, || clear_flash(state_tick))
                {
                    state_tick.stale.set(true);
                }
            }
            InMessage::Levels { levels } => on_levels(levels, state_tick),
            InMessage::StyleInfo { count, name } => on_style_info(count, name, state_tick),
            InMessage::Toast { .. } => on_toast(msg, state_tick),
            InMessage::DismissToast => on_dismiss_toast(state_tick),
            InMessage::Fireworks { message } => on_fireworks(message, state_tick),
            InMessage::Flame { message } => on_flame(message, state_tick),
            InMessage::FlashBlue => on_flash_blue(state_tick),
            InMessage::BroadcastTranscript { text } => on_broadcast_transcript(text, state_tick),
            InMessage::StageText { text } => on_stage_text(text, state_tick),
            InMessage::Outcome {
                text,
                tone,
                duration_ms,
                seq,
            } => on_outcome(
                &text,
                OutcomeTone::from_wire(tone.as_deref()),
                duration_ms.unwrap_or(OUTCOME_DEFAULT_DURATION_MS),
                seq,
                state_tick,
            ),
            InMessage::Visibility { visibility } => on_visibility(visibility, state_tick),
            InMessage::WindowSize { ref size } => on_window_size(size, state_tick),
            InMessage::AssistantState { .. } => on_assistant_state(msg, state_tick, entry_tick),
            InMessage::ResetPosition { strategy, ack } => {
                on_reset_position(strategy, ack, state_tick, win_tick)
            }
            InMessage::ForgetPosition { ack } => on_forget_position(ack, state_tick, win_tick),
            InMessage::RequestPosition => on_request_position(state_tick, win_tick),
            InMessage::Locate => {
                rust_pill_shared::RingHost::begin_locate(&**state_tick);
            }
            // Only the Win32 pill anchors to a screen edge; the desktop
            // broadcasts the preference, so accept it and ignore it here.
            InMessage::PillPlacement { .. } => {}
            InMessage::BoundaryDeformation { enabled } => {
                state_tick.boundary.borrow_mut().set_enabled(enabled);
            }
            InMessage::LoadingIndicator { style } => {
                state_tick.indicator.apply_loading_style(&style);
            }
            InMessage::Quit => on_quit(quit),
        }
    }
}

/// Applies `InMessage::Levels`.
fn on_levels(levels: Vec<f32>, state_tick: &Rc<PillState>) {
    *state_tick.pending_levels.borrow_mut() = levels;
}

/// Applies `InMessage::StyleInfo`.
fn on_style_info(count: u32, name: String, state_tick: &Rc<PillState>) {
    let count_changed = state_tick.style_count.replace(count) != count;
    let mut current = state_tick.style_name.borrow_mut();
    if count_changed || *current != name {
        // Both values control whether and what the selector paints. Either may
        // change with every spring settled, so request the frame explicitly.
        state_tick.stale.set(true);
    }
    *current = name;
}

/// Applies `InMessage::Toast`.
fn on_toast(msg: InMessage, state_tick: &Rc<PillState>) {
    let InMessage::Toast {
        message,
        toast_type,
        duration,
        action,
        action_label,
        reject_action,
        reject_action_label,
    } = msg
    else {
        return;
    };
    state_tick.show_flash(ToastContent {
        message,
        is_error: toast_type.as_deref() == Some("error"),
        duration,
        action,
        action_label,
        reject_action,
        reject_action_label,
    });
    // A new toast invalidates regions laid out for the previous one, even when both
    // carry the same action token.
    state_tick
        .flash_generation
        .set(state_tick.flash_generation.get().wrapping_add(1));
}

/// Applies `InMessage::DismissToast`.
fn on_dismiss_toast(state_tick: &Rc<PillState>) {
    clear_flash(state_tick);
}

/// Applies `InMessage::Fireworks`.
fn on_fireworks(message: String, state_tick: &Rc<PillState>) {
    state_tick.celebrate(
        &message,
        rust_pill_shared::fireworks::FIREWORKS_TOTAL_DURATION,
    );

    rust_pill_shared::fireworks::Fireworks {
        active: &state_tick.fireworks_active,
        elapsed: &state_tick.fireworks_elapsed,
        next_launch: &state_tick.fireworks_next_launch,
        rockets: &state_tick.fireworks_rockets,
    }
    .restart(reduced_motion());
}

/// Applies `InMessage::Flame`.
fn on_flame(message: String, state_tick: &Rc<PillState>) {
    state_tick.celebrate(&message, rust_pill_shared::flame::FLAME_TOTAL_DURATION);

    state_tick.flame_active.set(true);
    state_tick.flame_elapsed.set(0.0);
    state_tick.flame_tongues.borrow_mut().clear();
}

/// Applies `InMessage::FlashBlue`.
fn on_flash_blue(state_tick: &Rc<PillState>) {
    state_tick.flash_blue_active.set(true);
    state_tick.flash_blue_elapsed.set(0.0);
}

/// Applies `InMessage::BroadcastTranscript`.
fn on_broadcast_transcript(text: String, state_tick: &Rc<PillState>) {
    *state_tick.transcript_text.borrow_mut() = text;
    state_tick.transcript_time_since_update.set(0.0);
    state_tick.transcript_has_message.set(true);
}

/// Applies `InMessage::StageText`.
fn on_stage_text(text: Option<String>, state_tick: &Rc<PillState>) {
    let stage = rust_pill_shared::active_stage_text(text.as_deref());
    *state_tick.stage_text.borrow_mut() = stage.map(str::to_owned);
}

/// Applies `InMessage::Outcome`.
fn on_outcome(
    text: &str,
    tone: OutcomeTone,
    duration_ms: u32,
    seq: u64,
    state_tick: &Rc<PillState>,
) {
    state_tick.show_outcome(text, tone, duration_ms, seq);
}

/// Applies `InMessage::Visibility`.
fn on_visibility(visibility: Visibility, state_tick: &Rc<PillState>) {
    state_tick.visibility.set(visibility);
}

/// Applies `InMessage::WindowSize`.
fn on_window_size(size: &str, state_tick: &Rc<PillState>) {
    let mode = WindowMode::from_size(size);
    state_tick.window_mode.set(mode);
}

/// Applies `InMessage::AssistantState`.
fn on_assistant_state(msg: InMessage, state_tick: &Rc<PillState>, entry_tick: &gtk::Entry) {
    let InMessage::AssistantState {
        active,
        input_mode,
        compact,
        conversation_id,
        user_prompt,
        messages,
        streaming,
        permissions,
        review,
    } = msg
    else {
        return;
    };
    let previous_owner = state_tick.panel_identity();
    let was_active = state_tick.assistant_active.get();
    state_tick.assistant_active.set(active);
    *state_tick.assistant_input_mode.borrow_mut() = input_mode;
    state_tick.assistant_compact.set(compact);
    *state_tick.assistant_conversation_id.borrow_mut() = conversation_id;
    *state_tick.assistant_user_prompt.borrow_mut() = user_prompt;
    *state_tick.assistant_messages.borrow_mut() = messages;
    *state_tick.assistant_streaming.borrow_mut() = streaming;
    *state_tick.assistant_permissions.borrow_mut() = permissions;
    let previous_review_id = state_tick
        .assistant_review
        .borrow()
        .as_ref()
        .map(|r| r.id.clone());
    let review_id = review.as_ref().map(|r| r.id.clone());
    let review_text = review.as_ref().map(|r| r.text.clone());
    *state_tick.assistant_review.borrow_mut() = review.map(|review| *review);
    // A new owner invalidates every button drawn for the old one. They stay in the
    // presented regions until a frame for the new owner lands, so the gate must
    // refuse them in the meantime.
    if state_tick.panel_identity() != previous_owner {
        state_tick.presented_owner.borrow_mut().changed();
        // The new owner's buttons and editor exist only once a frame has been drawn, and
        // a review change moves nothing the tick would otherwise repaint. That frame is
        // owed, so ask for it, as a phase change does.
        state_tick.stale.set(true);
    }

    // The entry is the review surface: a new transcript loads
    // into it for editing, and answering the review empties it
    // again. An unchanged id leaves the user's edits alone.
    if review_id != previous_review_id {
        let text = review_text.unwrap_or_default();
        state_tick.entry_text.borrow_mut().clone_from(&text);
        entry_tick.set_text(&text);
    } else if crate::input::entry_should_be_cleared(
        &state_tick.entry_text.borrow(),
        &entry_tick.text(),
    ) {
        // The mirror was emptied somewhere that had no widget -- the
        // Send-button click, or `submit_entry` -- and the id did not change,
        // so the reload above did not run. Without this the widget keeps
        // showing text that has already been sent. Windows reconciles the
        // same way in its window procedure; this is that line.
        entry_tick.set_text("");
    }

    if (active && !was_active) || (review_id.is_some() && review_id != previous_review_id) {
        state_tick.should_stick.set(true);
        state_tick.scroll_offset.set(0.0);
    }
}

/// Applies `InMessage::ResetPosition`.
fn on_reset_position(
    strategy: ResetStrategy,
    ack: Option<u64>,
    state_tick: &Rc<PillState>,
    win_tick: &gtk::Window,
) {
    state_tick.dragging.set(false);
    state_tick.pointer_down.set(false);
    // These handlers end a gesture without `clear_pointer_pin`, so the press latch
    // is cleared here as well: a cancelled press must not leave it set for the next
    // release to read.
    state_tick.press_began_on_body.set(false);
    state_tick.long_press_active.set(false);
    state_tick.long_press_elapsed.set(0.0);
    state_tick.drag_cancelled.set(true);
    // The X11 idle timer must not save the cancelled gesture
    // through its missed-release fallback after this reset.
    state_tick.x11_release_persisted.set(true);
    // The offsets are what the canvas draws the pill at, and zeroing them is a
    // change that moves no spring -- so `needs_redraw` cannot see it, and after a
    // drop has settled they can be the only state this reset changes. Without the
    // request the reset paints nothing: `needs_redraw` stays false, the frame gate
    // skips `queue_draw`, and `update_input_region` below has already moved the
    // clickable shape to the reset position. The visible pill then sits at the old
    // place with no input target that matches it, until some unrelated motion
    // happens to ask for a frame. `stale` is the existing request for exactly this
    // kind of change, and it is what `needs_redraw` reads.
    let offsets_moved =
        state_tick.drag_draw_offset_x.get() != 0.0 || state_tick.drag_draw_offset_y.get() != 0.0;
    state_tick.drag_draw_offset_x.set(0.0);
    state_tick.drag_draw_offset_y.set(0.0);
    if offsets_moved {
        state_tick.stale.set(true);
    }
    state_tick.drag_motion.borrow_mut().reset();
    // The request belongs to a gesture, and this one is over. `drag_motion.reset`
    // above clears the controller's copy, but the X11 edge measurement reads this
    // one, which nothing else writes: leaving it holds the last request of the
    // cancelled drag and keeps measuring a press from where the hand used to be,
    // while the pill sits wherever the reset put it.
    state_tick.x11_drag_requested.set((f64::NAN, f64::NAN));
    // The press is cancelled, so the hand that was closed over it opens again.
    release_drag_cursor(win_tick);
    // A cancelled gesture has no drop to record, and a drag hold left armed has
    // no end time: every later placement and reconciliation would be refused.
    state_tick.save_guard.borrow_mut().drag_cancelled();
    state_tick.selector_placement.borrow_mut().reset();
    state_tick.crossing.borrow_mut().reset();
    // The window a boundary was measured against is gone with the placement, so
    // the shape it produced goes too rather than persisting across the move.
    //
    // The window reading goes with it. The poll that fills it is gated to one
    // query per half second, so the next frame after this reset composes the
    // *previous* window's contact -- an edge the pill has just been moved away
    // from -- with the new screen edge, up to half a second before the poll
    // replaces it. The screen-edge half is recomputed every frame and clears
    // itself; the window half has no such path.
    state_tick
        .boundary_window
        .set(rust_pill_shared::boundary::WindowContact::NONE);
    state_tick.boundary.borrow_mut().reset();
    state_tick.has_saved_position.set(false);
    state_tick.saved_display_id.set(None);
    state_tick
        .saved_work_area
        .set(rust_pill_shared::edge::MonitorRect::without_id(
            0.0, 0.0, 0.0, 0.0,
        ));
    // A save still owed from the previous gesture would publish the
    // pre-reset origin and recreate the row the reset just deleted.
    state_tick.drag_save_due.set(None);
    // The payload that save would write is the same pre-reset origin, and
    // keeping it would stop the next refusal recording its own drop.
    state_tick.x11_drop_owed.borrow_mut().take();
    // A reset is a placement the user asked for, so the pill is due
    // one even though nothing is stored.
    state_tick
        .anchor
        .set(rust_pill_shared::layout::Anchor::from_reset(
            strategy == ResetStrategy::Cursor,
        ));
    // Record this clear before the report goes out, so the answer carries its id
    // and the desktop retires exactly this declaration, not a later clear's.
    rust_pill_shared::ipc::record_applied_clear(ack);
    let (rect, monitor) = pill_geometry(win_tick, state_tick);
    ipc::send(&OutMessage::PositionChanged {
        report: rust_pill_shared::restore::PositionReport::new(false, rect, monitor, None),
    });
}

/// Applies `InMessage::ForgetPosition`.
fn on_forget_position(ack: Option<u64>, state_tick: &Rc<PillState>, win_tick: &gtk::Window) {
    // A drag still held, or a settle that has not finished, would reach
    // a save path on a later frame and publish a saved position again --
    // recreating the row the clear just deleted. Cancel the gesture
    // first; a drag started after the clear still saves normally.
    state_tick.dragging.set(false);
    state_tick.pointer_down.set(false);
    // These handlers end a gesture without `clear_pointer_pin`, so the press latch
    // is cleared here as well: a cancelled press must not leave it set for the next
    // release to read.
    state_tick.press_began_on_body.set(false);
    state_tick.long_press_active.set(false);
    state_tick.drag_cancelled.set(true);
    state_tick.x11_release_persisted.set(true);
    state_tick.drag_motion.borrow_mut().reset();
    // Same as the reset above: a cancelled press must not leave the pointer
    // showing a hand the window no longer means.
    state_tick.x11_drag_requested.set((f64::NAN, f64::NAN));
    release_drag_cursor(win_tick);
    state_tick.save_guard.borrow_mut().drag_cancelled();
    // Stop treating where the pill is sitting as the saved position.
    // Local data was just cleared, and the next `RequestPosition`
    // republishes this flag, so leaving it set would write the row back.
    state_tick.has_saved_position.set(false);
    state_tick.saved_display_id.set(None);
    state_tick
        .saved_work_area
        .set(rust_pill_shared::edge::MonitorRect::without_id(
            0.0, 0.0, 0.0, 0.0,
        ));
    // A retry parked against the pre-clear position is the same
    // hazard one frame later: it would publish the flag back as
    // true and recreate the row the clear just removed.
    state_tick.drag_save_due.set(None);
    // The retained drop is the same pre-clear origin, so it goes too.
    state_tick.x11_drop_owed.borrow_mut().take();
    // A clear drops the record without moving the window, and it
    // cancels any placement still owed.
    state_tick
        .anchor
        .set(rust_pill_shared::layout::Anchor::from_forget());
    // This clear answers with the report the reloaded window's `RequestPosition`
    // asks for, so the id is held for the reports that follow.
    rust_pill_shared::ipc::record_applied_clear(ack);
}

/// Applies `InMessage::RequestPosition`.
///
/// A gesture owns the window while it is dragged. `pill_geometry` answers with
/// the saved origin, which is where the pill was left, while the monitor beside
/// it is read live, so the pair names two places at once and the desktop stores
/// the pair. The live origin is what the composer has to place against, and the
/// report must not authorize a save the user has not made: the release writes
/// the drop through the guarded writer.
fn on_request_position(state_tick: &Rc<PillState>, win_tick: &gtk::Window) {
    let (saved_rect, live_monitor) = pill_geometry(win_tick, state_tick);
    let saved_monitor = saved_work_area_rect(state_tick);
    // A record is storable only when every field in it describes one placement.
    // The saved origin beside the live monitor is the drop paired with whatever
    // display reconciliation moved the window to, so a storable reply carries the
    // record's own work area, and a reply that has no work area to carry is not
    // storable at all.
    //
    // A drop whose save is still owed is the record that has to reach the store,
    // and the stored origin beside it is the pre-drop one, so nothing is
    // storable while it is pending either.
    // The stored origin also has to be on the display the window occupies now. A
    // deferred drop commits after reconciliation has moved the pill, so the record
    // can name the display it was dropped on while the window sits on another. The
    // stored work area belongs to that record, so pairing it with the stored origin
    // is consistent but describes the wrong display for the composer.
    let stored_on_live_display = match (&saved_rect, &live_monitor) {
        (Some(rect), Some(area)) => {
            // The X11 toplevel is a large transparent canvas that may extend
            // off-screen while the visible pill remains on the monitor. Use
            // the pill's offset from the saved origin, not the canvas centre.
            let offset = x11_pill_center(state_tick, x11::x11_root_scale(win_tick))
                .map(|center| center.offset);
            saved_pill_centre_inside(rect, area, offset)
        }
        // No stored origin to place, or no live monitor to contradict it.
        _ => true,
    };
    // A saved centre inside the live work area does not mean the two agree. The
    // assistant panel clamps an edge-parked pill inward without touching the
    // saved origin, so the reply would name the pre-clamp point and the composer
    // would anchor there. Only a saved origin that is also where the window
    // actually sits may authorize a save.
    let live_rect = live_pill_rect(win_tick, state_tick);
    let saved_matches_live = match (&saved_rect, &live_rect) {
        (Some(saved), Some(live)) => {
            (saved.x - live.x).abs() < 0.5 && (saved.y - live.y).abs() < 0.5
        }
        // Nothing to compare: no applied move to read, or no stored origin.
        _ => true,
    };
    let persist = state_tick.has_saved_position.get()
        && saved_monitor.is_some()
        && stored_on_live_display
        && saved_matches_live
        && state_tick.drag_save_due.get().is_none()
        && !gesture_owns_window(state_tick, drag_clock_now());
    let (rect, monitor) = if persist {
        (saved_rect, saved_monitor)
    } else {
        // Not storable, so the reply describes where the window is now: the
        // composer places against this, and a stored origin it has left would
        // put the pill on the wrong display.
        (live_rect.or(saved_rect), live_monitor)
    };
    ipc::send(&OutMessage::PositionChanged {
        report: rust_pill_shared::restore::PositionReport::new(
            persist,
            rect,
            monitor,
            state_tick.saved_display_id.get(),
        ),
    });
}

/// The retained work area as a report rect, or `None` when no placement has been
/// stored yet.
fn saved_work_area_rect(state: &PillState) -> Option<Rect> {
    let area = state.saved_work_area.get();
    if area.width > 0.0 && area.height > 0.0 {
        Some(Rect {
            x: area.x,
            y: area.y,
            width: area.width,
            height: area.height,
        })
    } else {
        None
    }
}

/// Whether the saved pill centre falls inside a work area. X11 supplies the
/// visible pill's offset inside its transparent canvas; other backends can use
/// the rectangle centre. Lower edges are exclusive, so a seam belongs to only
/// one display.
fn saved_pill_centre_inside(rect: &Rect, area: &Rect, offset: Option<(f64, f64)>) -> bool {
    let (offset_x, offset_y) = offset.unwrap_or((rect.width / 2.0, rect.height / 2.0));
    let centre_x = rect.x + offset_x;
    let centre_y = rect.y + offset_y;
    centre_x >= area.x
        && centre_x < area.x + area.width
        && centre_y >= area.y
        && centre_y < area.y + area.height
}

/// The pill's live rectangle in root pixels, from the origin the last move
/// applied, or `None` where the window's origin is not queryable.
fn live_pill_rect(window: &gtk::Window, state: &PillState) -> Option<Rect> {
    if state.backend.get() != Backend::X11 {
        return None;
    }
    let (w, h) = window.size();
    let scale = x11::x11_root_scale(window);
    let (x, y) = state.x11_drag_applied.get();
    if x == UNAPPLIED_ORIGIN {
        // No move has been applied, so the latch holds its sentinel rather than an
        // origin. Reporting that as a rect would name a frame that does not exist.
        return None;
    }
    Some(Rect {
        x: x as f64,
        y: y as f64,
        width: w as f64 * scale,
        height: h as f64 * scale,
    })
}

/// Applies `InMessage::Quit`.
fn on_quit(quit: &Rc<Cell<bool>>) {
    quit.set(true);
}

/// Whether a hold just lost its drag offer without arming a drag.
fn cancelled_hold_needs_cursor_reset(was_pending: bool, state: &PillState) -> bool {
    was_pending
        && !state.long_press_active.get()
        && state.pointer_down.get()
        && !state.dragging.get()
}

/// One frame of the 16 ms loop, as a free function.
///
/// This was the body of a closure registered inside `run`, which is why `run`
/// carried a cyclomatic complexity of 69: the loop's seventeen decisions were
/// counted against the function that merely started it. The handles it used to
/// capture are parameters now, so the frame reads on its own.
///
/// `ControlFlow::Break` ends the loop, which is how a `Quit` message stops it.
fn frame_tick(
    receiver: &Rc<RefCell<Receiver<InMessage>>>,
    state_tick: &Rc<PillState>,
    win_tick: &gtk::Window,
    entry_tick: &gtk::Entry,
    da: &gtk::DrawingArea,
    quit_tick: &Rc<Cell<bool>>,
    backend_tick: Backend,
) -> ControlFlow {
    drain_messages(receiver, state_tick, win_tick, entry_tick, quit_tick);

    if quit_tick.get() {
        return ControlFlow::Break;
    }

    release_pointer_if_button_up(win_tick, state_tick);
    // X11 does not move a window when RandR reconfigures the outputs, so a
    // display disappearing leaves the pill parked over empty root space with
    // nothing painted under it. Watching the arrangement here is what brings
    // it back, and the poll backs up the event because a change can land while
    // the toplevel is unmapped.
    if backend_tick == Backend::X11 {
        poll_display_layout(win_tick, state_tick);
    }
    // Springs and drag share a bounded step; travel gets the real elapsed
    // duration so it can discard a stalled frame instead of inventing speed.
    let elapsed = frame_elapsed();
    let dt_tick = rust_pill_shared::spring::animation_frame_dt(elapsed);
    let was_pending = state_tick.long_press_active.get();
    tick(state_tick, dt_tick);
    if cancelled_hold_needs_cursor_reset(was_pending, state_tick) {
        // This is a window-local cursor, so clearing it cannot change another
        // application's pointer even if the hand left during the pending press.
        release_drag_cursor(win_tick);
    }
    tick_drag_frame(
        win_tick,
        state_tick,
        backend_tick,
        drag_clock_now(),
        dt_tick,
    );
    // A drop the display change held back is written as soon as both holds
    // have passed. The frame loop is the retry: the release is reported once,
    // so nothing else would come back for it.
    if state_tick.drag_save_due.get().is_some() {
        retry_drag_save(win_tick, state_tick);
    }
    tick_hover_frame(state_tick);
    tick_selector_placement(win_tick, state_tick, dt_tick);
    tick_crossing_frame(
        win_tick,
        state_tick,
        dt_tick,
        elapsed,
        state_tick.dragging.get(),
    );

    // Show/hide entry for typing mode
    let is_typing = state_tick.is_typing();
    if is_typing {
        // Recomputed every frame rather than once on show. The window is
        // resized by one message and the state that opens the entry by
        // another, so a size that lands second would otherwise leave the
        // entry sitting at the old geometry.
        let (ox, oy) = state_tick.content_offset();
        let dw = state_tick.draw_width.get();
        let dh = state_tick.draw_height.get();
        let panel_w = PANEL_EXPANDED_WIDTH;
        let panel_x = (dw - panel_w) / 2.0;
        let margin_start = (ox + panel_x + PANEL_CONTENT_SIDE_INSET) as i32;
        let aw = state_tick.alloc_width.get();
        let right_margin = if aw > 0.0 {
            aw - ox - dw
        } else {
            WINDOW_W_TYPING as f64 - ox - dw
        };
        let margin_end =
            (right_margin + (dw - panel_x - panel_w) + PANEL_CONTENT_SIDE_INSET) as i32;
        let ah = state_tick.alloc_height.get();
        let bottom_margin = if ah > 0.0 { ah - oy - dh } else { 0.0 };
        let margin_bottom = (bottom_margin + PANEL_BOTTOM_MARGIN) as i32;
        entry_tick.set_margin_start(margin_start);
        entry_tick.set_margin_end(margin_end);
        entry_tick.set_margin_bottom(margin_bottom);
        entry_tick.set_height_request(PANEL_INPUT_HEIGHT as i32);
    }
    if is_typing && !gtk::prelude::WidgetExt::is_visible(entry_tick) {
        entry_tick.set_visible(true);
        entry_tick.show();
        match backend_tick {
            Backend::LayerShell => {
                layer_shell::set_keyboard_mode(win_tick, layer_shell::KeyboardMode::OnDemand);
                glib::idle_add_local_once({
                    let e = entry_tick.clone();
                    move || {
                        e.grab_focus();
                    }
                });
            }
            Backend::X11 => {
                win_tick.set_accept_focus(true);
                glib::timeout_add_local(Duration::from_millis(100), {
                    let e = entry_tick.clone();
                    let w = win_tick.clone();
                    move || {
                        x11::force_keyboard_focus(&w);
                        e.grab_focus();
                        ControlFlow::Break
                    }
                });
            }
            Backend::PlainWayland => {
                win_tick.set_accept_focus(true);
                glib::idle_add_local_once({
                    let e = entry_tick.clone();
                    move || {
                        e.grab_focus();
                    }
                });
            }
        }
    } else if !is_typing && gtk::prelude::WidgetExt::is_visible(entry_tick) {
        entry_tick.select_region(0, 0);
        entry_tick.set_visible(false);
        entry_tick.hide();
        match backend_tick {
            Backend::LayerShell => {
                layer_shell::set_keyboard_mode(win_tick, layer_shell::KeyboardMode::None);
            }
            _ => {
                win_tick.set_accept_focus(false);
            }
        }
    }

    // One visibility policy for every backend. LayerShell and PlainWayland
    // previously keyed off `phase == Recording` alone, which ignored the
    // user's preference: a pill set to Hidden still appeared while
    // recording, and Persistent never showed when idle.
    let should_show = rust_pill_shared::should_show_pill(
        state_tick.visibility.get().into(),
        state_tick.phase.get() != Phase::Idle,
        rust_pill_shared::answerable_surface_owns(
            state_tick.owns_panel(),
            state_tick.flash_visible.get(),
            state_tick.flash_action.borrow().as_deref(),
            state_tick.flash_reject_action.borrow().as_deref(),
        ),
        state_tick.ring.locate_active(),
        state_tick.flash_visible.get(),
    );
    let was_visible = gtk::prelude::WidgetExt::is_visible(win_tick);
    if should_show {
        win_tick.show();
    } else {
        win_tick.hide();
    }
    if should_show && !was_visible {
        state_tick.redraw.dirty.set(true);
    }

    if let Some(gdk_win) = win_tick.window() {
        input::update_input_region(&gdk_win, state_tick);
    }
    if state_tick.drag_motion.borrow().is_settling() {
        state_tick.redraw.dirty.set(true);
    }
    if state_tick.needs_redraw() {
        state_tick.redraw.dirty.set(false);
        da.queue_draw();
    }
    ControlFlow::Continue
}

/// Records what a finished draw pass actually put on the surface, and decides
/// whether the frame gate still owes a paint.
///
/// Cairo reports failures through the context's sticky `status()`, not by
/// returning them from each call, so a surface that could not be painted arrives
/// here looking exactly like one that was. Only a context that says `Ok` has
/// drawn the frame, and only then may the boundary rig record it: marking a
/// failed frame as painted tells the gate the deformed shape is on screen and
/// suppresses the redraw that would have repaired it, turning a transient
/// surface error into a permanently wrong shape.
///
/// The stale flag is the same question in the other direction. It is set by
/// changes that move no spring -- a tooltip name, a blue tint coming off -- so
/// the motion gate would otherwise never paint them. Consuming it on a failed
/// draw drops that request instead of answering it: the flag is what asks for
/// the frame, so it has to survive until a frame is really on the surface.
///
/// Split out of the `connect_draw` handler so both rules can be tested: it takes
/// the status rather than the context, because a real cairo surface cannot be
/// made to fail on demand -- the error is latched by the backend, so the only
/// stack that produces one is a finished or resized surface, which would test
/// cairo instead of this rule. The handler keeps only the error log and the
/// input-region update, neither of which can be exercised without a window.
fn record_draw_outcome(
    status: Result<(), gtk::cairo::Error>,
    state: &PillState,
) -> Result<(), gtk::cairo::Error> {
    match status {
        Ok(()) => {
            // Input follows the geometry actually drawn, not a later state or a
            // partial frame Cairo rejected. Swap to reuse both allocations.
            std::mem::swap(
                &mut *state.click_regions.borrow_mut(),
                &mut *state.click_regions_staging.borrow_mut(),
            );
            state.presented_content_offset.set(state.content_offset());
            input::capture_presented_input_shape(state);
            state.boundary.borrow().mark_painted();
            state.stale.set(false);
            // Retired here, on the surface, not in the tick that asked for the frame.
            // `note_drawn` is what makes the reduced-motion selector jump stop asking
            // for frames, and the tick used to call it as soon as it had queued the
            // draw. A draw that then failed -- Cairo reports it through this status --
            // retired the jump without painting it, and since the jump may be the only
            // reason the gate was asking, the selector stayed where it was drawn while
            // its input target had already moved. Retiring on success means a failed
            // paint keeps the reason standing and the next tick asks again.
            state.selector_placement.borrow().note_drawn();
            // The owner the regions were staged for is now on the surface.
            state.presented_owner.borrow_mut().publish();
            Ok(())
        }
        Err(error) => {
            // Retry even if this frame was requested only by an animation that
            // has since settled; otherwise the old hit targets can persist.
            state.stale.set(true);
            Err(error)
        }
    }
}

/// The things a signal handler needs to reach. Passed as one value because the
/// alternative is seven positional arguments of which four are clones of the same
/// three widgets.
struct Wiring<'a> {
    window: &'a gtk::Window,
    entry: &'a gtk::Entry,
    drawing_area: &'a gtk::DrawingArea,
    state: &'a Rc<PillState>,
    receiver: &'a Rc<RefCell<Receiver<InMessage>>>,
    backend: Backend,
    quit_flag: &'a Rc<Cell<bool>>,
}

/// The signals that are about text and keys rather than the pointer.
///
/// Split from `wire_events` so neither function holds all thirteen: the pointer
/// half (enter, motion, leave, press, release, scroll) and this one touch disjoint
/// state, and the only thing they shared was being registered in one place.
fn wire_entry_and_keys(wiring: Wiring) {
    let Wiring {
        window,
        entry,
        drawing_area,
        state,
        ..
    } = wiring;
    let state_focus_in = state.clone();
    let entry_focus_in = entry.clone();
    window.connect_focus_in_event(move |_, _| {
        let is_typing = state_focus_in.is_typing();
        if is_typing {
            entry_focus_in.grab_focus();
        }
        glib::Propagation::Proceed
    });

    let state_focus_out = state.clone();
    let entry_focus_out = entry.clone();
    window.connect_focus_out_event(move |_, _| {
        let is_typing = state_focus_out.is_typing();
        if is_typing {
            entry_focus_out.select_region(0, 0);
        }
        glib::Propagation::Proceed
    });

    let state_draw = state.clone();
    let win_draw = window.clone();
    let last_draw_error = Cell::new(None::<Instant>);
    drawing_area.connect_draw(move |_area, cr| {
        draw::draw_all(cr, &state_draw);
        match record_draw_outcome(cr.status(), &state_draw) {
            Ok(()) => {
                // Publish the matching compositor shape immediately, including
                // drag, selector and toast geometry, rather than a tick later.
                if let Some(gdk_win) = win_draw.window() {
                    input::update_input_region(&gdk_win, &state_draw);
                }
            }
            Err(error) => {
                let now = Instant::now();
                if last_draw_error
                    .get()
                    .is_none_or(|last| now.duration_since(last) >= Duration::from_secs(2))
                {
                    eprintln!("pill drawing failed: {error}");
                    last_draw_error.set(Some(now));
                }
            }
        }
        glib::Propagation::Proceed
    });

    let state_entry = state.clone();
    entry.connect_activate(move |e| {
        // Enter submits: an insert decision while a transcript is under
        // review, a message to the assistant otherwise.
        *state_entry.entry_text.borrow_mut() = e.text().to_string();
        if input::submit_entry(&state_entry) {
            e.set_text("");
        }
    });

    let state_entry_changed = state.clone();
    entry.connect_changed(move |e| {
        *state_entry_changed.entry_text.borrow_mut() = e.text().to_string();
    });

    let state_escape = state.clone();
    window.connect_key_press_event(move |_, event| {
        // Escape while a transcript is under review is a cancel decision, the
        // same as on the Windows pill: the desktop is waiting for an answer.
        // The window sees the key before the focused entry does, so this works
        // whether or not the entry holds the keyboard.
        if event.keyval() != gdk::keys::constants::Escape {
            return glib::Propagation::Proceed;
        }
        match state_escape.pending_review_id() {
            Some(review_id) => {
                input::send_review_decision(&review_id, "cancel", None);
                glib::Propagation::Stop
            }
            None => glib::Propagation::Proceed,
        }
    });
}

/// Clear a pin whose release event never arrived.
///
/// A button-release is not guaranteed -- a grab can be broken by another client --
/// but the motion event carries the live button mask, so a stale pin shows up
/// here. The frame tick runs the same check against the pointer device, which
/// covers a missed release with no subsequent motion.
fn clear_pin_if_released(state: &Rc<PillState>, window: &gtk::Window, mask: gdk::ModifierType) {
    // The shared rule answers the raw press latch, so a press on a side control is
    // torn down here too. `clear_pointer_pin` finishes the gesture either way.
    let button_down = mask.contains(gdk::ModifierType::BUTTON1_MASK);
    if rust_pill_shared::interaction::take_missed_release(&state.button_held, button_down) {
        clear_pointer_pin(state, window);
    }
}

/// Whether the pill can be dragged out of the press it is holding: only from
/// the idle body. Typing, a transcript under review and assistant mode all own
/// the surface, and a drag would pull it out from under whatever is waiting for
/// an answer.
///
/// `owns_panel` is the test, not `assistant_active`: a transcript under review
/// owns the panel with no assistant session open, and testing the session left
/// the one surface that is waiting for the user's answer as the one the hand
/// could drag away. `Phase::Idle` does not cover it either -- the review does
/// not change the phase.
pub(crate) fn drag_available(state: &PillState) -> bool {
    state.phase.get() == Phase::Idle && !state.owns_panel()
}

/// Turn the held press into a drag.
///
/// Both ways in come through here: the still hand that completes the hold, and
/// the pushing hand that crosses the drag slop on the first motion event. One
/// function means the two cannot disagree about what arming a drag does.
fn arm_drag(state: &PillState) {
    state.long_press_active.set(false);
    state.long_press_elapsed.set(0.0);
    state.dragging.set(true);
    // A press that was refused and then armed later must not carry the refusal
    // into the gesture: the release would read as a cancelled click. macOS and
    // Windows clear it here too.
    state.drag_cancelled.set(false);
    state.x11_release_persisted.set(false);
    // A save still owed from the previous gesture belongs to a drop the user
    // has already made. Left armed, the frame loop's retry would fire during
    // this drag and store the window while it is moving -- a position nobody
    // chose. The owed drop was for a gesture that is over, and this one will
    // produce its own.
    state.drag_save_due.set(None);
    // The deferred drop goes with the deadline. Left in place, the next settle would
    // write that superseded drop's coordinates instead of the position this drag ends on.
    state.x11_drop_owed.borrow_mut().take();
    // Every drag starts by clearing the "a layout change interrupted this"
    // latch. Without this the latch set during one interrupted drag outlived
    // it and refused every later save, so a pill that once had a display pulled
    // out from under it silently stopped remembering its position at all.
    state.save_guard.borrow_mut().drag_started();
    // Re-read the application window on the next frame. The query is polled on
    // an interval, so without this the first frames of a drag would be shaped by
    // a measurement up to half a second old -- the pill would arrive at a window
    // edge either already pressed into it or still visibly round, at exactly the
    // moment the user is watching it move.
    state.boundary.borrow_mut().invalidate();
    // Confirm the arm with the expanding halo, on the exact frame it fires.
    state.ring.arm();
}

/// A press that travels past the drag slop becomes a drag where it stands.
///
/// The hand that pushes the pill is asking to move it; making it wait out the
/// hold first meant the plain press-and-drag gesture never dragged at all, it
/// only flashed the cancel ring. Movement is the other way into `arm_drag`,
/// not a way out of it.
fn arm_drag_if_moved(state: &Rc<PillState>, mx: f64, my: f64) {
    use rust_pill_shared::HeldPressStep;

    let moved = rust_pill_shared::moved_past_drag_slop(
        (
            state.long_press_start_x.get(),
            state.long_press_start_y.get(),
        ),
        (mx, my),
    );
    if rust_pill_shared::excursion_withdraws_click(
        state.pointer_down.get(),
        state.press_began_on_body.get(),
        state.press_arm.get(),
        moved,
    ) {
        state.drag_cancelled.set(true);
    }
    // Jitter under the slop is not a gesture, so it neither arms nor refuses.
    if !moved {
        return;
    }
    match rust_pill_shared::held_press_step(
        state.long_press_active.get(),
        drag_available(state),
        state.press_arm.get(),
        state.long_press_elapsed.get(),
        0.0,
        moved,
    ) {
        HeldPressStep::Idle | HeldPressStep::Wait { .. } => {}
        HeldPressStep::Arm => arm_drag(state),
        HeldPressStep::Refuse { refuse_click } => cancel_held_press(state, refuse_click),
    }
}

/// Refuse the held press: cancel ring, and a release that is not a click.
///
/// Every path that decides a held press can no longer become a drag runs through
/// here, so the ring and the release decision cannot be set by one and not the
/// other. `refuse_click` comes from [`rust_pill_shared::held_press_step`], which
/// answers it from what the press was offered when it began.
fn cancel_held_press(state: &PillState, refuse_click: bool) {
    state.long_press_active.set(false);
    state.long_press_elapsed.set(0.0);
    if refuse_click {
        state.drag_cancelled.set(true);
        state.cancel_flash.set(CANCEL_FLASH_DURATION);
    }
}

/// While dragging on Wayland, record the newest pointer sample; the frame tick
/// applies it through the shared controller (newest wins, so a burst of motion
/// events coalesces into one move per frame). X11 samples the root pointer on
/// the frame clock instead.
fn record_drag_sample_if_dragging(state: &Rc<PillState>, mx: f64, my: f64) {
    if state.dragging.get() && state.backend.get() != Backend::X11 {
        state.drag_last_x.set(mx);
        state.drag_last_y.set(my);
        state
            .drag_motion
            .borrow_mut()
            .push_sample(mx, my, drag_clock_now());
    }
}

/// Arms a press that landed on the pill's body.
///
/// Called by [`begin_press`] only after the body test passes. The previous press's
/// latches were already cleared there, for every press, so this sets only the state
/// that a body press owns. Split out so the body-press state is a function of its own.
fn arm_body_press(state: &PillState, x: f64, y: f64) {
    state.button_held.set(true);
    state.pointer_down.set(true);
    state.long_press_active.set(true);
    state.long_press_elapsed.set(0.0);
    state.press_feedback.record_press();
    state.press_began_on_body.set(true);
    // Whether this press could have dragged when it began, so the tick that finds the
    // pill undraggable can tell a refused gesture from a click that stops a take.
    state.press_arm.set(rust_pill_shared::PressArm::for_press(
        true,
        drag_available(state),
    ));
    state.long_press_start_x.set(x);
    state.long_press_start_y.set(y);
    state.drag_cursor_x.set(x);
    state.drag_cursor_y.set(y);
    state.drag_last_x.set(x);
    state.drag_last_y.set(y);
}

/// Clears the press latches and the release decision.
///
/// Runs at the top of [`begin_press`] for every press, body or control. A press on a
/// control used to inherit the previous body press's latches; a body release that never
/// reached `finish_release` (the missed-release backstop can end the gesture before GDK
/// dispatches the release) left `press_began_on_body` set, and the next control release
/// then ran the drag-slop test against an unrelated body origin, discarding the click.
/// Windows and macOS clear theirs in `on_wm_lbuttondown` and `mouse_down` for the same
/// reason.
fn clear_press_latches(state: &PillState) {
    state.press_began_on_body.set(false);
    state.press_arm.set(rust_pill_shared::PressArm::NotOnBody);
    // The release decision outlives teardown on purpose. This is the one place it is
    // cleared, and it is cleared for the *new* press: a backstop that ends the gesture
    // before GDK delivers the release has not answered the question the release asks.
    state.release_decided.set(false);
}

/// Applies a press: clears the previous press's latches, handles typing focus, and
/// arms a body press only if the point is on the pill body.
fn begin_press(
    state: &Rc<PillState>,
    entry: &gtk::Entry,
    window: &gtk::Window,
    backend: Backend,
    x: f64,
    y: f64,
) {
    state.drag_cancelled.set(false);
    // Both press latches are cleared at the top, before the body test, and that
    // placement is the fix rather than a tidy-up.
    //
    // They used to be written only in the body branch below, so a press on a control
    // (Pause, the style selector) left whatever the last body press had set. A body
    // release that never reached `finish_release` -- the missed-release backstop polls
    // the live button mask and can clear the gesture between the X server handling the
    // release and GDK dispatching it -- therefore left `press_began_on_body` true, and
    // the next control release ran the drag-slop test against a body origin from an
    // unrelated press. If the two are further apart than the slop, the control click is
    // discarded. Windows and macOS clear theirs in `on_wm_lbuttondown` and `mouse_down`
    // for the same reason; this is the third platform of that fix, not a new one.
    clear_press_latches(state);
    // Set before the body test, so a press on a side control reaches the paint.
    // `pointer_down` below is a body-press latch and stays false for a control,
    // which is why the controls could never show a pressed state.
    state.button_held.set(true);
    if state.is_typing() {
        if backend == Backend::X11 {
            x11::force_keyboard_focus(window);
        }
        entry.grab_focus();
    }
    if !input::is_on_pill_at(state, x, y) {
        return;
    }
    if state.drag_motion.borrow_mut().interrupt_settle() {
        persist_drag_position(window, state);
    }
    arm_body_press(state, x, y);
    state
        .drag_press_offset
        .set(x11::physical_grab_offset((x, y), window.scale_factor()));
    if let Some(gdk_window) = window.window() {
        // The button is the state the hand is named from, and it is set above,
        // so the same call the motion path makes is the right one here: the
        // pill has not armed as a drag yet and the hand still closes on the
        // press.
        input::refresh_drag_cursor(&gdk_window, state, x, y);
    }
}

/// End the gesture and re-probe the pointer now that the button is up.
fn finish_release(state: &Rc<PillState>, window: &gtk::Window, x: f64, y: f64) {
    let was_dragging = if state.release_decided.get() {
        state.release_was_dragging.get()
    } else {
        state.dragging.get()
    };
    // The press origin below is a *body* press origin: `begin_press` records it
    // only after `is_on_pill_at` passes, the same branch that sets
    // `pointer_down`. A press on a control (Pause, the style selector) never
    // writes it, so it would still hold the previous body press or the `(0, 0)`
    // initial value.
    //
    // It is read from the latch, not from `pointer_down`. The missed-release
    // backstop polls the live button mask, so it can see the button up after the X
    // server processed the release but before GDK dispatches it, and it clears
    // `pointer_down` on the way. Reading the live flag here would then say "this was
    // not a body press", which skips the slop test -- and a body flick that travelled
    // past the slop would run the click at its endpoint.
    let began_on_body = if state.release_decided.get() {
        state.release_began_on_body.get()
    } else {
        state.press_began_on_body.get()
    };
    // End the gesture and persist the dropped position (if still dragging)
    // through the shared teardown, so the button-release path and the frame-tick
    // missed-release backstop cannot drift apart.
    clear_pointer_pin(state, window);
    // `was_dragging` alone misses the fast flick: arming happens in the frame
    // tick, so a press that crossed the slop and came up between two ticks never
    // armed and the click would run at the end of a drag. Shared rule, so the
    // three platforms cannot disagree about what a click is.
    if rust_pill_shared::release_is_a_click(
        was_dragging,
        state.drag_cancelled.get(),
        began_on_body,
        (
            state.long_press_start_x.get(),
            state.long_press_start_y.get(),
        ),
        (x, y),
    ) {
        input::handle_click(state, x, y, began_on_body);
    }
    // Hover was pinned for the duration of the gesture; re-probe against the
    // cursor's real position now that the pointer is free. The frame tick
    // applies it (with exit grace), so releasing outside fades out instead of
    // snapping off.
    state
        .hover_probed
        .set(input::is_over_pill_area(state, x, y));
    state.hover_probe_x.set(x);
    state.hover_probe_y.set(y);
    if let Some(gdk_window) = window.window() {
        // The button is already up by the time this runs, so this reopens the
        // hand over the body and drops it in the padding.
        input::refresh_drag_cursor(&gdk_window, state, x, y);
    }
}

/// Everything that reacts to an event on the pill window.
///
/// `run` used to hold this inline: 292 lines registering sixteen GTK signals
/// between the window construction and the first frame, which is why Sonar scored
/// it 102 against a limit of 30. The closures are unchanged; only the borrows
/// they capture moved.
fn wire_events(wiring: Wiring) {
    let Wiring {
        window,
        entry,
        drawing_area,
        state,
        receiver,
        backend,
        ..
    } = wiring;
    window.add_events(
        gdk::EventMask::ENTER_NOTIFY_MASK
            | gdk::EventMask::LEAVE_NOTIFY_MASK
            | gdk::EventMask::POINTER_MOTION_MASK
            | gdk::EventMask::BUTTON_PRESS_MASK
            | gdk::EventMask::BUTTON_RELEASE_MASK
            | gdk::EventMask::FOCUS_CHANGE_MASK
            | gdk::EventMask::KEY_PRESS_MASK
            | gdk::EventMask::SCROLL_MASK
            | gdk::EventMask::SMOOTH_SCROLL_MASK,
    );

    let state_enter = state.clone();
    window.connect_enter_notify_event(move |win, event| {
        let (mx, my) = event.position();
        // Record the probe; the frame tick runs it through the hover-intent
        // controller, so entering the window does not expand the pill until
        // the pointer actually dwells on it.
        state_enter
            .hover_probed
            .set(input::is_over_pill_area(&state_enter, mx, my));
        state_enter.hover_probe_x.set(mx);
        state_enter.hover_probe_y.set(my);
        if let Some(gdk_win) = win.window() {
            input::set_expanded_input_region(&gdk_win, &state_enter);
            // The cursor is named here as well as on motion: a pointer can
            // arrive and then stay still, and the window it left may have been
            // setting the default arrow. Motion alone leaves that until the
            // hand twitches.
            input::refresh_drag_cursor(&gdk_win, &state_enter, mx, my);
        }
        glib::Propagation::Proceed
    });

    let state_motion = state.clone();
    let win_motion = window.clone();
    window.connect_motion_notify_event(move |_, event| {
        let (mx, my) = event.position();
        // A button-release event is not guaranteed to arrive (a grab can be
        // broken by another client). The motion event carries the live button
        // mask, so clear a stale pin before reading it. The frame tick runs the
        // same check against the pointer device, which covers a missed release
        // with no subsequent motion.
        clear_pin_if_released(&state_motion, &win_motion, event.state());

        // Record the probe; the frame tick runs it through the hover-intent
        // controller (dwell to arm, grace to exit, pin while held), so bursts
        // of motion coalesce into one hover decision per frame.
        state_motion
            .hover_probed
            .set(input::is_over_pill_area(&state_motion, mx, my));
        state_motion.hover_probe_x.set(mx);
        state_motion.hover_probe_y.set(my);

        // The input shape is padded past the body for hover, so the cursor is
        // named from the pointer every time it moves rather than set once on
        // the window: a hand in the padding would sit over transparent canvas.
        if let Some(gdk_win) = win_motion.window() {
            input::refresh_drag_cursor(&gdk_win, &state_motion, mx, my);
        }

        arm_drag_if_moved(&state_motion, mx, my);

        // While dragging on Wayland, record the newest pointer sample; the frame
        // tick applies it through the shared controller (newest wins, so a
        // burst of motion events coalesces into one move per frame). X11
        // samples the root pointer on the frame clock instead.
        record_drag_sample_if_dragging(&state_motion, mx, my);

        glib::Propagation::Proceed
    });

    let state_leave = state.clone();
    window.connect_leave_notify_event(move |_, event| {
        // Dragging the pill drags its window out from under the pointer, so
        // mid-gesture crossings are an artefact, not the user leaving.
        if event.mode() == gdk::CrossingMode::Normal && !state_leave.pointer_down.get() {
            // The pointer left for real; the tick's exit grace still applies,
            // so a leave immediately followed by a re-enter does not flicker.
            state_leave.hover_probed.set(false);
        }
        glib::Propagation::Proceed
    });

    let state_press = state.clone();
    let entry_press = entry.clone();
    let win_press = window.clone();
    let backend_press = backend;
    window.connect_button_press_event(move |_, event| {
        let (x, y) = event.position();
        begin_press(&state_press, &entry_press, &win_press, backend_press, x, y);
        glib::Propagation::Proceed
    });

    {
        let win_ep = window.clone();
        let backend_ep = backend;
        entry.connect_button_press_event(move |e, _| {
            if backend_ep == Backend::X11 {
                x11::force_keyboard_focus(&win_ep);
            }
            e.grab_focus();
            glib::Propagation::Proceed
        });
    }

    let state_click = state.clone();
    let win_click = window.clone();
    let last_click: Rc<Cell<Option<Instant>>> = Rc::new(Cell::new(None));
    window.connect_button_release_event(move |_, event| {
        let now = Instant::now();
        if let Some(prev) = last_click.get() {
            if now.duration_since(prev) < Duration::from_millis(150) {
                return glib::Propagation::Proceed;
            }
        }
        last_click.set(Some(now));
        let (x, y) = event.position();
        finish_release(&state_click, &win_click, x, y);
        glib::Propagation::Proceed
    });

    let state_scroll = state.clone();
    window.connect_scroll_event(move |_, event| {
        input::handle_scroll(&state_scroll, event);
        glib::Propagation::Proceed
    });

    // `frame_tick` takes borrowed handles, so these are the owned ones the
    // timeout keeps alive. `receiver` and `quit_flag` are already owned by `run`.
    let state_tick = state.clone();
    let da = drawing_area.clone();
    let win_tick = window.clone();
    let entry_tick = entry.clone();
    let receiver_tick = receiver.clone();
    let quit_tick = wiring.quit_flag.clone();
    let backend_tick = backend;
    glib::timeout_add_local(Duration::from_millis(16), move || {
        frame_tick(
            &receiver_tick,
            &state_tick,
            &win_tick,
            &entry_tick,
            &da,
            &quit_tick,
            backend_tick,
        )
    });

    wire_entry_and_keys(wiring);
}

/// The pill's initial state.
///
/// This was a 120-line literal inside `run`. A literal is not testable -- there
/// is no way to construct the at-rest state without also building a window and a
/// GDK display -- and it buried `run`'s own logic under field initialisation.
fn initial_state(backend: Backend, restored_position: Option<ParkedWindow>) -> Rc<PillState> {
    Rc::new(PillState {
        indicator: crate::state::DictationIndicator::default(),
        ring: rust_pill_shared::RingState::new(),
        press_feedback: rust_pill_shared::PressFeedback::new(),
        visibility: Cell::new(Visibility::WhileActive),
        window_mode: Cell::new(WindowMode::Dictation),
        draw_width: Cell::new(DICTATION_WINDOW_WIDTH as f64),
        draw_height: Cell::new(DICTATION_WINDOW_HEIGHT as f64),
        draw_w_velocity: Cell::new(0.0),
        draw_h_velocity: Cell::new(0.0),
        assistant_active: Cell::new(false),
        assistant_input_mode: RefCell::new("voice".to_string()),
        assistant_compact: Cell::new(true),
        assistant_conversation_id: RefCell::new(None),
        assistant_user_prompt: RefCell::new(None),
        assistant_messages: RefCell::new(Vec::new()),
        assistant_streaming: RefCell::new(None),
        assistant_permissions: RefCell::new(Vec::new()),
        assistant_review: RefCell::new(None),
        panel_open_t: Cell::new(0.0),
        panel_open_velocity: Cell::new(0.0),
        kb_button_t: Cell::new(0.0),
        kb_button_velocity: Cell::new(0.0),
        shimmer_phase: Cell::new(0.0),
        scroll_offset: Cell::new(0.0),
        content_height: Cell::new(0.0),
        viewport_height: Cell::new(0.0),
        should_stick: Cell::new(true),
        click_regions: RefCell::new(Vec::new()),
        click_regions_staging: RefCell::new(Vec::new()),
        presented_content_offset: Cell::new((0.0, 0.0)),
        presented_input_shape: RefCell::new(None),
        applied_input_shape: RefCell::new(None),
        empty_input_shape: gtk::cairo::Region::create(),
        entry_text: RefCell::default(),
        pause_t: Cell::new(0.0),
        pause_velocity: Cell::new(0.0),
        cancel_t: Cell::new(0.0),
        cancel_velocity: Cell::new(0.0),
        flash_message: RefCell::default(),
        flash_visible: Cell::new(false),
        flash_t: Cell::new(0.0),
        flash_velocity: Cell::new(0.0),
        flash_timer: Cell::new(0.0),
        flash_is_error: Cell::new(false),
        flash_action: RefCell::new(None),
        flash_action_label: RefCell::new(None),
        flash_reject_action: RefCell::new(None),
        flash_reject_action_label: RefCell::new(None),
        flash_generation: Cell::new(0),
        fireworks_active: Cell::new(false),
        fireworks_elapsed: Cell::new(0.0),
        fireworks_next_launch: Cell::new(0),
        fireworks_rockets: RefCell::new(Vec::new()),
        flame_active: Cell::new(false),
        flame_elapsed: Cell::new(0.0),
        flame_tongues: RefCell::new(Vec::new()),
        flash_blue_active: Cell::new(false),
        flash_blue_elapsed: Cell::new(0.0),
        stale: Cell::new(false),
        presented_owner: RefCell::new(Default::default()),
        transcript_text: RefCell::default(),
        transcript_time_since_update: Cell::new(0.0),
        transcript_opacity: Cell::new(0.0),
        transcript_has_message: Cell::new(false),
        long_press_active: Cell::new(false),
        long_press_elapsed: Cell::new(0.0),
        long_press_start_x: Cell::new(0.0),
        long_press_start_y: Cell::new(0.0),
        dragging: Cell::new(false),
        drag_cancelled: Cell::new(false),
        inflate_t: Cell::new(0.0),
        inflate_velocity: Cell::new(0.0),
        drag_label_t: Cell::new(0.0),
        drag_label_velocity: Cell::new(0.0),
        pointer_down: Cell::new(false),
        button_held: Cell::new(false),
        press_began_on_body: Cell::new(false),
        release_began_on_body: Cell::new(false),
        release_was_dragging: Cell::new(false),
        release_decided: Cell::new(false),
        press_arm: Cell::new(rust_pill_shared::PressArm::NotOnBody),
        ring_points: RefCell::new(Vec::new()),
        drag_cursor_x: Cell::new(0.0),
        drag_cursor_y: Cell::new(0.0),
        drag_press_offset: Cell::new((0.0, 0.0)),
        drag_motion: RefCell::new(rust_pill_shared::drag::DragController::new()),
        drag_neighbors: RefCell::new(rust_pill_shared::edge::NeighborBuffer::default()),
        drag_last_x: Cell::new(0.0),
        drag_last_y: Cell::new(0.0),
        hover_intent: RefCell::new(rust_pill_shared::hover::HoverIntent::new()),
        selector_placement: RefCell::new(rust_pill_shared::placement::SelectorPlacement::new()),
        crossing: RefCell::new(rust_pill_shared::deform::CrossingDeform::new()),
        boundary: RefCell::new(rust_pill_shared::boundary::BoundaryRig::new()),
        boundary_window: std::cell::Cell::new(rust_pill_shared::boundary::WindowContact::NONE),
        parked_edge_mask: std::cell::Cell::new(rust_pill_shared::edge::EdgeMask::ALL),
        parked_work: std::cell::Cell::new(None),
        hover_probed: Cell::new(false),
        hover_probe_x: Cell::new(0.0),
        hover_probe_y: Cell::new(0.0),
        has_saved_position: Cell::new(false),
        saved_display_id: Cell::new(None),
        saved_work_area: Cell::new(restored_position.map_or_else(
            || rust_pill_shared::edge::MonitorRect::without_id(0.0, 0.0, 0.0, 0.0),
            |parked| parked.display,
        )),
        save_guard: RefCell::new(rust_pill_shared::layout::SaveGuard::new()),
        layout_poll: RefCell::new(rust_pill_shared::layout::LayoutPoll::new()),
        saved_x: Cell::new(0.0),
        saved_y: Cell::new(0.0),
        restored_position: Cell::new(restored_position),
        x11_release_persisted: Cell::new(false),
        drag_save_due: Cell::new(None),
        x11_drop_owed: RefCell::new(None),
        x11_drag_applied: Cell::new((UNAPPLIED_ORIGIN, UNAPPLIED_ORIGIN)),
        x11_drag_requested: Cell::new((f64::NAN, f64::NAN)),
        anchor: Cell::new(rust_pill_shared::layout::Anchor::LaunchAtCursor),
        drag_draw_offset_x: Cell::new(0.0),
        drag_draw_offset_y: Cell::new(0.0),
        cancel_flash: Cell::new(0.0),
        alloc_width: Cell::new(0.0),
        alloc_height: Cell::new(0.0),
        backend: Cell::new(backend),
    })
}

/// Which windowing protocol the pill has to speak.
fn detect_backend() -> Backend {
    if layer_shell::is_supported() {
        return Backend::LayerShell;
    }
    let display = gdk::Display::default().expect("display");
    if display.type_().name() == "GdkX11Display" {
        Backend::X11
    } else {
        Backend::PlainWayland
    }
}

/// X11 keeps room for the below selector slot under the pill, so a side flip
/// animates inside space that is already there. LayerShell is bottom anchored (a
/// taller surface would lift the pill) and PlainWayland is fullscreen, so both
/// keep the typing size. X11 content and parking math exclude these reserved
/// rows, preserving the visible pill and entry origin.
fn pill_window_height(backend: Backend) -> i32 {
    if backend == Backend::X11 {
        WINDOW_H_TYPING + rust_pill_shared::placement::below_slot_extra(TOOLTIP_HEIGHT) as i32
    } else {
        WINDOW_H_TYPING
    }
}

/// The toplevel, with the backend's own window hints already applied.
///
/// `run` used to open with sixty lines of window class, transparent visual,
/// per-backend hints and the stylesheet before it registered a single signal.
fn build_pill_window(
    backend: Backend,
    window_h: i32,
) -> (gtk::Window, gtk::Overlay, gtk::DrawingArea) {
    let window = gtk::Window::new(gtk::WindowType::Toplevel);
    if backend != Backend::PlainWayland {
        window.set_default_size(WINDOW_W_TYPING, window_h);
    }
    window.set_decorated(false);
    window.set_app_paintable(true);

    let screen: gdk::Screen = gtk::prelude::WidgetExt::screen(&window).expect("screen");
    if let Some(visual) = screen.rgba_visual() {
        window.set_visual(Some(&visual));
    }

    match backend {
        Backend::LayerShell => {
            layer_shell::init_layer_shell(&window);
            layer_shell::set_layer(&window, layer_shell::Layer::Overlay);
            layer_shell::set_anchor(&window, layer_shell::Edge::Bottom, true);
            layer_shell::set_margin(&window, layer_shell::Edge::Bottom, MARGIN_BOTTOM);
            layer_shell::set_keyboard_mode(&window, layer_shell::KeyboardMode::None);
            layer_shell::set_exclusive_zone(&window, 0);
            layer_shell::set_namespace(&window, c"mausvoice-pill");
        }
        Backend::X11 => {}
        Backend::PlainWayland => {
            window.set_type_hint(gdk::WindowTypeHint::Dock);
            window.set_keep_above(true);
            window.set_accept_focus(false);
            window.maximize();
        }
    }

    let css = gtk::CssProvider::new();
    let _ = css.load_from_data(
        b"window { background: transparent; }
          entry { background: transparent; border: none; color: rgba(255,255,255,0.92); }
          entry:focus { box-shadow: none; outline: none; }",
    );
    if let Some(screen) = gdk::Screen::default() {
        gtk::StyleContext::add_provider_for_screen(
            &screen,
            &css,
            gtk::STYLE_PROVIDER_PRIORITY_APPLICATION,
        );
    }

    let overlay_widget = gtk::Overlay::new();
    let drawing_area = gtk::DrawingArea::new();
    if backend != Backend::PlainWayland {
        drawing_area.set_size_request(WINDOW_W_TYPING, window_h);
    }
    overlay_widget.add(&drawing_area);
    (window, overlay_widget, drawing_area)
}

/// Keep the overlay homed on a live monitor.
///
/// LayerShell positions the surface, so a disconnected output leaves the pill on
/// nothing. This is the only place that answers "which monitor", and it has to be
/// a poll: the arrangements are not all events, and a change can land while the
/// toplevel is unmapped.
fn start_display_poll(window: &gtk::Window, state: &Rc<PillState>, quit_flag: &Rc<Cell<bool>>) {
    let window_ref = window.clone();
    let quit_monitor = quit_flag.clone();
    let state_monitor = state.clone();
    // Which output the pill was homed on, and the geometry it had at the time.
    // The identity is what answers "is it still there"; the geometry only exists
    // so a resize can re-home within the same output instead of being mistaken
    // for its disappearance.
    type Homed = (gdk::Monitor, (i32, i32, i32, i32));
    let homed: Rc<RefCell<Option<Homed>>> = Rc::new(RefCell::new(None));
    glib::timeout_add_local(Duration::from_millis(100), move || {
        if quit_monitor.get() {
            return ControlFlow::Break;
        }
        let display = match gdk::Display::default() {
            Some(d) => d,
            None => return ControlFlow::Continue,
        };
        // Only re-home the overlay to the pointer's monitor for the FIRST
        // placement or while the user is actively dragging across screens.
        // Chasing the pointer the rest of the time is what made the pinned pill
        // hop displays whenever the cursor crossed an edge.
        //
        // "Still connected" is asked of the monitor itself, not of its geometry.
        // Geometry was the older test, and it reads a resize or a rearrange as a
        // disconnection: the stored rectangle stops matching every connected
        // monitor, so a pill parked on the screen the user just resized was
        // yanked onto the pointer's screen. An output keeps its identity across
        // both, so that is what gets remembered.
        let placed_once = homed.borrow().is_some();
        let still_connected = {
            let homed = homed.borrow();
            match *homed {
                Some((ref monitor, _)) => {
                    (0..display.n_monitors()).any(|i| display.monitor(i).as_ref() == Some(monitor))
                }
                None => false,
            }
        };
        // A reset with the "cursor" strategy forces one re-home pass onto
        // the pointer's monitor; the strategy is consumed once applied.
        let reset_to_cursor =
            !state_monitor.dragging.get() && state_monitor.anchor.get().follows_pointer();
        if placed_once && !state_monitor.dragging.get() && !reset_to_cursor && still_connected {
            // Still on the same output, so the pointer has no say here. A resize
            // or a rearrange does change the geometry, though, and the surface
            // has to be told: re-homing within this monitor is not chasing the
            // cursor, it is keeping up with the screen the pill already lives on.
            let resized = {
                let homed = homed.borrow();
                match *homed {
                    Some((ref monitor, geom)) => {
                        let g = monitor.geometry();
                        ((g.x(), g.y(), g.width(), g.height()) != geom)
                            .then(|| (monitor.clone(), (g.x(), g.y(), g.width(), g.height())))
                    }
                    None => None,
                }
            };
            if let Some((monitor, geom)) = resized {
                homed.borrow_mut().replace((monitor.clone(), geom));
                layer_shell::set_monitor(&window_ref, &monitor);
            }
            return ControlFlow::Continue;
        }
        let seat = match display.default_seat() {
            Some(s) => s,
            None => return ControlFlow::Continue,
        };
        let pointer = match seat.pointer() {
            Some(p) => p,
            None => return ControlFlow::Continue,
        };
        let (_, x, y) = pointer.position();
        // If the pointer itself sits on dead/missing output hardware, fall
        // back to the primary monitor so the pill always has a home.
        let monitor = display
            .monitor_at_point(x, y)
            .or_else(|| display.primary_monitor())
            .or_else(|| display.monitor(0));
        if let Some(monitor) = monitor {
            let g = monitor.geometry();
            let new_geom = (g.x(), g.y(), g.width(), g.height());
            let unchanged = homed
                .borrow()
                .as_ref()
                .is_some_and(|(stored, geom)| *stored == monitor && *geom == new_geom);
            if !unchanged {
                homed.borrow_mut().replace((monitor.clone(), new_geom));
                layer_shell::set_monitor(&window_ref, &monitor);
            }
            if reset_to_cursor {
                // Consumed once applied, so the pill is homed once rather than
                // chased by the timer.
                state_monitor
                    .anchor
                    .set(rust_pill_shared::layout::Anchor::ResetAtCurrent);
            }
        }
        ControlFlow::Continue
    });
}

/// Runs the GTK pill: picks the display backend, creates the frameless
/// window, and drives the message/event loop until a quit message arrives.
pub fn run(receiver: Receiver<InMessage>, restored_position: Option<ParkedWindow>) {
    let backend = detect_backend();

    let window_h = pill_window_height(backend);
    let (window, overlay_widget, drawing_area) = build_pill_window(backend, window_h);

    let entry = gtk::Entry::new();
    // Kept so a send can empty the widget from anywhere, the way the Windows pill reaches
    // its Edit control. `connect_activate` closes over its own clone; the Send-button click
    // is handled in `input.rs`, which has no widget.
    ENTRY.with(|slot| *slot.borrow_mut() = Some(entry.clone()));
    entry.set_placeholder_text(Some("Type a message..."));
    entry.set_has_frame(false);
    entry.set_halign(gtk::Align::Fill);
    entry.set_valign(gtk::Align::End);
    entry.set_visible(false);
    entry.set_no_show_all(true);
    overlay_widget.add_overlay(&entry);

    window.add(&overlay_widget);

    let state = initial_state(backend, restored_position);
    // The flag is shared by the message handler, the frame loop and the display
    // poll; whichever sees `Quit` first sets it and the others stop.
    let quit_flag = Rc::new(Cell::new(false));
    let receiver = Rc::new(RefCell::new(receiver));

    let state_realize = state.clone();
    window.connect_realize(move |window| {
        // A new native surface does not inherit the previous surface's cache.
        state_realize.applied_input_shape.borrow_mut().take();
        if backend == Backend::X11 {
            input::forget_drag_cursor();
            x11::setup_x11_window(window, state_realize.clone());
            seed_layout_baseline(window, &state_realize);
        }
    });
    let state_map = state.clone();
    window.connect_map_event(move |window, _| {
        // A compositor may recreate its surface on map even when GTK keeps the
        // same window object. Force the current region to be submitted again.
        state_map.applied_input_shape.borrow_mut().take();
        if let Some(gdk_window) = window.window() {
            input::update_input_region(&gdk_window, &state_map);
        }
        if backend == Backend::X11 {
            // A window manager may replace the pre-map position during placement.
            let (x, y) = state_map.x11_drag_applied.get();
            if x != UNAPPLIED_ORIGIN {
                x11::move_toplevel(window, x, y);
            }
        }
        glib::Propagation::Proceed
    });

    let state_alloc = state.clone();
    window.connect_size_allocate(move |_, alloc| {
        state_alloc.alloc_width.set(alloc.width() as f64);
        state_alloc.alloc_height.set(alloc.height() as f64);
    });

    wire_events(Wiring {
        window: &window,
        entry: &entry,
        drawing_area: &drawing_area,
        state: &state,
        receiver: &receiver,
        backend,
        quit_flag: &quit_flag,
    });

    window.show_all();
    entry.hide();
    ipc::send(&OutMessage::Ready);

    if backend == Backend::LayerShell {
        start_display_poll(&window, &state, &quit_flag);
    }

    let main_loop = glib::MainLoop::new(None, false);
    let ml = main_loop.clone();
    let _quit_watch = glib::timeout_add_local(Duration::from_millis(100), move || {
        if quit_flag.get() {
            ml.quit();
            return ControlFlow::Break;
        }
        ControlFlow::Continue
    });
    main_loop.run();
}

/// Builds the pill window rect and the work area of the monitor it lives on,
/// for the desktop to anchor the composer next to the real pill. Both rects
/// are reported in physical pixels: the desktop compares them against each
/// other and positions the composer via Tauri, which on X11 also works in
/// physical pixels. On X11 the pill has a true saved position, so both are
/// reported; on Wayland (where the layer-shell compositor owns placement and
/// there is no queryable absolute position) only the monitor is reported and
/// the rect is omitted.
pub(crate) fn pill_geometry(
    window: &gtk::Window,
    state: &PillState,
) -> (Option<Rect>, Option<Rect>) {
    let (w, h) = window.size();
    let scale = x11::x11_root_scale(window);
    let monitor = pill_monitor(window, state);
    let monitor_rect = monitor.map(|m| {
        let workarea = m.workarea();
        let monitor_scale = m.scale_factor() as f64;
        if state.backend.get() == Backend::X11 {
            // GTK 3 X11 uses a screen-wide scale shared by the toplevel and
            // every monitor rectangle, so all root-space conversions use it.
            logical_rect_to_physical(&workarea, scale)
        } else {
            // Wayland has no queryable root position. Keep its existing
            // compositor-layout origin and scaled extent for the monitor-only
            // geometry sent to the composer.
            Rect {
                x: workarea.x() as f64,
                y: workarea.y() as f64,
                width: workarea.width() as f64 * monitor_scale,
                height: workarea.height() as f64 * monitor_scale,
            }
        }
    });
    let rect = if state.has_saved_position.get() && state.backend.get() == Backend::X11 {
        Some(Rect {
            x: state.saved_x.get(),
            y: state.saved_y.get(),
            width: w as f64 * scale,
            height: h as f64 * scale,
        })
    } else {
        None
    };
    (rect, monitor_rect)
}

/// Converts GDK's application-pixel monitor rectangle into X11 root pixels.
pub(crate) fn logical_rect_to_physical(g: &gdk::Rectangle, scale: f64) -> Rect {
    Rect {
        x: g.x() as f64 * scale,
        y: g.y() as f64 * scale,
        width: g.width() as f64 * scale,
        height: g.height() as f64 * scale,
    }
}

/// The visible work areas of every connected monitor, each with its token, plus
/// the root scale their coordinates are in.
///
/// `None` when the display reports no monitors, which happens briefly while X
/// reconfigures outputs. A caller must read that as "nothing to act on", not as
/// "the pill's monitor was unplugged".
fn monitor_areas(
    display: &gdk::Display,
    scale: f64,
) -> Option<Vec<rust_pill_shared::edge::MonitorRect>> {
    // The rectangle and the token are both built by x11.rs, so the work area a
    // restore resolves against and the one a reconcile resolves against cannot
    // disagree about which monitor is which.
    let areas: Vec<_> = (0..display.n_monitors().max(0))
        .filter_map(|index| display.monitor(index))
        .map(|monitor| crate::x11::work_area_rect(&monitor, scale))
        .collect();
    (!areas.is_empty()).then_some(areas)
}

/// Whether a drag, its settle, or a still-running hold owns the window right
/// now.
///
/// Reconciliation can move the window in the middle of a gesture, and the frame
/// it lands on is the layout's choice rather than the user's. The move still
/// happens, but it must not be recorded or published as a saved position.
fn gesture_owns_window(state: &PillState, now: f64) -> bool {
    state.dragging.get()
        || state.drag_motion.borrow().is_settling()
        || state.save_guard.borrow().drag_hold_active(now)
}

/// Reconcile the pill's toplevel against the monitors connected right now.
///
/// An X11 window does not get moved by the server when RandR changes, which
/// sounds like an advantage and is not: the window simply stays at its root
/// coordinates, so if the monitor that used to be there is gone the window is now
/// in dead space with nothing painted under it, still running and still
/// invisible. Then the next release settle stores that stranded origin.
///
/// So the same three steps run here as on the other platforms: hold saves until
/// the layout settles, resolve the position against the new layout, and adopt the
/// resolved origin so the stored record follows the pill.
fn reconcile_display_layout(
    window: &gtk::Window,
    state: &PillState,
    areas: &[rust_pill_shared::edge::MonitorRect],
) -> bool {
    if state.backend.get() != Backend::X11 {
        // Wayland has no queryable absolute position, so there is nothing to
        // reconcile: the compositor owns placement outright.
        return true;
    }
    let now = drag_clock_now();
    state.save_guard.borrow_mut().layout_changed(now);
    if state.dragging.get() {
        // A drag held across the change cannot be saved when it ends: the frame
        // it would record is the one the X server left the window at.
        state
            .save_guard
            .borrow_mut()
            .layout_changed_during_drag(now);
    }
    let scale = x11::x11_root_scale(window);
    let (alloc_w, alloc_h) = window.size();
    let window_w = alloc_w as f64 * scale;
    let window_h = alloc_h as f64 * scale;
    if window_w <= 0.0 || window_h <= 0.0 {
        // The toplevel has not been sized yet, so there is no footprint to
        // reconcile. Reported as unhandled so the poll retries the same change
        // instead of committing the signature and never looking again.
        return false;
    }
    // The pill sits centred and bottom-anchored inside its transparent
    // toplevel, so the window origin has to be derived from where the pill is
    // drawn rather than read off the surface.
    let (offset_x, offset_y, pill_w, pill_h) =
        crate::draw::pill_position(state, state.draw_width.get(), state.draw_height.get());
    let (content_x, content_y) = state.content_offset();
    let footprint_offset = (
        (content_x + offset_x) * scale,
        (content_y + offset_y) * scale,
    );
    let footprint_size = (pill_w * scale, pill_h * scale);

    // Where the pill actually is. `saved_x`/`saved_y` are only the stored record,
    // and a reset or a forget deliberately leaves them holding the previous
    // position: reconciling against them would re-save a position the user just
    // cleared, on a display the window may no longer be on at all. The applied
    // origin is what the window was last moved to, so it is the honest answer --
    // including after `ForgetPosition`, which drops the record without moving the
    // window, and which must not be undone by the idle timer below re-deriving a
    // default corner from a latch that reads as "never placed".
    let (origin_x, origin_y) = state.x11_drag_applied.get();
    let (origin_x, origin_y) = (origin_x as f64, origin_y as f64);
    if is_unapplied(origin_x, origin_y) {
        // Nothing has been applied yet, so there is no window to reconcile.
        // The sentinel is the only negative value the latch can hold: testing
        // "both negative" treated a window parked on a monitor to the left of the
        // primary one, above it, or both, as never having been moved at all, so
        // unplugging that display left the pill with nowhere to reconcile from.
        return true;
    }
    // Describe the display the pill is on: named when possible, else whichever
    // monitor contains the pill's centre, else the nearest one. Containment alone
    // fails at a shared edge and in the notch between two displays of different
    // heights, and that "nowhere" answer used to be replaced with a rectangle
    // built from the stale stored origin.
    let footprint_centre = (
        origin_x + footprint_offset.0 + footprint_size.0 / 2.0,
        origin_y + footprint_offset.1 + footprint_size.1 / 2.0,
    );
    let Some(parked) = rust_pill_shared::layout::describe_parked(
        areas,
        (origin_x, origin_y),
        (window_w, window_h),
        footprint_centre,
        state.saved_display_id.get(),
        Some(state.saved_work_area.get()),
    ) else {
        return false;
    };

    let relocation = rust_pill_shared::layout::reconcile(
        parked,
        areas,
        (window_w, window_h),
        |_work, _window| (footprint_offset, footprint_size),
        |work, _window| footprint_bounds_for(work, footprint_offset, footprint_size),
    );

    match relocation {
        rust_pill_shared::layout::Relocation::Keep => {
            // A work area can change under a pill that stays inside it, and the
            // retained rectangle is what the next disconnect measures the
            // carry-over fraction against. Refresh it even when the origin did
            // not move, and publish, because the desktop keeps the last report.
            // A drop whose save is still owed is the record that has to reach the
            // store, and refreshing the retained area first pairs that drop with a
            // work area it was not dropped in. The retry writes the drop with its
            // own retained area, and the next poll reconciles from what it stored.
            // The retained metadata has to describe the saved origin. A deferred
            // drop can commit on the display it was made on while reconciliation
            // has already moved the window elsewhere, and refreshing from the
            // live footprint would then pair that origin with this display's area
            // and id. Waiting until the two agree keeps the record whole.
            let saved_matches_live = (origin_x - state.saved_x.get()).abs() < 0.5
                && (origin_y - state.saved_y.get()).abs() < 0.5;
            if state.has_saved_position.get()
                && saved_matches_live
                && state.drag_save_due.get().is_none()
                && !gesture_owns_window(state, now)
            {
                let area = rust_pill_shared::layout::work_area_of(areas, footprint_centre)
                    .unwrap_or(parked.display);
                let display = rust_pill_shared::layout::display_id_of(areas, footprint_centre);
                if !state.saved_work_area.get().same_geometry(area)
                    || state.saved_display_id.get() != display
                {
                    state.saved_work_area.set(area);
                    state.saved_display_id.set(display);
                    publish_saved_geometry(window, state);
                }
            }
        }
        rust_pill_shared::layout::Relocation::Stranded => {
            // Nowhere to move it to. Leaving it keeps the stored position.
        }
        rust_pill_shared::layout::Relocation::Move { x, y } => {
            x11::move_toplevel(window, x.round() as i32, y.round() as i32);
            // Record the origin this move applied, before anything can return.
            //
            // The latch is what the rest of the file reads as "where the window
            // is": `x11_pill_center` builds the seam and crossing points from it,
            // the selector headroom reads its Y, and `publish_saved_geometry`
            // derives the monitor from it. `move_toplevel` only calls `XMoveWindow`
            // and cannot update it, so without this the pill keeps being described
            // at its pre-relocation origin and the record published below can name a
            // display the window has already left.
            state
                .x11_drag_applied
                .set((x.round() as i32, y.round() as i32));
            // A forget or a reset leaves the pill deliberately unsaved: the move
            // still has to happen, but it must not write the row back.
            //
            // Nor is a mid-gesture frame a saved position. The move itself is
            // still applied, because a pill left in dead space is worse than one
            // that moves under the pointer, but the origin it lands on is the
            // frame the layout forced, not a drop the user made. Publishing it
            // would replace the last completed drop before release, and the
            // release writes the drop through the guarded writer below.
            if !state.has_saved_position.get()
                || state.drag_save_due.get().is_some()
                || gesture_owns_window(state, now)
            {
                return true;
            }
            state.saved_x.set(x.round());
            state.saved_y.set(y.round());
            state.has_saved_position.set(true);
            // Nearest when containment fails, so a pill parked at a shared edge
            // still records the display it is meant to be on instead of losing the
            // identity and downgrading every later save to geometry matching.
            let reconciled_centre = (
                x.round() + footprint_offset.0 + footprint_size.0 / 2.0,
                y.round() + footprint_offset.1 + footprint_size.1 / 2.0,
            );
            state
                .saved_display_id
                .set(rust_pill_shared::layout::display_id_of(
                    areas,
                    reconciled_centre,
                ));
            let sampled_area = rust_pill_shared::layout::work_area_of(areas, reconciled_centre);
            if let Some(area) = sampled_area {
                state.saved_work_area.set(area);
            }
            // The move was the pill's, not a drag, so it does not go through the
            // save guard: this position is the only place the pill can be, and
            // storing it is what stops the next launch restoring a stranded
            // origin.
            publish_geometry(window, state, sampled_area);
        }
    }
    true
}

/// Clamp bounds for the pill's visible footprint inside a work area.
fn footprint_bounds_for(
    work: rust_pill_shared::edge::MonitorRect,
    offset: (f64, f64),
    size: (f64, f64),
) -> rust_pill_shared::drag::DragBounds {
    rust_pill_shared::restore::footprint_bounds(work, offset, size)
}

/// Reconcile if the display arrangement changed and no event said so.
fn poll_display_layout(window: &gtk::Window, state: &PillState) {
    if state.backend.get() != Backend::X11 {
        return;
    }
    let now = drag_clock_now();
    // Check the interval before enumerating: `monitor_areas` walks the X server
    // every frame otherwise, only for `observe` to discard the result inside the
    // interval.
    if !state.layout_poll.borrow().is_due(now) {
        return;
    }
    let display = window.display();
    let scale = x11::x11_root_scale(window);
    // A failed enumeration is not an arrangement with no displays, so it must not
    // be observed: doing so would commit a signature nothing reconciled against.
    let Some(areas) = monitor_areas(&display, scale) else {
        return;
    };
    let previous = state.layout_poll.borrow().signature();
    let outcome = state
        .layout_poll
        .borrow_mut()
        .observe(now, rust_pill_shared::layout::layout_signature(&areas));
    if outcome == rust_pill_shared::layout::PollOutcome::Changed
        && !reconcile_display_layout(window, state, &areas)
    {
        // Reconciling against this snapshot was impossible, so the change is not
        // handled. Left committed, the next poll would compare equal and the pill
        // would never be looked at again.
        state.layout_poll.borrow_mut().defer(previous);
    }
}

/// Record the arrangement the pill was placed against, before the first poll.
///
/// A fresh poll treats its first observation as the baseline and reconciles
/// nothing, so an output removed between the placement and that first sample would
/// be absorbed into the baseline instead of reconciled, leaving the pill parked
/// over empty root space. Seeding at realize makes the first poll compare against
/// the arrangement the pill was actually placed on, so a removal in that window
/// reads as a change. The seed itself is not acted on, which is the whole point:
/// acting on it would treat the launch as a display change and move the restored
/// pill.
fn seed_layout_baseline(window: &gtk::Window, state: &PillState) {
    if state.backend.get() != Backend::X11 {
        return;
    }
    let display = window.display();
    let scale = x11::x11_root_scale(window);
    let Some(areas) = monitor_areas(&display, scale) else {
        return;
    };
    state.layout_poll.borrow_mut().seed(
        drag_clock_now(),
        rust_pill_shared::layout::layout_signature(&areas),
    );
}

/// What the queued release has to know about the gesture, read before the teardown
/// erases it.
///
/// `finish_release` decides "was this a click, and where did the press begin" from
/// these two flags, and both are cleared by the teardown itself. So they are
/// captured once, here, and the decision is recorded from the capture rather than
/// re-read afterwards -- which is what the release did at first, and it read
/// `false` every time because `dragging` had already been cleared. A body press
/// released after travel then ran as a click at its endpoint.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct ReleaseGesture {
    was_dragging: bool,
    began_on_body: bool,
}

/// Reads the gesture flags. Must be called before anything clears them.
///
/// This cannot be enforced by the type system at a function boundary. What can be
/// said is narrower than "nothing else clears it": `end_gesture_latches` is the
/// only function that clears these latches *as part of ending a gesture*, and it
/// takes the snapshot as an argument, so introducing a second write above the
/// snapshot in `clear_pointer_pin` is a change in two places. The two writes at
/// the top of this file end a gesture on a handler that never reaches
/// `clear_pointer_pin` at all, so they cannot interleave with this call.
fn snapshot_release_gesture(state: &PillState) -> ReleaseGesture {
    ReleaseGesture {
        was_dragging: state.dragging.get(),
        began_on_body: state.press_began_on_body.get(),
    }
}

/// Ends the gesture and tears down any active drag.
///
/// Clears the hover pin and gesture flags. If a drag was in progress, the
/// release settle starts; the frame tick persists the settled position, so a
/// missed release caught by the frame-tick backstop does not strand the pill
/// at its old position.
fn clear_pointer_pin(state: &PillState, window: &gtk::Window) {
    // Every release path runs through here, including the missed-release
    // backstop, so the controls drop their pressed state with the gesture.
    // Snapshot the gesture before anything clears it. The backstop can reach this
    // between the X server handling the release and GDK dispatching it, so the
    // latch has to be read here, at the top, and not after the reset block below
    // has already zeroed `dragging`: the release then asks "was this a click, and
    // where did the press begin" about a gesture this function has half-erased.
    //
    // This was wrong in exactly that way. `dragging` was cleared a few lines before
    // the snapshot read it, so `release_was_dragging` was always `false` and the
    // flick that the latch exists to refuse -- a body press released after travel --
    // ran as a click at its endpoint and started dictation. The unit test for this
    // copied the flag *before* clearing it, so it asserted an order production did
    // not have and passed with the bug in place.
    // The state-only helper tests a flush that changes the live flags; the GTK/Xvfb
    // integration test also drives this window-owning caller and queued-release path.
    finish_pointer_gesture(state, || {
        // Flush the final held sample before clearing the gesture.
        let now = drag_clock_now();
        tick_drag_frame(window, state, state.backend.get(), now, 0.0);
        state.drag_motion.borrow_mut().end_drag(now);
    });
    // The hand is only held while the pill is. Every path that ends a gesture
    // runs through here, including the frame-tick backstop that no release
    // event reaches, so the cursor cannot be left closed. The next motion, or
    // a release that knows where it landed, names it again.
    release_drag_cursor(window);
}

/// Capture the live gesture before the backend can flush or clear it.
fn finish_pointer_gesture(state: &PillState, flush_drag: impl FnOnce()) {
    // The latch belongs to the gesture, so it drops with the rest of it. Left to the
    // window-owning wrapper instead, a control press would keep its pressed paint
    // after a release no event delivered.
    state.button_held.set(false);
    let gesture = snapshot_release_gesture(state);
    if gesture.was_dragging {
        flush_drag();
    }
    end_gesture_latches(state, gesture);
}

/// Clears the gesture latches, recording the release's decision first.
///
/// Split out of [`clear_pointer_pin`] so the order is a function of the state rather
/// than of where two statements sit in a window-owning function. The helper is tested
/// with a flush that clears the live flags; a GTK/Xvfb integration test also exercises
/// the real window-owning caller, which is needed to catch writes before the helper.
///
/// The decision is taken from `gesture`, which [`finish_pointer_gesture`] captures before
/// calling this, and written to the `release_*` latches *before* the live
/// `press_began_on_body` is cleared. Clearing the latch first is the bug this exists
/// to prevent: the missed-release backstop can run between the X server handling the
/// release and GDK dispatching it, so a queued release that then reads the live flags
/// sees `false`, skips the slop test, and runs a body flick as a click at its
/// endpoint. Both halves are kept because `release_is_a_click` reads them together.
fn end_gesture_latches(state: &PillState, gesture: ReleaseGesture) {
    state.dragging.set(false);
    state.long_press_active.set(false);
    state.long_press_elapsed.set(0.0);
    state.pointer_down.set(false);
    // The latch names the press that just ended. Clearing it here means a control
    // press that never runs `begin_press` -- the selector, the Pause button -- reads
    // `false` at its release instead of inheriting the previous body press.
    state.release_began_on_body.set(gesture.began_on_body);
    state.release_was_dragging.set(gesture.was_dragging);
    state.release_decided.set(true);
    state.press_began_on_body.set(false);
    // A press that *was* offered a drag and lost the offer mid-press is a refused
    // gesture, and the refusal has to be recorded here rather than left to the hold tick.
    // `tick_long_press` sets `drag_cancelled` when it finds the pill undraggable, but it
    // only runs while the button is still down. The backstop polls the button mask and
    // can reach this teardown with the button already up, and then that tick never runs:
    // `drag_cancelled` stays clear, an unmoved release passes `release_is_a_click`, and a
    // press the pill had just declined to move dispatches a body click that stops or
    // resumes a take. This is the one place every path ends a gesture, which is what
    // makes it the right one to ask -- and the reason the hold tick's copy cannot cover
    // it.
    //
    // Only for a press that was offered a drag. `ClickOnly` is the press that stops a
    // take, and it is *supposed* to click; refusing it here would be the bug the arm
    // exists to prevent.
    //
    // And only once that offer has actually gone. `Eligible` says the press *could*
    // have dragged, not that the pill refused one: an idle press is `Eligible` from the
    // moment it opens, so asking the arm alone refused every stationary tap on an idle
    // pill -- the one gesture that hands the window over. The hold tick and the
    // movement path both reach this question past a `!drag_available` check, which is
    // what made the answer right there and wrong here.
    if rust_pill_shared::refuses_the_click(state.press_arm.get()) && !drag_available(state) {
        state.drag_cancelled.set(true);
    }
    // The request belonged to the gesture too, and this is the common teardown --
    // every path that ends a drag runs through here, after the last held sample has
    // been flushed above. Nothing replaces it once no drag frame runs, so a leftover
    // request keeps `screen_edge_contact` denting the pill against an edge no hand is
    // pressing. `interrupt_settle` is the case that made this visible: a press that
    // stops a settle before it can write NaN leaves the previous gesture's request
    // standing, and a press that ends without becoming a drag then reads it.
    state.x11_drag_requested.set((f64::NAN, f64::NAN));
}

/// Puts the pointer back to the window's own cursor at the end of a gesture.
///
/// Split out because the reset and forget handlers end a gesture by clearing
/// `pointer_down` themselves and never reach `clear_pointer_pin`. They used to
/// leave it to the missed-release backstop, and that backstop returns early for
/// exactly this case: `pointer_down` is already false, so there is nothing for it
/// to catch and the closed hand stayed over the pill until the pointer moved.
/// The held gesture's cursor is event-driven; without this cleanup a stationary
/// pointer would not send the motion event that names it again.
///
/// Deliberately not the whole of `clear_pointer_pin`: a reset has no drop to
/// record, and running the drag teardown here is what `on_reset_position`
/// documents it must not do.
fn release_drag_cursor(window: &gtk::Window) {
    let Some(gdk_window) = window.window() else {
        return;
    };
    // The cache is forgotten with the cursor, not just bypassed: a cache that
    // still says "closed hand" over a window showing the arrow would skip the
    // `set_cursor` that puts the hand back on the next event.
    input::forget_drag_cursor();
    gdk_window.set_cursor(None);
}

thread_local! {
    /// The pill's entry widget, for the code paths that must empty it without holding a
    /// clone. Same shape as the Windows pill's `EDIT_HWND`, and for the same reason: the
    /// mirror (`state.entry_text`) is not the widget, and clearing one does not clear the
    /// other.
    static ENTRY: std::cell::RefCell<Option<gtk::Entry>> =
        const { std::cell::RefCell::new(None) };
}

/// Empty the entry widget, if there is one.
///
/// Does nothing when the widget is already empty, and does not touch `state.entry_text`:
/// that is the mirror's own business, and the caller has just cleared it.
pub(crate) fn clear_entry() {
    ENTRY.with(|slot| {
        if let Some(entry) = slot.borrow().as_ref() {
            entry.set_text("");
        }
    });
}

thread_local! {
    static LAST_FRAME: Cell<Option<Instant>> = const { Cell::new(None) };
}

/// Actual elapsed frame time; animation callers clamp it separately.
fn frame_elapsed() -> f64 {
    let now = Instant::now();
    LAST_FRAME.with(|c| {
        let prev = c.get();
        c.set(Some(now));
        match prev {
            Some(p) => now.duration_since(p).as_secs_f64(),
            None => 1.0 / 60.0,
        }
    })
}

/// True when the desktop asks GTK clients not to animate.
pub(crate) fn reduced_motion() -> bool {
    // Unit tests step the ring host before gtk::init, and Settings asserts on
    // that path; pre-init answers the same as Settings being absent.
    if !gtk::is_initialized() {
        return false;
    }
    !gtk::Settings::default()
        .map(|s| s.property::<bool>("gtk-enable-animations"))
        .unwrap_or(true)
}

/// Advances one frame of drag motion on the frame clock. X11 samples the root
/// pointer and moves the toplevel; the Wayland backends run the same
/// controller in window-relative offset space (the compositor owns the
/// toplevel there).
fn tick_drag_frame(window: &gtk::Window, state: &PillState, backend: Backend, now: f64, dt: f64) {
    let dragging = state.dragging.get();
    let settling = state.drag_motion.borrow().is_settling();
    if !dragging && !settling {
        return;
    }
    match backend {
        Backend::X11 => x11::tick_drag_frame(window, state, now, dt),
        Backend::LayerShell | Backend::PlainWayland => {
            tick_wayland_drag_frame(window, state, now, dt)
        }
    }
}

/// Publishes where a placement actually landed, without authorizing a save.
///
/// A reset acknowledges the clear before the X11 timer moves the pill, so on its
/// own it describes the display the pill is leaving. The desktop caches the last
/// report, and without this one the composer keeps anchoring to that display until
/// something else reports.
pub(crate) fn publish_applied_placement(window: &gtk::Window, state: &PillState) {
    let Some(rect) = live_pill_rect(window, state) else {
        return;
    };
    let (_, monitor) = pill_geometry(window, state);
    ipc::send(&OutMessage::PositionChanged {
        report: rust_pill_shared::restore::PositionReport::new(false, Some(rect), monitor, None),
    });
}

/// Whether the applied-origin latch has never been set.
///
/// X11 virtual screen coordinates are signed, and a second monitor placed to the
/// left of or above the primary one owns negative coordinates. The latch therefore
/// cannot use "negative" to mean unset; it uses one sentinel value, set at startup.
fn is_unapplied(x: f64, y: f64) -> bool {
    x == UNAPPLIED_ORIGIN as f64 && y == UNAPPLIED_ORIGIN as f64
}

/// The host window's applied root origin, in physical pixels, for the re-home check.
///
/// The re-home test asks whether the window was moved by something other than the
/// pill itself. The pill's centre is not that: hover expansion changes its draw size,
/// which shifts the centre inside an unmoved window. The applied origin moves only when
/// the window does. NaN when no position is applied, or off X11, so the check reads
/// "not stale" exactly as it did for a missing centre.
fn host_window_origin(state: &PillState) -> (f64, f64) {
    let unknown = (f64::NAN, f64::NAN);
    if state.backend.get() != Backend::X11 {
        return unknown;
    }
    let (x, y) = state.x11_drag_applied.get();
    if is_unapplied(x as f64, y as f64) {
        return unknown;
    }
    (x as f64, y as f64)
}

/// Publish this window as the saved position.
///
/// Two callers reach it and they must not drift: the drop, and the reconcile that
/// moves a stranded pill. X11 has its own applier because the applied origin is
/// authoritative there, so this is the Wayland half of the same decision.
fn publish_saved_geometry(window: &gtk::Window, state: &PillState) {
    publish_geometry(window, state, None);
}

/// `sampled_work_area` is the snapshot the caller placed the pill with. On X11
/// every work-area read is a fresh `_NET_WORKAREAS` query, and a window manager
/// can change a dock reservation between two of them, so the relocation path
/// publishes the sample its origin and display token came from instead of a
/// second read that may disagree with both.
fn publish_geometry(
    window: &gtk::Window,
    state: &PillState,
    sampled_work_area: Option<rust_pill_shared::edge::MonitorRect>,
) {
    state.has_saved_position.set(true);
    let (rect, live_monitor) = pill_geometry(window, state);
    let monitor = sampled_work_area
        .map(|area| Rect {
            x: area.x,
            y: area.y,
            width: area.width,
            height: area.height,
        })
        .or(live_monitor);
    if let Some(area) = monitor {
        state
            .saved_work_area
            .set(rust_pill_shared::edge::MonitorRect::without_id(
                area.x,
                area.y,
                area.width,
                area.height,
            ));
    }
    ipc::send(&OutMessage::PositionChanged {
        report: rust_pill_shared::restore::PositionReport::new(
            true,
            rect,
            monitor,
            state.saved_display_id.get(),
        ),
    });
}

fn persist_drag_position(window: &gtk::Window, state: &PillState) {
    if state.backend.get() == Backend::X11 {
        // A new settle owns the only drop that may still be owed. Anything
        // retained from an earlier gesture that never completed is superseded.
        state.x11_drop_owed.borrow_mut().take();
        let (x, y) = state.x11_drag_applied.get();
        x11::persist_window_position(window, state, x as f64, y as f64);
        return;
    }
    publish_saved_geometry(window, state);
}

/// Retry a save the guard refused, without re-recording the drop.
///
/// `persist_drag_position` records the drop, and that record is what starts the
/// drag hold. Calling it every frame would restart the hold every frame, so the
/// drop it is meant to protect would never be written.
fn retry_drag_save(window: &gtk::Window, state: &PillState) {
    if state.backend.get() == Backend::X11 {
        let (x, y) = state.x11_drag_applied.get();
        x11::write_window_position(window, state, x as f64, y as f64, drag_clock_now());
        return;
    }
    // Wayland and LayerShell placements are applied by the compositor, so the
    // guard never holds a save back there and nothing can be owed.
    publish_saved_geometry(window, state);
}

fn begin_wayland_drag(
    motion: &mut rust_pill_shared::drag::DragController,
    press: (f64, f64),
    offset: (f64, f64),
    now: f64,
) {
    motion.begin_drag(
        press.0 - offset.0,
        press.1 - offset.1,
        offset.0,
        offset.1,
        now,
    );
}

/// Offset bounds for a drag on plain Wayland. The compositor owns the surface's
/// absolute position, so the only space the pill can be drawn in is the surface
/// itself. The offset is clamped so the pill's footprint stays inside the
/// surface. Without this a drag past the edge moved the pill out of the drawn
/// area, and it stayed invisible until the process was restarted.
///
/// `surface` is the window's logical size. `rest` is the pill's rectangle at
/// rest, before any drag offset. When the surface size is not yet known, the
/// bounds stay wide open, as they were before the surface was allocated.
fn wayland_drag_bounds(
    surface: (f64, f64),
    rest: (f64, f64, f64, f64),
) -> rust_pill_shared::drag::DragBounds {
    let (ww, wh) = surface;
    if !(ww > 0.0 && wh > 0.0) {
        return WAYLAND_DRAG_BOUNDS;
    }
    let (x, y, w, h) = rest;
    rust_pill_shared::drag::DragBounds {
        min_x: -x,
        min_y: -y,
        max_x: ww - x - w,
        max_y: wh - y - h,
    }
}

/// Bounds for this frame: the surface is the window, and the rest rectangle
/// is the drawn rectangle with the current drag offset taken back out.
fn current_wayland_drag_bounds(
    window: &gtk::Window,
    state: &PillState,
) -> rust_pill_shared::drag::DragBounds {
    let surface = (
        f64::from(window.allocated_width()),
        f64::from(window.allocated_height()),
    );
    // The pill paints at the content offset inside the draw canvas, so the rest
    // rectangle is measured in that canvas and shifted by the same offset. Measuring
    // it in the allocated surface would move the clamp off the painted pill when the
    // two sizes differ.
    let (x, y, w, h) =
        draw::pill_position_at_rest(state, state.draw_width.get(), state.draw_height.get());
    let (ox, oy) = state.content_offset();
    let offset = (
        state.drag_draw_offset_x.get(),
        state.drag_draw_offset_y.get(),
    );
    wayland_drag_bounds(surface, (x + ox - offset.0, y + oy - offset.1, w, h))
}

/// One frame of Wayland/LayerShell drag motion: the newest motion sample runs
/// through the shared controller and its output becomes the pill draw offset.
/// On plain Wayland the bounds keep the pill inside its surface. LayerShell
/// keeps the wide-open bounds, since the compositor places that surface.
fn tick_wayland_drag_frame(window: &gtk::Window, state: &PillState, now: f64, dt: f64) {
    let dragging = state.dragging.get();
    let mut motion = state.drag_motion.borrow_mut();
    if dragging && motion.phase() != rust_pill_shared::drag::DragPhase::Held {
        // First frame, or a re-grab while the previous release still settles:
        // Preserve the drawn origin and latch the press relative to it.
        // Re-arming also cancels the running settle.
        begin_wayland_drag(
            &mut motion,
            (state.drag_cursor_x.get(), state.drag_cursor_y.get()),
            (
                state.drag_draw_offset_x.get(),
                state.drag_draw_offset_y.get(),
            ),
            now,
        );
    }
    let was_settling = motion.is_settling();
    let bounds = if state.backend.get() == Backend::PlainWayland {
        current_wayland_drag_bounds(window, state)
    } else {
        WAYLAND_DRAG_BOUNDS
    };
    let output = motion.advance(&rust_pill_shared::drag::DragFrame {
        pointer_x: state.drag_last_x.get(),
        pointer_y: state.drag_last_y.get(),
        now,
        dt,
        bounds,
        // No work area on this backend: the compositor owns placement, so the
        // ease stays off. The bounds above are the only clamp.
        edge_work: None,
        held: dragging,
        reduced_motion: reduced_motion(),
    });
    drop(motion);
    state.drag_draw_offset_x.set(output.x);
    state.drag_draw_offset_y.set(output.y);
    if was_settling && output.settled {
        persist_drag_position(window, state);
    }
}

/// Work-area monitor: prefer the visible X11 pill center, since a large
/// transparent host may still belong to a different monitor. Other backends
/// and lookup gaps retain window, saved-center, primary, first fallbacks.
fn pill_monitor(window: &gtk::Window, state: &PillState) -> Option<gdk::Monitor> {
    if let Some((monitor, _, _)) = x11_pill_monitor(window, state) {
        return Some(monitor);
    }
    let display = window.display();
    if let Some(gdk_win) = window.window() {
        if let Some(monitor) = display.monitor_at_window(&gdk_win) {
            return Some(monitor);
        }
    }
    if state.backend.get() == Backend::X11 {
        let (w, h) = window.size();
        let scale = x11::x11_root_scale(window);
        return x11::monitor_at_physical_point(
            &display,
            state.saved_x.get() + (w as f64 / 2.0) * scale,
            state.saved_y.get() + (h as f64 / 2.0) * scale,
            scale,
        )
        .or_else(|| display.primary_monitor())
        .or_else(|| display.monitor(0));
    }
    display.primary_monitor().or_else(|| display.monitor(0))
}

fn selector_visible_headroom(local_top: f64, surface_y: f64, work_y: f64, scale: f64) -> f64 {
    local_top.min(local_top + (surface_y - work_y) / scale)
}

/// Headroom is limited by both the drawable surface and the monitor work area.
/// Plain Wayland has no absolute origin, so it uses its drawable surface.
fn selector_headroom(window: &gtk::Window, state: &PillState) -> f64 {
    let (_, oy) = state.content_offset();
    let (_, pill_y, ..) =
        draw::pill_position(state, state.draw_width.get(), state.draw_height.get());
    let local_top = oy + pill_y;
    if state.backend.get() == Backend::PlainWayland {
        return local_top;
    }
    let Some(monitor) = pill_monitor(window, state) else {
        return local_top;
    };
    let scale = if state.backend.get() == Backend::X11 {
        x11::x11_root_scale(window)
    } else {
        monitor.scale_factor() as f64
    };
    if !scale.is_finite() || scale <= 0.0 {
        return local_top;
    }
    let work = logical_rect_to_physical(&monitor.workarea(), scale);
    let surface_y = if state.backend.get() == Backend::X11 {
        let (applied_x, applied_y) = state.x11_drag_applied.get();
        if is_unapplied(applied_x as f64, applied_y as f64) {
            return local_top;
        }
        let y = applied_y;
        y as f64
    } else {
        let geometry = logical_rect_to_physical(&monitor.geometry(), scale);
        geometry.y + geometry.height - (window.allocated_height() + MARGIN_BOTTOM) as f64 * scale
    };
    selector_visible_headroom(local_top, surface_y, work.y, scale)
}

/// Advances the shared selector-placement controller once per frame from the
/// live headroom, so the selector drops below the pill exactly when the strip
/// above no longer fits it. Draw and the input region read the blend back
/// every frame, so both track the animation.
fn tick_selector_placement(window: &gtk::Window, state: &PillState, dt: f64) {
    let space_above = selector_headroom(window, state);
    let changed = rust_pill_shared::placement::advance_selector_placement(
        &mut state.selector_placement.borrow_mut(),
        &rust_pill_shared::placement::PlacementFrame {
            space_above,
            tooltip_h: TOOLTIP_HEIGHT,
            stiffness: SPRING_STIFFNESS,
            dt,
            reduced_motion: reduced_motion(),
        },
    );
    if changed {
        state.redraw.dirty.set(true);
    }
}

/// Center coordinates in the supplied X11 scale space.
#[derive(Clone, Copy)]
pub(crate) struct X11PillCenter {
    /// Absolute center in root pixels when the window origin is available.
    pub(crate) root: Option<(f64, f64)>,
    /// Center offset from the toplevel origin, in physical pixels.
    pub(crate) offset: (f64, f64),
}

/// Compute the rendered pill center once for all X11 seam calculations.
///
/// The local `offset` is scaled into the supplied scale space; `root` is a
/// true root-pixel point only when `scale` is the window surface scale. GTK 3
/// X11 uses one screen-wide factor for every monitor rectangle, so all live
/// callers must pass that same surface scale (never an anchor-monitor scale).
/// The toplevel origin is already in root pixels.
pub(crate) fn x11_pill_center(state: &PillState, scale: f64) -> Option<X11PillCenter> {
    if state.backend.get() != Backend::X11 || !scale.is_finite() || scale <= 0.0 {
        return None;
    }
    let (ox, oy) = state.content_offset();
    let (px, py, pw, ph) =
        draw::pill_position(state, state.draw_width.get(), state.draw_height.get());
    let offset = ((ox + px + pw / 2.0) * scale, (oy + py + ph / 2.0) * scale);
    let (window_x, window_y) = state.x11_drag_applied.get();
    let root = if is_unapplied(window_x as f64, window_y as f64) {
        None
    } else {
        Some((window_x as f64 + offset.0, window_y as f64 + offset.1))
    };
    Some(X11PillCenter { root, offset })
}

/// The stable token of the monitor the visible pill is on, if it can be named.
///
/// The monitor comes from [`pill_monitor`], the same function `pill_geometry`
/// resolves its work area from, so a published position and the work area
/// published beside it cannot disagree about which display they describe.
pub(crate) fn pill_monitor_id(window: &gtk::Window, state: &PillState) -> Option<u64> {
    // The token must come from the same monitor `pill_geometry` reports. When the
    // visible pill cannot be resolved, `pill_monitor` falls back to a monitor
    // chosen from the window or the saved origin, and that fallback can land on a
    // neighbour while the geometry follows a different one. Reading the token
    // from `pill_monitor` keeps the two describing one display; a monitor with no
    // token yields `None` rather than a neighbour's token.
    x11::monitor_display_id(&pill_monitor(window, state)?)
}

fn x11_pill_monitor(window: &gtk::Window, state: &PillState) -> Option<(gdk::Monitor, f64, f64)> {
    if state.backend.get() != Backend::X11 {
        return None;
    }
    let scale = x11::x11_root_scale(window);
    let center = x11_pill_center(state, scale)?;
    let (cx, cy) = center.root?;
    let monitor = x11::monitor_at_physical_point(&window.display(), cx, cy, scale)?;
    Some((monitor, cx, cy))
}

fn crossing_monitor(window: &gtk::Window, state: &PillState) -> (f64, f64, f64, f64, f64, f64) {
    let unknown = (f64::NAN, f64::NAN, f64::NAN, f64::NAN, f64::NAN, f64::NAN);
    let Some((monitor, cx, cy)) = x11_pill_monitor(window, state) else {
        return unknown;
    };
    let scale = x11::x11_root_scale(window);
    if !scale.is_finite() || scale <= 0.0 {
        return unknown;
    }
    let g = logical_rect_to_physical(&monitor.geometry(), scale);
    (g.x, g.y, g.width, g.height, cx, cy)
}

/// Advances the shared crossing-deformation controller once per frame from
/// the monitor under the pill center. A reduced-motion trigger arms the
/// border flash instead of deforming.
fn tick_crossing_frame(window: &gtk::Window, state: &PillState, dt: f64, elapsed: f64, drag: bool) {
    let (mx, my, mw, mh, cx, cy) = crossing_monitor(window, state);
    // The work area is what the drag clamp holds the pill inside, so it is the
    // rectangle edge pressure is measured against. The full monitor is not: on a
    // screen with a panel or a Dock, the pill can never reach `rcMonitor` on that
    // side, so pressing toward it read as no press at all -- silent on exactly the
    // edge a user pushes hardest.
    // The same display the mask came from, when a placement has run. The mask
    // follows the pointer's request while this used to follow the applied pill
    // centre, so a pointer that crossed a seam first paired one display's open
    // sides with another display's work area. The placement records both, so
    // reading them together keeps them on one display.
    let work = state.parked_work.get().unwrap_or_else(|| {
        pill_monitor(window, state).map_or((mx, my, mw, mh), |monitor| {
            // The identity is not wanted here: this reads three numbers to measure
            // screen-edge pressure every frame, so asking for the rectangle without
            // formatting a display name keeps a `format!` and a hash off the frame path.
            let area = x11::work_area_geometry(&monitor, x11::x11_root_scale(window), None);
            (area.x, area.y, area.width, area.height)
        })
    });
    let rm = reduced_motion();
    let out = state
        .crossing
        .borrow_mut()
        .advance(&rust_pill_shared::deform::CrossingFrame {
            monitor_x: mx,
            monitor_y: my,
            monitor_width: mw,
            monitor_height: mh,
            pill_cx: cx,
            pill_cy: cy,
            now: drag_clock_now(),
            dt,
            stiffness: SPRING_STIFFNESS,
            reduced_motion: rm,
        });
    if out.triggered && rm {
        state.flash_blue_active.set(true);
        state.flash_blue_elapsed.set(0.0);
    }

    // The application window the pill is over shapes it too, on the same
    // paint-only terms as the crossing above (issue #428). The query is an IPC
    // round-trip, so it is gated: only its answer is polled, and the shape it
    // produces still springs at frame rate.
    let now = drag_clock_now();
    // A drag is a reason to look now even when nothing has deformed yet, which is
    // what `animating()` cannot see: a pill travelling inside a window measures no
    // contact, so no spring is moving and the parked interval would apply to a pill
    // crossing a window at speed.
    if state
        .boundary
        .borrow()
        .is_due_while(now, state.dragging.get())
    {
        state.boundary.borrow().note_poll(now);
        if let Some(contact) = application_window_contact(window, state, (mx, my, mw, mh)) {
            state.boundary_window.set(contact);
            // This measurement belongs to where the window is now, and the re-home
            // check is what compares that against where it later drifts to.
            let (ox, oy) = host_window_origin(state);
            state.boundary.borrow().note_origin(ox, oy);
            // The origin this contact was measured at, passed rather than snapshotted
            // from the live one: same value here, because GTK records the origin on the
            // same frame it measures, but the two are different questions and the
            // signature is what stops the next caller assuming they coincide.
            state.boundary.borrow().note_measured_origin(ox, oy);
        }
    }
    let (ox, oy) = host_window_origin(state);
    state.boundary.borrow().note_origin(ox, oy);
    // A pill that has been re-homed refuses the old window's shape: the boundary
    // belonged to the place it used to be, and keeping it painted something the
    // user is no longer touching.
    //
    // Measured against where the pill was when the window was last *read*, not
    // against the previous frame. Both this check and `note_origin` used to run
    // every frame, so a drag -- which moves the pill every frame by definition --
    // looked like a re-home on every frame and reset the contact continuously,
    // which is why the deformation never survived being dragged along an edge.
    //
    // A drag is excluded for the same reason: the pointer's request is *applied*
    // as the pill's new origin before this runs, so a drag travel of a few pixels
    // a frame crosses the slop every frame, and the reset then fires on every
    // frame of a drag along an edge along with the measurement it forces. What the
    // check is for is a move the renderer did not ask for -- a re-home, a clamp, a
    // display change -- and a drag is the renderer asking.
    //
    // Invalidating the poll is right for a re-home: a pill
    // that jumped needs the new place measured now, not at the end of an interval.
    // That is also why a drag must not reach it. Called every frame it would make
    // the poll due every frame, and each one stamps the origin the last reset
    // landed on -- a walk of the window stack per frame, for a shape the drag is
    // already animating.
    //
    // The release settle is excluded for the same reason the drag is. After a fling,
    // `tick_drag_frame` keeps moving the pill while `dragging` is already false, so a
    // test on `dragging` alone let a settle travel past the slop and reset the boundary
    // pose mid-ease -- and invalidation makes the next frame run a window
    // walk to measure a place the pill was about to leave. Every further settle frame
    // that travelled could repeat it. Nothing about a drop the renderer is animating is
    // a move nobody asked for.
    if !drag
        && !state.drag_motion.borrow().is_settling()
        && state.boundary.borrow().stale_since_poll()
    {
        clear_stale_window_contact(state);
    }
    // Compose screen pressure on the active frame path, not the window poll, so
    // a short press is not lost between polls. The shared pressure calculation uses
    // the geometry supplied by the adapter; native geometry acquisition has its own
    // scheduling and cost. The application-window query stays gated.
    //
    // One interaction, not two: the composition is resolved in the shared crate, so
    // a pill caught between a window edge and the desk edge gets one predictable
    // answer instead of two animations fighting over the shape.
    state
        .boundary
        .borrow_mut()
        .set_target(rust_pill_shared::boundary::compose_contact(
            state.boundary_window.get(),
            screen_edge_contact(window, state, work),
        ));
    // The same position again, with the frame's dt, so the rig can measure how fast the
    // pill is travelling and lean the silhouette into the move. Doing it with the origin
    // it just recorded keeps one definition of "where the pill is" in the frame.
    //
    // `cx, cy` is NaN on Wayland: `crossing_monitor` has no root coordinates there, and
    // the compositor will not supply them. Feeding the NaN through made `note_travel`
    // clear the lean on every frame, so a Wayland drag never leaned at all -- the pill
    // moved, the canvas moved with it, and the silhouette stayed perfectly still. The
    // drag's own canvas offset *is* that travel, and it is the only measurement of it
    // this backend has, so lean is driven from it when there is no root position. The
    // monitor crossing still gets the NaN, which is what tells it not to deform: a seam
    // is a relationship between two displays and Wayland does not describe it.
    let (lean_x, lean_y) = if cx.is_finite() && cy.is_finite() {
        (cx, cy)
    } else {
        (
            state.drag_draw_offset_x.get(),
            state.drag_draw_offset_y.get(),
        )
    };
    state.boundary.borrow().note_travel(lean_x, lean_y, elapsed);
    state
        .boundary
        .borrow_mut()
        .advance(SPRING_STIFFNESS, dt, rm);
}

/// Forget the sampled window when a re-home invalidates its geometry.
/// Screen-edge pressure is composed afterwards from this frame's work area.
fn clear_stale_window_contact(state: &PillState) {
    state
        .boundary_window
        .set(rust_pill_shared::boundary::WindowContact::NONE);
    state.boundary.borrow_mut().reset();
    state.boundary.borrow_mut().invalidate();
}

/// Return a finite request only while its drag owns it.
fn held_edge_request(state: &PillState) -> Option<(f64, f64)> {
    let request = state.x11_drag_requested.get();
    (state.dragging.get() && request.0.is_finite() && request.1.is_finite()).then_some(request)
}

/// How far the pill is pressed into an exposed monitor edge.
///
/// A held pill is stopped short of an exposed edge and gives up nothing to a hard
/// fling, so it never crosses one and the window measure cannot describe it. What the
/// clamp leaves while easing is the gap between where the pointer put the pill and
/// where the edge allowed it, and that suppressed travel is the pressure.
///
/// The comparison uses the same work-area rectangle the clamp uses, offset by the
/// resting gap, so the two cannot disagree about where the edge is. Only exposed sides
/// count: a seam between screens is something the pill may cross, and pressing it would
/// fight the crossing deformation.
///
/// The measurement comes from the pointer's request, not from where the pill ended up.
/// `drag_point` refuses part of the travel inside the exposed-edge band, so a
/// pressure read from the applied position understates how hard the pointer presses.
fn screen_edge_contact(
    window: &gtk::Window,
    state: &PillState,
    work: (f64, f64, f64, f64),
) -> rust_pill_shared::boundary::EdgeContact {
    // Reduced motion is deliberately not consulted here. It removes the elastic
    // *shape* and keeps the indication: `BoundaryInfluence::calm` pins both scales
    // at 1.0 and still reports `lift` and `contact`, so the border lift and the
    // contact ring survive the preference. Returning `NONE` here discarded the
    // press before the shared crate could spend it that way, which left the screen
    // edge silent under reduced motion while window edges still reported.
    //
    // Its safe gap is enforced by the drag clamp, which is not a preference.
    let scale = x11::x11_root_scale(window);
    if !scale.is_finite() || scale <= 0.0 {
        return rust_pill_shared::boundary::EdgeContact::NONE;
    }
    let Some((request_x, request_y)) = held_edge_request(state) else {
        return rust_pill_shared::boundary::EdgeContact::NONE;
    };
    // The drawn pill, in root pixels, measured the way the renderer draws it: the
    // canvas is several times the pill and would report a press while the pill is
    // still far from anything.
    let (px, py, pw, ph) =
        draw::pill_position(state, state.draw_width.get(), state.draw_height.get());
    // Where that pill sits inside the toplevel. The clamp in `x11.rs` subtracts it
    // (`footprint_bounds`), so the bounds the request was clamped to describe the
    // pill, not the canvas corner. The canvas is 600 px wide around a pill of 120
    // at rest, so most of what the origin names is not pill at all: measured from
    // the origin, a pill parked exactly on its resting line reads as pressed.
    let (ox, oy) = state.content_offset();
    let Some((centre, pill)) =
        x11_centre((request_x, request_y), (ox + px, oy + py), (pw, ph), scale)
    else {
        return rust_pill_shared::boundary::EdgeContact::NONE;
    };
    edge_pressure(centre, pill, work, state.parked_edge_mask.get())
}

/// The pressure arithmetic, split from the window plumbing so it can be tested.
///
/// Both axes come from the shared crate so a pill pressed into the left edge
/// behaves like one pressed into the floor, and so the three platforms cannot
/// drift apart on the resting-line arithmetic.
fn edge_pressure(
    centre: (f64, f64),
    pill: (f64, f64),
    work: (f64, f64, f64, f64),
    edges: rust_pill_shared::edge::EdgeMask,
) -> rust_pill_shared::boundary::EdgeContact {
    // There is no scale parameter, and that is the point. The gap is in root pixels,
    // deliberately not scaled: the drag map is handed physical bounds
    // (`logical_rect_to_physical` on the work area) and applies `EDGE_REST_GAP` to them
    // verbatim, so the resting line it settles on is `EDGE_REST_GAP` root pixels inside
    // the edge at any scale. Multiplying by the scale here put the pressure line twice
    // as far from the edge on a 2x display: the pill then reported half pressure while
    // the pointer was still outside the rubber band, on a line the pill could never
    // reach. The parameter is gone rather than ignored, so a future caller cannot
    // reintroduce that by passing what it has to hand.
    let gap = rust_pill_shared::edge::EDGE_REST_GAP;
    if !gap.is_finite() || gap <= 0.0 {
        return rust_pill_shared::boundary::EdgeContact::NONE;
    }
    let full = rust_pill_shared::boundary::work_area_pressure(
        centre,
        (pill.0 / 2.0, pill.1 / 2.0),
        rust_pill_shared::edge::MonitorRect::without_id(work.0, work.1, work.2, work.3),
        gap,
    );
    // A side another display continues past is a seam, not a wall: the drag resolver
    // opens it so the pill may cross, and a contact is composed from the crossing
    // instead. Reading it as pressure here would dent the pill into a boundary it is
    // allowed to move through, while the window half reported no boundary at all.
    rust_pill_shared::boundary::EdgeContact::of_pressure(
        if edges.left { full.depth_min_x } else { 0.0 },
        if edges.right { full.depth_max_x } else { 0.0 },
        if edges.top { full.depth_min_y } else { 0.0 },
        if edges.bottom { full.depth_max_y } else { 0.0 },
    )
}

/// The centre and size of the painted pill, in root pixels, from the request.
///
/// The request is a window origin in root pixels, and the pill is a small shape in a
/// large transparent canvas: at rest a 120 px pill sits in a 600 px window, so most
/// of what the origin names is not pill at all. The centre is therefore the origin
/// plus the pill's offset inside the window plus half the pill, every term scaled by
/// the same factor the renderer draws with.
///
/// Split out because the caller needs an X connection for the scale and a window for
/// everything else, which the tests do not have -- and because both mistakes it
/// guards are invisible at scale 1 with a zero offset, which is every fixture that
/// would otherwise be written. Returns `None` for a scale that cannot describe a
/// pixel, which is the same answer the caller gave before the computation.
fn x11_centre(
    request: (f64, f64),
    offset: (f64, f64),
    footprint: (f64, f64),
    scale: f64,
) -> Option<((f64, f64), (f64, f64))> {
    if !scale.is_finite() || scale <= 0.0 {
        return None;
    }
    let pill = (footprint.0 * scale, footprint.1 * scale);
    let offset = (offset.0 * scale, offset.1 * scale);
    if !pill.0.is_finite() || !pill.1.is_finite() {
        return None;
    }
    Some((
        (
            request.0 + offset.0 + pill.0 / 2.0,
            request.1 + offset.1 + pill.1 / 2.0,
        ),
        pill,
    ))
}

/// Whether this session can be asked where another application's window is.
///
/// Two conditions, and the second is not obvious: the X11 walk reaches Xlib
/// through `gdk_x11_display_get_xdisplay`, which only exists on an X11 session, so
/// a plain-Wayland or layer-shell session has no route to that geometry at all.
/// And a scale that is not positive and finite would make the pill rectangle
/// degenerate, which would answer a contact for a probe that does not exist.
///
/// Named and separated so the fallback the issue requires - "unsupported
/// environments fall back cleanly" - can be asserted without a GDK display, which
/// a unit test cannot construct here.
fn window_introspection_available(backend: Backend, scale: f64) -> bool {
    backend == Backend::X11 && scale.is_finite() && scale > 0.0
}

/// How much the application window under the pill is shaping it, per backend.
///
/// X11 can answer: the root window's children are the top-level windows and the
/// server can translate their corners into root space. Wayland cannot, by
/// design -- a client is not told where its surface is, let alone where another
/// application's window is -- so a Wayland pill has no boundary to meet and
/// answers [`rust_pill_shared::boundary::WindowContact::NONE`]. That is the
/// documented fallback rather than a gap: the pill keeps 1:1 tracking, its
/// clamps and its reduced-motion behaviour, and only the elastic shape is absent.
fn application_window_contact(
    window: &gtk::Window,
    state: &PillState,
    monitor: (f64, f64, f64, f64),
) -> Option<rust_pill_shared::boundary::WindowContact> {
    // Reduced motion is deliberately not consulted here. It removes the elastic
    // *shape*, and `BoundaryInfluence::calm` does that -- it pins both scales at
    // 1.0 and keeps `lift` and `contact`, so the border lift and the contact ring
    // still say the pill has met a window. Answering `NONE` under the preference
    // disabled window detection entirely on this platform, which meant a GTK user
    // who asked for less motion got no indication at all from a window edge.
    let scale = x11::x11_root_scale(window);
    if !window_introspection_available(state.backend.get(), scale) {
        return Some(rust_pill_shared::boundary::WindowContact::NONE);
    }
    // Every rectangle below is in root pixels, the space the X server answers in
    // and the space `crossing_monitor` already reports the monitor in. The pill
    // rectangle comes from the same function the crossing probe does, so the two
    // can never describe the painted pill differently.
    let live = x11_pill_center(state, scale)?;
    let Some((root_x, root_y)) = live.root else {
        return Some(rust_pill_shared::boundary::WindowContact::NONE);
    };
    let (_, _, pw, ph) =
        draw::pill_position(state, state.draw_width.get(), state.draw_height.get());
    let pill = rust_pill_shared::edge::MonitorRect::without_id(
        root_x - pw * scale / 2.0,
        root_y - ph * scale / 2.0,
        pw * scale,
        ph * scale,
    );
    let work =
        rust_pill_shared::edge::MonitorRect::without_id(monitor.0, monitor.1, monitor.2, monitor.3);
    // The probe is the pill widened by the approach band, not the single centre
    // point it used to pass -- see `window_probe`. A point only ever returns a
    // window the pill already sits inside, and the shared crate's approach
    // response is defined for the gap in front of the edge, so with a point probe
    // that response could never start on any platform.
    let probe = rust_pill_shared::boundary::window_probe(pill);
    Some(rust_pill_shared::boundary::window_contact(
        pill,
        x11::application_window_at(window, probe, pill, work),
        work,
    ))
}

/// Advances hover intent one frame from the latest probe and reports edges.
/// The hover IPC fires only on entered/exited, so every platform reports each
/// transition exactly once.
fn tick_hover_frame(state: &PillState) {
    let output = state
        .hover_intent
        .borrow_mut()
        .advance(&rust_pill_shared::hover::HoverFrame {
            probed: state.hover_probed.get(),
            pointer_x: state.hover_probe_x.get(),
            pointer_y: state.hover_probe_y.get(),
            now: drag_clock_now(),
            pointer_down: state.pointer_down.get(),
        });
    state.hovered.set(output.hovered);
    if output.entered || output.exited {
        ipc::send(&OutMessage::Hover {
            hovered: output.hovered,
        });
    }
}

/// Frame-level backstop for a missed button release.
///
/// A release event can be lost outright — a grab stolen by another client, or
/// the session locking. Polling the pointer's live modifier mask each frame
/// means a stationary missed release still self-heals; relying on the motion
/// handler alone would leave the pill pinned open until the pointer moved.
fn release_pointer_if_button_up(window: &gtk::Window, state: &PillState) {
    // The latch is read before the device query so an idle pill costs one Cell
    // read per frame, not a round trip to the X server.
    if !state.button_held.get() {
        return;
    }
    let Some(gdk_window) = window.window() else {
        return;
    };
    let Some(pointer) = gdk::Display::default()
        .and_then(|d| d.default_seat())
        .and_then(|s| s.pointer())
    else {
        return;
    };
    let (.., mask) = gdk_window.device_position(&pointer);
    if rust_pill_shared::interaction::take_missed_release(
        &state.button_held,
        mask.contains(gdk::ModifierType::BUTTON1_MASK),
    ) {
        clear_pointer_pin(state, window);
        // Teardown can flush a final drag move. Query again afterwards so the
        // coordinates belong to the new window origin, not the previous frame.
        let (_, x, y, _) = gdk_window.device_position(&pointer);
        state
            .hover_probed
            .set(input::is_over_pill_area(state, x as f64, y as f64));
        state.hover_probe_x.set(x as f64);
        state.hover_probe_y.set(y as f64);
        // The teardown dropped the hand to the default cursor, and a pointer
        // that never moved will not send the motion event that would name it
        // again. This is the one path with a release no event knows about, so
        // it names the cursor from where the pointer actually is.
        input::refresh_drag_cursor(&gdk_window, state, x as f64, y as f64);
    }
}

fn clear_flash(state: &PillState) {
    rust_pill_shared::flash_banner::FlashHost::clear_flash(state);
    state
        .flash_generation
        .set(state.flash_generation.get().wrapping_add(1));
}

fn tick(state: &PillState, dt: f64) {
    tick_long_press(state, dt);
    let phase = state.phase.get();
    let is_active = phase != Phase::Idle;
    let is_loading = phase == Phase::Loading;
    let hovered = state.hovered.get();

    tick_audio_levels(state, phase, dt);

    // Pill expand/collapse — PILL_EXPAND_STIFFNESS is snappier than the
    // generic 200 so the primary affordance feels instant. The spring
    // still settles without overshoot (critically damped).
    let expand_target =
        if is_active || hovered || state.assistant_active.get() || phase == Phase::Paused {
            1.0
        } else {
            0.0
        };
    rust_pill_shared::spring::spring_01(
        &state.expand_t,
        &state.expand_velocity,
        expand_target,
        rust_pill_shared::PILL_EXPAND_STIFFNESS,
        dt,
    );

    // Tooltip animation (spring)
    // Hover-revealed in every phase except Paused, so the chevrons stay
    // clickable mid-take. A take that starts under a parked pointer fades
    // the tooltip until the pointer leaves the pill and comes back;
    // rust_pill_shared owns the rule, every port agrees.
    let tooltip_target = rust_pill_shared::style_tooltip_target(
        &state.style_tooltip_gate,
        state.assistant_active.get(),
        state.style_count.get(),
        matches!(phase, Phase::Paused),
        hovered,
        state.expand_t.get(),
    );
    rust_pill_shared::spring::spring_01(
        &state.tooltip_t,
        &state.tooltip_velocity,
        tooltip_target,
        SPRING_STIFFNESS,
        dt,
    );

    // Panel open/close (spring)
    // A pending review holds the panel open on its own: the transcript must
    // stay visible until the user answers it.
    let panel_target = if state.owns_panel() { 1.0 } else { 0.0 };
    rust_pill_shared::spring::spring_01(
        &state.panel_open_t,
        &state.panel_open_velocity,
        panel_target,
        SPRING_STIFFNESS,
        dt,
    );

    // Keyboard button (spring)
    let is_voice = *state.assistant_input_mode.borrow() == "voice";
    let kb_target = if state.assistant_active.get() && is_voice {
        1.0
    } else {
        0.0
    };
    rust_pill_shared::spring::spring_01(
        &state.kb_button_t,
        &state.kb_button_velocity,
        kb_target,
        SPRING_STIFFNESS,
        dt,
    );

    // Animate content dimensions toward target mode
    let mode = state.effective_window_mode();
    let (tw, th) = mode.dimensions();
    rust_pill_shared::spring::spring_px(
        &state.draw_width,
        &state.draw_w_velocity,
        tw as f64,
        SPRING_STIFFNESS,
        dt,
    );
    rust_pill_shared::spring::spring_px(
        &state.draw_height,
        &state.draw_h_velocity,
        th as f64,
        SPRING_STIFFNESS,
        dt,
    );

    // Shimmer phase for thinking animation
    state
        .shimmer_phase
        .set((state.shimmer_phase.get() + SHIMMER_SPEED) % 1.0);

    // Fireworks
    state.tick_celebration(SPRING_DT);

    // Loading offset
    if is_loading {
        state.advance_loading_frame(LOADING_SPEED, dt, reduced_motion());
    }

    // Flame
    tick_flame(state);

    // Flash blue border
    tick_flash_blue(state);

    // Broadcast transcript
    tick_transcript(state);

    tick_flash(state, tooltip_target > 0.5, dt);

    // Long-press cancel flash timer
    if state.cancel_flash.get() > 0.0 {
        let remaining = state.cancel_flash.get() - dt;
        state.cancel_flash.set(remaining.max(0.0));
    }

    // The GTK frame steps the shared pause/cancel/scroll, drag-label, inflate and ring springs exactly once through `tick_hold_and_ring`; a second copy here would advance them at twice dt.
    tick_hold_and_ring(state, dt);
}

/// Audio-level meters and the waveform phase they drive.
///
/// The arithmetic is shared with the other two pills -- it was the same code
/// written three times, and this copy had drifted: it advanced the wave at a
/// fixed rate per frame rather than per second, so the animation ran at the
/// compositor's rate. One call now, with the same inputs as Windows and macOS.
fn tick_audio_levels(state: &PillState, phase: Phase, dt: f64) {
    rust_pill_shared::level::Meter {
        current: &state.current_level,
        target: &state.target_level,
        wave_phase: &state.wave_phase,
        pending_levels: &state.pending_levels,
    }
    .tick(
        phase == Phase::Recording,
        phase == Phase::Loading,
        dt * 60.0,
    );
}

/// Flash banner (native pill toast) expiry and fade spring. An action-less
/// banner yields the strip above the pill to a revealed style tooltip, so the
/// banner and the selector never sit on top of each other.
fn tick_flash(state: &PillState, tooltip_revealed: bool, dt: f64) {
    rust_pill_shared::flash_banner::tick_banner_timer(state, dt);
    let flash_target = rust_pill_shared::flash_banner_target(
        state.flash_visible.get(),
        state.indicator.keeps_strip.get(),
        tooltip_revealed,
    );
    rust_pill_shared::spring::spring_01(
        &state.flash_t,
        &state.flash_velocity,
        flash_target,
        SPRING_STIFFNESS,
        dt,
    );
}

fn tick_long_press(state: &PillState, dt: f64) {
    use rust_pill_shared::HeldPressStep;

    // GTK delivers movement through motion events, so the frame tick asks only
    // about the hold.
    match rust_pill_shared::held_press_step(
        state.long_press_active.get(),
        drag_available(state),
        state.press_arm.get(),
        state.long_press_elapsed.get(),
        dt,
        false,
    ) {
        HeldPressStep::Idle => {}
        HeldPressStep::Wait { elapsed } => state.long_press_elapsed.set(elapsed),
        HeldPressStep::Arm => arm_drag(state),
        HeldPressStep::Refuse { refuse_click } => cancel_held_press(state, refuse_click),
    }
}

/// Advances the drag affordances, the long-press ring and the hold tail for
/// one frame. The policy lives in `rust_pill_shared` so the three platform
/// renderers cannot drift apart.
fn tick_hold_and_ring(state: &PillState, dt: f64) {
    rust_pill_shared::RingHost::tick_hold_and_ring(state, dt);
}

/// The flame, swaying on its own schedule.
///
/// The sway, the sizes and the burn-out are shared with the other two pills. The
/// seeding is not: GTK spreads its tongues evenly across the flame's width and
/// derives each one's rhythm from its index, where the other two hash it. That is
/// a visible difference in the effect, so it is kept here as the seed the shared
/// code is given rather than folded away.
fn tick_flame(state: &PillState) {
    let dt = SPRING_DT;
    rust_pill_shared::flame::Flame {
        active: &state.flame_active,
        elapsed: &state.flame_elapsed,
        tongues: &state.flame_tongues,
    }
    .tick(dt, !reduced_motion(), |i| {
        let t = if rust_pill_shared::flame::FLAME_TONGUE_COUNT > 1 {
            i as f64 / (rust_pill_shared::flame::FLAME_TONGUE_COUNT - 1) as f64
        } else {
            0.5
        };
        let h_t = 1.0 - (t - 0.5).abs() * 2.0;
        rust_pill_shared::flame::FlameTongue {
            t,
            height: rust_pill_shared::flame::FLAME_MIN_HEIGHT
                + (rust_pill_shared::flame::FLAME_MAX_HEIGHT
                    - rust_pill_shared::flame::FLAME_MIN_HEIGHT)
                    * h_t,
            width: rust_pill_shared::flame::FLAME_MIN_WIDTH
                + (rust_pill_shared::flame::FLAME_MAX_WIDTH
                    - rust_pill_shared::flame::FLAME_MIN_WIDTH)
                    * h_t,
            phase: t * std::f64::consts::PI * 2.0,
            speed: rust_pill_shared::flame::FLAME_SPEED_BASE
                * (0.8 + 0.4 * ((i as f64 * 2.3 + 1.0).sin() * 0.5 + 0.5)),
        }
    });
}

fn tick_flash_blue(state: &PillState) {
    if !state.flash_blue_active.get() {
        return;
    }
    let dt = SPRING_DT;
    let elapsed = state.flash_blue_elapsed.get() + dt;
    if elapsed >= FLASH_BLUE_DURATION {
        state.flash_blue_active.set(false);
        state.flash_blue_elapsed.set(0.0);
        // This tick is also what removes the last reason `needs_redraw()` had to be
        // true, so without this the gate closes and the blue tint stays painted.
        state.stale.set(true);
    } else {
        state.flash_blue_elapsed.set(elapsed);
    }
}

fn tick_transcript(state: &PillState) {
    if !state.transcript_has_message.get() && state.transcript_opacity.get() < 0.001 {
        return;
    }
    let dt = SPRING_DT;
    let since = state.transcript_time_since_update.get() + dt;
    state.transcript_time_since_update.set(since);

    let target = if state.transcript_has_message.get() && since < TRANSCRIPT_FADE_DELAY {
        1.0
    } else {
        0.0
    };

    let speed = if target > 0.5 {
        TRANSCRIPT_RISE_SPEED
    } else {
        TRANSCRIPT_FADE_SPEED
    };
    let opacity = state.transcript_opacity.get();
    let blend = 1.0 - (-speed * dt).exp();
    let next = opacity + (target - opacity) * blend;
    state.transcript_opacity.set(next);

    if target == 0.0 && next < 0.002 {
        state.transcript_opacity.set(0.0);
        state.transcript_has_message.set(false);
        state.transcript_text.borrow_mut().clear();
    }
}

#[cfg(test)]
mod geometry_tests {
    use super::*;

    /// Tolerance for float assertions — the repo's usual test epsilon (see
    /// rust_pill_shared). The conversions here produce integral pixel values,
    /// but comparing approximately keeps the tests robust if intermediate
    /// math or types ever change.
    const EPSILON: f64 = 1e-6;

    fn assert_rect_close(actual: &Rect, expected: &Rect) {
        let fields = [
            ("x", actual.x, expected.x),
            ("y", actual.y, expected.y),
            ("width", actual.width, expected.width),
            ("height", actual.height, expected.height),
        ];
        for (name, a, e) in fields {
            assert!(
                (a - e).abs() < EPSILON,
                "{name}: expected ~{e}, got {a} (rect {actual:?} vs {expected:?})"
            );
        }
    }

    #[test]
    fn saved_display_check_uses_visible_pill_centre_instead_of_canvas_centre() {
        let area = Rect {
            x: -1920.0,
            y: 0.0,
            width: 1920.0,
            height: 1080.0,
        };
        let canvas = Rect {
            x: -2000.0,
            y: -620.0,
            width: 1200.0,
            height: 792.0,
        };
        // The transparent canvas centre is above the monitor, but the
        // visible pill centre is on it. Offsets are physical at X11 scale 2.
        assert!(!saved_pill_centre_inside(&canvas, &area, None));
        assert!(saved_pill_centre_inside(
            &canvas,
            &area,
            Some((600.0, 700.0))
        ));
        // The top/left boundaries belong to this area; right/bottom do not.
        assert!(saved_pill_centre_inside(
            &canvas,
            &area,
            Some((80.0, 620.0))
        ));
        assert!(!saved_pill_centre_inside(
            &canvas,
            &area,
            Some((2000.0, 700.0))
        ));
        assert!(!saved_pill_centre_inside(
            &canvas,
            &area,
            Some((600.0, 1700.0))
        ));
        assert!(!saved_pill_centre_inside(
            &canvas,
            &area,
            Some((600.0, 619.0))
        ));
    }

    #[test]
    fn plain_wayland_drag_cannot_carry_the_pill_out_of_its_surface() {
        // 1280x800 surface, pill resting at (600, 760) with a 48x32 footprint.
        let bounds = wayland_drag_bounds((1280.0, 800.0), (600.0, 760.0, 48.0, 32.0));
        // Far past the right and bottom edges: the clamp holds the pill flush
        // with the surface, so its rectangle stays inside.
        let (x, y) = bounds.clamp_point(5000.0, 5000.0);
        assert_eq!((x, y), (1280.0 - 600.0 - 48.0, 800.0 - 760.0 - 32.0));
        let (x, y) = bounds.clamp_point(-5000.0, -5000.0);
        assert_eq!((x, y), (-600.0, -760.0));
        // A small move inside the surface is untouched.
        assert_eq!(bounds.clamp_point(10.0, -4.0), (10.0, -4.0));
    }

    #[test]
    fn plain_wayland_drag_bounds_stay_open_until_the_surface_is_allocated() {
        let bounds = wayland_drag_bounds((0.0, 0.0), (600.0, 760.0, 48.0, 32.0));
        assert_eq!(bounds.clamp_point(5000.0, -5000.0), (5000.0, -5000.0));
    }

    #[test]
    fn wayland_regrab_keeps_the_draw_offset_and_applies_the_last_sample() {
        use rust_pill_shared::drag::{DragController, DragFrame};
        for offset in [(0.0, 0.0), (120.0, -35.0), (-55.0, 70.0)] {
            let mut motion = DragController::new();
            begin_wayland_drag(&mut motion, (200.0, 100.0), offset, 0.0);
            let mut frame = DragFrame {
                pointer_x: 200.0,
                pointer_y: 100.0,
                now: 0.01,
                dt: 0.0,
                bounds: WAYLAND_DRAG_BOUNDS,
                edge_work: None,
                held: true,
                reduced_motion: true,
            };
            let unchanged = motion.advance(&frame);
            assert_eq!((unchanged.x, unchanged.y), offset);
            frame.pointer_x += 18.0;
            frame.pointer_y += 14.0;
            let tracked = motion.advance(&frame);
            assert_eq!((tracked.x, tracked.y), (offset.0 + 18.0, offset.1 + 14.0));
            motion.end_drag(0.01);
            assert!(motion.is_settling());
            begin_wayland_drag(&mut motion, (218.0, 114.0), (tracked.x, tracked.y), 0.02);
            let regrabbed = motion.advance(&frame);
            assert_eq!((regrabbed.x, regrabbed.y), (tracked.x, tracked.y));
        }
    }

    #[test]
    fn selector_headroom_respects_surface_and_scaled_monitor_edges() {
        assert_eq!(selector_visible_headroom(24.0, 500.0, 0.0, 1.0), 24.0);
        assert_eq!(selector_visible_headroom(80.0, -120.0, 0.0, 2.0), 20.0);
        assert_eq!(selector_visible_headroom(80.0, -1120.0, -1000.0, 2.0), 20.0);
    }

    #[test]
    fn logical_rect_scales_monitor_origin_and_extent_into_root_pixels() {
        let rect = logical_rect_to_physical(&gdk::Rectangle::new(100, 50, 2000, 1000), 2.0);
        assert_rect_close(
            &rect,
            &Rect {
                x: 200.0,
                y: 100.0,
                width: 4000.0,
                height: 2000.0,
            },
        );
        let left_monitor =
            logical_rect_to_physical(&gdk::Rectangle::new(-1920, 0, 1920, 1080), 2.0);
        assert_eq!(left_monitor.x, -3840.0);
        assert_eq!(left_monitor.width, 3840.0);
    }

    #[test]
    fn logical_rect_scale_one_is_unchanged() {
        let rect = logical_rect_to_physical(&gdk::Rectangle::new(-1920, 0, 1920, 1080), 1.0);
        assert_rect_close(
            &rect,
            &Rect {
                x: -1920.0,
                y: 0.0,
                width: 1920.0,
                height: 1080.0,
            },
        );
    }

    #[test]
    fn pill_rect_and_workarea_share_physical_space() {
        // Regression guard for the split coordinate spaces: a 200-logical-px
        // pill parked at physical x=3800 on a 2000-logical-wide (4000 physical)
        // work area at 2x must overflow the monitor in *both* spaces alike.
        let scale = 2.0;
        let monitor = logical_rect_to_physical(&gdk::Rectangle::new(0, 0, 2000, 1000), scale);
        let pill = Rect {
            x: 3800.0,
            y: 0.0,
            width: 200.0 * scale,
            height: 80.0 * scale,
        };
        // The monitor must come back scaled. An unscaled 2000-wide work area would
        // still satisfy the overflow inequalities below, so pin the width itself.
        assert_eq!(
            monitor.width, 4000.0,
            "the work area must be converted to physical pixels"
        );
        assert!(pill.x + pill.width > monitor.x + monitor.width);
        assert!(pill.x < monitor.x + monitor.width);
    }
}

#[cfg(test)]
mod painted_deformation_tests {
    use super::*;
    use gtk::cairo;

    /// A painted frame's pixels, carried out of the GTK thread.
    ///
    /// A cairo `ImageSurface` is `Rc`-backed and neither `Send` nor `Sync`, so the
    /// render thread hands back its pixels and the stride instead. Both are plain
    /// data, and every reader below indexes them the same way: four bytes a pixel,
    /// ARGB32 in native byte order, so the fourth is alpha.
    struct RawPixels {
        pixels: Vec<u8>,
        stride: usize,
    }

    /// Paint on the same GTK owner thread that created and advanced the fixture.
    fn paint(state: &PillState) -> RawPixels {
        assert_gtk_owner();
        let (width, height) = (DICTATION_WINDOW_WIDTH, DICTATION_WINDOW_HEIGHT);
        let mut surface =
            cairo::ImageSurface::create(cairo::Format::ARgb32, width, height).expect("surface");
        {
            let cr = cairo::Context::new(&surface).expect("ctx");
            crate::draw::draw_all(&cr, state);
            record_draw_outcome(cr.status(), state).expect("painted test frame");
        }
        let stride = surface.stride() as usize;
        let pixels = surface.data().expect("surface pixels").to_vec();
        RawPixels { pixels, stride }
    }

    /// The body carries the monitor-crossing scale exactly once.
    ///
    /// `PillTransform::body_rect` applies `crossing_x`/`crossing_y` about the
    /// laid-out centre itself, so the body must be painted outside the crossing
    /// transform. It used to be painted *inside* it as well, which multiplied the
    /// seam squish in twice: the painted pill came out narrower than `body_rect`
    /// said. Interaction remains on the undeformed layout rectangle.
    ///
    /// Written against painted pixels, not against the transform, because both
    /// versions computed the correct scale and only one applied it once -- the
    /// difference exists only in the surface.
    #[test]
    fn a_seam_crossing_squeezes_the_body_once_not_twice() {
        with_gtk(a_seam_crossing_squeezes_the_body_once_not_twice_on_owner);
    }

    fn a_seam_crossing_squeezes_the_body_once_not_twice_on_owner() {
        let state = recording_state();
        let resting = painted_silhouette(&state).2;
        let hit_rect = || {
            let regions = state.click_regions.borrow();
            let region = regions
                .iter()
                .find(|r| matches!(r.action, crate::state::ClickAction::Pill))
                .unwrap();
            (region.x, region.y, region.w, region.h)
        };
        let resting_hit = hit_rect();

        // A real crossing: two side-by-side displays, and the pill carried from the
        // left one to the right one at a speed inside the trigger band. Poking the
        // scales directly would test the renderer against a state it never sees.
        // Seeded on the left display: one frame with no movement, which sets the
        // "before" position the crossing is measured against.
        let mut frame = rust_pill_shared::deform::CrossingFrame {
            monitor_x: 0.0,
            monitor_y: 0.0,
            monitor_width: 1920.0,
            monitor_height: 1080.0,
            pill_cx: 1900.0,
            pill_cy: 500.0,
            now: 0.0,
            dt: 1.0 / 60.0,
            stiffness: SPRING_STIFFNESS,
            reduced_motion: false,
        };
        state.crossing.borrow_mut().advance(&frame);
        // One frame later the pill is on the right-hand display and 100 px further
        // right, which is a 6000 px/s crossing -- the same recipe the shared
        // crossing tests use, because a slow drift deliberately does not trigger.
        frame.monitor_x = 1920.0;
        frame.pill_cx = 2000.0;
        frame.now = 1.0 / 60.0;
        state.crossing.borrow_mut().advance(&frame);
        // Let the impulse settle into the shape the renderer is actually handed. The
        // shape is read straight after this frame, before the squeeze decays: the
        // crossing is an impulse, not a state, so looping here to "settle" it just
        // advances the clock until the spring is back at rest.
        for step in 2..8 {
            frame.now = step as f64 / 60.0;
            state.crossing.borrow_mut().advance(&frame);
        }

        let transform = crate::draw::pill_paint_transform(&state);
        assert!(
            (transform.crossing_x - 1.0).abs() > 1e-6 || (transform.crossing_y - 1.0).abs() > 1e-6,
            "the crossing never engaged, so this test would pass vacuously: {transform:?}"
        );

        let (rx, ry, pw, ph) =
            draw::pill_position(&state, state.draw_width.get(), state.draw_height.get());
        let (_, _, bw, _) = transform.body_rect(rx, ry, pw, ph);
        let painted = painted_silhouette(&state).2;
        assert_eq!(
            hit_rect(),
            resting_hit,
            "crossing deformation must not change hit geometry"
        );
        assert!(
            (painted - bw).abs() <= 2.0,
            "painted width {painted} must match body_rect's {bw}; applying the \
         crossing transform a second time would paint {:.1}",
            bw * transform.crossing_x
        );
        assert!(
            painted < resting - 1.0,
            "a seam crossing must actually narrow the body: {painted} vs resting {resting}"
        );
    }

    /// The bounding box of everything the pill painted, in surface pixels.
    ///
    /// Raster measurements can catch renderer mistakes that model-only tests
    /// cannot, such as omitting a transform or applying it twice.
    fn painted_silhouette(state: &PillState) -> (f64, f64, f64, f64) {
        let w = DICTATION_WINDOW_WIDTH;
        let h = DICTATION_WINDOW_HEIGHT;
        let RawPixels {
            pixels: data,
            stride,
        } = paint(state);
        let (mut x0, mut y0, mut x1, mut y1) = (w as f64, h as f64, -1.0_f64, -1.0_f64);
        for row in 0..h as usize {
            for col in 0..w as usize {
                let at = row * stride + col * 4;
                // ARGB32 in native byte order: B, G, R, A.
                if BODY_COVERED(data[at + 3]) {
                    x0 = x0.min(col as f64);
                    y0 = y0.min(row as f64);
                    x1 = x1.max(col as f64);
                    y1 = y1.max(row as f64);
                }
            }
        }
        assert!(x1 >= 0.0, "nothing was painted at all");
        (x0, y0, x1 - x0 + 1.0, y1 - y0 + 1.0)
    }

    /// How far the ink's horizontal centre drifts from the top rows to the bottom.
    ///
    /// This is the signature of a shear, and the bounding box cannot see it. A lean
    /// pivots the silhouette about the axes' midpoints, so the box keeps the same
    /// corners -- the contour's own test measures the whole movement as under 0.3px at
    /// 120x32. What does move is the centre line: under a lean the top rows sit left of
    /// the bottom rows (or right of them), and under a symmetric squeeze every row
    /// shares one centre. So the measurement is the difference between the centroid of
    /// the top quarter and the centroid of the bottom quarter, which is zero for the
    /// squeeze the feature replaced and non-zero for the tilt it added.
    fn painted_lean(state: &PillState) -> f64 {
        let w = DICTATION_WINDOW_WIDTH;
        let h = DICTATION_WINDOW_HEIGHT;
        let RawPixels {
            pixels: data,
            stride,
        } = paint(state);
        let mut row_centre = [0.0_f64; DICTATION_WINDOW_HEIGHT as usize];
        let mut painted_rows = 0usize;
        for row in 0..h as usize {
            let mut sum = 0.0;
            let mut count = 0.0;
            for col in 0..w as usize {
                if BODY_COVERED(data[row * stride + col * 4 + 3]) {
                    sum += col as f64;
                    count += 1.0;
                }
            }
            if count > 0.0 {
                row_centre[row] = sum / count;
                painted_rows += 1;
            }
        }
        assert!(painted_rows > 8, "nothing was painted at all");
        // Average the quarter nearest each end, skipping the cap rows where the
        // silhouette narrows to a point and the centroid is dominated by rounding.
        let band = (painted_rows / 4).max(2);
        let rows: Vec<usize> = (0..h as usize)
            .filter(|row| {
                let mut any = false;
                for col in 0..w as usize {
                    any |= BODY_COVERED(data[*row * stride + col * 4 + 3]);
                }
                any
            })
            .collect();
        let top: f64 = rows[..band].iter().map(|row| row_centre[*row]).sum::<f64>() / band as f64;
        let bottom: f64 = rows[rows.len() - band..]
            .iter()
            .map(|row| row_centre[*row])
            .sum::<f64>()
            / band as f64;
        top - bottom
    }

    /// Coverage of the body rather than of everything the pill lays down.
    ///
    /// The glass material paints a drop shadow outside the silhouette, peaking
    /// near alpha 0.13, and every silhouette measurement here would otherwise
    /// grow by the shadow's reach and read a soft edge as the pill's own. The
    /// body tint is at least 0.55 and the specular border at least 0.47, so this
    /// threshold sits in the gap and measures the body the shape describes.
    const BODY_COVERED: fn(u8) -> bool = |alpha| alpha > 100;

    /// Total alpha painted anywhere on the surface.
    ///
    /// The silhouette cannot see the difference between a plain border and a
    /// brightened one with a ring inside it: both sit inside the same outline, so
    /// the bounding box is identical. This measures how much was laid down, which
    /// is the only pixel-level way to tell an emphasised frame from a bare one.
    fn painted_ink(state: &PillState) -> f64 {
        let w = DICTATION_WINDOW_WIDTH;
        let h = DICTATION_WINDOW_HEIGHT;
        let RawPixels {
            pixels: data,
            stride,
        } = paint(state);
        let mut total = 0.0;
        for row in 0..h as usize {
            for col in 0..w as usize {
                total += f64::from(data[row * stride + col * 4 + 3]);
            }
        }
        total / 255.0
    }

    /// Start a recording without retaining frames from a previous, longer run.
    fn clear_capture_frames(dir: &std::path::Path, prefix: &str) -> std::io::Result<()> {
        std::fs::create_dir_all(dir)?;
        for entry in std::fs::read_dir(dir)? {
            let entry = entry?;
            let name = entry.file_name();
            let Some(name) = name.to_str() else { continue };
            let number = name
                .strip_prefix(prefix)
                .and_then(|s| s.strip_suffix(".bgra"));
            if entry.file_type()?.is_file()
                && number.is_some_and(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
            {
                std::fs::remove_file(entry.path())?;
            }
        }
        Ok(())
    }

    #[test]
    fn capture_cleanup_removes_only_its_numbered_frames() {
        with_gtk(capture_cleanup_removes_only_its_numbered_frames_on_owner);
    }

    fn capture_cleanup_removes_only_its_numbered_frames_on_owner() {
        let dir = std::env::temp_dir().join(format!("maus-capture-cleanup-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        for name in [
            "000.bgra",
            "096.bgra",
            "lean000.bgra",
            "lean099.bgra",
            "edge000.bgra",
            "notes.txt",
        ] {
            std::fs::write(dir.join(name), b"old").unwrap();
        }
        clear_capture_frames(&dir, "").unwrap();
        assert!(!dir.join("000.bgra").exists());
        assert!(!dir.join("096.bgra").exists());
        assert!(dir.join("lean000.bgra").exists());
        assert!(dir.join("lean099.bgra").exists());
        assert!(dir.join("edge000.bgra").exists());
        assert!(dir.join("notes.txt").exists());
        clear_capture_frames(&dir, "lean").unwrap();
        assert!(!dir.join("lean000.bgra").exists());
        assert!(!dir.join("lean099.bgra").exists());
        assert!(dir.join("edge000.bgra").exists());
        assert!(dir.join("notes.txt").exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Writes one painted frame to `PILL_CAPTURE_DIR` so the deformation can be
    /// looked at without a compositor.
    ///
    /// The format is tightly packed **raw BGRA**, not PNG: four bytes per pixel,
    /// rows back to back, `DICTATION_WINDOW_WIDTH * DICTATION_WINDOW_HEIGHT *
    /// 4` bytes per file, named `<state>.bgra`. It is written this way because the
    /// capture is meant to be diffed and averaged, and a raw buffer needs no
    /// decoder; a viewer can open it with an explicit width, height and BGRA
    /// order. The comment here said PNG, which cost a round of confusion and is
    /// worth being exact about.
    ///
    /// Set `PILL_CAPTURE_DIR` to write frames. When it is unset this helper
    /// skips file output; callers may still run their timeline assertions, while
    /// recording-only callers can choose to return early.
    fn dump(state: &PillState, name: &str) {
        let Some(dir) = std::env::var_os("PILL_CAPTURE_DIR") else {
            return;
        };
        let w = DICTATION_WINDOW_WIDTH;
        let h = DICTATION_WINDOW_HEIGHT;
        let RawPixels {
            pixels: data,
            stride,
        } = paint(state);
        let mut raw = Vec::with_capacity(stride * h as usize);
        for row in 0..h as usize {
            let start = row * stride;
            raw.extend_from_slice(&data[start..start + w as usize * 4]);
        }
        let dir = std::path::PathBuf::from(dir);
        std::fs::create_dir_all(&dir).ok();
        std::fs::write(dir.join(format!("{name}.bgra")), &raw).expect("raw");
    }

    #[test]
    fn a_click_only_stop_press_does_not_flash_the_cancel_ring() {
        with_gtk(|| {
            // The press that stops a take: on the body, no drag on offer, so it is
            // click-only. The tick finds the pill undraggable and must neither mark the
            // click cancelled nor flash the cancel ring at a press that refused nothing.
            let state = recording_state();
            state.pointer_down.set(true);
            state.press_arm.set(rust_pill_shared::PressArm::ClickOnly);
            state.long_press_active.set(true);
            state.phase.set(Phase::Recording);
            tick_long_press(&state, 0.016);
            assert!(!state.long_press_active.get());
            assert!(
                !state.drag_cancelled.get(),
                "the click must still reach the body"
            );
            assert_eq!(
                state.cancel_flash.get(),
                0.0,
                "a stop click is not a cancel"
            );

            // The same frame for an eligible press that lost its offer is a refusal.
            state.long_press_active.set(true);
            state.press_arm.set(rust_pill_shared::PressArm::Eligible);
            tick_long_press(&state, 0.016);
            assert!(state.drag_cancelled.get());
            assert!(state.cancel_flash.get() > 0.0);
        });
    }

    #[test]
    fn a_refused_stationary_hold_needs_its_window_cursor_cleared() {
        with_gtk(|| {
            let state = recording_state();
            state.pointer_down.set(true);
            state.press_arm.set(rust_pill_shared::PressArm::Eligible);
            state.long_press_active.set(true);
            state.phase.set(Phase::Recording);
            tick_long_press(&state, 0.016);
            assert!(cancelled_hold_needs_cursor_reset(true, &state));
            assert!(!cancelled_hold_needs_cursor_reset(false, &state));
            state.dragging.set(true);
            assert!(
                !cancelled_hold_needs_cursor_reset(true, &state),
                "arming keeps the closed hand"
            );
            state.dragging.set(false);
            state.pointer_down.set(false);
            assert!(
                !cancelled_hold_needs_cursor_reset(true, &state),
                "release handles its own cursor"
            );
            state.pointer_down.set(true);
            state.long_press_active.set(true);
            assert!(
                !cancelled_hold_needs_cursor_reset(true, &state),
                "a still-pending hold needs no reset"
            );
        });
    }

    #[test]
    fn style_count_only_changes_request_a_frame() {
        with_gtk(|| {
            let state = recording_state();
            on_style_info(2, "Same style".into(), &state);
            state.stale.set(false);
            on_style_info(1, "Same style".into(), &state);
            assert!(
                state.stale.get(),
                "removing the selector must request paint even when its name is unchanged"
            );
            state.stale.set(false);
            on_style_info(2, "Same style".into(), &state);
            assert!(
                state.stale.get(),
                "restoring the selector must request paint"
            );
            state.stale.set(false);
            on_style_info(2, "Same style".into(), &state);
            assert!(
                !state.stale.get(),
                "identical metadata does not require a frame"
            );
        });
    }

    /// Manual capture tool, not a check: writes frames only when `PILL_CAPTURE_DIR`
    /// is set, and asserts nothing. Run with `PILL_CAPTURE_DIR=... cargo test --bins
    /// -- --ignored dump_the_deformation_states`. Left un-ignored it reported a pass
    /// on every run without testing anything.
    #[test]
    #[ignore = "manual capture tool; set PILL_CAPTURE_DIR and run with --ignored"]
    fn dump_the_deformation_states() {
        with_gtk(dump_the_deformation_states_on_owner);
    }

    fn dump_the_deformation_states_on_owner() {
        let Some(dir) = std::env::var_os("PILL_CAPTURE_DIR") else {
            return;
        };
        let _ = dir;
        let state = recording_state();
        dump(&state, "00-rest");
        for (name, depth) in [("01-crossing-quarter", 0.25), ("02-crossing-full", 1.0)] {
            settle(
                &state,
                rust_pill_shared::boundary::WindowContact::on_axes(depth, 0.0),
            );
            dump(&state, name);
        }
        settle(
            &state,
            rust_pill_shared::boundary::WindowContact::on_axes(1.0, 1.0),
        );
        dump(&state, "03-both-axes");
        settle(&state, rust_pill_shared::boundary::WindowContact::NONE);
        dump(&state, "04-recovered");
    }

    /// The recording has to show motion, or it is a still with extra files.
    ///
    /// This is the check the delivery actually needs: the first version of the
    /// recorder stepped the integrator to convergence before every frame, so all 96
    /// frames carried the same settled shape and the sequence proved nothing. Reading
    /// the extents back per frame is what catches that class of mistake, and it is
    /// cheaper than looking at the GIF.
    #[test]
    fn the_recorded_sequence_moves_and_returns_to_rest() {
        with_gtk(the_recorded_sequence_moves_and_returns_to_rest_on_owner);
    }

    fn the_recorded_sequence_moves_and_returns_to_rest_on_owner() {
        let state = recording_state();
        let mut widths = Vec::new();
        let step = |state: &Rc<PillState>| {
            state
                .boundary
                .borrow_mut()
                .advance(200.0, 1.0 / 60.0, false);
            let (_, _, w, _) = painted_silhouette(state);
            w
        };
        state
            .boundary
            .borrow_mut()
            .set_target(rust_pill_shared::boundary::WindowContact::NONE);
        for _ in 0..8 {
            widths.push(step(&state));
        }
        state
            .boundary
            .borrow_mut()
            .set_target(rust_pill_shared::boundary::WindowContact::on_axes(1.0, 0.0));
        for _ in 0..30 {
            widths.push(step(&state));
        }
        for _ in 0..40 {
            widths.push(step(&state));
        }
        state
            .boundary
            .borrow_mut()
            .set_target(rust_pill_shared::boundary::WindowContact::NONE);
        for _ in 0..40 {
            widths.push(step(&state));
        }

        let narrowest = widths.iter().cloned().fold(f64::MAX, f64::min);
        let widest = widths.iter().cloned().fold(f64::MIN, f64::max);
        assert!(
            widest - narrowest > 4.0,
            "the silhouette must travel: {widest} .. {narrowest}"
        );
        // Travelling is not enough: jumping straight to the settled shape would also
        // change the width. What makes the sequence a recording is the spring passing
        // through intermediate shapes, so count how many distinct ones it visits.
        let mut distinct: Vec<f64> = widths.clone();
        distinct.sort_by(|a, b| a.partial_cmp(b).expect("finite"));
        distinct.dedup();
        assert!(
            distinct.len() >= 4,
            "the spring must travel through intermediate shapes, saw {}: {distinct:?}",
            distinct.len()
        );
        assert_eq!(widths.first(), widths.last(), "back to the resting width");
    }

    fn engage_test_seam(state: &PillState) {
        let mut frame = rust_pill_shared::deform::CrossingFrame {
            monitor_x: 0.0,
            monitor_y: 0.0,
            monitor_width: 1920.0,
            monitor_height: 1080.0,
            pill_cx: 1900.0,
            pill_cy: 500.0,
            now: 0.0,
            dt: 1.0 / 60.0,
            stiffness: SPRING_STIFFNESS,
            reduced_motion: false,
        };
        state.crossing.borrow_mut().advance(&frame);
        frame.monitor_x = 1920.0;
        frame.pill_cx = 2000.0;
        for step in 1..8 {
            frame.now = step as f64 / 60.0;
            state.crossing.borrow_mut().advance(&frame);
        }
    }

    /// The contact each blue-flash case paints against. Case 5 repeats case 0 with
    /// the expand collapsed; case 4 is a seam, handled by the caller.
    fn blue_flash_contact(case: usize) -> rust_pill_shared::boundary::WindowContact {
        use rust_pill_shared::boundary::{WindowContact, PRESS_RIGHT};
        match case {
            0 | 5 => WindowContact {
                depth_x: 1.0,
                depth_y: 0.0,
                toward_x: PRESS_RIGHT,
                toward_y: 0,
            },
            1 => WindowContact {
                depth_x: 1.0,
                depth_y: 1.0,
                toward_x: -1,
                toward_y: 1,
            },
            2 => WindowContact {
                depth_x: 0.0,
                depth_y: 1.0,
                toward_x: 0,
                toward_y: -1,
            },
            _ => WindowContact::NONE,
        }
    }

    /// Lets the boundary settle over 60 frames. With `travel`, the pill moves by that
    /// step each frame, so the lean samples are real.
    fn settle_boundary(state: &PillState, travel: Option<(f64, f64)>) {
        for frame in 0..60 {
            if let Some((step_x, step_y)) = travel {
                state.boundary.borrow().note_travel(
                    frame as f64 * step_x,
                    frame as f64 * step_y,
                    1.0 / 60.0,
                );
            }
            state
                .boundary
                .borrow_mut()
                .advance(200.0, 1.0 / 60.0, false);
        }
    }

    /// Strokes one closed polygon, the way the flash is meant to look.
    fn stroke_polygon(
        cr: &cairo::Context,
        points: &[(f64, f64)],
        rgb: (f64, f64, f64),
        alpha: f64,
        width: f64,
    ) {
        let (first, rest) = points.split_first().unwrap();
        cr.move_to(first.0, first.1);
        for &(x, y) in rest {
            cr.line_to(x, y);
        }
        cr.close_path();
        cr.set_source_rgba(rgb.0, rgb.1, rgb.2, alpha);
        cr.set_line_width(width);
        cr.stroke().unwrap();
    }

    /// The reference the flash is compared against: the two contour rings, stroked
    /// independently of the painter under test.
    fn stroke_flash_reference(
        expected: &cairo::ImageSurface,
        state: &PillState,
        body: &rust_pill_shared::boundary::BodyPlan,
    ) {
        let cr = cairo::Context::new(expected).expect("reference context");
        let (ox, oy) = state.content_offset();
        cr.translate(ox, oy);
        for (outset, color, width) in [
            (
                FLASH_BLUE_INSET + 1.5,
                FLASH_BLUE_GLOW_COLOR,
                FLASH_BLUE_BORDER_WIDTH + 2.0,
            ),
            (FLASH_BLUE_INSET, FLASH_BLUE_COLOR, FLASH_BLUE_BORDER_WIDTH),
        ] {
            let alpha = if outset > FLASH_BLUE_INSET { 0.35 } else { 1.0 };
            let contour = body.outline.outset(outset);
            stroke_polygon(&cr, contour.points(), color, alpha, width);
        }
    }

    #[test]
    fn blue_flash_follows_painted_press_and_lean_contours() {
        with_gtk(|| {
            use rust_pill_shared::boundary::frame_for;
            for case in 0..6 {
                let state = recording_state();
                if case == 5 {
                    state.expand_t.set(0.0);
                }
                state
                    .boundary
                    .borrow_mut()
                    .set_target(blue_flash_contact(case));
                if case == 4 {
                    engage_test_seam(&state);
                }
                settle_boundary(&state, (case == 3).then_some((8.0, -3.0)));
                let ww = state.draw_width.get();
                let wh = state.draw_height.get();
                let (transform, body) = frame_for(
                    &*state,
                    crate::draw::pill_position(&state, ww, wh),
                    state.expand_t.get(),
                )
                .expect("body");
                assert!(transform.requires_contour_overlay());
                if case == 4 {
                    assert!(!transform.has_deformed_contour());
                }
                let baseline = paint(&state);
                let mut expected = cairo::ImageSurface::create_for_data(
                    baseline.pixels,
                    cairo::Format::ARgb32,
                    DICTATION_WINDOW_WIDTH,
                    DICTATION_WINDOW_HEIGHT,
                    baseline.stride as i32,
                )
                .expect("reference surface");
                stroke_flash_reference(&expected, &state, &body);
                state.flash_blue_active.set(true);
                state.flash_blue_elapsed.set(FLASH_BLUE_DURATION / 2.0);
                let actual = paint(&state);
                let reference = expected.data().unwrap();
                let delta: u64 = reference
                    .iter()
                    .zip(&actual.pixels)
                    .map(|(&a, &b)| a.abs_diff(b) as u64)
                    .sum();
                assert!(
                    delta < 1000,
                    "case {case}: flash differs from independently stroked body contour by {delta}"
                );
            }
        });
    }

    /// Recording of the ring painter, used as the reference for the long-press ring.
    struct ReferenceRing<'a>(&'a cairo::Context);

    impl rust_pill_shared::RingPainter for ReferenceRing<'_> {
        fn set_round_caps(&mut self) {
            self.0.set_line_cap(cairo::LineCap::Round);
        }
        fn begin_stroke(&mut self, rgba: [f64; 4], width: f64) {
            self.0.set_source_rgba(rgba[0], rgba[1], rgba[2], rgba[3]);
            self.0.set_line_width(width);
            self.0.new_sub_path();
        }
        fn move_to(&mut self, x: f64, y: f64) {
            self.0.move_to(x, y);
        }
        fn line_to(&mut self, x: f64, y: f64) {
            self.0.line_to(x, y);
        }
        fn stroke(&mut self) {
            self.0.stroke().unwrap();
        }
        fn fill_circle(&mut self, x: f64, y: f64, radius: f64, rgba: [f64; 4]) {
            self.0.set_source_rgba(rgba[0], rgba[1], rgba[2], rgba[3]);
            self.0.new_sub_path();
            self.0.arc(x, y, radius, 0.0, std::f64::consts::TAU);
            self.0.fill().unwrap();
        }
        fn shaded_segments<I: Iterator<Item = rust_pill_shared::RingSegment>>(
            &mut self,
            segments: I,
        ) {
            for s in segments {
                self.0.set_line_width(s.width);
                self.0
                    .set_source_rgba(s.rgba[0], s.rgba[1], s.rgba[2], s.rgba[3]);
                self.0.move_to(s.x1, s.y1);
                self.0.line_to(s.x2, s.y2);
                self.0.stroke().unwrap();
            }
        }
    }

    /// Drives one ring case to the state under test: an optional locate ramp of
    /// `ticks` frames, then the arm pulse, with both halos active.
    fn drive_ring_case(state: &PillState, ticks: usize) {
        state.ring.start_locate(Default::default());
        for _ in 0..ticks {
            state.ring.tick(Default::default(), 1.0 / 60.0);
        }
        state.ring.arm();
        for _ in 0..12 {
            state.ring.tick(Default::default(), 1.0 / 60.0);
        }
        assert!(state.ring.alpha() > 0.0);
        assert!(rust_pill_shared::pulse_is_running(state.ring.arm_pulse()));
        assert!(
            rust_pill_shared::pulse_progress(state.ring.arm_pulse())
                > rust_pill_shared::RING_PULSE_ECHO_DELAY,
            "both halos must be active"
        );
    }

    /// Paints the ring onto the reference surface, through the contour it is meant to follow.
    fn paint_ring_reference(
        expected: &cairo::ImageSurface,
        state: &PillState,
        rect: (f64, f64, f64, f64),
        body: &rust_pill_shared::boundary::BodyPlan,
    ) {
        let (x, y, w, h) = rect;
        let cr = cairo::Context::new(expected).unwrap();
        let (ox, oy) = state.content_offset();
        cr.translate(ox, oy);
        cr.set_line_cap(cairo::LineCap::Round);
        cr.set_line_join(cairo::LineJoin::Round);
        assert!(rust_pill_shared::paint_ring_frame_on_body(
            &mut ReferenceRing(&cr),
            state,
            rust_pill_shared::PillRect::new(x, y, w, h),
            body,
            rust_pill_shared::LONG_PRESS_OUTLINE_COLOR
        ));
    }

    #[test]
    fn long_press_ring_and_pulse_follow_the_painted_contour() {
        with_gtk(|| {
            use rust_pill_shared::boundary::{frame_for, WindowContact, PRESS_RIGHT};
            for (ticks, seam, collapsed) in [
                (8, false, false),
                (24, false, false),
                (8, true, false),
                (8, false, true),
            ] {
                let state = recording_state();
                if collapsed {
                    state.expand_t.set(0.0);
                }
                if seam {
                    engage_test_seam(&state);
                }
                let contact = if seam {
                    WindowContact::NONE
                } else {
                    WindowContact {
                        depth_x: 1.0,
                        depth_y: 0.0,
                        toward_x: PRESS_RIGHT,
                        toward_y: 0,
                    }
                };
                state.boundary.borrow_mut().set_target(contact);
                settle_boundary(&state, (!seam).then_some((5.0, 0.0)));
                let (ww, wh) = (state.draw_width.get(), state.draw_height.get());
                let (x, y, w, h) = crate::draw::pill_position(&state, ww, wh);
                let (transform, body) =
                    frame_for(&*state, (x, y, w, h), state.expand_t.get()).unwrap();
                assert!(transform.requires_contour_overlay());
                if seam {
                    assert!(!transform.has_deformed_contour());
                }
                let baseline = paint(&state);
                drive_ring_case(&state, ticks);
                let mut expected = cairo::ImageSurface::create_for_data(
                    baseline.pixels,
                    cairo::Format::ARgb32,
                    DICTATION_WINDOW_WIDTH,
                    DICTATION_WINDOW_HEIGHT,
                    baseline.stride as i32,
                )
                .unwrap();
                paint_ring_reference(&expected, &state, (x, y, w, h), &body);
                let actual = paint(&state);
                let reference = expected.data().unwrap();
                let delta: u64 = reference
                    .iter()
                    .zip(&actual.pixels)
                    .map(|(&a, &b)| a.abs_diff(b) as u64)
                    .sum();
                assert!(
                    delta < 1000,
                    "at tick {ticks}, ring pixels differ from the contour reference by {delta}"
                );
            }
        });
    }

    /// The recording must show the *press*, not just a widget getting narrower.
    ///
    /// The first version of this recording drove `on_axes`, which deliberately leaves
    /// both sides unnamed, so every frame squeezed symmetrically about the centre.
    /// That is the exact shape the feature was built to replace -- and it was being
    /// published as the evidence for the feature. Width alone cannot tell the two
    /// apart, so this asserts the edge that does not move.
    #[test]
    fn the_recorded_press_holds_the_far_edge() {
        with_gtk(the_recorded_press_holds_the_far_edge_on_owner);
    }

    fn the_recorded_press_holds_the_far_edge_on_owner() {
        let state = recording_state();
        let frame = |state: &Rc<PillState>| {
            state
                .boundary
                .borrow_mut()
                .advance(200.0, 1.0 / 60.0, false);
            painted_silhouette(state)
        };
        state
            .boundary
            .borrow_mut()
            .set_target(rust_pill_shared::boundary::WindowContact::NONE);
        for _ in 0..8 {
            let _ = frame(&state);
        }
        let (rest_left, rest_right) = {
            let (x, _, w, _) = painted_silhouette(&state);
            (x, x + w)
        };
        // A1 meets a window's left edge: the pill's right side is the one in contact,
        // so the left end is the far edge and must not move at all.
        state
            .boundary
            .borrow_mut()
            .set_target(rust_pill_shared::boundary::WindowContact {
                depth_x: 1.0,
                depth_y: 0.0,
                toward_x: rust_pill_shared::boundary::PRESS_RIGHT,
                toward_y: 0,
            });
        for _ in 0..30 {
            let _ = frame(&state);
        }
        let (x, _, w, _) = painted_silhouette(&state);
        assert!(
            (x - rest_left).abs() <= 1.0,
            "the far edge must hold: left was {rest_left}, now {x}"
        );
        assert!(
            rest_right - (x + w) > 3.0,
            "the pressed end must travel in: right was {rest_right}, now {}",
            x + w
        );
    }

    /// Records the whole deformation as a frame sequence, which is the evidence a
    /// still cannot give.
    ///
    /// A boundary deformation exists only between frames: the pill bows, holds while
    /// it straddles the edge and springs back when the window leaves. Three stills
    /// are three points and say nothing about the motion between them, so each frame
    /// here is the real integrator's output at 60 Hz, written in order.
    ///
    /// The timeline is the interaction the design describes, in real time: the pill
    /// meets a window edge, reaches full contact, is held against it, and the window
    /// then leaves. `PILL_CAPTURE_DIR` optionally selects a frame-output directory;
    /// the timeline assertions also run when it is unset.
    #[test]
    fn record_the_deformation() {
        with_gtk(record_the_deformation_on_owner);
    }

    fn record_the_deformation_on_owner() {
        if let Some(dir) = std::env::var_os("PILL_CAPTURE_DIR") {
            clear_capture_frames(std::path::Path::new(&dir), "").expect("clear window capture");
        }
        // This runs whether or not a capture directory is set: `dump` writes nothing
        // when `PILL_CAPTURE_DIR` is unset, but the timeline and its assertions are
        // the gate. An earlier version returned early here, so CI validated nothing
        // about the recorder and a timeline that wrote settled or missing frames
        // would still have passed.
        let state = recording_state();
        const FRAME_SECONDS: f64 = 1.0 / 60.0;
        // One `advance` per frame, at the same dt a real frame uses. Stepping the
        // integrator to convergence first would write a settled shape on every
        // frame and record no motion at all.
        let mut frame = 0;
        // Every frame's painted silhouette, so the timeline is asserted rather than
        // only drawn: `dump` is skipped in CI, and an assertion that never runs is
        // not evidence.
        let mut painted: Vec<(f64, f64, f64, f64)> = Vec::new();
        let mut hold = |state: &Rc<PillState>, frames: usize| {
            for _ in 0..frames {
                state
                    .boundary
                    .borrow_mut()
                    .advance(200.0, FRAME_SECONDS, false);
                painted.push(painted_silhouette(state));
                dump(state, &format!("{frame:03}"));
                frame += 1;
            }
        };

        // The recording has to name the side, or it records the symmetric squeeze
        // and not the press: `on_axes` deliberately leaves both sides unnamed, and a
        // centred squeeze is exactly the shape that failed to read as meeting
        // something. This is the window's left edge, so the pill's right side is the
        // one in contact and the far edge holds.
        let against_a_left_edge =
            |depth_x: f64, depth_y: f64| rust_pill_shared::boundary::WindowContact {
                depth_x,
                depth_y,
                toward_x: rust_pill_shared::boundary::PRESS_RIGHT,
                toward_y: if depth_y > 0.0 {
                    rust_pill_shared::boundary::PRESS_BOTTOM
                } else {
                    0
                },
            };
        // Rest, so the recording opens on the shape the pill holds all day.
        state
            .boundary
            .borrow_mut()
            .set_target(rust_pill_shared::boundary::WindowContact::NONE);
        hold(&state, 8);

        // The window's edge arrives under the pill: the target jumps to full
        // contact on X and the spring does the rest, over about a third of a second.
        state
            .boundary
            .borrow_mut()
            .set_target(against_a_left_edge(1.0, 0.0));
        hold(&state, 22);

        // Held against the edge, then a second edge meets the perpendicular axis.
        hold(&state, 10);
        state
            .boundary
            .borrow_mut()
            .set_target(against_a_left_edge(1.0, 1.0));
        hold(&state, 22);

        // The window leaves: everything springs back to rest, which the last frames
        // have to show as the original shape, not as a near-miss.
        state
            .boundary
            .borrow_mut()
            .set_target(rust_pill_shared::boundary::WindowContact::NONE);
        hold(&state, 34);

        // Verify each stage of the actual captured timeline. A single width
        // range and matching endpoints would also pass a recording that skipped
        // the second edge or teleported between its resting and pressed shapes.
        let rest = painted[7];
        let side = painted[39];
        let corner = painted[61];
        let settled = painted[95];
        assert!(
            side.2 < rest.2 - 2.0 && side.3 > rest.3,
            "the window side must squeeze and lengthen the pill: rest {rest:?}, side {side:?}"
        );
        assert!(
            corner.3 < side.3 - 2.0,
            "the second window edge must change the side-pressed shape: side {side:?}, corner {corner:?}"
        );
        assert!(
            (rest.2 - settled.2).abs() <= 1.0 && (rest.3 - settled.3).abs() <= 1.0,
            "the recording must end at the resting size, started {rest:?} ended {settled:?}"
        );
        let mut side_widths: Vec<_> = painted[8..40].iter().map(|frame| frame.2 as i32).collect();
        side_widths.sort_unstable();
        side_widths.dedup();
        assert!(
            side_widths.len() >= 4,
            "window contact must pass through intermediate painted widths: {side_widths:?}"
        );
        for (index, pair) in painted.windows(2).enumerate() {
            let corners =
                |(x, y, width, height): (f64, f64, f64, f64)| [x, y, x + width, y + height];
            let before = corners(pair[0]);
            let after = corners(pair[1]);
            assert!(
                before.iter().zip(after).all(|(a, b)| (a - b).abs() <= 4.0),
                "painted bounds jumped between frames {index} and {}: {:?} -> {:?}",
                index + 1,
                pair[0],
                pair[1]
            );
        }
    }

    // Contact for the synthetic lean recorder. The window is fixed in root
    // space, while the toplevel origin moves the visible local pill through it.
    fn lean_recording_contact(
        origin_x: f64,
        local: (f64, f64, f64, f64),
        window: rust_pill_shared::edge::MonitorRect,
        monitor: rust_pill_shared::edge::MonitorRect,
    ) -> rust_pill_shared::boundary::WindowContact {
        let pill = rust_pill_shared::edge::MonitorRect::without_id(
            origin_x + local.0,
            local.1,
            local.2,
            local.3,
        );
        rust_pill_shared::boundary::window_contact(
            pill,
            Some(rust_pill_shared::boundary::WindowCover::of(window)),
            monitor,
        )
    }

    #[test]
    fn lean_recording_contact_tracks_the_actual_pill_footprint() {
        with_gtk(lean_recording_contact_tracks_the_actual_pill_footprint_on_owner);
    }

    fn lean_recording_contact_tracks_the_actual_pill_footprint_on_owner() {
        use rust_pill_shared::edge::MonitorRect;
        let state = recording_state();
        let local = draw::pill_position(&state, state.draw_width.get(), state.draw_height.get());
        let window = MonitorRect::without_id(232.0, 0.0, 400.0, 400.0);
        let monitor = MonitorRect::without_id(0.0, 0.0, 1920.0, 1080.0);
        // This independent geometry precondition prevents the canvas from standing
        // in for the much smaller painted pill.
        assert_eq!((local.0, local.2), (40.0, 120.0));
        let start = lean_recording_contact(40.0, local, window, monitor);
        assert_eq!(start.depth_x, 0.0, "32px before the window is rest");
        let crossing = lean_recording_contact(112.0, local, window, monitor);
        assert!(crossing.depth_x > 0.9, "40px across must press the edge");
        let departed = lean_recording_contact(200.0, local, window, monitor);
        assert_eq!(
            departed.depth_x, 0.0,
            "once fully inside, contact must clear"
        );
    }

    /// Records motion leaning the pill, which no contact-only recording can show.
    ///
    /// Every other recorder here drives `set_target` and nothing else, so the pill's
    /// origin never changes and `note_travel` never has a displacement to measure. The
    /// lean is driven by travel and not by contact (#428 §3.4 asks for response to "relative
    /// movement speed"), so a timeline built only from contacts records a pill that
    /// compresses symmetrically and never leans -- which is exactly the shape #428 §3.2 says
    /// it replaced.
    ///
    /// That is why the published contact sheet showed no lean: the frames were real, and
    /// the timeline had no motion in it. This timeline moves the pill, meets a window
    /// edge, travels along it, and leaves.
    ///
    /// The lean is a shear about the axes' midpoints, so it moves both ends and the far
    /// edge cannot be used to tell it from a squeeze. `the_recorded_press_holds_the_far_edge`
    /// therefore still asserts on a timeline with no travel, where it is the right
    /// instrument. Here the claims are different ones: the top and bottom rows must end
    /// up vertically offset from each other, which a symmetric squeeze can never
    /// produce.
    #[test]
    fn record_the_lean() {
        with_gtk(record_the_lean_on_owner);
    }

    fn record_the_lean_on_owner() {
        if let Some(dir) = std::env::var_os("PILL_CAPTURE_DIR") {
            clear_capture_frames(std::path::Path::new(&dir), "lean").expect("clear lean capture");
        }
        let state = recording_state();
        const FRAME_SECONDS: f64 = 1.0 / 60.0;
        // The 120px pill starts at x=80..200 inside its 200px toplevel.
        // A window edge at 232 starts 32px ahead of the visible leading end.
        const EDGE_X: f64 = 232.0;
        let mut frame = 0;
        // The origin the drag has reached. A held drag tracks the pointer 1:1, so the
        // origin IS the travel the lean is measured from.
        let mut origin_x = 40.0_f64;
        // Keep the model and raster observations alongside each frame. The selected
        // captions claim motion, contact and shape, not just their indices.
        struct LeanFrame {
            origin: f64,
            shear: f64,
            width: f64,
            target: f64,
            depth: f64,
            leading_gap: f64,
        }
        let mut rows: Vec<LeanFrame> = Vec::new();
        let mut hold = |state: &Rc<PillState>, frames: usize, dx: f64| {
            for _ in 0..frames {
                origin_x += dx;
                let contact;
                let leading_gap;
                {
                    let mut rig = state.boundary.borrow_mut();
                    // A held drag reports the pill's own origin every frame, which is
                    // how the real tick does it.
                    rig.note_travel(origin_x, 0.0, FRAME_SECONDS);
                    // Use the visible pill and the same contact calculation as the
                    // native picker, not the wider transparent drawing canvas.
                    let local =
                        draw::pill_position(state, state.draw_width.get(), state.draw_height.get());
                    let window =
                        rust_pill_shared::edge::MonitorRect::without_id(EDGE_X, 0.0, 400.0, 400.0);
                    let monitor =
                        rust_pill_shared::edge::MonitorRect::without_id(0.0, 0.0, 1920.0, 1080.0);
                    leading_gap = EDGE_X - (origin_x + local.0 + local.2);
                    contact = lean_recording_contact(origin_x, local, window, monitor);
                    rig.set_target(contact);
                    rig.advance(200.0, FRAME_SECONDS, false);
                }
                // The pill is painted at its resting place for every frame. The travel
                // is real -- it is what `note_travel` measures the lean from -- but a
                // sheet whose frames also slide sideways makes the shape the hard thing
                // to compare, and the shape is the evidence. Only the silhouette moves
                // here.
                rows.push(LeanFrame {
                    origin: origin_x,
                    shear: painted_lean(state),
                    width: painted_silhouette(state).2,
                    target: contact.depth_x,
                    depth: state.boundary.borrow().influence().depth_x,
                    leading_gap,
                });
                dump(state, &format!("lean{frame:03}"));
                frame += 1;
            }
        };

        // Six frames at rest, then 14 at 480px/s, hold eight, move fully
        // inside the window, and let the spring settle. The captured surface stays
        // fixed to make the changing silhouette easy to compare.
        hold(&state, 6, 0.0);
        hold(&state, 14, 8.0);
        hold(&state, 8, 0.0);
        hold(&state, 20, 8.0);
        hold(&state, 12, 0.0);

        assert_eq!(rows.len(), 60);
        let shear = |index: usize| rows[index].shear.abs();
        // These indices are exactly the plates in lean.json. Geometry proves the
        // touch line independently from the approach cue fed to the rig; raster
        // measurements prove that the pictured silhouette actually leans and dents.
        assert_eq!(rows[0].target, 0.0, "rest has no contact");
        assert!(shear(0) < 0.1, "rest has no visible lean");
        assert!(rows[8].leading_gap > 0.0);
        assert!(
            rows[9].leading_gap.abs() < 1e-9,
            "frame 9 touches the window"
        );
        assert!(shear(9) > shear(8) + 0.05, "lean grows at first touch");
        assert!(rows[14].target > 0.9, "frame 14 has a full press target");
        assert!(
            rows[14].depth > rows[13].depth && rows[14].depth < 0.8,
            "the press spring must still be rising"
        );
        assert!(
            rows[14].width < rows[0].width,
            "the rising press must be painted"
        );
        assert!(
            rows[19].origin > rows[18].origin && rows[19].target > 0.9,
            "frame 19 is pressed while travelling"
        );
        assert!(shear(19) > 0.5, "the travelling frame visibly leans");
        assert_eq!(rows[23].origin, rows[21].origin, "frame 23 is held still");
        assert!(shear(23) + 0.1 < shear(21), "the held lean is decaying");
        assert!(
            rows[23].target > 0.9 && rows[23].depth >= rows[19].depth,
            "the dent holds while the hand is still"
        );
        assert!(
            rows[23].width <= rows[19].width && rows[23].width < rows[0].width,
            "the held dent must remain visible in the raster"
        );
        assert_eq!(rows[46].target, 0.0, "frame 46 is past the edge");
        assert!(
            rows[46].origin > rows[45].origin && shear(46) > 0.5,
            "frame 46 is moving and visibly leaning again"
        );
        assert_eq!(rows[58].target, 0.0, "frame 58 stays inside");
        assert_eq!(rows[58].origin, rows[49].origin, "frame 58 is stopped");
        assert!(
            shear(58) > 0.1 && shear(58) + 0.4 < shear(49),
            "the stopped lean must still be easing out"
        );

        // What the recording has to show: the shape tilts, which a squeeze cannot do.
        let skews: Vec<f64> = rows.iter().map(|row| row.shear).collect();
        let widest = skews.iter().cloned().fold(f64::MIN, f64::max);
        let narrowest = skews.iter().cloned().fold(f64::MAX, f64::min);
        assert!(
            widest - narrowest > 1.2,
            "the recording must show a shear, saw lean {}..{} over {} frames",
            narrowest,
            widest,
            rows.len()
        );
        // Moving *during* the run is what makes it a recording rather than a still, and
        // it is also the only thing the lean is measured from. Asserted on the origin
        // the drag reached rather than on the painted rows: a row can move for its own
        // reasons, and the claim here is that the timeline has motion in it.
        let span =
            rows.last().expect("a last frame").origin - rows.first().expect("a first").origin;
        assert!(
            span.abs() > 100.0,
            "the recording must travel, the origin moved {span}px"
        );
    }

    thread_local! {
        static GTK_TEST_OWNER: Cell<bool> = const { Cell::new(false) };
    }

    fn assert_gtk_owner() {
        assert!(
            GTK_TEST_OWNER.with(Cell::get),
            "GTK fixture must stay on its owner thread"
        );
    }

    /// Runs `body` on the one thread that may touch GTK.
    ///
    /// `gtk::init()` records the calling thread in a thread-local, and a second
    /// call from another thread panics with "Attempted to initialize GTK from two
    /// different threads". That is a panic, so `.ok()` does not absorb it, and the
    /// test harness runs each test on its own thread, which is why the painted
    /// tests cannot each initialise GTK themselves.
    ///
    /// The first caller initialises GTK on a thread it starts itself, and every
    /// caller after that hands the entire test to that same thread. Fixtures are
    /// created, mutated, painted and dropped there; only Send results cross over.
    fn with_gtk<T: Send + 'static>(body: impl FnOnce() -> T + Send + 'static) -> T {
        use std::sync::{mpsc, Mutex, OnceLock};
        /// One unit of work for the GTK thread.
        type Job = Box<dyn FnOnce() + Send>;
        static OWNER: OnceLock<Mutex<mpsc::Sender<Job>>> = OnceLock::new();
        let sender = OWNER.get_or_init(|| {
            let (sender, receiver) = mpsc::channel::<Job>();
            std::thread::spawn(move || {
                GTK_TEST_OWNER.with(|owner| owner.set(true));
                // Only this thread calls `gtk::init`, and only once.
                if gtk::init().is_ok() {
                    crate::font::install_embedded_satoshi();
                }
                while let Ok(job) = receiver.recv() {
                    job();
                }
            });
            Mutex::new(sender)
        });
        let (tx, rx) = mpsc::channel();
        let handle = sender.lock().expect("gtk owner");
        let job = Box::new(move || {
            let _ = tx.send(std::panic::catch_unwind(std::panic::AssertUnwindSafe(body)));
        });
        let sent = handle.send(job);
        drop(handle);
        sent.expect("gtk owner is alive");
        match rx.recv().expect("gtk owner answered") {
            Ok(value) => value,
            Err(panic) => std::panic::resume_unwind(panic),
        }
    }

    #[test]
    fn registered_embedded_font_resolves_in_pango() {
        with_gtk(|| {
            let widget = gtk::Label::new(None);
            let context = widget.pango_context();
            let description = pango::FontDescription::from_string("Satoshi Medium 12");
            let font = context
                .load_font(&description)
                .expect("Pango must load a font");
            assert_eq!(font.describe().family().as_deref(), Some("Satoshi"));
        });
    }

    #[test]
    fn fixture_owner_is_enforced_and_a_panic_does_not_kill_the_worker() {
        assert!(std::panic::catch_unwind(assert_gtk_owner).is_err());
        assert!(std::panic::catch_unwind(|| with_gtk(|| panic!("fixture panic"))).is_err());
        with_gtk(assert_gtk_owner);
    }

    /// A backend with no window introspection leaves the contact at rest.
    ///
    /// Issue #428 requires that an unsupported environment "falls back cleanly
    /// without breaking dragging or monitor-edge behaviour". Two backends qualify,
    /// and for different reasons: Wayland has no protocol for another client's
    /// geometry, and the X11 walk reaches Xlib through
    /// `gdk_x11_display_get_xdisplay`, which does not exist on a Wayland session.
    ///
    /// This is the test the issue lists and the branch did not have. It calls the
    /// predicate `application_window_contact` branches on, not a copy of it, so
    /// dropping the gate fails here rather than quietly reaching a display call that
    /// has nothing behind it. A local copy would have passed whatever the renderer
    /// did - the mistake `probe_meets_bounds` already documents.
    #[test]
    fn a_backend_without_window_introspection_leaves_the_contact_at_rest() {
        with_gtk(a_backend_without_window_introspection_leaves_the_contact_at_rest_on_owner);
    }

    fn a_backend_without_window_introspection_leaves_the_contact_at_rest_on_owner() {
        for scale in [1.0, 2.0, 0.0, f64::NAN, f64::INFINITY] {
            assert!(
                !window_introspection_available(Backend::PlainWayland, scale),
                "a Wayland session must not walk the X11 window list at scale {scale}"
            );
            assert!(
                !window_introspection_available(Backend::LayerShell, scale),
                "a layer-shell session must not walk the X11 window list at scale {scale}"
            );
        }
        assert!(
            window_introspection_available(Backend::X11, 1.0),
            "an X11 session with a real scale must measure window geometry"
        );
        assert!(window_introspection_available(Backend::X11, 2.5));
        // A scale that is not positive and finite would make the pill rectangle
        // degenerate, so the contact would be measured against a probe that does not
        // exist. `NONE` is the honest answer, and the pill keeps its screen-edge
        // contact, which is worked out locally and never goes through this gate.
        for scale in [0.0, -1.0, f64::NAN, f64::INFINITY] {
            assert!(
                !window_introspection_available(Backend::X11, scale),
                "an X11 session at scale {scale} must not produce a contact"
            );
        }
    }

    fn recording_state() -> Rc<PillState> {
        assert_gtk_owner();
        let state = initial_state(Backend::X11, None);
        // No GTK allocation happens in a unit test, so seed the canvas the way the
        // allocate handler would for a dictation window.
        state.alloc_width.set(DICTATION_WINDOW_WIDTH as f64);
        state.alloc_height.set(DICTATION_WINDOW_HEIGHT as f64);
        state.phase.set(crate::ipc::Phase::Recording);
        state.expand_t.set(1.0);
        state.current_level.set(0.6);
        state
    }

    #[test]
    fn backstop_refuses_a_lost_drag_offer_but_keeps_click_only_presses() {
        with_gtk(backstop_refuses_a_lost_drag_offer_but_keeps_click_only_presses_on_owner);
    }

    fn backstop_refuses_a_lost_drag_offer_but_keeps_click_only_presses_on_owner() {
        for (arm, should_click) in [
            (rust_pill_shared::PressArm::Eligible, false),
            (rust_pill_shared::PressArm::ClickOnly, true),
        ] {
            let state = recording_state();
            state.pointer_down.set(true);
            state.press_began_on_body.set(true);
            state.press_arm.set(arm);
            state.long_press_start_x.set(40.0);
            state.long_press_start_y.set(40.0);
            // The live backstop uses the same decision helper before the release
            // is dispatched. No display or real GDK event ordering is simulated.
            finish_pointer_gesture(&state, || panic!("an unarmed press must not flush a drag"));
            assert!(state.release_decided.get());
            assert_eq!(
                rust_pill_shared::release_is_a_click(
                    state.release_was_dragging.get(),
                    state.drag_cancelled.get(),
                    state.release_began_on_body.get(),
                    (40.0, 40.0),
                    (40.0, 40.0),
                ),
                should_click,
                "release decision for {arm:?}"
            );
        }
    }

    #[test]
    fn a_screen_edge_request_belongs_only_to_its_held_drag() {
        with_gtk(|| {
            let state = initial_state(Backend::X11, None);
            // Simulate a stale finite sample that survived an abnormal teardown.
            state.x11_drag_requested.set((12.0, 34.0));
            assert_eq!(held_edge_request(&state), None);
            state.dragging.set(true);
            assert_eq!(held_edge_request(&state), Some((12.0, 34.0)));
            state.x11_drag_requested.set((f64::NAN, 34.0));
            assert_eq!(held_edge_request(&state), None);
            state.x11_drag_requested.set((12.0, f64::INFINITY));
            assert_eq!(held_edge_request(&state), None);
            state.dragging.set(false);
            state.x11_drag_requested.set((12.0, 34.0));
            assert_eq!(held_edge_request(&state), None);
        });
    }

    #[test]
    fn rehome_forgets_the_window_but_keeps_the_current_screen_edge() {
        with_gtk(rehome_forgets_the_window_but_keeps_the_current_screen_edge_on_owner);
    }

    fn rehome_forgets_the_window_but_keeps_the_current_screen_edge_on_owner() {
        use rust_pill_shared::boundary::{compose_contact, EdgeContact, WindowContact};
        let state = initial_state(Backend::X11, None);
        let old = WindowContact::on_axes(0.8, 0.0);
        state.boundary_window.set(old);
        state.boundary.borrow().note_poll(10.0);
        state.boundary.borrow_mut().set_target(old);
        state
            .boundary
            .borrow_mut()
            .advance(SPRING_STIFFNESS, 0.016, true);

        clear_stale_window_contact(&state);
        assert_eq!(state.boundary_window.get(), WindowContact::NONE);
        assert!(
            state.boundary.borrow().is_due(10.01),
            "re-home must force a new poll"
        );
        let edge = EdgeContact {
            depth_max_y: 0.6,
            ..EdgeContact::NONE
        };
        // The production frame composes after clearing; its source contract checks
        // that ordering. Test the resulting target with the real shared rig.
        for _ in 0..2 {
            let target = compose_contact(state.boundary_window.get(), edge);
            state.boundary.borrow_mut().set_target(target);
            let painted = state
                .boundary
                .borrow_mut()
                .advance(SPRING_STIFFNESS, 0.016, true);
            assert_eq!(painted.depth_x, 0.0, "the old window must not reappear");
            assert_eq!(
                painted.depth_y, 0.6,
                "the live screen edge must survive the reset"
            );
        }
    }

    /// An idle body press that never moves and never loses its drag offer must
    /// still click. It is `Eligible` from the moment it opens, and the teardown's
    /// refusal only fires when that offer is gone (`refuse_lost_drag_offer` requires
    /// `!drag_available`). An idle pill still has its offer, so the release reads as
    /// a click, which is what a stationary tap is for.
    #[test]
    fn a_stationary_idle_body_tap_is_a_click() {
        with_gtk(a_stationary_idle_body_tap_is_a_click_on_owner);
    }

    fn a_stationary_idle_body_tap_is_a_click_on_owner() {
        let state = initial_state(Backend::X11, None);

        // The press as `arm_body_press` leaves it on an idle pill.
        state.press_began_on_body.set(true);
        state.press_arm.set(rust_pill_shared::PressArm::Eligible);
        state.long_press_start_x.set(40.0);
        state.long_press_start_y.set(40.0);
        state.drag_cancelled.set(false);

        end_gesture_latches(
            &state,
            ReleaseGesture {
                was_dragging: false,
                began_on_body: true,
            },
        );

        assert!(
            rust_pill_shared::release_is_a_click(
                state.release_was_dragging.get(),
                state.drag_cancelled.get(),
                state.release_began_on_body.get(),
                (
                    state.long_press_start_x.get(),
                    state.long_press_start_y.get()
                ),
                (40.0, 40.0),
            ),
            "an idle tap that never moved and never lost its drag offer must click"
        );
    }

    /// A control press must not inherit a body press whose release never arrived.
    ///
    /// A body press that travelled sets `press_began_on_body`, and the missed-release
    /// backstop can clear the gesture without GDK ever dispatching the release, so the
    /// latch outlives the press. If the next press is on a control, `begin_press`
    /// returns before writing any latch of its own -- and the control's release then
    /// runs the drag-slop test against a body origin hundreds of pixels away, discarding
    /// a click that travelled nowhere.
    ///
    /// The mutation this catches: clearing the latches inside the body branch, where
    /// only a body press ever reaches them.
    #[test]
    fn a_control_press_does_not_inherit_a_lost_body_press() {
        with_gtk(a_control_press_does_not_inherit_a_lost_body_press_on_owner);
    }

    fn a_control_press_does_not_inherit_a_lost_body_press_on_owner() {
        let state = initial_state(Backend::X11, None);

        // A body press that travelled, whose release GDK never delivered.
        state.press_began_on_body.set(true);
        state.press_arm.set(rust_pill_shared::PressArm::Eligible);
        state.long_press_start_x.set(10.0);
        state.long_press_start_y.set(10.0);

        clear_press_latches(&state);

        assert!(
            !state.press_began_on_body.get(),
            "the body latch outlived the press it belonged to"
        );
        assert_eq!(
            state.press_arm.get(),
            rust_pill_shared::PressArm::NotOnBody,
            "a press that never reached the body must not claim a drag arm"
        );
        // With the latch clear, the slop test is not asked of the control's release at
        // all, so a click 700px from the old origin is still a click.
        assert!(
            rust_pill_shared::release_is_a_click(
                false,
                false,
                state.press_began_on_body.get(),
                (
                    state.long_press_start_x.get(),
                    state.long_press_start_y.get()
                ),
                (710.0, 710.0),
            ),
            "the control click was rejected against an unrelated body origin"
        );
        // And the same release with the latch left set would have been discarded, so
        // this test is comparing two different answers rather than asserting a constant.
        assert!(
            !rust_pill_shared::release_is_a_click(false, false, true, (10.0, 10.0), (710.0, 710.0),),
            "the fixture no longer produces the defect, so it proves nothing"
        );
    }

    /// Dispatch must retain the pre-dip contour, not only the compositor input box.
    #[test]
    fn press_anticipation_does_not_remove_the_body_release_target() {
        with_gtk(press_anticipation_does_not_remove_the_body_release_target_on_owner);
    }

    fn press_anticipation_does_not_remove_the_body_release_target_on_owner() {
        let state = recording_state();
        state.long_press_active.set(true);
        state.long_press_elapsed.set(0.0);
        state.press_feedback.record_press();
        state.press_feedback.tick(true, 1.0 / 60.0);
        let (w, h) = (state.draw_width.get(), state.draw_height.get());
        let (x, y, width, height) = draw::pill_hit_box(&state, w, h);
        let point = (x + width / 2.0, y + height - 0.1);
        let (_, painted, _) = rust_pill_shared::boundary::body_paint_for(
            state.as_ref(),
            draw::pill_position(&state, w, h),
            state.expand_t.get(),
        )
        .unwrap();
        assert!(
        !painted.outline.contains(point.0, point.1),
        "fixture must lie in the undipped strip: point={point:?}, hit={:?}, draw={:?}, body={:?}", draw::pill_hit_box(&state, w, h), draw::pill_position(&state, w, h), painted.outline.bounds_rect()
    );
        let _ = paint(&state);
        let regions = state.click_regions.borrow();
        assert!(
            regions.iter().any(
                |region| matches!(region.action, crate::state::ClickAction::Pill)
                    && region.contains(point.0, point.1)
            ),
            "a release in the press-dip strip must still dispatch to the pill"
        );
    }

    #[test]
    fn gtk_press_dip_strip_dispatches_the_body_click() {
        const CHILD: &str = "MAUS_GTK_DIP_CLICK_CHILD";
        if std::env::var_os(CHILD).is_some() {
            with_gtk(|| {
                assert!(
                    gtk::is_initialized_main_thread(),
                    "this integration test requires a GTK display"
                );
                let window = gtk::Window::new(gtk::WindowType::Toplevel);
                window.realize();
                let entry = gtk::Entry::new();
                let state = recording_state();
                let _ = paint(&state);
                let (w, h) = (state.draw_width.get(), state.draw_height.get());
                let (x, y, width, height) = draw::pill_hit_box(&state, w, h);
                let point = (x + width / 2.0, y + height - 0.1);
                let (ox, oy) = state.presented_content_offset.get();
                let pointer = (point.0 + ox, point.1 + oy);
                assert!(crate::input::is_on_pill_at(&state, pointer.0, pointer.1));
                begin_press(&state, &entry, &window, Backend::X11, pointer.0, pointer.1);
                assert!(state.pointer_down.get());
                // The press clock advances on the frame the press lands.
                state.press_feedback.tick(true, 1.0 / 60.0);
                let (_, painted, _) = rust_pill_shared::boundary::body_paint_for(
                    state.as_ref(),
                    draw::pill_position(&state, w, h),
                    state.expand_t.get(),
                )
                .unwrap();
                assert!(
                    !painted.outline.contains(point.0, point.1),
                    "release must be outside the dipped paint"
                );
                let _ = paint(&state);
                finish_release(&state, &window, pointer.0, pointer.1);
                window.close();
            });
            return;
        }
        // Isolate the real IPC stdout from other concurrently running tests.
        let output = std::process::Command::new(std::env::current_exe().expect("test binary"))
            .args([
                "--exact",
                "pill::painted_deformation_tests::gtk_press_dip_strip_dispatches_the_body_click",
                "--nocapture",
            ])
            .env(CHILD, "1")
            .output()
            .expect("run GTK click fixture");
        assert!(
            output.status.success(),
            "fixture failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        let stdout = String::from_utf8(output.stdout).expect("UTF-8 test output");
        let clicks = stdout
            .lines()
            .filter_map(|line| serde_json::from_str::<serde_json::Value>(line).ok())
            .filter(|value| value.get("type").and_then(serde_json::Value::as_str) == Some("click"))
            .count();
        assert_eq!(
            clicks, 1,
            "undipped strip must dispatch exactly one real body click: {stdout}"
        );
    }

    #[test]
    fn boundary_preference_wire_messages_repaint_the_existing_contact() {
        with_gtk(|| {
            use rust_pill_shared::boundary::WindowContact;
            use std::sync::mpsc;

            let state = recording_state();
            let window = gtk::Window::new(gtk::WindowType::Toplevel);
            let entry = gtk::Entry::new();
            let quit = Rc::new(Cell::new(false));
            let (sender, receiver) = mpsc::channel();
            let receiver = RefCell::new(receiver);
            let resting = paint(&state).pixels;
            settle(&state, WindowContact::on_axes(1.0, 0.0));
            let pressed = paint(&state).pixels;
            assert_ne!(pressed, resting, "fixture must paint a visible contact");
            assert!(!state.boundary.borrow().needs_paint());

            let dispatch = |json: &str| {
                let message: InMessage = serde_json::from_str(json).expect("wire message");
                sender.send(message).expect("open fixture channel");
                drain_messages(&receiver, &state, &window, &entry, &quit);
            };
            dispatch(r#"{"type":"boundary_deformation","enabled":false}"#);
            assert!(!state.boundary.borrow().enabled());
            assert!(
                state.boundary.borrow().needs_paint(),
                "turning off must request a new paint"
            );
            assert_eq!(paint(&state).pixels, resting, "off must erase the contact");
            assert!(!state.boundary.borrow().needs_paint());

            dispatch(r#"{"type":"boundary_deformation","enabled":true}"#);
            assert!(state.boundary.borrow().enabled());
            assert!(
                state.boundary.borrow().needs_paint(),
                "turning on must request a new paint"
            );
            assert_eq!(
                paint(&state).pixels,
                pressed,
                "on must restore the existing contact"
            );
            assert!(!state.boundary.borrow().needs_paint());

            // A burst drained in one frame must use its last value, without
            // repainting an intermediate state that was never presented.
            for json in [
                r#"{"type":"boundary_deformation","enabled":false}"#,
                r#"{"type":"boundary_deformation","enabled":true}"#,
            ] {
                sender
                    .send(serde_json::from_str(json).expect("wire message"))
                    .expect("open fixture channel");
            }
            drain_messages(&receiver, &state, &window, &entry, &quit);
            assert!(state.boundary.borrow().enabled());
            assert!(!state.boundary.borrow().needs_paint());
            assert_eq!(paint(&state).pixels, pressed);
            assert!(!quit.get());
            window.close();
        });
    }

    #[test]
    fn boundary_deformation_changes_paint_without_changing_the_body_hit_rectangle() {
        with_gtk(
            boundary_deformation_changes_paint_without_changing_the_body_hit_rectangle_on_owner,
        );
    }

    fn boundary_deformation_changes_paint_without_changing_the_body_hit_rectangle_on_owner() {
        use rust_pill_shared::boundary::{
            compose_contact, EdgeContact, WindowContact, EDGE_PRESS_SPAN,
        };
        let state = recording_state();
        let body = || {
            let _ = paint(&state);
            let regions = state.click_regions.borrow();
            let region = regions
                .iter()
                .find(|r| matches!(r.action, crate::state::ClickAction::Pill))
                .unwrap();
            (region.x, region.y, region.w, region.h)
        };
        let baseline = body();
        let rest_paint = painted_silhouette(&state);
        settle(
            &state,
            compose_contact(
                WindowContact::NONE,
                EdgeContact::of_pressure(EDGE_PRESS_SPAN, 0.0, 0.0, 0.0),
            ),
        );
        let pressed_paint = painted_silhouette(&state);
        assert_ne!(
            rest_paint, pressed_paint,
            "fixture must actually deform the visible contour"
        );
        assert_eq!(
            body(),
            baseline,
            "paint-only boundary pressure changed the registered interaction rectangle"
        );
        let (x, y, w, h) = baseline;
        let (ox, oy) = state.content_offset();
        assert!(crate::input::is_on_pill_at(
            &state,
            ox + x + w / 2.0,
            oy + y + h / 2.0
        ));
    }

    #[test]
    fn gtk_backstop_preserves_release_decision_through_the_real_window_path() {
        with_gtk(|| {
            assert!(
                gtk::is_initialized_main_thread(),
                "this integration test requires a GTK display"
            );
            let window = gtk::Window::new(gtk::WindowType::Toplevel);
            window.realize();
            assert!(window.window().is_some(), "fixture must own a GDK window");

            for (body, dragging, start, end, should_dispatch) in [
                (true, true, (20.0, 20.0), (20.0, 20.0), false),
                (true, false, (20.0, 20.0), (50.0, 20.0), false),
                (false, false, (20.0, 20.0), (20.0, 20.0), true),
            ] {
                let state = initial_state(Backend::X11, None);
                // The regions stand in for a presented frame, so its owner is presented too.
                state.presented_owner.borrow_mut().stage();
                state.presented_owner.borrow_mut().publish();
                state.flash_visible.set(true);
                *state.flash_action.borrow_mut() = Some("accept".to_string());
                state
                    .click_regions
                    .borrow_mut()
                    .push(crate::state::ClickRegion::rect(
                        0.0,
                        0.0,
                        100.0,
                        100.0,
                        crate::state::ClickAction::FlashAction {
                            token: "accept".to_string(),
                            generation: state.flash_generation.get(),
                        },
                    ));
                if body {
                    arm_body_press(&state, start.0, start.1);
                } else {
                    state.button_held.set(true);
                    state.pointer_down.set(true);
                    state.long_press_start_x.set(start.0);
                    state.long_press_start_y.set(start.1);
                }
                state.dragging.set(dragging);
                // The server reports button-up before GDK dispatches the release.
                // This executes the same window-owning teardown as the real backstop.
                clear_pin_if_released(&state, &window, gdk::ModifierType::empty());
                assert!(state.release_decided.get());
                assert_eq!(state.release_was_dragging.get(), dragging);
                assert_eq!(state.release_began_on_body.get(), body);
                assert!(!state.pointer_down.get());
                finish_release(&state, &window, end.0, end.1);
                assert_eq!(
                    !state.flash_visible.get(),
                    should_dispatch,
                    "body={body}, dragging={dragging}, start={start:?}, end={end:?}"
                );
            }
            window.close();
        });
    }

    /// A toast that replaces another with the same action token must not be
    /// dismissed by a button region drawn for the one it replaced. The token alone
    /// cannot tell them apart, so the generation has to decide. Both cases run, so
    /// the current-generation control proves the release path does dismiss.
    #[test]
    fn a_region_from_a_replaced_toast_does_not_dismiss_the_current_one() {
        with_gtk(|| {
            assert!(
                gtk::is_initialized_main_thread(),
                "this integration test requires a GTK display"
            );
            let window = gtk::Window::new(gtk::WindowType::Toplevel);
            window.realize();
            assert!(window.window().is_some(), "fixture must own a GDK window");

            for (region_generation_offset, should_dismiss) in [(1u64, false), (0u64, true)] {
                let state = initial_state(Backend::X11, None);
                // The regions stand in for a presented frame, so its owner is presented too.
                state.presented_owner.borrow_mut().stage();
                state.presented_owner.borrow_mut().publish();
                let current = state.flash_generation.get().wrapping_add(5);
                state.flash_generation.set(current);
                state.flash_visible.set(true);
                *state.flash_action.borrow_mut() = Some("accept".to_string());
                state
                    .click_regions
                    .borrow_mut()
                    .push(crate::state::ClickRegion::rect(
                        0.0,
                        0.0,
                        100.0,
                        100.0,
                        crate::state::ClickAction::FlashAction {
                            token: "accept".to_string(),
                            generation: current.wrapping_sub(region_generation_offset),
                        },
                    ));
                state.pointer_down.set(true);
                state.long_press_start_x.set(20.0);
                state.long_press_start_y.set(20.0);
                state.dragging.set(false);
                clear_pin_if_released(&state, &window, gdk::ModifierType::empty());
                finish_release(&state, &window, 20.0, 20.0);
                assert_eq!(
                    !state.flash_visible.get(),
                    should_dismiss,
                    "region generation offset {region_generation_offset}"
                );
            }
            window.close();
        });
    }

    #[test]
    fn a_new_drag_discards_the_drop_a_refused_save_left_owed() {
        // A refused save keeps its drop so the retry can report it. A drag started
        // after that must not carry the old drop into its own settle.
        let state = initial_state(Backend::X11, None);
        *state.x11_drop_owed.borrow_mut() = Some(crate::state::OwedDrop {
            x: 10.0,
            y: 10.0,
            monitor: None,
            display_id: None,
        });
        state.drag_save_due.set(Some(12.0));
        arm_drag(&state);
        assert!(state.x11_drop_owed.borrow().is_none());
        assert!(state.drag_save_due.get().is_none());
    }

    #[test]
    fn ring_cleared_marks_the_gtk_surface_stale_so_the_outline_frame_is_drawn() {
        // The locate outline's last frame changes no spring. GTK only paints when the
        // motion gate is open, so clearing the ring has to open it once.
        let state = initial_state(Backend::X11, None);
        state.stale.set(false);
        state.redraw.dirty.set(false);
        assert!(!state.needs_redraw());
        rust_pill_shared::RingHost::ring_cleared(&*state);
        assert!(state.stale.get());
        assert!(state.needs_redraw());
    }

    #[test]
    fn gtk_position_clears_cancel_drag_without_restoring_a_drop() {
        with_gtk(|| {
            assert!(
                gtk::is_initialized_main_thread(),
                "this integration test requires a GTK display"
            );
            let window = gtk::Window::new(gtk::WindowType::Toplevel);
            window.realize();
            assert!(window.window().is_some());
            for reset in [true, false] {
                let state = initial_state(Backend::X11, None);
                arm_body_press(&state, 20.0, 20.0);
                state.dragging.set(true);
                state
                    .drag_motion
                    .borrow_mut()
                    .begin_drag(0.0, 0.0, 50.0, 50.0, 0.0);
                assert_eq!(
                    state.drag_motion.borrow().phase(),
                    rust_pill_shared::drag::DragPhase::Held
                );
                state.has_saved_position.set(true);
                state.drag_save_due.set(Some(12.0));
                *state.x11_drop_owed.borrow_mut() = Some(crate::state::OwedDrop {
                    x: 50.0,
                    y: 50.0,
                    monitor: None,
                    display_id: None,
                });
                state.flash_visible.set(true);
                *state.flash_action.borrow_mut() = Some("accept".to_string());
                state
                    .click_regions
                    .borrow_mut()
                    .push(crate::state::ClickRegion::rect(
                        0.0,
                        0.0,
                        100.0,
                        100.0,
                        crate::state::ClickAction::FlashAction {
                            token: "accept".to_string(),
                            generation: state.flash_generation.get(),
                        },
                    ));
                if reset {
                    on_reset_position(ResetStrategy::Current, None, &state, &window);
                } else {
                    on_forget_position(None, &state, &window);
                }
                assert!(!state.dragging.get() && !state.pointer_down.get());
                assert!(state.drag_cancelled.get() && state.x11_release_persisted.get());
                assert!(!state.has_saved_position.get());
                assert!(
                    state.drag_save_due.get().is_none() && state.x11_drop_owed.borrow().is_none()
                );
                assert!(!state.drag_motion.borrow().is_settling());
                // A queued release after a clear is not a drop or a click.
                clear_pin_if_released(&state, &window, gdk::ModifierType::empty());
                finish_release(&state, &window, 20.0, 20.0);
                assert!(
                    state.flash_visible.get(),
                    "cancelled gesture clicked: reset={reset}"
                );
                assert!(!state.drag_motion.borrow().is_settling());
                assert!(
                    state.drag_save_due.get().is_none() && state.x11_drop_owed.borrow().is_none()
                );
                assert!(!state.has_saved_position.get());
            }
            window.close();
        });
    }

    #[test]
    fn pointer_teardown_preserves_drag_decision_before_backend_flush() {
        with_gtk(pointer_teardown_preserves_drag_decision_before_backend_flush_on_owner);
    }

    fn pointer_teardown_preserves_drag_decision_before_backend_flush_on_owner() {
        for end in [(10.0, 10.0), (200.0, 200.0)] {
            let state = initial_state(Backend::X11, None);
            state.press_began_on_body.set(true);
            state.dragging.set(true);
            state.drag_cancelled.set(false);
            let flushed = Cell::new(false);
            finish_pointer_gesture(&state, || {
                assert!(
                    state.dragging.get(),
                    "the backend receives the live held drag"
                );
                flushed.set(true);
                // Simulate a backend that clears the live flag during its flush.
                state.dragging.set(false);
            });
            assert!(flushed.get());
            assert!(
                state.release_was_dragging.get(),
                "the snapshot precedes the flush"
            );
            assert!(state.release_began_on_body.get());
            assert!(!rust_pill_shared::release_is_a_click(
                state.release_was_dragging.get(),
                state.drag_cancelled.get(),
                state.release_began_on_body.get(),
                (10.0, 10.0),
                end,
            ));
        }
        let control = initial_state(Backend::X11, None);
        control.press_began_on_body.set(false);
        control.dragging.set(false);
        finish_pointer_gesture(&control, || panic!("a control press has no drag to flush"));
        assert!(!control.release_was_dragging.get());
        assert!(!control.release_began_on_body.get());
        assert!(rust_pill_shared::release_is_a_click(
            false,
            false,
            false,
            (10.0, 10.0),
            (200.0, 200.0)
        ));
    }

    /// A control press has no body latch, so both missed-release backstops answer the
    /// raw one. Without this the disc stays painted as held until the next press.
    #[test]
    fn a_lost_release_on_a_side_control_drops_its_pressed_state() {
        with_gtk(|| {
            let state = initial_state(Backend::X11, None);
            state.phase.set(Phase::Recording);
            state.button_held.set(true);
            assert!(!state.pointer_down.get());
            finish_pointer_gesture(&state, || {});
            assert!(!state.button_held.get());
            assert!(
                !state.release_began_on_body.get(),
                "a control press must not become a body click"
            );
        });
    }

    /// The motion backstop answers the raw latch too, so a control press whose
    /// release a broken grab swallowed is cleared by the next motion.
    #[test]
    fn a_control_press_with_a_lost_release_is_cleared_by_the_motion_path() {
        with_gtk(|| {
            let window = gtk::Window::new(gtk::WindowType::Toplevel);
            window.realize();
            assert!(window.window().is_some(), "fixture must own a GDK window");
            let state = initial_state(Backend::X11, None);
            state.phase.set(Phase::Recording);
            state.button_held.set(true);
            assert!(!state.pointer_down.get());
            clear_pin_if_released(&state, &window, gdk::ModifierType::empty());
            assert!(!state.button_held.get());
        });
    }

    /// The queued release reads the snapshot rather than the cleared live flags.
    #[test]
    fn click_only_excursion_cannot_return_as_a_click() {
        with_gtk(click_only_excursion_cannot_return_as_a_click_on_owner);
    }

    fn click_only_excursion_cannot_return_as_a_click_on_owner() {
        for tick_first in [false, true] {
            let state = initial_state(Backend::X11, None);
            state.phase.set(Phase::Recording);
            arm_body_press(&state, 100.0, 100.0);
            assert_eq!(state.press_arm.get(), rust_pill_shared::PressArm::ClickOnly);
            if tick_first {
                tick_long_press(&state, 1.0 / 60.0);
                assert!(!state.long_press_active.get());
            }
            arm_drag_if_moved(&state, 130.0, 100.0);
            arm_drag_if_moved(&state, 100.0, 100.0);
            assert!(!state.dragging.get());
            let gesture = snapshot_release_gesture(&state);
            end_gesture_latches(&state, gesture);
            assert!(
                !rust_pill_shared::release_is_a_click(
                    state.release_was_dragging.get(),
                    state.drag_cancelled.get(),
                    state.release_began_on_body.get(),
                    (100.0, 100.0),
                    (100.0, 100.0),
                ),
                "an observed excursion must remain cancelled after return (tick first: {tick_first})"
            );
        }
        let state = initial_state(Backend::X11, None);
        state.phase.set(Phase::Recording);
        arm_body_press(&state, 100.0, 100.0);
        tick_long_press(&state, 1.0 / 60.0);
        arm_drag_if_moved(&state, 104.0, 100.0);
        let gesture = snapshot_release_gesture(&state);
        end_gesture_latches(&state, gesture);
        assert!(rust_pill_shared::release_is_a_click(
            state.release_was_dragging.get(),
            state.drag_cancelled.get(),
            state.release_began_on_body.get(),
            (100.0, 100.0),
            (104.0, 100.0),
        ));
    }

    #[test]
    fn a_backstop_before_the_release_keeps_the_click_decision() {
        with_gtk(a_backstop_before_the_release_keeps_the_click_decision_on_owner);
    }

    fn a_backstop_before_the_release_keeps_the_click_decision_on_owner() {
        let state = initial_state(Backend::X11, None);
        // A body press that armed a drag and then travelled past the slop.
        state.press_began_on_body.set(true);
        state.dragging.set(true);
        state.drag_cancelled.set(false);
        state.long_press_start_x.set(10.0);
        state.long_press_start_y.set(10.0);

        // This unit checks the pure state snapshot; the separate GTK/Xvfb test
        // exercises the window-owning backstop and real release dispatch.
        let gesture = snapshot_release_gesture(&state);
        assert!(
            gesture.was_dragging,
            "a travelled body press must reach the release as a drag"
        );
        assert!(gesture.began_on_body, "and it began on the body");

        // The production teardown, not a hand-written copy of it. A copy stayed green
        // when the snapshot moved below the clear, because it asserted the order it
        // was written in. `finish_pointer_gesture` takes the snapshot first and then
        // clears through `end_gesture_latches`; the flush is a no-op here because a
        // dragging press flushes a window frame, which the Xvfb test covers.
        finish_pointer_gesture(&state, || {});

        // What the queued release then asks. This is the half that fails if the
        // snapshot is taken after the clear: both flags read false and a travelled
        // body press clicks at its endpoint.
        let was_dragging = if state.release_decided.get() {
            state.release_was_dragging.get()
        } else {
            state.dragging.get()
        };
        let began_on_body = if state.release_decided.get() {
            state.release_began_on_body.get()
        } else {
            state.press_began_on_body.get()
        };
        assert!(
            !rust_pill_shared::release_is_a_click(
                was_dragging,
                state.drag_cancelled.get(),
                began_on_body,
                (
                    state.long_press_start_x.get(),
                    state.long_press_start_y.get()
                ),
                (200.0, 200.0),
            ),
            "the travelled body press must not click at its endpoint"
        );
        // And the fixture is not vacuous: the same release read from the cleared
        // latches does click, which is the regression.
        assert!(rust_pill_shared::release_is_a_click(
            state.dragging.get(),
            state.drag_cancelled.get(),
            state.press_began_on_body.get(),
            (
                state.long_press_start_x.get(),
                state.long_press_start_y.get()
            ),
            (200.0, 200.0),
        ));

        // Exercise the latch transition itself as well. The separate teardown test
        // drives the production snapshot and flush ordering without a GTK window.
        let state = initial_state(Backend::X11, None);
        state.press_began_on_body.set(true);
        state.dragging.set(true);
        state.drag_cancelled.set(false);
        state.long_press_start_x.set(10.0);
        state.long_press_start_y.set(10.0);
        let gesture = snapshot_release_gesture(&state);
        end_gesture_latches(&state, gesture);

        // The latches are cleared, as the teardown promises...
        assert!(
            !state.dragging.get(),
            "the teardown must clear the live drag flag"
        );
        assert!(
            !state.press_began_on_body.get(),
            "the teardown must clear the body-press latch"
        );
        // ...and the decision it recorded is the gesture as it was *before* the clear.
        assert!(
            state.release_decided.get(),
            "the teardown must record a decision for the queued release"
        );
        assert!(
            state.release_was_dragging.get(),
            "the teardown cleared `dragging` before snapshotting it, so a travelled \
         body press will click at its endpoint"
        );
        assert!(
            state.release_began_on_body.get(),
            "the teardown cleared the body-press latch before snapshotting it"
        );

        // And the regression end to end: the queued release, reading what the teardown
        // left behind, must not click.
        assert!(
            !rust_pill_shared::release_is_a_click(
                state.release_was_dragging.get(),
                state.drag_cancelled.get(),
                state.release_began_on_body.get(),
                (
                    state.long_press_start_x.get(),
                    state.long_press_start_y.get()
                ),
                (200.0, 200.0),
            ),
            "a travelled body press must not click at its endpoint"
        );
    }

    /// A control press must not inherit the body press before it.
    ///
    /// The mutation this catches: `clear_press_latches(state);` moved below the body
    /// test in `begin_press`, so a press on a control keeps `press_began_on_body` from
    /// the last body press and the control's release then runs the drag-slop test
    /// against an unrelated origin.
    ///
    /// This used to `include_str!("pill.rs")` and compare byte offsets, which asserted
    /// the layout rather than the behaviour: a `cargo fmt` that moved the call changed
    /// the answer while the release went on deciding the same thing, and a regression
    /// written in a shape the search still matched passed. `begin_press` needs an
    /// `Entry` and a `Window`, so the rule lives in `arm_body_press`, which is where
    /// the body branch actually sets the latches.
    #[test]
    fn a_control_press_does_not_inherit_the_previous_body_press() {
        with_gtk(a_control_press_does_not_inherit_the_previous_body_press_on_owner);
    }

    fn a_control_press_does_not_inherit_the_previous_body_press_on_owner() {
        let state = initial_state(Backend::X11, None);
        // A body press that armed, then a gesture that was torn down without the
        // release reaching `finish_release` -- the missed-release backstop's case.
        state.press_began_on_body.set(true);
        state.dragging.set(true);
        state.long_press_start_x.set(10.0);
        state.long_press_start_y.set(10.0);
        state.release_decided.set(false);

        // The next press is on a control, which is the branch that returns before the
        // body work. It runs `clear_press_latches` first, exactly as `begin_press`
        // does at its top.
        clear_press_latches(&state);

        assert!(
            !state.press_began_on_body.get(),
            "a control press inherited the body press's latch, so its release will run \
         the slop test against the wrong origin and be discarded"
        );
        assert!(
            !state.release_decided.get(),
            "a new press must clear the previous press's release decision"
        );
        // The origin is deliberately *not* cleared: it names the press that ended, and
        // the release that had not arrived yet still needs it to decide whether it
        // travelled. This is the half a tidy-up of `clear_press_latches` would remove.
        assert_eq!(
            (
                state.long_press_start_x.get(),
                state.long_press_start_y.get()
            ),
            (10.0, 10.0),
            "the ended press's origin must survive for the release that has not arrived"
        );
    }

    /// The press dip is anticipation in the painted shape, and must not shrink the
    /// clickable one: `is_on_pill_at` and the compositor's input shape both read the hit
    /// box, so a dip there rejects a release near the edge.
    ///
    /// The mutation this catches: `pill_hit_box` forwarding the dip, i.e. simply
    /// returning `pill_position`.
    #[test]
    fn the_press_dip_does_not_shrink_the_clickable_pill() {
        with_gtk(the_press_dip_does_not_shrink_the_clickable_pill_on_owner);
    }

    fn the_press_dip_does_not_shrink_the_clickable_pill_on_owner() {
        let state = initial_state(Backend::X11, None);
        state.alloc_width.set(DICTATION_WINDOW_WIDTH as f64);
        state.alloc_height.set(DICTATION_WINDOW_HEIGHT as f64);

        // No press: the two agree, so the idle clickable area is unchanged.
        let rest_hit =
            crate::draw::pill_hit_box(&state, state.draw_width.get(), state.draw_height.get());
        let rest_drawn =
            crate::draw::pill_position(&state, state.draw_width.get(), state.draw_height.get());
        assert_eq!(rest_drawn, rest_hit);

        // Mid-dip the painted pill is smaller than the clickable one, by the amount
        // the dip takes off.
        state.long_press_active.set(true);
        state.long_press_elapsed.set(0.0);
        state.press_feedback.record_press();
        state.press_feedback.tick(true, 1.0 / 60.0);
        let dipped =
            crate::draw::pill_position(&state, state.draw_width.get(), state.draw_height.get());
        let hit =
            crate::draw::pill_hit_box(&state, state.draw_width.get(), state.draw_height.get());
        assert!(
            dipped.2 < hit.2 && dipped.3 < hit.3,
            "the dip has to be visible in the painted geometry: {dipped:?} vs {hit:?}"
        );
        assert_eq!(
            hit, rest_hit,
            "pressing must not move or shrink the clickable rectangle"
        );
    }

    /// A recording of a pill pushed into the desk floor, which is the boundary the
    /// screen-edge work exists for. Kept separate from the window recording so the
    /// two boundaries each have their own evidence rather than one being inferred
    /// from the other.
    #[test]
    fn record_the_screen_edge_press() {
        with_gtk(record_the_screen_edge_press_on_owner);
    }

    fn record_the_screen_edge_press_on_owner() {
        if let Some(dir) = std::env::var_os("PILL_CAPTURE_DIR") {
            clear_capture_frames(std::path::Path::new(&dir), "edge").expect("clear edge capture");
        }
        use rust_pill_shared::boundary::{
            compose_contact, EdgeContact, WindowContact, EDGE_PRESS_SPAN,
        };
        let state = recording_state();
        const FRAME_SECONDS: f64 = 1.0 / 60.0;
        let mut frame = 0;
        let mut painted = Vec::new();
        let mut hold = |state: &Rc<PillState>, frames: usize| {
            for _ in 0..frames {
                state
                    .boundary
                    .borrow_mut()
                    .advance(200.0, FRAME_SECONDS, false);
                painted.push(painted_silhouette(state));
                dump(state, &format!("edge{frame:03}"));
                frame += 1;
            }
        };
        hold(&state, 6);
        // The pointer pushes the pill into the floor: the clamp absorbs the travel
        // and the shape reports the pressure instead.
        state.boundary.borrow_mut().set_target(compose_contact(
            WindowContact::NONE,
            EdgeContact::of_pressure(0.0, 0.0, 0.0, EDGE_PRESS_SPAN),
        ));
        hold(&state, 26);
        // Then into the corner, where the floor and a side wall both press.
        state.boundary.borrow_mut().set_target(compose_contact(
            WindowContact::NONE,
            EdgeContact::of_pressure(EDGE_PRESS_SPAN, 0.0, 0.0, EDGE_PRESS_SPAN),
        ));
        hold(&state, 20);
        // And released, back to rest.
        state.boundary.borrow_mut().set_target(WindowContact::NONE);
        hold(&state, 30);

        // This must run without PILL_CAPTURE_DIR too: CI verifies the same
        // painted timeline even when it does not write the optional recording.
        let rest = painted[5];
        let floor = painted[31];
        let corner = painted[51];
        let released = painted[81];
        assert!(
            floor.2 > rest.2 + 2.0 && floor.3 < rest.3,
            "floor pressure must widen and shorten the pill: rest {rest:?}, floor {floor:?}"
        );
        assert!(
            corner.2 < floor.2 - 2.0,
            "the side wall must change the floor-pressed shape: floor {floor:?}, corner {corner:?}"
        );
        assert!(
            (released.2 - rest.2).abs() <= 1.0 && (released.3 - rest.3).abs() <= 1.0,
            "the released shape must return to rest: rest {rest:?}, released {released:?}"
        );
        let mut floor_widths: Vec<_> = painted[6..32].iter().map(|frame| frame.2 as i32).collect();
        floor_widths.sort_unstable();
        floor_widths.dedup();
        assert!(
            floor_widths.len() >= 4,
            "floor pressure must pass through intermediate painted widths: {floor_widths:?}"
        );
        for (index, pair) in painted.windows(2).enumerate() {
            let corners =
                |(x, y, width, height): (f64, f64, f64, f64)| [x, y, x + width, y + height];
            let before = corners(pair[0]);
            let after = corners(pair[1]);
            assert!(
                before.iter().zip(after).all(|(a, b)| (a - b).abs() <= 4.0),
                "painted bounds jumped between frames {index} and {}: {:?} -> {:?}",
                index + 1,
                pair[0],
                pair[1]
            );
        }
    }

    /// A press on one axis only must still deform.
    ///
    /// This is the assertion the screen-edge work was missing, and it caught a real
    /// bug: `body_rect` decided whether to build any geometry by testing the
    /// horizontal depth alone, so a pill pressed into the desk floor -- a vertical
    /// press, and the single most likely one, since that is where the pill lives --
    /// painted its resting 120x32, indistinguishable from no contact at all. The
    /// corner case hid it, because a corner has a horizontal component.
    #[test]
    fn a_vertical_press_alone_deforms_the_body() {
        with_gtk(a_vertical_press_alone_deforms_the_body_on_owner);
    }

    fn a_vertical_press_alone_deforms_the_body_on_owner() {
        use rust_pill_shared::boundary::{
            compose_contact, EdgeContact, WindowContact, EDGE_PRESS_SPAN,
        };
        let state = recording_state();
        let (rest_x, _, rest_w, rest_h) = painted_silhouette(&state);
        // Exactly what the adapter composes for a pill pushed into the floor.
        settle(
            &state,
            compose_contact(
                WindowContact::NONE,
                EdgeContact::of_pressure(0.0, 0.0, 0.0, EDGE_PRESS_SPAN),
            ),
        );
        let (x, _, w, h) = painted_silhouette(&state);
        assert!(
            w > rest_w + 2.0,
            "a floor press must push the pill out on the free axis: {w} vs {rest_w}"
        );
        assert!(h < rest_h, "and give on the pressed axis: {h} vs {rest_h}");
        // The bottom edge is the one being pressed, so the pill must stay put at the
        // bottom and grow upward.
        assert!(x < rest_x, "it grows about the free axis: {x} vs {rest_x}");
    }

    /// The screen edge has to be reachable, and by the right side.
    ///
    /// The shared tests prove the arithmetic and the flags prove the call exists,
    /// but neither would notice the sign inverted -- a pill dragged into the floor
    /// pressing its ceiling -- so this drives the real measurement at real
    /// geometry. Both axes are covered because the first version read only the
    /// vertical one.
    #[test]
    fn a_pill_dragged_into_a_desk_edge_presses_the_right_side_of_it() {
        with_gtk(a_pill_dragged_into_a_desk_edge_presses_the_right_side_of_it_on_owner);
    }

    fn a_pill_dragged_into_a_desk_edge_presses_the_right_side_of_it_on_owner() {
        let work = (0.0, 0.0, 1920.0, 1040.0);
        let pill = (120.0, 32.0);
        // Root pixels, unscaled -- the same line the drag map settles the window on.
        let gap = rust_pill_shared::edge::EDGE_REST_GAP;
        let (cx, _) = (work.0 + work.2 / 2.0, work.1 + work.3 / 2.0);
        let bottom_line = work.1 + work.3 - gap - pill.1 / 2.0;
        let floor = edge_pressure(
            (cx, bottom_line + gap),
            pill,
            work,
            rust_pill_shared::edge::EdgeMask::ALL,
        );
        assert_eq!(floor.depth_max_y, 1.0, "the floor must press: {floor:?}");
        assert_eq!(floor.depth_min_y, 0.0, "the ceiling must not: {floor:?}");
        // The mirror, so an inverted sign cannot pass.
        let top_line = work.1 + gap + pill.1 / 2.0;
        let ceiling = edge_pressure(
            (cx, top_line - gap),
            pill,
            work,
            rust_pill_shared::edge::EdgeMask::ALL,
        );
        assert_eq!(ceiling.depth_min_y, 1.0, "the ceiling must press");
        assert_eq!(ceiling.depth_max_y, 0.0);
        // And the horizontal axis, which the first version did not read at all:
        // the pill is wider than it is tall, so its half-extent matters here.
        let left_line = work.0 + gap + pill.0 / 2.0;
        let left = edge_pressure(
            (left_line - gap, 400.0),
            pill,
            work,
            rust_pill_shared::edge::EdgeMask::ALL,
        );
        assert_eq!(left.depth_min_x, 1.0, "the left wall must press: {left:?}");
        assert_eq!(left.depth_max_x, 0.0);
        assert_eq!((left.depth_min_y, left.depth_max_y), (0.0, 0.0));
        // Sitting on a resting line with nothing pushing is at rest on both axes.
        let resting = edge_pressure(
            (cx, bottom_line),
            pill,
            work,
            rust_pill_shared::edge::EdgeMask::ALL,
        );
        assert_eq!(resting, rust_pill_shared::boundary::EdgeContact::NONE);
        // A work area with no height cannot say where its edges are.
        assert_eq!(
            edge_pressure(
                (cx, 400.0),
                pill,
                (0.0, 0.0, 1920.0, 0.0),
                rust_pill_shared::edge::EdgeMask::ALL
            ),
            rust_pill_shared::boundary::EdgeContact::NONE
        );
    }

    /// The resting line is one gap from the edge in root pixels, at any scale.
    ///
    /// The drag map is handed physical bounds and applies `EDGE_REST_GAP` to them
    /// verbatim, so the line it settles on is 12 root pixels inside the edge on a 1x
    /// display and 12 root pixels inside it on a 2x display. The pressure gap used to
    /// be multiplied by the scale as well, which put its line 24 root pixels out on a
    /// 2x display: the pill reported a third of full pressure while sitting exactly
    /// where the clamp had left it, and it could never reach the line that would
    /// have cleared it.
    #[test]
    fn the_pressure_line_is_one_root_gap_from_the_edge_at_any_scale() {
        with_gtk(the_pressure_line_is_one_root_gap_from_the_edge_at_any_scale_on_owner);
    }

    fn the_pressure_line_is_one_root_gap_from_the_edge_at_any_scale_on_owner() {
        let work = (0.0, 0.0, 1920.0, 1040.0);
        let gap = rust_pill_shared::edge::EDGE_REST_GAP;
        for scale in [1.0, 2.0, 3.0] {
            let pill = (120.0 * scale, 32.0 * scale);
            // Exactly where the drag clamp parks the pill: its foot one root gap
            // inside the floor.
            let foot_line = work.1 + work.3 - gap;
            let centre = (work.0 + work.2 / 2.0, foot_line - pill.1 / 2.0);
            let at_rest = edge_pressure(centre, pill, work, rust_pill_shared::edge::EdgeMask::ALL);
            assert_eq!(
                at_rest,
                rust_pill_shared::boundary::EdgeContact::NONE,
                "at scale {scale} a pill on its resting line is not pressing: {at_rest:?}"
            );

            // And the press is still reachable: one gap deeper reads full, so this is
            // not passing by making pressure impossible.
            let deeper = (centre.0, centre.1 + gap);
            let pressed = edge_pressure(deeper, pill, work, rust_pill_shared::edge::EdgeMask::ALL);
            assert_eq!(
                pressed.depth_max_y, 1.0,
                "at scale {scale} one gap into the floor must read full: {pressed:?}"
            );
        }
    }

    /// The X11 centre is measured in root pixels with the offset and the scale.
    ///
    /// The report's case: a nonzero content offset and a scale above one, where both
    /// terms matter and a fixture at scale 1 with a zero offset would pass either way.
    /// The oracle is the resting line -- a pill whose foot is on the floor's line is
    /// not pressing, and the same pill measured from the window origin is.
    #[test]
    fn the_x11_centre_scales_the_offset_and_the_pill_before_measuring() {
        with_gtk(the_x11_centre_scales_the_offset_and_the_pill_before_measuring_on_owner);
    }

    fn the_x11_centre_scales_the_offset_and_the_pill_before_measuring_on_owner() {
        let scale = 1.5;
        let work = (0.0, 0.0, 1920.0, 1040.0);
        let footprint = (120.0, 32.0);
        let offset = (240.0, 484.0);
        // The resting line is `EDGE_REST_GAP` root pixels inside the edge at any
        // scale, because the drag map applies the gap to physical bounds. This fixture
        // used to scale it too, which made it agree with the scaled pressure gap and
        // hid the defect it was meant to catch.
        let gap = rust_pill_shared::edge::EDGE_REST_GAP;
        let pill = (footprint.0 * scale, footprint.1 * scale);

        // The request that puts the painted pill's foot on the floor's resting line.
        let foot_line = work.1 + work.3 - gap;
        let centre_y = foot_line - pill.1 / 2.0;
        // The helper adds the scaled offset and half the scaled pill, so the request
        // is the centre less both terms.
        let request = (
            work.0 + work.2 / 2.0 - offset.0 * scale - pill.0 / 2.0,
            centre_y - offset.1 * scale - pill.1 / 2.0,
        );

        let (centre, size) = x11_centre(request, offset, footprint, scale).expect("a real scale");
        assert_eq!(size, pill, "the footprint is scaled, not copied");
        assert!(
            (centre.1 - centre_y).abs() < 1e-9,
            "the centre must land on the resting line: {} vs {centre_y}",
            centre.1
        );
        let at_rest = edge_pressure(centre, size, work, rust_pill_shared::edge::EdgeMask::ALL);
        assert_eq!(
            at_rest,
            rust_pill_shared::boundary::EdgeContact::NONE,
            "a pill on its resting line is not pressing: {at_rest:?}"
        );

        // One gap deeper is the press the clamp refuses. Dropping the offsets, which
        // is the defect, measures the canvas corner instead -- a scaled offset up the
        // screen from the pill -- so the same request reports no press at all. The
        // press disappearing is the failure, not a phantom one.
        let deeper = (request.0, request.1 + gap);
        let pressed = edge_pressure(
            x11_centre(deeper, offset, footprint, scale)
                .expect("a real scale")
                .0,
            pill,
            work,
            rust_pill_shared::edge::EdgeMask::ALL,
        );
        assert_eq!(
            pressed.depth_max_y, 1.0,
            "a press one gap into the floor must read full: {pressed:?}"
        );
        let from_origin = (deeper.0 + pill.0 / 2.0, deeper.1 + pill.1 / 2.0);
        let wrong = edge_pressure(
            from_origin,
            pill,
            work,
            rust_pill_shared::edge::EdgeMask::ALL,
        );
        assert_eq!(
            wrong,
            rust_pill_shared::boundary::EdgeContact::NONE,
            "without the offsets the press is lost: {wrong:?}"
        );

        // And a scale that cannot describe a pixel is not a measurement.
        assert!(x11_centre(request, offset, footprint, 0.0).is_none());
        assert!(x11_centre(request, offset, footprint, f64::NAN).is_none());
    }

    fn settle(state: &PillState, contact: rust_pill_shared::boundary::WindowContact) {
        state.boundary.borrow_mut().set_target(contact);
        for _ in 0..600 {
            state
                .boundary
                .borrow_mut()
                .advance(200.0, 1.0 / 60.0, false);
        }
    }

    #[test]
    fn the_resting_pill_paints_its_own_layout_and_is_left_alone() {
        with_gtk(the_resting_pill_paints_its_own_layout_and_is_left_alone_on_owner);
    }

    fn the_resting_pill_paints_its_own_layout_and_is_left_alone_on_owner() {
        let state = recording_state();
        let (_, _, pw, ph) =
            draw::pill_position(&state, state.draw_width.get(), state.draw_height.get());
        let (_, _, w, h) = painted_silhouette(&state);
        // The painted body is the layout rect, to within the 1px border stroke.
        assert!((w - pw).abs() <= 2.0, "painted width {w} vs layout {pw}");
        assert!((h - ph).abs() <= 2.0, "painted height {h} vs layout {ph}");
    }

    /// The silhouette the renderer is required to paint for this state, as the
    /// `(x, y, width, height)` every painted measurement is compared in.
    ///
    /// The painted tests used to compute their expectation from `body_rect` and the
    /// squeeze constants. That is no longer the shape: the body is a contour, and its
    /// footprint deliberately differs from the rectangle those numbers describe -- a
    /// press dents the met side and bulges the free axis, which is the whole point of
    /// the change. Asking the shared plan for the outline keeps the assertion honest:
    /// it still fails if the renderer does not paint what the shared model says, which
    /// is the drift these tests exist to catch, and it no longer fails merely because
    /// the model deliberately moved.
    ///
    /// This returned `outline.bounds()` while the callers destructured it as
    /// `(_, _, want_w, want_h)`, which is the same shape of mistake the tests below
    /// exist to catch and made it in the expectation instead: the third slot of a
    /// bounds tuple is `max_x`, a screen coordinate, so the assertion compared a 114px
    /// painted width against 156.4 -- a number that is not a width at all. Converting
    /// here, once, is what stops the next reader destructuring it wrongly too.
    fn expected_outline(state: &PillState) -> (f64, f64, f64, f64) {
        let plan = rust_pill_shared::boundary::body_plan_for(
            draw::pill_paint_transform(state),
            draw::pill_position(state, state.draw_width.get(), state.draw_height.get()),
            state.expand_t.get(),
            state.inflate_t.get(),
            state.is_typing(),
        )
        .expect("a pill that is not typing has a body");
        let (min_x, min_y, max_x, max_y) = plan.outline.bounds();
        (min_x, min_y, max_x - min_x, max_y - min_y)
    }

    #[test]
    fn meeting_a_window_edge_paints_a_squeeze_on_the_crossed_axis() {
        with_gtk(meeting_a_window_edge_paints_a_squeeze_on_the_crossed_axis_on_owner);
    }

    fn meeting_a_window_edge_paints_a_squeeze_on_the_crossed_axis_on_owner() {
        use rust_pill_shared::boundary::{WindowContact, WINDOW_SQUEEZE};
        let state = recording_state();
        let (rx, _, pw, ph) =
            draw::pill_position(&state, state.draw_width.get(), state.draw_height.get());

        settle(&state, WindowContact::on_axes(1.0, 0.0));
        let (x, _, w, h) = painted_silhouette(&state);
        let (_, _, want_w, want_h) = expected_outline(&state);
        assert!(
            (w - want_w).abs() <= 2.0,
            "the painted width must be the shared outline's: {w} vs {want_w}"
        );
        assert!(
            (h - want_h).abs() <= 2.0,
            "and so must the height: {h} vs {want_h}"
        );
        // The direction is still asserted independently of the model, so a model and a
        // renderer that drifted together would not pass: a pressed edge narrows the axis
        // it was pressed on and pushes the free axis out. The free axis grows by more
        // than the rectangle would carry, because the contour bulges as well as
        // stretches, so the bound here is the layout rather than the old percentage.
        assert!(
            w < pw * (1.0 - WINDOW_SQUEEZE) + 2.0,
            "the pressed axis must narrow: {w} vs the layout's {pw}"
        );
        // Against the layout height, not the crossed-axis expectation: `h` reaches ~37.7
        // against a 32px layout, and any threshold between 32 and 37.7 makes the point.
        assert!(
            h > ph + 3.0,
            "the free axis must be pushed out: {h} vs the layout's {ph}"
        );
        // Paint-only: the body scales about its own centre, so neither edge wanders
        // more than the half-squeeze. A transform pushed about the wrong origin
        // slides the pill sideways, which a scale-only assertion would miss.
        let centre_before = rx + pw / 2.0;
        let centre_after = x + w / 2.0;
        assert!(
            (centre_after - centre_before).abs() <= 2.0,
            "the pill must not slide: {centre_after} vs {centre_before}"
        );
    }

    #[test]
    fn a_pill_in_a_corner_compresses_on_both_axes() {
        with_gtk(a_pill_in_a_corner_compresses_on_both_axes_on_owner);
    }

    fn a_pill_in_a_corner_compresses_on_both_axes_on_owner() {
        use rust_pill_shared::boundary::{WindowContact, WINDOW_SQUEEZE};
        let state = recording_state();
        let (_, _, pw, ph) =
            draw::pill_position(&state, state.draw_width.get(), state.draw_height.get());
        settle(&state, WindowContact::on_axes(1.0, 1.0));
        let (_, _, w, h) = painted_silhouette(&state);
        // Both axes engaged: neither has a free axis to bulge into, so the pill gets
        // smaller on both. It used to grow by 1% here, because each axis was still
        // being stretched by the other -- the one place the pill should look most
        // squeezed was the place it looked least.
        let (_, _, want_w, want_h) = expected_outline(&state);
        assert!(
            (w - want_w).abs() <= 2.0,
            "the painted width must be the shared outline's: {w} vs {want_w}"
        );
        assert!(
            (h - want_h).abs() <= 2.0,
            "and so must the height: {h} vs {want_h}"
        );
        // The width is the discriminating axis here, and it lands on the layout squeeze
        // to within the border stroke.
        assert!(
            (w - pw * (1.0 - WINDOW_SQUEEZE)).abs() <= 2.0,
            "corner width {w} vs the layout squeeze {}",
            pw * (1.0 - WINDOW_SQUEEZE)
        );
        // The width is the assertion that discriminates: the contact ring is stroked
        // inside the body but its width is fixed, so on the 32px axis the ring's
        // outward edge lands where the squeezed body's edge would have been and the
        // height reads unchanged. The old "grows in a corner" bug showed up as a
        // *wider* pill, so width is where it is caught.
        assert!(w < pw, "a corner press must narrow: {w} vs {pw}");
        assert!(h <= ph, "a corner press must never grow: {h} vs {ph}");
    }

    /// The painted silhouette of a *contact*, not of a raw depth.
    ///
    /// The old tests drove `WindowContact { depth_x, depth_y }` directly, which is
    /// only half of what a renderer sees: it skips the side the query reports and
    /// therefore cannot notice a pinch drawn on the wrong end. This takes the whole
    /// contact so the side is exercised too.
    fn paint_contact(
        state: &PillState,
        contact: rust_pill_shared::boundary::WindowContact,
    ) -> (f64, f64, f64, f64) {
        // Shares `settle` rather than repeating the 600-step loop, so a change to the
        // spring setup reaches every caller instead of the ones someone remembered.
        settle(state, contact);
        painted_silhouette(state)
    }

    #[test]
    fn the_press_lands_harder_on_the_side_that_met_the_window() {
        with_gtk(the_press_lands_harder_on_the_side_that_met_the_window_on_owner);
    }

    fn the_press_lands_harder_on_the_side_that_met_the_window_on_owner() {
        // The property that makes the shape read as a dent. The silhouette width is
        // nearly the same either way, so a test that only measured width would pass
        // on a purely symmetric shape and prove nothing; what is measured here is how
        // far each *edge* travelled.
        let state = recording_state();
        let (rest_x, _, rest_w, _) = painted_silhouette(&state);
        let rest_right = rest_x + rest_w;

        let right = paint_contact(
            &state,
            rust_pill_shared::boundary::WindowContact {
                depth_x: 1.0,
                depth_y: 0.0,
                toward_x: rust_pill_shared::boundary::PRESS_RIGHT,
                toward_y: 0,
            },
        );
        let left = paint_contact(
            &state,
            rust_pill_shared::boundary::WindowContact {
                depth_x: 1.0,
                depth_y: 0.0,
                toward_x: rust_pill_shared::boundary::PRESS_LEFT,
                toward_y: 0,
            },
        );

        // Meeting the right edge: the right edge moves in and the left does not
        // follow it out.
        //
        // The second half is not a formality. The opposite edge measures exactly
        // zero here, so a comparison written as `press > yield * 2.0` is satisfied by
        // any `yield` at or below zero -- including the one a shape that bulges the
        // far side outward would produce, which is the failure this test is named
        // for. Stated as a floor it has to be honest about the sign.
        let right_press = rest_right - (right.0 + right.2);
        let right_yield = right.0 - rest_x;
        assert!(
            right_press > 1.0,
            "pressing right must move the right edge in: {right_press}"
        );
        assert!(
            right_yield.abs() <= 0.5,
            "the far edge must stay put, not travel outward: {right_yield}"
        );
        // And the mirror image for the other side, which a side-agnostic shape
        // cannot produce.
        let left_press = left.0 - rest_x;
        let left_yield = rest_right - (left.0 + left.2);
        assert!(
            left_press > 1.0,
            "pressing left must move the left edge in: {left_press}"
        );
        assert!(
            left_yield.abs() <= 0.5,
            "the far edge must stay put, not travel outward: {left_yield}"
        );
        // Both sides still agree with each other, so neither direction is privileged.
        assert!((right_press - left_press).abs() <= 1.5);
    }

    #[test]
    fn the_contact_ring_carries_depth_by_alpha_not_by_width() {
        with_gtk(the_contact_ring_carries_depth_by_alpha_not_by_width_on_owner);
    }

    fn the_contact_ring_carries_depth_by_alpha_not_by_width_on_owner() {
        // The ring used to fatten to 1.5px, half again as heavy as the pill's own
        // 1px outline, which read as a second border appearing. Its width is now
        // fixed and its opacity carries the depth, so a shallow contact is a faint
        // ring rather than a thin one.
        use rust_pill_shared::boundary::{PillTransform, PRESS_RIGHT, WINDOW_CONTACT_RING_PX};
        let shallow = PillTransform {
            scale_x: 1.0,
            scale_y: 1.0,
            lift: 0.2,
            contact: 0.2,
            toward_x: PRESS_RIGHT,
            toward_y: 0,
            depth_x: 0.2,
            depth_y: 0.0,
            press_x: 0.2,
            press_y: 0.0,
            lean_x: 0.0,
            lean_y: 0.0,
            crossing_x: 1.0,
            crossing_y: 1.0,
        };
        // Deeper contact on both channels: `lift` drives the border and `contact`
        // drives the ring, and leaving `lift` at the shallow value made the first
        // version of this test compare two transforms that were meant to differ.
        let deep = PillTransform {
            lift: 1.0,
            contact: 1.0,
            ..shallow
        };
        assert_eq!(shallow.contact_ring_px(), WINDOW_CONTACT_RING_PX);
        assert_eq!(deep.contact_ring_px(), shallow.contact_ring_px());
        // ...while the depth it carries does grow.
        assert!(deep.contact_ring_alpha() > shallow.contact_ring_alpha());
        // The border multiplier travels the other way from the ring: it is the
        // pill's existing border, brightened, so it is expressed as a factor above 1.
        assert!(deep.border_lift() > shallow.border_lift());
        assert!(shallow.border_lift() >= 1.0);
        // At rest there is no ring at all, so an untouched pill cannot show one.
        let rest = PillTransform {
            contact: 0.0,
            depth_x: 0.0,
            ..shallow
        };
        assert_eq!(rest.contact_ring_px(), 0.0);
    }

    /// The reduced-motion path has to reach the transform the renderer uses.
    ///
    /// `WindowContact::calm` existed and was tested, but nothing called it: the rig
    /// reset itself under the preference, so this assertion would have failed on
    /// `calm.scale_x == 1.0` only by accident. Checking the transform rather than the
    /// contact is what makes the wiring itself the subject.
    #[test]
    fn reduced_motion_reaches_the_paint_transform() {
        with_gtk(reduced_motion_reaches_the_paint_transform_on_owner);
    }

    fn reduced_motion_reaches_the_paint_transform_on_owner() {
        use rust_pill_shared::boundary::WindowContact;
        let state = recording_state();
        state
            .boundary
            .borrow_mut()
            .set_target(WindowContact::on_axes(1.0, 0.0));
        for _ in 0..60 {
            state.boundary.borrow_mut().advance(200.0, 1.0 / 60.0, true);
        }
        let calm = draw::pill_paint_transform(&state);
        state
            .boundary
            .borrow_mut()
            .set_target(WindowContact::on_axes(1.0, 0.0));
        for _ in 0..60 {
            state
                .boundary
                .borrow_mut()
                .advance(200.0, 1.0 / 60.0, false);
        }
        let full = draw::pill_paint_transform(&state);
        assert_eq!(
            (calm.scale_x, calm.scale_y),
            (1.0, 1.0),
            "reduced motion must not deform"
        );
        assert!(
            calm.border_lift() > 1.0,
            "but it must still lift the border"
        );
        assert!(calm.contact_ring_px() > 0.0, "and still show the ring");
        assert!(full.scale_x < 1.0, "and the elastic path must still deform");
    }

    /// The contact ring has to be the brightest thing in the pill, not the dullest.
    ///
    /// It was 0.22 against a border that lifts to about 0.48 at full contact, so the
    /// "highlight" drew a dark line inside a bright one. Total ink does not catch
    /// this on its own -- the bulge tuning is enough to push ink positive while the
    /// ring is still inverted -- so the hierarchy is asserted directly, which is the
    /// property that was actually wrong.
    #[test]
    fn the_contact_ring_outshines_the_border_it_sits_inside() {
        with_gtk(the_contact_ring_outshines_the_border_it_sits_inside_on_owner);
    }

    fn the_contact_ring_outshines_the_border_it_sits_inside_on_owner() {
        let lifted_border = BORDER_ALPHA * (1.0 + rust_pill_shared::boundary::WINDOW_BORDER_LIFT);
        let ring = rust_pill_shared::boundary::CONTACT_RING_ALPHA;
        assert!(
            ring > lifted_border,
            "the ring ({ring}) must out-shine the lifted border ({lifted_border})"
        );
    }

    /// A press must gain emphasis, not lose it.
    ///
    /// Each part was defensible and the sum was wrong: the body shrinks by 6% on
    /// contact, the border brightens, and the ring was dimmer than the border it sat
    /// inside, so full contact painted less ink than rest. Total ink is the measure
    /// because it is what the eye integrates over the whole glyph.
    #[test]
    fn a_press_paints_more_ink_than_rest() {
        with_gtk(a_press_paints_more_ink_than_rest_on_owner);
    }

    fn a_press_paints_more_ink_than_rest_on_owner() {
        let state = recording_state();
        let rest = painted_ink(&state);
        state
            .boundary
            .borrow_mut()
            .set_target(rust_pill_shared::boundary::WindowContact::on_axes(1.0, 0.0));
        for _ in 0..30 {
            state
                .boundary
                .borrow_mut()
                .advance(200.0, 1.0 / 60.0, false);
        }
        let pressed = painted_ink(&state);
        assert!(
            pressed > rest,
            "a press must be more visible than rest: {pressed} vs {rest}"
        );
    }

    #[test]
    fn reduced_motion_still_paints_the_contact_on_screen() {
        with_gtk(reduced_motion_still_paints_the_contact_on_screen_on_owner);
    }

    fn reduced_motion_still_paints_the_contact_on_screen_on_owner() {
        // The regression this is here for: the rig used to reset itself under
        // reduced motion, which threw the measurement away, so every renderer
        // painted an untouched pill and the border/ring indication described in
        // `WindowContact::calm` could never reach a single frame. This drives the
        // real paint path -- `draw_all` -- and asks for pixels, not model values.
        let state = recording_state();
        let bare = painted_silhouette(&state);
        let bare_ink = painted_ink(&state);
        state
            .boundary
            .borrow_mut()
            .set_target(rust_pill_shared::boundary::WindowContact::on_axes(1.0, 1.0));
        for _ in 0..600 {
            state.boundary.borrow_mut().advance(200.0, 1.0 / 60.0, true);
        }
        assert!(state.boundary.borrow().reduced());
        let calm = painted_silhouette(&state);
        // Geometry is frozen...
        assert!((calm.2 - bare.2).abs() <= 1.0 && (calm.3 - bare.3).abs() <= 1.0);
        // ...and the frame is not. A brighter border and a ring inside the outline
        // leave the silhouette alone but change the pixels, which is exactly the
        // distinction a model-only test cannot make.
        let ink = painted_ink(&state);
        assert!(
            ink > bare_ink + 2.0,
            "the calm contact must paint more than the bare pill: {ink} vs {bare_ink}"
        );
    }

    #[test]
    fn reduced_motion_paints_the_undeformed_pill() {
        with_gtk(reduced_motion_paints_the_undeformed_pill_on_owner);
    }

    fn reduced_motion_paints_the_undeformed_pill_on_owner() {
        let state = recording_state();
        let (_, _, pw, ph) =
            draw::pill_position(&state, state.draw_width.get(), state.draw_height.get());
        let (_, _, w, h) = painted_silhouette(&state);
        // Now ask for a full engagement under reduced motion: the shape must not
        // change, because the preference removes the elastic behaviour entirely.
        state
            .boundary
            .borrow_mut()
            .set_target(rust_pill_shared::boundary::WindowContact::on_axes(1.0, 1.0));
        for _ in 0..600 {
            state.boundary.borrow_mut().advance(200.0, 1.0 / 60.0, true);
        }
        let (_, _, w_rm, h_rm) = painted_silhouette(&state);
        assert!((w_rm - w).abs() <= 1.0 && (h_rm - h).abs() <= 1.0);
        assert!((w_rm - pw).abs() <= 2.0 && (h_rm - ph).abs() <= 2.0);
    }

    /// A Close or Send drawn while review A is pending must not act once B has
    /// replaced it: the click would otherwise cancel or submit the newer review.
    #[test]
    fn owned_assistant_buttons_record_their_review_and_go_stale() {
        with_gtk(|| {
            use crate::state::ClickAction;
            let state = recording_state();
            state.assistant_active.set(true);
            state.panel_open_t.set(1.0);
            let review = |id: &str| -> rust_pill_shared::messages::PillReview {
                serde_json::from_str(&format!(r#"{{"id":"{id}","text":"hello"}}"#)).unwrap()
            };
            *state.assistant_review.borrow_mut() = Some(review("A"));
            let surface = cairo::ImageSurface::create(cairo::Format::ARgb32, 600, 600).unwrap();
            let cr = cairo::Context::new(&surface).unwrap();
            draw::draw_all(&cr, &state);
            let owners: Vec<Option<String>> = state
                .click_regions_staging
                .borrow()
                .iter()
                .filter_map(|r| match &r.action {
                    ClickAction::AssistantClose { review } => Some(review.clone()),
                    _ => None,
                })
                .collect();
            assert_eq!(
                owners,
                vec![Some("A".to_string())],
                "Close must carry review A"
            );
            assert!(drawn_for_pending(&state, Some("A")));
            // B replaces A and its frame fails: A's Close remains presented, but it is
            // no longer the pending review and must be refused.
            *state.assistant_review.borrow_mut() = Some(review("B"));
            assert!(!drawn_for_pending(&state, Some("A")));
            assert!(drawn_for_pending(&state, Some("B")));
            assert!(!drawn_for_pending(&state, None));
        });
    }

    fn drawn_for_pending(state: &crate::state::PillState, drawn_for: Option<&str>) -> bool {
        let pending = crate::input::pending_review_id(state);
        rust_pill_shared::interaction::drawn_for_pending(pending.as_deref(), drawn_for)
    }

    /// A review that replaces A must make A's presented buttons stale at once, and a
    /// failed frame for B must leave them stale. Only a frame for B may restore them.
    #[test]
    fn replaced_review_stales_presented_buttons_until_its_own_frame_lands() {
        with_gtk(|| {
            let state = recording_state();
            let entry = gtk::Entry::new();
            let assistant = |id: &str| -> crate::ipc::InMessage {
                serde_json::from_str(&format!(
                    r#"{{"type":"assistant_state","active":true,"input_mode":"type","compact":false,"conversation_id":null,"user_prompt":null,"messages":[],"streaming":null,"permissions":[],"review":{{"id":"{id}","text":"hello"}}}}"#
                ))
                .unwrap()
            };
            let surface = cairo::ImageSurface::create(cairo::Format::ARgb32, 600, 600).unwrap();
            let cr = cairo::Context::new(&surface).unwrap();

            on_assistant_state(assistant("A"), &state, &entry);
            draw::draw_all(&cr, &state);
            assert!(record_draw_outcome(Ok(()), &state).is_ok());
            assert!(state.presented_owner.borrow().is_current());

            // Drop the request the A frame answered, so only the owner change can set it.
            state.stale.set(false);
            on_assistant_state(assistant("B"), &state, &entry);
            assert!(
                !state.presented_owner.borrow().is_current(),
                "a replaced review must stale the buttons presented for the old one"
            );
            assert!(
                state.stale.get(),
                "a replaced review must ask for the frame that presents its owner"
            );
            draw::draw_all(&cr, &state);
            assert!(record_draw_outcome(Err(cairo::Error::SurfaceFinished), &state).is_err());
            assert!(
                !state.presented_owner.borrow().is_current(),
                "a failed frame for the new review must keep the old buttons stale"
            );

            draw::draw_all(&cr, &state);
            assert!(record_draw_outcome(Ok(()), &state).is_ok());
            assert!(state.presented_owner.borrow().is_current());
        });
    }

    #[test]
    fn failed_draw_preserves_presented_hit_regions() {
        with_gtk(|| {
            use crate::state::{ClickAction, ClickRegion};
            let state = recording_state();
            state.click_regions.borrow_mut().push(ClickRegion::rect(
                10.0,
                20.0,
                30.0,
                40.0,
                ClickAction::Pill,
            ));
            let surface = cairo::ImageSurface::create(cairo::Format::ARgb32, 600, 600).unwrap();
            let cr = cairo::Context::new(&surface).unwrap();
            draw::draw_all(&cr, &state);
            assert!(record_draw_outcome(Err(cairo::Error::SurfaceFinished), &state).is_err());
            let regions = state.click_regions.borrow();
            assert_eq!(regions.len(), 1, "failed draw must keep presented regions");
            let body = &regions[0];
            assert!(matches!(body.action, ClickAction::Pill));
            assert_eq!((body.x, body.y, body.w, body.h), (10.0, 20.0, 30.0, 40.0));
            drop(regions);
            assert!(record_draw_outcome(Ok(()), &state).is_ok());
            let regions = state.click_regions.borrow();
            assert!(
                regions.iter().any(|r| matches!(r.action, ClickAction::Pill)
                    && (r.x, r.y, r.w, r.h) != (10.0, 20.0, 30.0, 40.0)),
                "successful draw must publish its staged regions"
            );
        });
    }

    #[test]
    fn failed_draw_keeps_presented_offset_and_compositor_shape() {
        with_gtk(|| {
            let state = recording_state();
            let surface = cairo::ImageSurface::create(cairo::Format::ARgb32, 1200, 600).unwrap();
            let cr = cairo::Context::new(&surface).unwrap();
            draw::draw_all(&cr, &state);
            record_draw_outcome(cr.status(), &state).unwrap();
            let offset = state.presented_content_offset.get();
            let regions = state.click_regions.borrow();
            let body = regions
                .iter()
                .find(|r| matches!(r.action, crate::state::ClickAction::Pill))
                .unwrap();
            let point = (
                offset.0 + body.x + body.w / 2.0,
                offset.1 + body.y + body.h / 2.0,
            );
            drop(regions);
            assert!(input::is_on_pill_at(&state, point.0, point.1));
            let shape = state.presented_input_shape.borrow();
            let old_idle = shape.as_ref().unwrap().idle.copy();
            let old_expanded = shape.as_ref().unwrap().expanded.copy();
            drop(shape);
            state.alloc_width.set(state.alloc_width.get() + 400.0);
            assert_ne!(
                state.content_offset(),
                offset,
                "fixture must change the offset"
            );
            draw::draw_all(&cr, &state);
            state.stale.set(false);
            assert!(record_draw_outcome(Err(cairo::Error::SurfaceFinished), &state).is_err());
            assert!(state.stale.get(), "failed frame must be retried");
            assert_eq!(state.presented_content_offset.get(), offset);
            assert!(input::is_on_pill_at(&state, point.0, point.1));
            assert!(!input::is_on_pill_at(&state, point.0 + 200.0, point.1));
            let shape = state.presented_input_shape.borrow();
            assert_eq!(shape.as_ref().unwrap().idle, old_idle);
            assert_eq!(shape.as_ref().unwrap().expanded, old_expanded);
            drop(shape);
            record_draw_outcome(Ok(()), &state).unwrap();
            assert_ne!(state.presented_content_offset.get(), offset);
            assert!(!input::is_on_pill_at(&state, point.0, point.1));
            assert!(input::is_on_pill_at(&state, point.0 + 200.0, point.1));
            let shape = state.presented_input_shape.borrow();
            assert_ne!(shape.as_ref().unwrap().idle, old_idle);
            assert_ne!(shape.as_ref().unwrap().expanded, old_expanded);
        });
    }

    /// A draw that cairo could not perform must neither be recorded as painted
    /// nor consume the request that asked for it.
    ///
    /// Both halves matter to the same frame, in opposite directions. The boundary
    /// rig's gate is "differs from what was drawn", so recording a failed frame
    /// tells it the deformed shape is on screen and the redraw is never asked for:
    /// one transient surface error becomes a permanently wrong shape. The stale
    /// flag is the opposite -- it is what asks for a paint that no spring would,
    /// and a tooltip name that is dropped here is a name that never appears.
    ///
    /// Exercised through `record_draw_outcome`, which is the whole of both rules.
    /// It takes the context's status rather than the context because the failure
    /// arm cannot be reached on a surface this test can build: cairo reports
    /// errors through a sticky status set by the backend, so a stack of finished
    /// or resized surfaces would be the only way to produce one, and that would
    /// be a test of cairo rather than of this rule.
    #[test]
    fn a_failed_draw_is_not_recorded_and_keeps_the_frame_it_asked_for() {
        with_gtk(a_failed_draw_is_not_recorded_and_keeps_the_frame_it_asked_for_on_owner);
    }

    fn a_failed_draw_is_not_recorded_and_keeps_the_frame_it_asked_for_on_owner() {
        let state = recording_state();
        // Ask for a shape the rig has not painted yet, so `mark_painted` is
        // observable: a fresh rig is due a paint, one that believes it has painted
        // this shape is not.
        settle(
            &state,
            rust_pill_shared::boundary::WindowContact::on_axes(1.0, 1.0),
        );
        assert!(
            state.boundary.borrow().needs_paint(),
            "the fixture must be owed a paint, or the assertion below says nothing"
        );
        state.stale.set(true);
        // Make a reduced-motion selector jump pending, which is the third thing a
        // successful draw retires. A jump is `blend != last_blend`, and reduced
        // motion assigns the target outright, so one advance with no headroom above
        // the pill leaves the selector below and the jump standing until a draw
        // retires it.
        state.selector_placement.borrow_mut().advance(
            &rust_pill_shared::placement::PlacementFrame {
                space_above: 0.0,
                tooltip_h: 40.0,
                reduced_motion: true,
                stiffness: 300.0,
                dt: 1.0 / 60.0,
            },
        );
        assert!(
            state.selector_placement.borrow().jumped(),
            "the fixture must have a jump pending, or the assertion below says nothing"
        );

        let outcome = record_draw_outcome(Err(cairo::Error::SurfaceFinished), &state);
        assert!(outcome.is_err(), "a failed draw must report its error");
        assert!(
            state.boundary.borrow().needs_paint(),
            "a frame that never reached the surface must not be recorded as painted"
        );
        assert!(
            state.stale.get(),
            "the flag that asked for this frame must survive a draw that failed"
        );
        // The reduced-motion selector jump is the third thing a draw retires, and it
        // is the same rule: the tick used to call `note_drawn` as soon as it had
        // queued the draw, so a frame that never reached the surface retired the jump
        // and -- when the jump was the only reason the gate was asking -- parked the
        // selector where it had not been painted.
        assert!(
            state.selector_placement.borrow().jumped(),
            "a failed draw must not retire the selector jump it never painted"
        );

        // And the success path still does all three, so the test cannot pass by
        // never consuming anything: a successful draw records the shape, clears the
        // request, and retires the jump.
        assert!(record_draw_outcome(Ok(()), &state).is_ok());
        assert!(
            !state.selector_placement.borrow().jumped(),
            "the draw that painted the jump is the one that retires it"
        );
        assert!(
            !state.boundary.borrow().needs_paint(),
            "a frame that did reach the surface is the record the gate reads"
        );
        assert!(
            !state.stale.get(),
            "the draw that answered the request is the one that consumes it"
        );
    }
}

/// The gesture lifecycle issue #477 pins down: a hold arms the drag at the full
/// duration, movement past the slop arms it before the hold completes, and a quick
/// click leaves no drag state behind while keeping its own press feedback.
#[cfg(test)]
mod gesture_tests {
    use super::*;

    #[test]
    fn long_press_arms_the_drag_only_after_the_full_duration() {
        let state = initial_state(Backend::X11, None);
        state.pointer_down.set(true);
        state.press_began_on_body.set(true);
        state
            .press_arm
            .set(rust_pill_shared::PressArm::for_press(true, true));
        state.long_press_active.set(true);
        state.long_press_elapsed.set(0.0);

        // Eleven frames at 40ms stop just short of the duration: still a
        // hold, with its elapsed count intact.
        for _ in 0..11 {
            tick_long_press(&state, 0.04);
        }
        assert!(state.long_press_active.get());
        assert!(!state.dragging.get());
        assert!(state.long_press_elapsed.get() < rust_pill_shared::LONG_PRESS_DURATION);

        // The frame that crosses the duration arms the drag and spends the
        // hold flags, exactly as a real long press does.
        tick_long_press(&state, 0.04);
        assert!(state.dragging.get());
        assert!(!state.long_press_active.get());
        assert_eq!(state.long_press_elapsed.get(), 0.0);
    }

    #[test]
    fn movement_arms_the_pending_hold_before_it_completes() {
        // Movement past the slop is the other way into a drag: a hand that pushes
        // the pill during the hold arms it at once, rather than cancelling the hold.
        let state = initial_state(Backend::X11, None);
        state.long_press_elapsed.set(0.0);
        state.long_press_active.set(true);
        state.pointer_down.set(true);
        state.press_began_on_body.set(true);
        state
            .press_arm
            .set(rust_pill_shared::PressArm::for_press(true, true));
        state.long_press_start_x.set(100.0);
        state.long_press_start_y.set(100.0);

        tick_long_press(&state, 0.1);
        assert!(state.long_press_active.get());

        arm_drag_if_moved(&state, 100.0 + rust_pill_shared::DRAG_SLOP + 1.0, 100.0);
        assert!(state.dragging.get());
        assert!(!state.long_press_active.get());
    }

    #[test]
    fn quick_press_leaves_no_drag_and_keeps_its_press_feedback() {
        use rust_pill_shared::RingHost;
        let state = initial_state(Backend::X11, None);
        let step = 1.0 / 60.0;

        // Press: the shared frame tick advances the press clock on the same
        // frame the button goes down.
        state.pointer_down.set(true);
        state.long_press_elapsed.set(0.0);
        state.long_press_active.set(true);
        tick_long_press(&state, step);
        RingHost::tick_hold_and_ring(&*state, step);
        let pressed = state.press_feedback.dip(0.0);
        assert!(pressed > 0.0, "a click must compress as it lands");

        // A click shorter than the hold delay arms nothing.
        for _ in 0..6 {
            tick_long_press(&state, step);
            RingHost::tick_hold_and_ring(&*state, step);
        }
        assert!(state.long_press_active.get());
        assert!(!state.dragging.get());

        // Release, the way the release handler leaves the flags: the
        // compression eases the rest of the way out instead of snapping.
        state.pointer_down.set(false);
        state.long_press_active.set(false);
        state.long_press_elapsed.set(0.0);
        RingHost::tick_hold_and_ring(&*state, step);
        let released = state.press_feedback.dip(0.0);
        assert!(released > 0.0, "the restore must ease, not snap to rest");
        assert!(released < pressed);

        for _ in 0..90 {
            RingHost::tick_hold_and_ring(&*state, step);
        }
        assert!(state.press_feedback.dip(0.0) < 1e-6);
        assert!(!state.dragging.get());
        assert!(!state.long_press_active.get());
    }
}

#[cfg(test)]
mod redraw_tests {
    use super::*;

    /// The idle gate: a still surface asks for no frames, a live spring asks,
    /// and the settle latch paints exactly one final frame before it stops.
    /// This is the behavior that ends the idle repaint the issue reported.
    #[test]
    fn an_idle_pill_requests_no_redraw() {
        let state = initial_state(Backend::X11, None);
        state.redraw.dirty.set(false);
        assert!(!state.needs_redraw(), "an at-rest pill must not repaint");

        state.expand_velocity.set(0.5);
        assert!(state.needs_redraw(), "a live spring must repaint");

        state.expand_velocity.set(0.0);
        assert!(
            state.needs_redraw(),
            "the settle latch paints one final frame"
        );
        assert!(!state.needs_redraw(), "then the surface goes quiet");

        state.redraw.dirty.set(true);
        assert!(state.needs_redraw(), "a discrete change must repaint");
    }
}
