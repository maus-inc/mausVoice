use rust_pill_shared::clock::monotonic_now as drag_now;
use std::cell::{Cell, RefCell};
use std::sync::mpsc::Receiver;
use std::time::{Duration, Instant};

use windows::core::*;
use windows::Win32::Foundation::*;
use windows::Win32::Graphics::Dwm::*;
use windows::Win32::Graphics::Gdi::*;
use windows::Win32::System::LibraryLoader::*;
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows::Win32::UI::WindowsAndMessaging::*;

use crate::constants::*;
use crate::draw;
use crate::gfx::Gfx;
use crate::input;
use crate::ipc::{self, InMessage, OutMessage, Phase, Rect, ResetStrategy, Visibility};
use crate::state::{ClickAction, DropRecord, PillState, WindowMode};
use rust_pill_shared::drag::{DragBounds, DragController, DragFrame};
use rust_pill_shared::edge::MonitorRect;
use rust_pill_shared::flash_banner::CelebrationHost;
use rust_pill_shared::flash_banner::FlashHost;
use rust_pill_shared::flash_banner::{OutcomeTone, ToastContent, OUTCOME_DEFAULT_DURATION_MS};
use rust_pill_shared::hover::{HoverFrame, HoverIntent};
use rust_pill_shared::restore::ParkedWindow;

// Issue #7: Thread-local statics are an architectural requirement, not a smell.
// Win32 HWNDs are thread-affine — they must only be accessed on the thread that
// created them (the pill process's main / message-loop thread). Global mutable
// state in the pill would require either a separate lock per HWND (same cost) or
// a single-threaded executor (what we already have). Thread-locals give us the
// same ergonomics as globals without violating HWND affinity.

const TIMER_CURSOR: usize = 2;
const TOPMOST_REASSERT_INTERVAL: Duration = Duration::from_secs(2);

thread_local! {
    static STATE: RefCell<Option<PillState>> = const { RefCell::new(None) };
    static GFX: RefCell<Option<Gfx>> = const { RefCell::new(None) };
    static RECEIVER: RefCell<Option<Receiver<InMessage>>> = const { RefCell::new(None) };
    static QUIT: Cell<bool> = const { Cell::new(false) };
    static LAST_TICK: Cell<Option<Instant>> = const { Cell::new(None) };
    static HWND_CELL: Cell<HWND> = const { Cell::new(HWND(std::ptr::null_mut())) };
    static TYPING_ACTIVE: Cell<Option<u64>> = const { Cell::new(None) };
    static EDIT_CONTAINER: Cell<HWND> = const { Cell::new(HWND(std::ptr::null_mut())) };
    static EDIT_HWND: Cell<HWND> = const { Cell::new(HWND(std::ptr::null_mut())) };
    static EDIT_BG_BRUSH: Cell<HBRUSH> = const { Cell::new(HBRUSH(std::ptr::null_mut())) };
    // Cached reduced-motion probe (see reduced_motion()); re-read at most
    // every 2 s so the frame loop never pays for a settings call per tick.
    static REDUCED_MOTION_CACHED: Cell<bool> = const { Cell::new(false) };
    static REDUCED_MOTION_CHECKED: Cell<Option<Instant>> = const { Cell::new(None) };
}

const PILL_PLACEMENT_BOTTOM: u8 = 0;
const PILL_PLACEMENT_TOP: u8 = 1;
thread_local! {
    static LAST_TOPMOST_REASSERT: Cell<Option<Instant>> = const { Cell::new(None) };
    static TOPMOST_REASSERT_COUNT: Cell<u32> = const { Cell::new(0) };
    static PILL_PLACEMENT: Cell<u8> = const { Cell::new(PILL_PLACEMENT_BOTTOM) };
}

/// Runs the Windows pill: registers the window class, creates the layered
/// pill window, and drives the message/timer loop until a quit message
/// arrives.
pub fn run(receiver: Receiver<InMessage>, saved_position: Option<ParkedWindow>) {
    let t0 = Instant::now();
    unsafe {
        let _ = windows::Win32::UI::HiDpi::SetProcessDpiAwarenessContext(
            windows::Win32::UI::HiDpi::DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
        );
    }

    let class_name = w!("MausVoicePill");
    let hinstance = unsafe { GetModuleHandleW(None).unwrap() };

    let wc = WNDCLASSEXW {
        cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
        style: CS_HREDRAW | CS_VREDRAW,
        lpfnWndProc: Some(wndproc),
        hInstance: hinstance.into(),
        lpszClassName: class_name,
        hCursor: unsafe { LoadCursorW(None, IDC_ARROW).unwrap_or_default() },
        ..Default::default()
    };
    unsafe {
        RegisterClassExW(&wc);
    }

    // The window keeps room for the below selector slot under the pill, so a
    // side flip animates inside space that is already there. Content math
    // stays on the typing constants, so the pill never moves for it.
    let win_h =
        WINDOW_H_TYPING + rust_pill_shared::placement::below_slot_extra(TOOLTIP_HEIGHT) as i32;
    // `None` means the window was created at the default corner, so the state
    // must not claim a saved position it does not have. A record whose display
    // enumeration failed is kept, not dropped: nothing else re-reads it, so
    // discarding it here would leave the pill at the default corner for the rest
    // of the session.
    let mut pending_restore = None;
    let restored = saved_position.and_then(|parked| match restore_position(parked, win_h) {
        RestoreOutcome::Applied(placement) => Some(placement),
        RestoreOutcome::NoPlace => None,
        RestoreOutcome::NoDisplays => {
            pending_restore = Some(parked);
            None
        }
    });
    // The retained area has to describe the display the restore landed on. The
    // record's own area is the one it was saved against, so a position remapped
    // off a missing display would be retained against that missing display, and
    // the next unplug would carry the wrong fraction to the survivor.
    let restored_work_area = restored.map(|placement| placement.work_area);
    // A record that has been restored is a record whose display was named, so the
    // identity survives into this process's state and is republished with the
    // next save. Losing it here would silently downgrade every later save to
    // geometry-only matching.
    //
    // It names the display the position was actually placed on, which is not the
    // saved one when that display is gone: reporting the saved token beside the
    // surviving display's geometry would store a rectangle and a name that
    // describe two different panels.
    let restored_display_id = restored.and_then(|placement| placement.display_id);
    // The window is created at the destination display's own scale. A pill saved
    // on a 150% display comes back at 150%, so its footprint keeps the place the
    // record measured instead of shrinking toward the window's corner and letting
    // Windows move the window to compensate on the first DPI notification.
    let (wx, wy, scale) = match restored {
        Some(placement) => (placement.origin.0, placement.origin.1, placement.scale),
        None => {
            let ((x, y), scale) = default_position(win_h);
            (x, y, scale)
        }
    };
    let win_w = (WINDOW_W_TYPING as f64 * scale).round().max(1.0) as i32;
    let win_h = (win_h as f64 * scale).round().max(1.0) as i32;
    let hwnd = unsafe {
        CreateWindowExW(
            WS_EX_LAYERED | WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
            class_name,
            w!("MausVoicePill"),
            WS_POPUP,
            wx,
            wy,
            win_w,
            win_h,
            None,
            None,
            Some(hinstance.into()),
            None,
        )
        .unwrap()
    };

    HWND_CELL.with(|c| c.set(hwnd));
    eprintln!("[pill] window created in {:?}", t0.elapsed());

    let gfx = Gfx::new(win_w, win_h).expect("Failed to create D2D context");
    eprintln!("[pill] D2D/DWrite initialized in {:?}", t0.elapsed());

    let state = initial_state(
        restored.map(|placement| placement.origin),
        restored_display_id,
        restored_work_area,
        pending_restore,
    );
    // Mirrored from the surface, so every canvas-to-window conversion describes
    // the bitmap the target actually holds.
    state.content_scale.set(gfx.content_scale());
    // Record the arrangement the window was just placed against, before the first
    // poll. A fresh poll treats its first observation as the baseline and
    // reconciles nothing, so an output removed between this placement and that
    // first sample would be absorbed into the baseline instead of reconciled,
    // leaving the pill parked over empty desktop. The seed itself is not acted on:
    // acting on it would treat the launch as a display change and move a restored
    // pill.
    seed_layout_baseline(&state);

    STATE.with(|s| *s.borrow_mut() = Some(state));
    GFX.with(|g| *g.borrow_mut() = Some(gfx));
    RECEIVER.with(|r| *r.borrow_mut() = Some(receiver));

    create_edit_overlay(hinstance, hwnd);
    eprintln!("[pill] edit overlay created in {:?}", t0.elapsed());

    unsafe {
        windows::Win32::Media::timeBeginPeriod(1);
        // Hover intent is sampled every animation frame (~16.7 ms at
        // 60 Hz) in `on_anim_tick` so the 50 ms `ARM_DWELL` is measured
        // at display rate. This raises `GetCursorPos` / `GetWindowRect`
        // + hit-test work from 16.7 Hz (the previous 60 ms `TIMER_CURSOR`
        // poll) to 60 Hz — about 3.75× more polls — which is the cost
        // of making dwell accurate within one frame (≈16.7 ms + 50 ms
        // ≈ 67 ms to first visual feedback). The 60 ms timer remains
        // only for the infrequent monitor-reposition check.
        SetTimer(Some(hwnd), TIMER_CURSOR, 60, None);
    }

    eprintln!("[pill] ready after {:?}", t0.elapsed());
    ipc::send(&OutMessage::Ready);

    unsafe {
        let mut msg = MSG::default();
        let frame_interval = Duration::from_micros(16667); // ~60fps
        loop {
            while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                if msg.message == WM_QUIT {
                    windows::Win32::Media::timeEndPeriod(1);
                    return;
                }
                if handle_edit_message(&msg) {
                    continue;
                }
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
            if QUIT.with(Cell::get) {
                break;
            }

            on_anim_tick(hwnd);

            let elapsed = Instant::now()
                .duration_since(LAST_TICK.with(Cell::get).unwrap_or_else(Instant::now));
            if let Some(remaining) = frame_interval.checked_sub(elapsed) {
                std::thread::sleep(remaining);
            }
        }
        windows::Win32::Media::timeEndPeriod(1);
    }
}

/// Window procedure: dispatch only.
///
/// Each message has its own handler below. They used to be match arms in this
/// function, which made one 236-line body out of thirteen unrelated decisions;
/// a change to mouse capture and a change to DPI handling sat in the same
/// scope and had to be read together to be changed separately.
unsafe extern "system" fn wndproc(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    match msg {
        WM_TIMER => on_wm_timer(hwnd, wparam),
        WM_DISPLAYCHANGE | WM_SETTINGCHANGE => on_wm_displaychange(hwnd),
        WM_DPICHANGED => on_wm_dpichanged(hwnd, lparam),
        WM_MOUSEMOVE => on_wm_mousemove(hwnd, lparam),
        WM_SETCURSOR => on_wm_setcursor(hwnd, wparam, lparam),
        WM_LBUTTONDOWN => on_wm_lbuttondown(hwnd, lparam),
        WM_LBUTTONUP => on_wm_lbuttonup(hwnd, lparam),
        WM_CAPTURECHANGED => on_wm_capturechanged(hwnd),
        WM_MOUSEWHEEL => on_wm_mousewheel(wparam),
        WM_CHAR => on_wm_char(wparam),
        WM_KEYDOWN => on_wm_keydown(wparam),
        WM_DESTROY => on_wm_destroy(hwnd),
        _ => unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) },
    }
}

/// Handles `WM_TIMER`.
unsafe fn on_wm_timer(hwnd: HWND, wparam: WPARAM) -> LRESULT {
    let timer_id = wparam.0;
    if timer_id == TIMER_CURSOR {
        on_cursor_tick(hwnd);
    }
    LRESULT(0)
}

/// Handles `WM_DISPLAYCHANGE | WM_SETTINGCHANGE`.
unsafe fn on_wm_displaychange(hwnd: HWND) -> LRESULT {
    // Windows sends these per step of a layout change: one per display
    // removal, move, resolution change and work-area change. Acting on
    // each is what keeps the pill from being stranded after the first
    // one, and the save guard inside reconciliation is what keeps the
    // burst from being stored as a user choice.
    STATE.with(|s| {
        if let Some(ref state) = *s.borrow() {
            // Even if reconciliation fails, the next parked frame must refresh its
            // seam mask instead of waiting for the fallback interval.
            state.parked_topology_poll.borrow_mut().invalidate();
            // The arrangement is read once here and handed to the reconciliation.
            // A second enumeration inside it could describe a different
            // arrangement than the one this message was answered for.
            if let Some(areas) = enumerate_work_areas_with_identity() {
                if reconcile_display_layout(hwnd, state, &areas) {
                    // The arrangement this message handled is the baseline now.
                    // Left unrecorded, a layout that returns to the polled one
                    // before the next poll compares equal and is never looked at,
                    // so the placement this message chose would survive.
                    state.layout_poll.borrow_mut().seed(
                        drag_now(),
                        rust_pill_shared::layout::layout_signature(&areas),
                    );
                }
            }
        }
    });
    LRESULT(0)
}

/// Rebase the latched grab offset when the surface scale changes.
///
/// The offset is a physical distance, and the canvas point it names is rendered at
/// the surface scale, so a change mid-drag leaves the grabbed point that far from
/// the pointer until the offset is rebased.
fn rebase_grab_for_scale(state: &PillState, scale: f64) {
    let previous = state.content_scale.get();
    if previous <= 0.0 || (scale - previous).abs() <= f64::EPSILON {
        return;
    }
    state
        .drag_motion
        .borrow_mut()
        .rescale_grab(scale / previous);
}

/// Apply a surface size a previous `resize` refused, before the next presentation.
///
/// A failed resize leaves the window at the new size and the surface at the old
/// one. Every frame presents the surface's own dimensions, so the next frame would
/// resize the window back and nothing would ask for the new allocation again.
fn retry_pending_surface(state: &PillState) {
    if !state.surface.borrow().has_target() {
        return;
    }
    let Some((width, height)) = state.surface.borrow().pending() else {
        return;
    };
    let applied = GFX.with(|gfx| {
        let mut slot = gfx.borrow_mut();
        let gfx = slot.as_mut()?;
        gfx.resize(width, height).ok().map(|()| gfx.content_scale())
    });
    let Some(scale) = applied else {
        return;
    };
    // The shared state spends the request, hands the size to a standing loss, and
    // mirrors the scale in one step, so the three cannot drift apart.
    state
        .surface
        .borrow_mut()
        .resize_applied((width, height), scale);
    rebase_grab_for_scale(state, scale);
    state.content_scale.set(scale);
    state.dirty.set(true);
}

/// Apply a stored record the launch could not resolve because display enumeration
/// failed.
///
/// The record is read once, at launch, so discarding it there would leave the pill
/// at the default corner for the whole session.
fn try_restore_pending(hwnd: HWND, state: &PillState) {
    let Some(parked) = state.pending_restore.get() else {
        return;
    };
    let win_h =
        WINDOW_H_TYPING + rust_pill_shared::placement::below_slot_extra(TOOLTIP_HEIGHT) as i32;
    match restore_position(parked, win_h) {
        RestoreOutcome::Applied(placement) => {
            state.pending_restore.set(None);
            state.has_saved_position.set(true);
            state.saved_x.set(placement.origin.0);
            state.saved_y.set(placement.origin.1);
            state.saved_work_area.set(placement.work_area);
            state.saved_display_id.set(placement.display_id);
            state.dirty.set(true);
            // Moving onto the record's display is also what makes Windows send the
            // DPI change that sizes the surface for that display.
            unsafe {
                let _ = SetWindowPos(
                    hwnd,
                    None,
                    placement.origin.0,
                    placement.origin.1,
                    0,
                    0,
                    SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
                );
            }
            let mut rect = RECT::default();
            unsafe {
                let _ = GetWindowRect(hwnd, &mut rect);
            }
            let area = placement.work_area;
            ipc::send(&OutMessage::PositionChanged {
                report: rust_pill_shared::restore::PositionReport::new(
                    true,
                    Some(Rect {
                        x: placement.origin.0 as f64,
                        y: placement.origin.1 as f64,
                        width: (rect.right - rect.left) as f64,
                        height: (rect.bottom - rect.top) as f64,
                    }),
                    Some(Rect {
                        x: area.x,
                        y: area.y,
                        width: area.width,
                        height: area.height,
                    }),
                    placement.display_id,
                ),
            });
        }
        // A record with no place on the displays connected now is the platform's
        // to place, the same answer the launch gives.
        RestoreOutcome::NoPlace => state.pending_restore.set(None),
        RestoreOutcome::NoDisplays => {}
    }
}

/// Handles `WM_DPICHANGED`.
unsafe fn on_wm_dpichanged(hwnd: HWND, lparam: LPARAM) -> LRESULT {
    // Per-Monitor V2 hands us a suggested rect for the new scale. Without
    // adopting it Windows rescales the window itself, which moves the
    // pill off the place it was parked at and can clip it. The pill's
    // own clamp then runs on the new scale, so the footprint ends up the
    // same size in points on screen.
    let suggested = unsafe { &*(lparam.0 as *const RECT) };
    let (x, y) = (suggested.left, suggested.top);
    let (w, h) = (
        suggested.right - suggested.left,
        suggested.bottom - suggested.top,
    );
    // SAFETY: repositioning our own window to the rect the message hands
    // us, which is the only correct response to a DPI change.
    unsafe {
        let _ = SetWindowPos(hwnd, None, x, y, w, h, SWP_NOZORDER | SWP_NOACTIVATE);
    }
    // The surface has to take the new size too. Every frame presents exactly
    // the surface's own dimensions, so leaving it at the old size resizes the
    // window back on the very next frame and undoes this suggestion.
    //
    // The renderer lays out on a fixed canvas, so a shrunken surface would draw
    // the pill outside its own bitmap and the pill would disappear. The canvas is
    // mapped onto the surface instead, and the same factor maps the pointer and
    // the published geometry, so all three describe the pill at one size.
    let target_ready = STATE.with(|s| {
        s.borrow()
            .as_ref()
            .is_some_and(|state| state.surface.borrow().has_target())
    });
    let applied = if target_ready {
        GFX.with(|gfx| {
            if let Some(ref mut gfx) = *gfx.borrow_mut() {
                gfx.resize(w, h).ok().map(|()| gfx.content_scale())
            } else {
                None
            }
        })
    } else {
        None
    };
    STATE.with(|s| {
        if let Some(ref state) = *s.borrow() {
            // Mirrored from the target rather than assumed, so a resize that was
            // refused leaves the state describing the surface that still exists.
            if let Some(scale) = applied {
                // The shared state spends the request and keeps any loss the earlier
                // frame recorded, because a resize swaps the DIB and never touches the
                // render target: only a rebuild retires a loss. It records this size
                // for that rebuild, so the fresh target is made at the size the window
                // has rather than the one it had when the target was lost.
                state.surface.borrow_mut().resize_applied((w, h), scale);
                rebase_grab_for_scale(state, scale);
                state.content_scale.set(scale);
                // The window and its surface are the new size but the presented
                // bitmap is not. An idle pill runs no animation, so nothing else
                // would ask for the frame that presents the resized surface, and
                // the pointer would be mapped at the new scale against a bitmap
                // still drawn at the old one.
                state.dirty.set(true);
            } else {
                // The window keeps the suggested size while the surface keeps the
                // old one, and the next frame presents the old size and resizes the
                // window back. The frame loop retries this size before presenting.
                state.surface.borrow_mut().resize_refused((w, h));
            }
            if let Some(areas) = enumerate_work_areas_with_identity() {
                if reconcile_display_layout(hwnd, state, &areas) {
                    state.layout_poll.borrow_mut().seed(
                        drag_now(),
                        rust_pill_shared::layout::layout_signature(&areas),
                    );
                }
            }
        }
    });
    LRESULT(0)
}

/// The cursor for a pointer that has been released, whatever `pointer_down` still says.
///
/// `cursor_at` answers the held gesture first, and that is right while a button is down.
/// It is wrong on the release path: `end_drag` runs before `pointer_down` is cleared, so
/// the ordinary `WM_LBUTTONUP` order is "still held" and every release came out as the
/// move cursor no matter where the pointer landed. A release over an open style selector
/// left the arrow there until the next mouse move corrected it.
///
/// So this clears the flag, asks the same selector, and puts it back. Restoring matters:
/// the capture-changed and frame-tick backstops call `end_drag` while the button is
/// genuinely still down, and clearing it for good would open the hand mid-gesture.
unsafe fn cursor_at_released(state: &PillState, client_x: f64, client_y: f64) -> PCWSTR {
    let held = state.pointer_down.get();
    state.pointer_down.set(false);
    let cursor = cursor_at(state, client_x, client_y);
    state.pointer_down.set(held);
    cursor
}

/// The cursor the pill wants for a point given in client coordinates.
///
/// One rule, used by both the move handler and the set-cursor handler: an input
/// field takes the beam, the body takes the four-way move cursor because it is
/// the drag handle, a selector takes the hand, and everything else the arrow.
/// While a gesture is held, the held drag cursor answers first, because the body is
/// still what is being moved and the pointer routinely leaves it while the window follows.
unsafe fn cursor_at(state: &PillState, client_x: f64, client_y: f64) -> PCWSTR {
    let (raw_x, raw_y) = state.hit_pointer_to_canvas(client_x, client_y);
    let (ox, oy) = state.hit_content_offset();
    let x = raw_x - ox;
    let y = raw_y - oy;
    // The held gesture outranks every control. A captured drag moves the window, and
    // the pointer routinely passes over an open style selector on the way; letting the
    // region match answer there would stop the cursor saying the thing the gesture is
    // actually doing, halfway through doing it.
    //
    // ...unless the press cannot move anything. Recording, a transcript under review
    // and the assistant panel all refuse the drag, and a press on the body there still
    // sets `pointer_down` -- so the held arm alone promised a move the gesture would
    // not perform. The shared rule requires the original offer, current ability and
    // a pending hold, unless the drag has already armed.
    if state.pointer_down.get() {
        return if rust_pill_shared::held_drag_cursor(
            state.dragging.get(),
            state.long_press_active.get(),
            state.press_arm.get(),
            drag_available(state),
        ) {
            IDC_SIZEALL
        } else {
            IDC_ARROW
        };
    }
    let regions = state.click_regions.borrow();
    let hit = regions.iter().rev().find(|r| r.contains(x, y));
    match hit {
        Some(r) if matches!(r.action, ClickAction::InputField) => IDC_IBEAM,
        // The body carries its own region, so it has to be matched before the
        // generic arm or the four-way cursor never shows over the one surface
        // that is a drag handle.
        Some(r) if matches!(r.action, ClickAction::Pill) => {
            // "Can a press here start a drag?" -- asked of the same *two* rules the press
            // itself uses. `is_on_pill_at` answers whether the point is on the body; it
            // does not answer whether the body may move. During a take or a pause the
            // body is still a `Pill` region and `is_on_pill_at` still matches it, but
            // `drag_available` is false, so the press becomes a click that stops or
            // resumes the take. The cursor promised a drag and the press delivered none.
            if input::is_on_pill_at(state, raw_x, raw_y) && drag_available(state) {
                IDC_SIZEALL
            } else {
                IDC_ARROW
            }
        }
        Some(_) => IDC_HAND,
        // The body is the drag handle. The four-way cursor is the platform's
        // word for a surface you move, and without it the arm of the pill reads
        // as static chrome until the first click.
        None => {
            if input::is_on_pill_at(state, raw_x, raw_y) && drag_available(state) {
                IDC_SIZEALL
            } else {
                IDC_ARROW
            }
        }
    }
}

/// Handles `WM_MOUSEMOVE`.
unsafe fn on_wm_mousemove(hwnd: HWND, lparam: LPARAM) -> LRESULT {
    let client_x = (lparam.0 & 0xFFFF) as i16 as f64;
    let client_y = ((lparam.0 >> 16) & 0xFFFF) as i16 as f64;
    STATE.with(|s| {
        if let Some(ref state) = *s.borrow() {
            let screen = screen_point(hwnd, client_x, client_y);
            if state.pointer_down.get()
                && state.press_began_on_body.get()
                && state.press_arm.get() == rust_pill_shared::PressArm::ClickOnly
            {
                let start = (state.press_screen_x.get(), state.press_screen_y.get());
                // Unknown coordinates cannot authorize a click after a motion event.
                if !start.0.is_finite()
                    || !start.1.is_finite()
                    || screen
                        .is_none_or(|point| rust_pill_shared::moved_past_drag_slop(start, point))
                {
                    state.drag_cancelled.set(true);
                }
            }
            let (raw_x, raw_y) = state.hit_pointer_to_canvas(client_x, client_y);
            let (ox, oy) = state.hit_content_offset();
            state.mouse_x.set(raw_x - ox);
            state.mouse_y.set(raw_y - oy);
            let cursor_id = cursor_at(state, client_x, client_y);
            SetCursor(LoadCursorW(None, cursor_id).ok());
            arm_drag_if_moved(hwnd, state, screen);
            if state.dragging.get() {
                if let Some((x, y)) = screen {
                    state.drag_motion.borrow_mut().push_sample(x, y, drag_now());
                }
            }
        }
    });
    LRESULT(0)
}

/// Turns a press that has travelled past the slop into a drag, immediately.
///
/// The frame tick already does this, but a press and release that both land
/// inside one tick never reach it: the release is handled by `on_wm_lbuttonup`,
/// which only runs the click predicate. A hand that moves 10 px and lets go
/// before the next frame therefore neither moved the pill nor was recognised as
/// a drag -- the click was suppressed by the changed predicate and nothing took
/// its place, so the gesture did nothing at all. GTK has armed from the move
/// handler since its drag existed; this is the same test at the same place.
///
/// It asks the same two questions the tick does, and in the same order: the
/// press must still be armed for a drag at all, and it must have moved. A press
/// that was never offered a drag cannot acquire one by moving, which is the
/// click that stops a take.
unsafe fn arm_drag_if_moved(hwnd: HWND, state: &PillState, screen: Option<(f64, f64)>) {
    if !state.pointer_down.get() || !state.long_press_active.get() {
        return;
    }
    if !rust_pill_shared::may_still_arm_a_drag(state.press_arm.get()) {
        return;
    }
    let start = (state.press_screen_x.get(), state.press_screen_y.get());
    let Some(point) = screen.filter(|_| start.0.is_finite() && start.1.is_finite()) else {
        // Without a comparable event point an eligible body press cannot be
        // safely classified as either a drag or a click.
        state.drag_cancelled.set(true);
        return;
    };
    // Use the delivered motion, not a newer GetCursorPos reading: a queued
    // out-and-back can already have returned when this event is processed.
    let moved = rust_pill_shared::moved_past_drag_slop(start, point);
    if !moved {
        return;
    }
    if !drag_available(state) {
        state.long_press_active.set(false);
        state.long_press_elapsed.set(0.0);
        state.drag_cancelled.set(true);
        return;
    }
    arm_drag(hwnd, state);
}

/// Handles `WM_SETCURSOR`.
///
/// The class carries `IDC_ARROW` as its cursor, so `DefWindowProc` would put the
/// arrow back on every set-cursor cycle. Eating the message is what stops that,
/// and the cursor is named here as well as on the move so the first cycle after
/// the pointer enters is already right: Windows sends `WM_SETCURSOR` before the
/// `WM_MOUSEMOVE` that would otherwise be the first thing to name it.
unsafe fn on_wm_setcursor(hwnd: HWND, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    let hit_test = (lparam.0 & 0xFFFF) as i16;
    if hit_test != 1 {
        // HTCLIENT is 1; let the system handle non-client areas.
        return DefWindowProcW(hwnd, WM_SETCURSOR, wparam, lparam);
    }
    let mut point = POINT::default();
    let _ = GetCursorPos(&mut point);
    // `GetCursorPos` answers in screen space, as it does on the release path.
    let _ = ScreenToClient(hwnd, &mut point);
    STATE.with(|s| {
        if let Some(ref state) = *s.borrow() {
            let cursor_id = cursor_at(state, point.x as f64, point.y as f64);
            SetCursor(LoadCursorW(None, cursor_id).ok());
        }
    });
    LRESULT(1)
}

/// Handles `WM_LBUTTONDOWN`.
unsafe fn on_wm_lbuttondown(hwnd: HWND, lparam: LPARAM) -> LRESULT {
    let x = (lparam.0 & 0xFFFF) as i16 as f64;
    let y = ((lparam.0 >> 16) & 0xFFFF) as i16 as f64;
    STATE.with(|s| {
        if let Some(ref state) = *s.borrow() {
            if state.is_typing() {
                focus_edit_control();
            }
            // A fresh press owns its release, including selector clicks. Every
            // per-gesture latch is reset here rather than only the ones this branch
            // sets: a body press whose `WM_LBUTTONUP` never arrived leaves
            // `press_began_on_body` standing, and the next press on a control would
            // then run the body slop test against the old body origin and drop a
            // stationary click that ended far from it.
            state.drag_cancelled.set(false);
            state.press_began_on_body.set(false);
            state.press_arm.set(rust_pill_shared::PressArm::NotOnBody);
            // A fresh press supersedes a release decision left by a gesture whose
            // button-up was lost. Controls need this reset as much as the body.
            state.release_decided.set(false);
            state.release_was_dragging.set(false);
            // Start long-press tracking if clicking on the pill body. The hit test
            // is laid out on the fixed canvas, so the press takes the same mapping
            // the renderer does; the stored press point stays in window pixels,
            // which is what `tick_long_press` adds to the window origin.
            let (canvas_x, canvas_y) = state.hit_pointer_to_canvas(x, y);
            if input::is_on_pill_at(state, canvas_x, canvas_y) {
                if state.drag_motion.borrow_mut().interrupt_settle() {
                    persist_drag_position(hwnd, state);
                }
                state.pointer_down.set(true);
                state.long_press_active.set(true);
                state.long_press_elapsed.set(0.0);
                state.press_feedback.record_press();
                state.press_began_on_body.set(true);
                // Whether this press could have dragged when it began. The tick that
                // discovers the pill became undraggable reads it, so a click that was
                // never a drag -- the one that stops a take -- is not refused as one.
                state.press_arm.set(rust_pill_shared::PressArm::for_press(
                    true,
                    drag_available(state),
                ));
                state.long_press_start_x.set(x);
                state.long_press_start_y.set(y);
                // The point inside the window this press grabbed, in window
                // coordinates, taken now. If the drag arms by movement, the hand
                // has already travelled by then, and measuring the offset there
                // bakes that travel in for the rest of the gesture.
                state.drag_grab.set((x, y));
                // The scale this grab was measured at. The canvas follows the display
                // scale, so a DPI change before the arm would otherwise hand the
                // controller an offset describing a different number of canvas pixels.
                // Record the scale the press was classified at, which is the presented
                // hit mapping's, not the live one: the two differ after a resize whose
                // upload was refused, and the arm-time conversion needs the true ratio.
                state.drag_grab_scale.set(state.hit_scale());
                // The origin the press point is relative to, read once and kept.
                // `tick_long_press` compares a live `GetCursorPos` reading against
                // this press point, and re-reading the origin there meant a window
                // that moved between the press and the tick -- the layout re-homing
                // the pill, a DPI change, the panel opening -- shifted only one side
                // of the comparison, so a still pointer looked like travel and armed
                // a drag nobody asked for. Both halves use the origin recorded here.
                let mut origin = RECT::default();
                let _ = unsafe { GetWindowRect(hwnd, &mut origin) };
                state.long_press_origin_x.set(origin.left as f64);
                state.long_press_origin_y.set(origin.top as f64);
                // The same press in screen space, for the release slop test. Client
                // coordinates are relative to a window that can move between the press
                // and the release, so a host shift would read as pointer travel.
                let (screen_x, screen_y) = screen_point(hwnd, x, y).unwrap_or((f64::NAN, f64::NAN));
                state.press_screen_x.set(screen_x);
                state.press_screen_y.set(screen_y);
            }
        }
    });
    LRESULT(0)
}

/// A client point in screen coordinates, or `None` when the window is gone.
///
/// The slop test needs both ends of a gesture in one fixed space, because the window
/// itself moves between them. If conversion fails, the caller records an unknown
/// point rather than comparing client coordinates with a screen-space endpoint.
fn screen_point(hwnd: HWND, x: f64, y: f64) -> Option<(f64, f64)> {
    let mut point = POINT {
        x: x.round() as i32,
        y: y.round() as i32,
    };
    let ok = unsafe { ClientToScreen(hwnd, &mut point) };
    ok.as_bool().then_some((point.x as f64, point.y as f64))
}

/// Handles `WM_LBUTTONUP`.
unsafe fn on_wm_lbuttonup(hwnd: HWND, lparam: LPARAM) -> LRESULT {
    let x = (lparam.0 & 0xFFFF) as i16 as f64;
    let y = ((lparam.0 >> 16) & 0xFFFF) as i16 as f64;
    STATE.with(|s| {
        if let Some(ref state) = *s.borrow() {
            // The press origin below is a *body* press origin:
            // `on_wm_lbuttondown` records it only after `is_on_pill_at`
            // passes, the same branch that sets `pointer_down`. A press on a
            // control (Pause, the style selector) never writes it, so it would
            // still hold the previous body press or the `(0, 0)` initial value.
            //
            // Read from the latch, not from `pointer_down`: the release backstop
            // polls `GetAsyncKeyState`, so it can clear that flag after the button
            // came up but before this message is dispatched -- and a release that
            // reads as "not a body press" skips the slop test.
            let began_on_body = state.press_began_on_body.get();
            state.press_began_on_body.set(false);
            // Both ends of the gesture in *screen* space. `lparam` is client space,
            // and the host window can move between the press and the release: a
            // window that shifts 20 px under a still pointer makes the two client
            // points differ by 20, which the slop test reads as a flick and answers
            // by suppressing a click that still landed on the body.
            let release_screen = screen_point(hwnd, x, y).unwrap_or((f64::NAN, f64::NAN));
            // The latch has to be read *before* this call, not after it. `end_drag`
            // writes `release_was_dragging` from the live `dragging` flag every time it
            // runs, and this call is the second end for a gesture the frame tick's
            // release backstop already ended: by then `dragging` is false, so reading
            // the latch afterwards read a `false` this very call had just written and
            // discarded the `true` the backstop latched. A movement-armed drag that
            // ended that way was then treated as a stationary press, and because the
            // pointer had returned inside the slop the release dispatched a body click
            // -- starting or stopping a take at the end of a drag. macOS reads its
            // latch before `end_drag` for the same reason.
            let latched = if state.release_decided.get() {
                Some(state.release_was_dragging.get())
            } else {
                None
            };
            // End any drag: persists the drop position and releases the
            // pointer capture. Returns whether a drag was in progress so
            // we can suppress the click that would otherwise follow.
            let ended = end_drag(hwnd, state, true);
            let was_dragging = latched.unwrap_or(ended);
            state.release_decided.set(false);
            state.release_was_dragging.set(false);
            // Cancel any in-progress long press
            state.long_press_active.set(false);
            state.long_press_elapsed.set(0.0);
            // The button is up, so hover stops being pinned.
            state.pointer_down.set(false);
            // Only fire the click when this release is one. `was_dragging` alone
            // misses the fast flick: arming happens in the frame tick, so a press
            // that crossed the slop and came up between two ticks never armed and
            // the click would run at the end of a drag. The rule is shared so the
            // three platforms cannot disagree about what a click is.
            let is_click = rust_pill_shared::release_is_a_click(
                was_dragging,
                state.drag_cancelled.get(),
                began_on_body,
                (state.press_screen_x.get(), state.press_screen_y.get()),
                release_screen,
            );
            if is_click {
                let (x, y) = state.hit_pointer_to_canvas(x, y);
                input::handle_click(state, x, y);
            }
            // Hover was pinned for the duration of the gesture; settle
            // it now that the pointer is free rather than waiting for
            // the next cursor tick.
            check_hover(hwnd, state);
        }
    });
    LRESULT(0)
}

/// Handles `WM_CAPTURECHANGED`.
unsafe fn on_wm_capturechanged(hwnd: HWND) -> LRESULT {
    // Another window took the capture (task switch, lock screen, ...).
    // Treat it as the end of the gesture and keep the pill where it is,
    // otherwise `dragging` would stay latched on.
    STATE.with(|s| {
        if let Some(ref state) = *s.borrow() {
            state.long_press_active.set(false);
            state.long_press_elapsed.set(0.0);
            // Refuse the press before the hold ends, or the queued button-up
            // reads it as a click. See `refuse_lost_drag_offer`.
            refuse_lost_drag_offer(state);
            // The gesture is over, so hover stops being pinned.
            state.pointer_down.set(false);
            // The capture is already gone, so only persist the position.
            let _ = end_drag(hwnd, state, true);
            // Settle hover now rather than staying pinned-expanded for
            // up to a full cursor tick. check_hover only reads state
            // and Cells, so it is safe under this immutable borrow.
            check_hover(hwnd, state);
        }
    });
    LRESULT(0)
}

/// Handles `WM_MOUSEWHEEL`.
unsafe fn on_wm_mousewheel(wparam: WPARAM) -> LRESULT {
    let delta = ((wparam.0 >> 16) & 0xFFFF) as i16 as f64;
    let scroll = -delta / 120.0 * 30.0;
    STATE.with(|s| {
        if let Some(ref state) = *s.borrow() {
            input::handle_scroll(state, scroll);
        }
    });
    LRESULT(0)
}

/// Handles `WM_CHAR`.
unsafe fn on_wm_char(wparam: WPARAM) -> LRESULT {
    let ch = char::from_u32(wparam.0 as u32);
    if let Some(ch) = ch {
        STATE.with(|s| {
            if let Some(ref state) = *s.borrow() {
                if !edit_input_is_current(state) {
                    return;
                }
                if ch == '\r' || ch == '\n' {
                    // Enter submits: an insert decision while a
                    // transcript is under review, a message to the
                    // assistant otherwise.
                    if input::submit_entry(state) {
                        clear_edit_control();
                    }
                } else if ch == '\u{8}' {
                    // Backspace
                    let mut t = state.entry_text.borrow_mut();
                    t.pop();
                } else if !ch.is_control() {
                    state.entry_text.borrow_mut().push(ch);
                }
            }
        });
    }
    LRESULT(0)
}

/// Handles `WM_KEYDOWN`.
unsafe fn on_wm_keydown(wparam: WPARAM) -> LRESULT {
    if wparam.0 == VK_ESCAPE.0 as usize {
        STATE.with(|s| {
            if let Some(ref state) = *s.borrow() {
                if !state.presented_owner.borrow().is_current() {
                    return;
                }
                // Escape while a transcript is under review is a
                // cancel decision: the desktop is waiting for an answer.
                match state.pending_review_id() {
                    Some(review_id) => {
                        let _ = input::send_review_decision(&review_id, "cancel", None);
                    }
                    None => {
                        if state.is_typing() {
                            ipc::send(&OutMessage::AssistantClose);
                        }
                    }
                }
            }
        });
    }
    LRESULT(0)
}

/// Handles `WM_DESTROY`.
unsafe fn on_wm_destroy(hwnd: HWND) -> LRESULT {
    // The message arrives asynchronously, so latched input can still be
    // pending here with the pill's final position sitting in it. A
    // destroy is deliberately not gated on the input lock, because the
    // window may be going away while that latch is held; once this returns
    // the pill is gone and the frame loop that would have delivered the
    // position never runs. Draining it now is the only chance the last
    // position has of being stored.
    STATE.with(|s| {
        if let Some(ref state) = *s.borrow() {
            if state.pending_drag_position.get() {
                persist_drag_position(hwnd, state);
            }
            // A drop the guard refused is still owed, and there is no frame loop
            // after this message to retry it. Clearing the pending latch above is
            // not the same as having saved: the writer defers while the guard
            // refuses, which is exactly the case that would be lost here.
            //
            // The layout hold is measured from a clock the process is about to
            // stop consulting, so the honest choice is to write the drop now
            // rather than park a retry that will never run. This is the same
            // reasoning as the pending-position drain above: once this returns,
            // nothing else comes back for it.
            if state.drag_save_due.get().is_some() {
                write_drag_position_unchecked(hwnd, state);
            }
        }
    });
    unsafe {
        PostQuitMessage(0);
    }
    LRESULT(0)
}

/// Advance one animation frame: messages, then the springs, then a paint.
///
/// Kept to three calls so the ordering it exists to enforce is visible: a message
/// arrives before the frame that would have shown its effect, the springs all
/// move on the same `dt`, and the paint is the last thing because everything
/// above it changes what the paint sees.
fn on_anim_tick(hwnd: HWND) {
    if !drain_messages(hwnd) {
        return;
    }
    let elapsed = frame_elapsed();
    let dt = rust_pill_shared::spring::animation_frame_dt(elapsed);
    advance_frame(hwnd, dt, elapsed);
    paint_frame(hwnd);
}

/// Apply every message the desktop has queued, and report whether to keep going.
///
/// The repaint is skipped once a quit is pending, because the frame that would
/// follow is for a window that is about to stop existing.
fn drain_messages(hwnd: HWND) -> bool {
    RECEIVER.with(|r| {
        STATE.with(|s| {
            if let (Some(ref rx), Some(ref state)) = (&*r.borrow(), &*s.borrow()) {
                while let Ok(msg) = rx.try_recv() {
                    process_message(msg, state, hwnd);
                }
            }
        });
    });

    if QUIT.with(Cell::get) {
        unsafe {
            DestroyWindow(hwnd).ok();
        }
        return false;
    }
    true
}

/// Actual elapsed frame time; animation callers clamp it separately.
fn frame_elapsed() -> f64 {
    let now = Instant::now();
    LAST_TICK.with(|cell| {
        let prev = cell.get();
        cell.set(Some(now));
        match prev {
            Some(prev) => now.duration_since(prev).as_secs_f64(),
            None => 1.0 / 60.0,
        }
    })
}

/// Everything a frame advances before it paints.
fn advance_frame(hwnd: HWND, dt: f64, elapsed: f64) {
    STATE.with(|s| {
        if let Some(ref state) = *s.borrow() {
            // Safety net: if the button was released without us receiving the
            // event, end the drag here rather than following the cursor forever.
            //
            // Re-entrancy note: end_drag() -> ReleaseCapture() dispatches
            // WM_CAPTURECHANGED synchronously, which re-enters STATE.with() and
            // takes a second immutable borrow. Two immutable RefCell borrows are
            // safe; do NOT upgrade either to borrow_mut() or this path panics.
            tick_drag_release_fallback(hwnd, state);
            write_due_drag_position(hwnd, state);
            // Hover intent is sampled every animation frame (~16.7 ms at
            // 60 Hz) so the 50 ms ARM_DWELL is measured at display rate.
            // The 60 ms WM_TIMER remains only for monitor repositioning;
            // sampling hover on every tick keeps worst-case latency to one
            // frame (16.7 ms) + dwell ≈ 67 ms to first visual feedback.
            check_hover(hwnd, state);
            tick_drag_frame(hwnd, state, dt);
            tick(state, dt);
            tick_selector_placement(hwnd, state, dt);
            tick_crossing(hwnd, state, dt, elapsed);
            update_visibility(hwnd, state);
        }
    });
}

/// Write a drop the display change held back, once its deadline passes.
///
/// The frame loop is the retry: the drop is reported once, so nothing else would
/// come back for it. The deadline also covers a record whose monitor could not be
/// resolved, which is scheduled a quarter second out; retrying every frame spent a
/// native monitor lookup at the refresh rate for nothing.
fn write_due_drag_position(hwnd: HWND, state: &PillState) {
    let drop_clock = drag_now();
    if state
        .drag_save_due
        .get()
        .is_some_and(|due| drop_clock >= due)
    {
        write_drag_position(hwnd, state, drop_clock);
    }
}

/// Paint the frame, and keep the surface usable across a lost device.
fn paint_frame(hwnd: HWND) {
    maybe_reassert_topmost(hwnd, Instant::now());

    // The pending size is applied first, and read from the state rather than copied:
    // with no target there is nothing to resize, so the request stands, and the rebuild
    // below is what makes it applicable.
    STATE.with(|s| {
        if let Some(ref state) = *s.borrow() {
            retry_pending_surface(state);
        }
    });

    // A device loss whose rebuild also failed waits for this: the draw block only
    // runs while a `Gfx` exists, so a failed rebuild undone by clearing the slot
    // would never be retried by anything.
    STATE.with(|s| {
        if let Some(ref state) = *s.borrow() {
            retry_lost_surface(state);
        }
    });
    if let Some(size) = draw_if_needed(hwnd) {
        // The attempt is made now, on this tick, and a failure is kept for the next
        // one -- see `retry_lost_surface`.
        STATE.with(|s| {
            if let Some(ref state) = *s.borrow() {
                state.surface.borrow_mut().target_lost(size);
                retry_lost_surface(state);
            }
        });
    }
}

/// Draw and present one frame, or answer the size of a target that was lost.
fn draw_if_needed(hwnd: HWND) -> Option<(i32, i32)> {
    let mut lost_surface = None;
    GFX.with(|g| {
        STATE.with(|s| {
            if let (Some(ref mut gfx), Some(ref state)) = (&mut *g.borrow_mut(), &*s.borrow()) {
                if state.needs_redraw() && state.surface.borrow().can_present() {
                    if let Some(size) = draw_and_present(hwnd, gfx, state) {
                        lost_surface = Some(size);
                    }
                }
            }
        });
    });
    // The native Edit is a separate window and must be hidden on an owner
    // change even when no graphics target exists to enter the draw block.
    STATE.with(|s| {
        if let Some(ref state) = *s.borrow() {
            update_edit_overlay(hwnd, state);
        }
    });
    lost_surface
}

/// Draw one frame and record what reached the screen, answering a loss.
fn draw_and_present(hwnd: HWND, gfx: &mut Gfx, state: &PillState) -> Option<(i32, i32)> {
    state.dirty.set(false);
    // A frame counts only when Direct2D drew it *and* the system took it.
    // `EndDraw` is where Direct2D reports the failures that happened anywhere in
    // the frame, so a draw that never landed fails here rather than uploading an
    // unchanged bitmap.
    let presented = match draw::draw_all(gfx, state) {
        crate::gfx::FrameResult::Presented => Some(update_layered(hwnd, gfx)),
        // The target is gone, so this frame painted nothing and the previous bitmap
        // is still on the screen. Returning the size asks the caller to rebuild, and
        // the frame is still owed: `needs_redraw` drives off `dirty` (and the tick
        // that follows is not guaranteed to set it again on an idle pill), so leaving
        // it cleared means the pill rebuilt a target and never drew into it -- blank
        // until some input happens to request a frame.
        crate::gfx::FrameResult::Lost => {
            state.dirty.set(true);
            return Some((gfx.width, gfx.height));
        }
        crate::gfx::FrameResult::Failed => Some(false),
    };
    // The boundary rig's gate is "differs from what was drawn", so this is the
    // only correct place to record a draw: doing it in the tick would consume the
    // change before any frame showed it.
    //
    // Only when the system accepted the frame. A rejected presentation leaves the
    // previous shape on screen, and marking it painted would say the shape is
    // current while the screen still shows the old one -- with `needs_paint` false
    // there is nothing left to ask for the retry. Leaving the mark alone keeps the
    // gate open, and the next tick presents again; the redraw itself is cheap next
    // to a permanently stale dent.
    if presented == Some(true) {
        state.selector_placement.borrow().note_drawn();
        state.boundary.borrow().mark_painted();
        crate::draw::publish_staged_regions(state);
    } else {
        state.dirty.set(true);
    }
    None
}

/// Rebuild a target that a previous frame could not.
///
/// Only the frame loop can repair a lost device, and the draw block runs only
/// while a `Gfx` exists -- so a rebuild that fails cannot be left to a future
/// draw, because the draw block is skipped entirely once the slot is empty. The
/// lost size is kept rather than dropped, and the attempt is made again at the
/// top of every tick until it succeeds. Without this, one device loss with a
/// failed rebuild left the pill permanently invisible: the window stayed up and
/// kept its input region with nothing painted in it.
fn retry_lost_surface(state: &PillState) {
    let Some(lost) = state.surface.borrow().lost_size() else {
        return;
    };
    let size = state.surface.borrow().rebuild_size(lost);
    match Gfx::new(size.0, size.1) {
        Ok(rebuilt) => {
            let scale = rebuilt.content_scale();
            GFX.with(|g| *g.borrow_mut() = Some(rebuilt));
            // The shared state retires the size this rebuild used and mirrors the
            // scale, so the request cannot outlive the frame that spent it. The grab
            // is rebased here for the same reason the resize path does it: a rebuild
            // at the pending size means the DPI changed while the rebuild was failing,
            // and nothing else runs before the next frame presents.
            state.surface.borrow_mut().rebuild_succeeded(size, scale);
            rebase_grab_for_scale(state, scale);
            state.content_scale.set(scale);
            state.dirty.set(true);
        }
        // The loss is kept rather than dropped, or the pill stays invisible: the draw
        // block is skipped entirely while the slot is empty.
        Err(_) => state.surface.borrow_mut().rebuild_failed(),
    }
}

fn on_cursor_tick(hwnd: HWND) {
    STATE.with(|s| {
        if let Some(ref state) = *s.borrow() {
            // The message path is the primary signal, but it is not sufficient on
            // its own: a hidden or briefly off-screen window can miss
            // `WM_DISPLAYCHANGE`, and a per-monitor scale change on a hidden
            // window arrives as nothing at all rather than as `WM_DPICHANGED`.
            // Comparing a cheap signature of the layout catches every change the
            // messages miss, only later, which is the right trade for a change
            // that would otherwise strand the pill.
            poll_display_layout(hwnd, state);
            // A record the launch could not resolve because enumeration failed is
            // applied as soon as one succeeds.
            try_restore_pending(hwnd, state);
            // Hover is sampled every animation frame in on_anim_tick
            // (16.7 ms); the cursor timer at 60 ms now only re-anchors the
            // pill to the cursor monitor when it has not been dragged.
            reposition_to_cursor_monitor(hwnd, state);
        }
    });
}

/// Reconcile if the display arrangement changed and no message said so.
///
/// Deliberately coarse: the signature only has to notice that *something* about
/// the arrangement is different, and the reconciliation that follows decides
/// what, if anything, to do about it. Polling every cursor tick would enumerate
/// monitors 16 times a second, so this runs a few times a second instead, which
/// is far faster than a user can notice and far slower than a display changes.
fn poll_display_layout(hwnd: HWND, state: &PillState) {
    let now = drag_now();
    // Check the interval before enumerating. `enumerate_work_areas_with_identity`
    // walks every monitor, and this runs on every cursor tick; taking the
    // arrangement only to have `observe` discard it inside the interval is wasted.
    if !state.layout_poll.borrow().is_due(now) {
        return;
    }
    let Some(areas) = enumerate_work_areas_with_identity() else {
        // Same rule as the message path: a failed enumeration is not evidence.
        return;
    };
    // A scale change can arrive with no `WM_DPICHANGED` at all: a hidden window
    // gets nothing, and a per-monitor change on a window the system moved can be
    // swallowed. The pixel work area can be identical across the two DPIs, so the
    // signature cannot see it either. Comparing the window's DPI with the one the
    // surface was built for is the only signal left.
    let window_scale = unsafe { windows::Win32::UI::HiDpi::GetDpiForWindow(hwnd) } as f64 / 96.0;
    if window_scale > 0.0 && (window_scale - state.content_scale.get()).abs() > 0.001 {
        // A DPI message may already have requested a newer size. A client
        // read here is only a fallback, never a replacement for that request.
        if state.surface.borrow().pending().is_none() {
            let mut client = RECT::default();
            if unsafe { GetClientRect(hwnd, &mut client) }.is_ok() {
                state.surface.borrow_mut().resize_refused_if_none((
                    client.right - client.left,
                    client.bottom - client.top,
                ));
            }
        }
        retry_pending_surface(state);
    }
    let previous = state.layout_poll.borrow().signature();
    let outcome = state
        .layout_poll
        .borrow_mut()
        .observe(now, rust_pill_shared::layout::layout_signature(&areas));
    // This fallback catches missed native messages; seam topology is a separate
    // snapshot, so make it due even when reconciliation below cannot proceed.
    if outcome == rust_pill_shared::layout::PollOutcome::Changed {
        state.parked_topology_poll.borrow_mut().invalidate();
    }
    // The same snapshot the signature was taken from, so the reconciliation
    // handles exactly the arrangement the poll committed.
    if outcome == rust_pill_shared::layout::PollOutcome::Changed
        && !reconcile_display_layout(hwnd, state, &areas)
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
/// over empty desktop. Seeding at launch makes the first poll compare against the
/// arrangement the pill was actually placed on, so a removal in that window reads
/// as a change. The seed itself is not acted on, which is the whole point: acting
/// on it would treat the launch as a display change and move a restored pill.
fn seed_layout_baseline(state: &PillState) {
    let Some(areas) = enumerate_work_areas_with_identity() else {
        return;
    };
    state.layout_poll.borrow_mut().seed(
        drag_now(),
        rust_pill_shared::layout::layout_signature(&areas),
    );
}

fn maybe_reassert_topmost(hwnd: HWND, now: Instant) {
    let last = LAST_TOPMOST_REASSERT.with(Cell::get);
    if !should_reassert_topmost(last, now) {
        return;
    }
    LAST_TOPMOST_REASSERT.with(|cell| cell.set(Some(now)));
    unsafe {
        let _ = SetWindowPos(
            hwnd,
            Some(HWND_TOPMOST),
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
        );
    }
    TOPMOST_REASSERT_COUNT.with(|c| c.set(c.get() + 1));
}

fn should_reassert_topmost(last: Option<Instant>, now: Instant) -> bool {
    match last {
        None => true,
        Some(prev) => now.duration_since(prev) >= TOPMOST_REASSERT_INTERVAL,
    }
}

fn query_client_area_animation() -> Option<bool> {
    let mut enabled = BOOL(1);
    unsafe {
        // The typed SPI action writes a BOOL to this aligned out parameter.
        SystemParametersInfoW(
            SPI_GETCLIENTAREAANIMATION,
            0,
            Some((&mut enabled as *mut BOOL).cast()),
            SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
        )
        .ok()?;
    }
    Some(enabled.as_bool())
}

/// True when the user turned off client-area animation effects.
/// Re-read at most every 2 s.
pub(crate) fn reduced_motion() -> bool {
    let now = Instant::now();
    let stale = REDUCED_MOTION_CHECKED.with(|c| {
        if let Some(prev) = c.get() {
            now.duration_since(prev) >= Duration::from_secs(2)
        } else {
            true
        }
    });
    if !stale {
        return REDUCED_MOTION_CACHED.with(Cell::get);
    }
    let off = REDUCED_MOTION_CACHED
        .with(|cache| update_reduced_motion_cache(cache, query_client_area_animation()));
    REDUCED_MOTION_CHECKED.with(|c| c.set(Some(now)));
    off
}

fn update_reduced_motion_cache(cache: &Cell<bool>, queried_animation: Option<bool>) -> bool {
    if let Some(enabled) = queried_animation {
        cache.set(!enabled);
    }
    cache.get()
}

/// The entry is the review surface: a new transcript loads into it for editing,
/// and answering the review empties it again. An unchanged id leaves the user's
/// edits alone.
fn reload_entry_for_review(
    state: &PillState,
    review_id: Option<&str>,
    previous_review_id: Option<&str>,
    review_text: Option<String>,
) {
    if review_id == previous_review_id {
        return;
    }
    *state.entry_text.borrow_mut() = review_text.unwrap_or_default();
}

fn stick_on_new_assistant_content(
    state: &PillState,
    active: bool,
    was_active: bool,
    review_id: Option<&str>,
    previous_review_id: Option<&str>,
) {
    if (active && !was_active) || (review_id.is_some() && review_id != previous_review_id) {
        state.should_stick.set(true);
        state.scroll_offset.set(0.0);
    }
}

fn clear_flash(state: &PillState) {
    rust_pill_shared::flash_banner::FlashHost::clear_flash(state);
    // A finished toast has no region worth honouring. Bumping rather than zeroing
    // invalidates regions from the preceding generation, including across resets.
    state
        .flash_generation
        .set(state.flash_generation.get().wrapping_add(1));
}

/// Applies one IPC message to the pill state and marks the surface dirty so
/// the next timer tick repaints.
///
/// A message whose arm carries its own branching lives in its own function, so
/// this match stays one arm per message and each decision is read on its own.
fn process_message(msg: InMessage, state: &PillState, _hwnd: HWND) {
    state.dirty.set(true);
    match msg {
        InMessage::Levels { levels } => {
            *state.pending_levels.borrow_mut() = levels;
        }
        InMessage::StyleInfo { count, name } => {
            state.style_count.set(count);
            *state.style_name.borrow_mut() = name;
        }
        InMessage::BoundaryDeformation { enabled } => {
            state.boundary.borrow_mut().set_enabled(enabled);
        }
        InMessage::LoadingIndicator { style } => {
            state.indicator.apply_loading_style(&style);
        }
        InMessage::Toast {
            message,
            toast_type,
            duration,
            action,
            action_label,
            reject_action,
            reject_action_label,
        } => {
            state.show_flash(ToastContent {
                message,
                is_error: toast_type.as_deref() == Some("error"),
                duration,
                action,
                action_label,
                reject_action,
                reject_action_label,
            });
            // A new toast invalidates every region laid out for the previous one. The
            // action token cannot do this on its own: two toasts may carry the same one
            // (a `surface_window` failure with no correlation ID is the concrete case), so
            // a leftover region would pass a token comparison and dismiss the new toast.
            state
                .flash_generation
                .set(state.flash_generation.get().wrapping_add(1));
        }
        InMessage::DismissToast => {
            clear_flash(state);
        }
        InMessage::Fireworks { message } => {
            state.celebrate(
                &message,
                rust_pill_shared::fireworks::FIREWORKS_TOTAL_DURATION,
            );

            rust_pill_shared::fireworks::Fireworks {
                active: &state.fireworks_active,
                elapsed: &state.fireworks_elapsed,
                next_launch: &state.fireworks_next_launch,
                rockets: &state.fireworks_rockets,
            }
            .restart(reduced_motion());
        }
        InMessage::Flame { message } => {
            state.celebrate(&message, rust_pill_shared::flame::FLAME_TOTAL_DURATION);

            state.flame_active.set(true);
            state.flame_elapsed.set(0.0);
            state.flame_tongues.borrow_mut().clear();
        }
        InMessage::FlashBlue => {
            state.flash_blue_active.set(true);
            state.flash_blue_elapsed.set(0.0);
        }
        InMessage::BroadcastTranscript { text } => {
            *state.transcript_text.borrow_mut() = text;
            state.transcript_time_since_update.set(0.0);
            state.transcript_has_message.set(true);
        }
        InMessage::StageText { text } => {
            let stage = rust_pill_shared::active_stage_text(text.as_deref());
            *state.stage_text.borrow_mut() = stage.map(str::to_owned);
        }
        InMessage::Outcome {
            text,
            tone,
            duration_ms,
            seq,
        } => {
            state.show_outcome(
                &text,
                OutcomeTone::from_wire(tone.as_deref()),
                duration_ms.unwrap_or(OUTCOME_DEFAULT_DURATION_MS),
                seq,
            );
        }
        InMessage::Visibility { visibility } => {
            state.visibility.set(visibility);
        }
        InMessage::WindowSize { ref size } => {
            state.window_mode.set(WindowMode::from_str(size));
        }
        InMessage::Locate => {
            rust_pill_shared::RingHost::begin_locate(state);
            state.dirty.set(true);
        }
        InMessage::PillPlacement { placement } => {
            let code = if placement == "top" {
                PILL_PLACEMENT_TOP
            } else {
                PILL_PLACEMENT_BOTTOM
            };
            PILL_PLACEMENT.with(|c| c.set(code));
            state.dirty.set(true);
        }
        InMessage::Quit => {
            QUIT.with(|q| q.set(true));
        }
        InMessage::Phase { phase, seq } => {
            // A phase that moved owes a frame even when every spring is already at rest:
            // a Loading-to-Idle swap zeroes the offsets in place, so only this answer says
            // the loading frame is out of date. The GTK and macOS callers already act on it.
            if state
                .indicator
                .apply_phase(phase, seq, reduced_motion, || clear_flash(state))
            {
                state.dirty.set(true);
            }
        }
        InMessage::AssistantState { .. } => on_assistant_state(state, msg),
        InMessage::ResetPosition { .. } => on_reset_position(state, msg),
        InMessage::ForgetPosition { .. } => on_forget_position(state, msg),
        InMessage::RequestPosition => on_request_position(state),
    }
}

/// Applies an assistant snapshot, and reloads the entry when the review changed.
fn on_assistant_state(state: &PillState, msg: InMessage) {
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
    let previous_owner = state.panel_identity();
    let was_active = state.assistant_active.get();
    let was_typing = state.is_typing();
    let previous_review_id = state
        .assistant_review
        .borrow()
        .as_ref()
        .map(|r| r.id.clone());
    let review_id = review.as_ref().map(|r| r.id.clone());
    let review_text = review.as_ref().map(|r| r.text.clone());
    *state.assistant_review.borrow_mut() = review.map(|review| *review);

    // The entry is the review surface: a new transcript loads into it
    // for editing, and answering the review empties it again. An
    // unchanged id leaves the user's edits alone.
    reload_entry_for_review(
        state,
        review_id.as_deref(),
        previous_review_id.as_deref(),
        review_text,
    );
    state.assistant_active.set(active);
    *state.assistant_input_mode.borrow_mut() = input_mode;
    state.assistant_compact.set(compact);
    *state.assistant_conversation_id.borrow_mut() = conversation_id;
    *state.assistant_user_prompt.borrow_mut() = user_prompt;
    *state.assistant_messages.borrow_mut() = messages;
    *state.assistant_streaming.borrow_mut() = streaming;
    *state.assistant_permissions.borrow_mut() = permissions;
    // The session has closed, so its unsent draft closes with it. This is the confirmed
    // state from the desktop, not an editor invalidation: rejected frames and temporary
    // positioning failures never reach here and keep the user's edits.
    if was_typing && !state.is_typing() {
        state.entry_text.borrow_mut().clear();
    }
    if state.panel_identity() != previous_owner {
        state.presented_owner.borrow_mut().changed();
    }
    stick_on_new_assistant_content(
        state,
        active,
        was_active,
        review_id.as_deref(),
        previous_review_id.as_deref(),
    );
}

/// Drops every boundary reading that belonged to the place the pill is leaving.
///
/// The window a boundary was measured against is gone with the placement, so the
/// shape it produced goes too rather than persisting across the move. The rig's
/// own `reset` clears the target and the depths, but not the three things the
/// frame composes them from:
///
/// - the cached window reading, which is refilled only by a poll throttled to
///   once per half second, so the first frame after a reset re-deforms the pill
///   toward a window it has just been moved away from;
/// - the drag's pressure sample, which only a drag frame writes, and a cancelled
///   gesture runs none;
/// - the poll clock, which has to be made due again for the new place to be
///   measured before that half second is up.
///
/// GTK's `clear_stale_window_contact` clears the window reading and the poll clock
/// when it re-homes the pill, and macOS clears the reading and the poll clock on its
/// own stale-poll path. Windows cleared none of them, so a reset could hand the new
/// position a contact measured somewhere else.
fn forget_boundary(state: &PillState) {
    state
        .boundary_window
        .set(rust_pill_shared::boundary::WindowContact::NONE);
    state
        .drag_edge_contact
        .set(rust_pill_shared::boundary::EdgeContact::NONE);
    state.boundary.borrow_mut().reset();
    state.boundary.borrow_mut().invalidate();
}

/// Cancels the gesture and clears the stored placement, then answers the desktop.
fn on_reset_position(state: &PillState, msg: InMessage) {
    let InMessage::ResetPosition { strategy, ack } = msg else {
        return;
    };
    let hwnd = HWND_CELL.with(Cell::get);
    cancel_drag_gesture(hwnd, state);
    state.has_saved_position.set(false);
    state.saved_display_id.set(None);
    state
        .saved_work_area
        .set(rust_pill_shared::edge::MonitorRect::without_id(
            0.0, 0.0, 0.0, 0.0,
        ));
    // The reset deletes the stored row, so any save still owed from the
    // previous gesture would recreate it on the next tick -- with the
    // position the reset just replaced.
    state.pending_drag_position.set(false);
    state.drag_save_due.set(None);
    // A restore still owed describes the position this reset just cleared, so it
    // must not land afterwards.
    state.pending_restore.set(None);
    state.selector_placement.borrow_mut().reset();
    state.crossing.borrow_mut().reset();
    forget_boundary(state);
    // A reset names its destination, so the anchor carries it.
    state
        .anchor
        .set(rust_pill_shared::layout::Anchor::from_reset(
            strategy == ResetStrategy::Cursor,
        ));
    state.dirty.set(true);
    reposition_to_cursor_monitor(hwnd, state);
    check_hover(hwnd, state);
    // Record this clear before the report goes out, so the answer carries
    // its id and the desktop retires exactly this declaration.
    rust_pill_shared::ipc::record_applied_clear(ack);
    let (rect, monitor) = current_pill_geometry(hwnd);
    ipc::send(&OutMessage::PositionChanged {
        report: rust_pill_shared::restore::PositionReport::new(false, Some(rect), monitor, None),
    });
}

/// Stops treating the live frame as the saved position, after a clear.
fn on_forget_position(state: &PillState, msg: InMessage) {
    let InMessage::ForgetPosition { ack } = msg else {
        return;
    };
    // A drag that is still held, or a settle that has not finished, would
    // reach `persist_drag_position` on a later frame and publish a saved
    // position again -- recreating the row the clear just deleted. Cancel
    // the gesture first; a drag started after the clear still saves.
    cancel_drag_gesture(HWND_CELL.with(Cell::get), state);
    // Stop treating where the pill is sitting as the saved position.
    // Local data was just cleared, and the next `RequestPosition`
    // republishes this flag, so leaving it set would write the row back.
    state.has_saved_position.set(false);
    state.saved_display_id.set(None);
    state
        .saved_work_area
        .set(rust_pill_shared::edge::MonitorRect::without_id(
            0.0, 0.0, 0.0, 0.0,
        ));
    // A pending final position is a save the user did not ask for and the
    // clear has just made wrong, so it must not survive into the destroy.
    state.pending_drag_position.set(false);
    // A retry parked against the old position is the same hazard one
    // tick later: it would republish `has_saved_position` and recreate
    // the row the clear just removed.
    state.drag_save_due.set(None);
    // The clear removes the record, so a restore still owed has nothing left to
    // apply.
    state.pending_restore.set(None);
    // Clearing local data drops the stored position without moving the
    // pill, so placement must leave the window exactly where it is.
    state
        .anchor
        .set(rust_pill_shared::layout::Anchor::from_forget());
    // This clear answers with the report the reloaded window's
    // `RequestPosition` asks for, so the id is held for the reports that
    // follow.
    rust_pill_shared::ipc::record_applied_clear(ack);
}

/// Reports the geometry, and marks it storable only when it describes a drop.
fn on_request_position(state: &PillState) {
    let hwnd = HWND_CELL.with(Cell::get);
    let (rect, monitor) = current_pill_geometry(hwnd);
    // The desktop stores this report over the record it already holds, so
    // the work area has to describe the display the token names. The
    // window can mostly sit on one panel while the visible pill is on
    // another, and `MonitorFromWindow` follows the window.
    let areas = enumerate_work_areas_with_identity().unwrap_or_default();
    // Resolved from the visible pill, the same lookup a drag save uses.
    // Answering with the stored token instead pairs fresh geometry with the
    // display the pill was on when it was last saved, and the next launch
    // remaps against that panel's work area.
    //
    // No fallback to the remembered token: the work area below comes from
    // the live lookup, and a saved token beside a live area names two
    // panels. An unnamed display therefore reports no token at all, which
    // is the honest record, and restore falls back to geometry.
    let footprint = live_pill_footprint(state);
    let display_id = rust_pill_shared::layout::display_id_of(
        &areas,
        visible_pill_centre((rect.x, rect.y), footprint),
    );
    // A gesture owns the window while it is dragged, and the rect above
    // is where the drag has reached, not a place the user has dropped.
    // Authorizing it would let the desktop store a mid-gesture frame
    // before the release. The composer still gets the live geometry.
    let persist = state.has_saved_position.get() && !gesture_owns_window(state, drag_now());
    ipc::send(&OutMessage::PositionChanged {
        report: rust_pill_shared::restore::PositionReport::new(
            persist,
            Some(rect),
            work_area_for_report(&areas, monitor, &rect, footprint),
            display_id,
        ),
    });
}

fn tick(state: &PillState, dt: f64) {
    let phase = state.phase.get();
    let is_active = phase != Phase::Idle;
    let hovered = state.hovered.get();
    let frame_scale = dt * 60.0;

    // The meter's arithmetic is shared: it was byte-identical on all three
    // platforms, so a different smoothing constant would have been a different
    // instrument. One call, and the level it returns is what the rest of the
    // frame may use.
    rust_pill_shared::level::Meter {
        current: &state.current_level,
        target: &state.target_level,
        wave_phase: &state.wave_phase,
        pending_levels: &state.pending_levels,
    }
    .tick(
        phase == Phase::Recording,
        phase == Phase::Loading,
        frame_scale,
    );

    // Paused keeps the pill fully expanded (voice field stays open, not mini mode).
    let expand_target =
        if is_active || hovered || state.assistant_active.get() || phase == Phase::Paused {
            1.0
        } else {
            0.0
        };
    // PILL_EXPAND_STIFFNESS (320, ~220 ms settle) is deliberately snappier
    // than the generic 200 used for tooltip/panel, so the primary pill
    // affordance feels instant. See rust_pill_shared::PILL_EXPAND_STIFFNESS.
    rust_pill_shared::spring::spring_01(
        &state.expand_t,
        &state.expand_velocity,
        expand_target,
        rust_pill_shared::PILL_EXPAND_STIFFNESS,
        dt,
    );

    // The drag-label spring steps inside `tick_hold_and_ring` below, with the
    // rest of the shared gesture springs; a second copy here would advance it
    // at twice dt.
    if phase == Phase::Loading {
        state.advance_loading_frame(LOADING_SPEED, dt, reduced_motion());
    }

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

    let panel_target = if state.owns_panel() { 1.0 } else { 0.0 };
    rust_pill_shared::spring::spring_01(
        &state.panel_open_t,
        &state.panel_open_velocity,
        panel_target,
        SPRING_STIFFNESS,
        dt,
    );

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

    state
        .shimmer_phase
        .set((state.shimmer_phase.get() + SHIMMER_SPEED * frame_scale) % 1.0);

    state.tick_celebration(dt);
    tick_flame(state, dt);
    tick_flash_blue(state, dt);
    tick_transcript(state, dt);
    tick_long_press(state, dt);

    rust_pill_shared::flash_banner::tick_banner_timer(state, dt);
    let flash_target = rust_pill_shared::flash_banner_target(
        state.flash_visible.get(),
        state.indicator.keeps_strip.get(),
        tooltip_target > 0.5,
    );
    rust_pill_shared::spring::spring_01(
        &state.flash_t,
        &state.flash_velocity,
        flash_target,
        SPRING_STIFFNESS,
        dt,
    );

    // The Win32 frame steps the shared pause/cancel/scroll, inflate and ring springs exactly once through `tick_hold_and_ring`; a second copy here would advance them at twice dt.
    tick_hold_and_ring(state, dt);
}

/// The flame, swaying on its own schedule.
///
/// The tongue sizes, their sway and the burn-out are shared; only the seeding is
/// the platform's, and the two that hashed their tongues use the shared hash.
fn tick_flame(state: &PillState, dt: f64) {
    rust_pill_shared::flame::Flame {
        active: &state.flame_active,
        elapsed: &state.flame_elapsed,
        tongues: &state.flame_tongues,
    }
    .tick(
        dt,
        !reduced_motion(),
        rust_pill_shared::flame::hashed_tongue,
    );
}

fn tick_flash_blue(state: &PillState, dt: f64) {
    if !state.flash_blue_active.get() {
        return;
    }
    let elapsed = state.flash_blue_elapsed.get() + dt;
    if elapsed >= FLASH_BLUE_DURATION {
        state.flash_blue_active.set(false);
        state.flash_blue_elapsed.set(0.0);
    } else {
        state.flash_blue_elapsed.set(elapsed);
    }
}

fn tick_transcript(state: &PillState, dt: f64) {
    if !state.transcript_has_message.get() && state.transcript_opacity.get() < 0.001 {
        return;
    }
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

fn update_visibility(hwnd: HWND, state: &PillState) {
    let should_show = rust_pill_shared::should_show_pill(
        state.visibility.get().into(),
        state.phase.get() != Phase::Idle,
        rust_pill_shared::answerable_surface_owns(
            state.owns_panel(),
            state.flash_visible.get(),
            state.flash_action.borrow().as_deref(),
            state.flash_reject_action.borrow().as_deref(),
        ),
        state.ring.locate_active(),
        state.flash_visible.get(),
    );

    unsafe {
        if should_show {
            if !IsWindowVisible(hwnd).as_bool() {
                let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            }
        } else if IsWindowVisible(hwnd).as_bool() {
            let _ = ShowWindow(hwnd, SW_HIDE);
        }
    }
}

/// Recomputes whether the cursor is over the pill, tooltip, or assistant
/// panel and syncs the hovered state (and the hover IPC message) on change.
fn check_hover(hwnd: HWND, state: &PillState) {
    let mut cursor = POINT::default();
    unsafe {
        let _ = GetCursorPos(&mut cursor);
    }

    let mut win_rect = RECT::default();
    unsafe {
        let _ = GetWindowRect(hwnd, &mut win_rect);
    }

    let (ox, oy) = state.content_offset();
    let dw = state.draw_width.get();
    let dh = state.draw_height.get();
    // The canvas is mapped onto the surface after a scale change, so every
    // rectangle below is built in canvas units and then mapped to window pixels
    // before it is compared with the screen-space cursor. Adding the offset
    // unscaled would name a spot inside a bitmap the window no longer has.
    let to_screen = |x: f64, y: f64| {
        let (wx, wy) = state.canvas_to_window(ox + x, oy + y);
        (win_rect.left as f64 + wx, win_rect.top as f64 + wy)
    };
    let scaled = |value: f64| state.canvas_to_window(value, value).0;

    // Pill position in screen coordinates
    let (pill_x, pill_y, pill_w, pill_h) = draw::pill_position(state, dw, dh);
    let (screen_pill_x, screen_pill_y) = to_screen(pill_x, pill_y);
    let pill_w = scaled(pill_w);
    let pill_h = scaled(pill_h);

    // Anticipatory hysteresis is shared (hover::{HOVER_ENTRY_PAD,
    // HOVER_EXIT_PAD}) so entry 16 px hides the 50 ms dwell + 220 ms
    // spring in the approach; exit 32 px keeps the pill expanded on
    // edge dither. See PILL_EXPAND_STIFFNESS and hover::ARM_DWELL.
    let pad = if state.hovered.get() {
        rust_pill_shared::hover::HOVER_EXIT_PAD
    } else {
        rust_pill_shared::hover::HOVER_ENTRY_PAD
    };
    let pad = scaled(pad);
    let cx = cursor.x as f64;
    let cy = cursor.y as f64;

    let in_pill = cx >= screen_pill_x - pad
        && cx <= screen_pill_x + pill_w + pad
        && cy >= screen_pill_y - pad
        && cy <= screen_pill_y + pill_h + pad;

    let in_panel = if state.owns_panel() {
        let (panel_x, panel_y) = to_screen(0.0, 0.0);
        cx >= panel_x && cx <= panel_x + scaled(dw) && cy >= panel_y && cy <= panel_y + scaled(dh)
    } else {
        false
    };

    let in_tooltip = if state.tooltip_opacity() > 0.1 && state.style_count.get() > 1 {
        let tooltip_w = state.tooltip_width.get();
        let y_offset = (1.0 - state.tooltip_t.get()) * 4.0;
        let blend = state.selector_placement.borrow().blend();
        // Answered in canvas units relative to the canvas origin, so the same
        // `to_screen` mapping the pill uses applies here too.
        let (tooltip_x, tooltip_base) = rust_pill_shared::placement::tooltip_origin(
            0.0,
            dh - PILL_AREA_HEIGHT,
            dw,
            PILL_AREA_HEIGHT,
            tooltip_w,
            TOOLTIP_HEIGHT,
            TOOLTIP_GAP,
            blend,
        );
        let (tooltip_x, tooltip_y) =
            to_screen(tooltip_x, tooltip_base + y_offset * (1.0 - 2.0 * blend));
        let tooltip_w = scaled(tooltip_w);
        let tooltip_h = scaled(TOOLTIP_HEIGHT);

        cx >= tooltip_x
            && cx <= tooltip_x + tooltip_w
            && cy >= tooltip_y
            && cy <= tooltip_y + tooltip_h
    } else {
        false
    };

    // Hover intent: the pointer must dwell on the pill at low speed before
    // expansion and tooltips fire, and they linger through a short grace once
    // it leaves, so fast pass-throughs never flicker the pill. A held button
    // pins hover regardless of the hit tests above: dragging moves the window
    // and easily outruns it, which would collapse the pill mid-gesture.
    let output = state.hover_intent.borrow_mut().advance(&HoverFrame {
        probed: in_pill || in_tooltip || in_panel,
        pointer_x: cx,
        pointer_y: cy,
        now: drag_now(),
        pointer_down: state.pointer_down.get(),
    });
    state.hovered.set(output.hovered);
    if output.entered || output.exited {
        state.dirty.set(true);
        ipc::send(&OutMessage::Hover {
            hovered: output.hovered,
        });
    }
    if !output.hovered {
        state.mouse_x.set(-1000.0);
        state.mouse_y.set(-1000.0);
    }
}

/// Move the window to `(x, y)` without touching its size, z order or activation.
///
/// Both the drag frame loop and display reconciliation reposition the pill, and
/// both want the identical flags. A move to where the window already is is skipped
/// outright: on Windows a redundant position change costs a message that the rest
/// of the pill has to spend work filtering out.
///
/// Returns whether the window ended up at the requested origin.
///
/// A refusal has to be visible to the caller: a reconciliation that cannot move
/// the window has not handled the layout change, and the poll has to retry it
/// instead of committing a signature for a frame that never happened.
fn move_window(hwnd: HWND, x: i32, y: i32, current_x: i32, current_y: i32) -> bool {
    if x == current_x && y == current_y {
        return true;
    }
    // SAFETY: repositioning our own window; the flags keep size, z order and
    // activation untouched.
    unsafe {
        SetWindowPos(
            hwnd,
            None,
            x,
            y,
            0,
            0,
            SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
        )
        .is_ok()
    }
}

/// Publish the composed frame to the layered window.
///
/// Returns whether the system took it. `UpdateLayeredWindow` is one of the few
/// presentation calls that reports failure to the caller, so it is worth asking:
/// a rejected frame leaves the *previous* shape on screen, and the boundary rig's
/// gate is "differs from what was drawn". Recording a rejected frame as painted
/// makes the shape current when the screen is still showing the last one, and an
/// otherwise idle pill has nothing else to schedule the retry.
fn update_layered(hwnd: HWND, gfx: &Gfx) -> bool {
    unsafe {
        let size = SIZE {
            cx: gfx.width,
            cy: gfx.height,
        };
        let src_point = POINT { x: 0, y: 0 };
        let blend = BLENDFUNCTION {
            BlendOp: AC_SRC_OVER as u8,
            BlendFlags: 0,
            SourceConstantAlpha: 255,
            AlphaFormat: AC_SRC_ALPHA as u8,
        };
        UpdateLayeredWindow(
            hwnd,
            None,
            None,
            Some(&size),
            Some(gfx.hdc),
            Some(&src_point),
            COLORREF(0),
            Some(&blend),
            ULW_ALPHA,
        )
        .is_ok()
    }
}

/// Query a real monitor once, with one initialization and failure policy.
/// Callers choose primary/nearest/containing lookup according to their role.
fn query_monitor_info(monitor: HMONITOR) -> Option<MONITORINFO> {
    if monitor == HMONITOR::default() {
        return None;
    }
    let mut info = MONITORINFO {
        cbSize: std::mem::size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    unsafe {
        GetMonitorInfoW(monitor, &mut info)
            .as_bool()
            .then_some(info)
    }
}

/// The durable name of a display, or an empty string when it has none.
///
/// `MONITORINFOEXW.szDevice` is a slot name (`\\.\DISPLAY1`) that Windows
/// reassigns when the layout changes, and an `HMONITOR` is a handle that is not
/// stable across sessions, so neither can identify a panel inside a stored
/// record. The monitor device path (`\\?\DISPLAY#GSM5B7F#5&2a3b...`) is built
/// from the EDID, so the same physical panel keeps it across reconnects, reboots
/// and port changes, and two identical panels still differ in the instance id.
///
/// A driver that exposes no device path gets no name at all. The slot name is not
/// a substitute: Windows reassigns it, so a replacement panel in the same slot
/// would match a record written for the panel it replaced, and the stored origin
/// would be clamped into a different display instead of being carried over by
/// geometry. An unnamed display degrades to geometry matching, which is the
/// guarantee the slot name claimed and did not have.
fn monitor_device_name(monitor: HMONITOR) -> String {
    let mut info = MONITORINFOEXW {
        monitorInfo: MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFOEXW>() as u32,
            ..Default::default()
        },
        ..Default::default()
    };
    // SAFETY: `info` is a live MONITORINFOEXW whose cbSize describes its own
    // size, which is what the call requires. Both calls fill only the struct
    // they are handed.
    unsafe {
        if !GetMonitorInfoW(monitor, &mut info.monitorInfo).as_bool() {
            return String::new();
        }
        let mut device = DISPLAY_DEVICEW {
            cb: std::mem::size_of::<DISPLAY_DEVICEW>() as u32,
            ..Default::default()
        };
        if EnumDisplayDevicesW(
            PCWSTR(info.szDevice.as_ptr()),
            0,
            &mut device,
            EDD_GET_DEVICE_INTERFACE_NAME,
        )
        .as_bool()
        {
            let path = wide_to_string(&device.DeviceID);
            if !path.is_empty() {
                return path;
            }
        }
        String::new()
    }
}

/// Read a NUL-terminated wide string out of a fixed buffer.
fn wide_to_string(buffer: &[u16]) -> String {
    let length = buffer.iter().position(|unit| *unit == 0).unwrap_or(0);
    String::from_utf16_lossy(&buffer[..length])
}

/// The stable token of a display, for a record that has to name it.
///
/// `None` when the platform cannot name it at all, which makes every comparison
/// fall back to geometry instead of matching two unnamed displays to each other.
fn monitor_display_id(monitor: HMONITOR) -> Option<u64> {
    rust_pill_shared::layout::display_identity(&monitor_device_name(monitor))
}

/// Where the window is created: the stored position when there is one, else the
/// default corner of the monitor the pointer is on.
///
/// Resolving this before `CreateWindowExW` is what makes a restore invisible.
/// The window is shown by a later message, but it is created at this origin, so
/// placing it afterwards would be a visible move on the first frame.
fn default_position(win_h: i32) -> ((i32, i32), f64) {
    unsafe {
        let mut cursor = POINT::default();
        let _ = GetCursorPos(&mut cursor);
        let monitor = MonitorFromPoint(cursor, MONITOR_DEFAULTTOPRIMARY);
        let Some(info) = query_monitor_info(monitor) else {
            return ((0, 0), 1.0);
        };
        // The window is created at this display's scale, so the default corner has
        // to be measured against a window that size.
        let scale = scale_for_monitor(monitor);
        let wa = info.rcWork;
        let wa_w = wa.right - wa.left;
        let wa_h = wa.bottom - wa.top;
        let win_w = (WINDOW_W_TYPING as f64 * scale).round() as i32;
        let win_h = (win_h as f64 * scale).round() as i32;
        let x = default_pill_x(wa.left, wa_w, win_w).round() as i32;
        let y = default_pill_y(wa.top, wa_h, win_h, scale);
        ((x, y), scale)
    }
}

/// Resolve the stored position against the monitors connected now.
///
/// `None` means the stored display is gone and nothing in the current layout
/// relates to it, so the caller keeps the default placement instead of guessing.
/// Where a restore placed the window, and the scale it has to be created at.
#[derive(Clone, Copy)]
struct RestoredPlacement {
    origin: (i32, i32),
    display_id: Option<u64>,
    work_area: MonitorRect,
    scale: f64,
}

/// What the launch could do with a stored record.
enum RestoreOutcome {
    Applied(RestoredPlacement),
    /// The record has no place on the displays connected now.
    NoPlace,
    /// Display enumeration failed, so nothing about the record could be decided.
    /// The caller keeps the record and retries it against the next complete
    /// snapshot rather than starting the session at the default corner.
    NoDisplays,
}

fn restore_position(parked: ParkedWindow, win_h: i32) -> RestoreOutcome {
    // Identity-aware, because the record names a display: matching it against
    // rectangles that carry no token reduces every restore to geometry, so a pill
    // saved on a display that was resized or rearranged comes back on whichever
    // display happens to sit nearest its old origin.
    let Some(work_areas) = enumerate_work_areas_with_identity() else {
        return RestoreOutcome::NoDisplays;
    };
    let live_size = (WINDOW_W_TYPING as f64, win_h as f64);
    // The scale the window will be created at, filled in by the destination
    // bounds below because only `restore` knows which display it chose.
    let mut destination_scale = 1.0;
    let placement =
        rust_pill_shared::restore::restore(parked, &work_areas, live_size, |work, window, role| {
            match role {
                rust_pill_shared::restore::BoundsRole::Destination => {
                    // The window is recreated at the destination display's own
                    // scale, so the clamp has to describe that window. Without this
                    // a pill saved at 150% came back at 100%: its footprint sat a
                    // third closer to the window's corner, and the visible pill
                    // moved.
                    destination_scale = scale_for_area(work);
                    window_clamp_bounds_for_size(
                        work,
                        live_size.0 * destination_scale,
                        live_size.1 * destination_scale,
                    )
                }
                // The record's own size is already physical, at the scale it was
                // saved at, so it needs no conversion. The size cannot stand in for
                // the role: a pill saved at 100% has the live size, so a saved box
                // told apart by size alone would be scaled by the destination's DPI.
                rust_pill_shared::restore::BoundsRole::Saved => {
                    window_clamp_bounds_for_size(work, window.0, window.1)
                }
            }
        });
    match placement {
        rust_pill_shared::restore::Placement::Restore {
            x,
            y,
            display_id,
            work_area,
        } => RestoreOutcome::Applied(RestoredPlacement {
            origin: (x.round() as i32, y.round() as i32),
            display_id,
            work_area,
            scale: destination_scale,
        }),
        rust_pill_shared::restore::Placement::PlatformDefault => RestoreOutcome::NoPlace,
    }
}

/// The scale Windows reports for a monitor, as a multiple of 96 DPI.
///
/// Every stored origin and work area is physical, while the pill lays itself out
/// on a logical canvas, so a window has to be built at the scale of the display it
/// lands on. A monitor that cannot be queried answers 1.0, which is the old
/// behaviour and never worse than guessing a scale.
fn scale_for_monitor(monitor: HMONITOR) -> f64 {
    let mut dpi_x = 96u32;
    let mut dpi_y = 96u32;
    let queried = unsafe {
        windows::Win32::UI::HiDpi::GetDpiForMonitor(
            monitor,
            windows::Win32::UI::HiDpi::MDT_EFFECTIVE_DPI,
            &mut dpi_x,
            &mut dpi_y,
        )
    };
    if queried.is_err() || dpi_x == 0 {
        return 1.0;
    }
    dpi_x as f64 / 96.0
}

/// The scale of the display a work area belongs to.
fn scale_for_area(area: rust_pill_shared::edge::MonitorRect) -> f64 {
    let centre = POINT {
        x: (area.x + area.width / 2.0).round() as i32,
        y: (area.y + area.height / 2.0).round() as i32,
    };
    scale_for_monitor(unsafe { MonitorFromPoint(centre, MONITOR_DEFAULTTONEAREST) })
}

/// Enumerate the work areas of the connected displays, each with its stable
/// token, which is what reconciliation and restore both need to tell a returning
/// display from a different one that took its place.
fn enumerate_work_areas_with_identity() -> Option<Vec<MonitorRect>> {
    // `true` asks for `rcWork`, not `rcMonitor`. The pill lives inside the work
    // area: restore clamps into these rects and reconcile treats them as where
    // the pill may be, so asking for the full monitor rect puts the taskbar and
    // the dock back inside the space this function promises to exclude, and a
    // saved work-area record stops matching the same display on the next launch.
    let mut areas = Vec::new();
    enumerate_displays(true, true, &mut areas).then_some(areas)
}

/// Whether a gesture still owns the window, so its frame is not a saved position.
///
/// A drag in flight has no completed drop, the settle right after one belongs to
/// that drop, and a refused save that is still owed will write the drop the
/// window is standing on. Publishing a relocation inside any of those replaces
/// the last position the user actually chose with a frame the system forced.
fn gesture_owns_window(state: &PillState, now: f64) -> bool {
    state.dragging.get()
        || state.drag_motion.borrow().is_settling()
        || state.drag_save_due.get().is_some()
        || state.save_guard.borrow().drag_hold_active(now)
}

/// Reconcile the pill's window against the displays connected right now.
///
/// Runs after the operating system has finished changing the layout: a display
/// was added, removed, moved or rescaled, or the work area changed. The window
/// may have been moved or rescaled by the system already, so the position the
/// pill holds is only trusted as far as `reconcile` can validate it.
///
/// Order matters here, and it is the same order on all three platforms:
///
/// 1. Refuse to act on a partial enumeration. A failed `EnumDisplayMonitors`
///    must not read as "the pill's display was unplugged".
/// 2. Hold saves until the layout settles, so the settle that follows cannot be
///    stored as the user's choice.
/// 3. Reconcile. A stranded pill is pulled back onto a display so it can be
///    grabbed; a pill that is fully visible is left untouched.
/// 4. Adopt the resolved origin as the saved position. The move was the pill's
///    own, not a drag, so the stored record has to follow it or the next launch
///    would restore the stranded origin.
fn reconcile_display_layout(
    hwnd: HWND,
    state: &PillState,
    areas: &[rust_pill_shared::edge::MonitorRect],
) -> bool {
    let now = drag_now();
    state.save_guard.borrow_mut().layout_changed(now);
    if state.dragging.get() {
        // A drag held across a display change cannot be saved when it ends: the
        // frame it would record is the one the system put the window in.
        state
            .save_guard
            .borrow_mut()
            .layout_changed_during_drag(now);
    }

    let mut rect = RECT::default();
    let mut window_rect = RECT::default();
    // SAFETY: both calls only write the struct they are given.
    unsafe {
        let _ = GetWindowRect(hwnd, &mut rect);
        let _ = GetClientRect(hwnd, &mut window_rect);
    }
    let win_w = rect.right - rect.left;
    let win_h = rect.bottom - rect.top;
    if win_w <= 0 || win_h <= 0 {
        // The window has not been sized yet, so there is no footprint to
        // reconcile against.
        return false;
    }

    // Derived from where the pill is actually drawn, not from the window size.
    // `WM_DPICHANGED` resizes the window and the bitmap but leaves the drawing
    // canvas at its old dimensions, so centring inside the resized window would
    // describe a footprint the renderer is not using: reconciliation would then
    // call a half-offscreen pill visible, or move a visible one by the difference.
    let (offset, size) = live_pill_footprint(state);
    // The pill's own centre inside the window, so the display is resolved from the
    // thing the user sees rather than the transparent canvas corner.
    let footprint_centre = visible_pill_centre((rect.left as f64, rect.top as f64), (offset, size));
    let Some(parked) = rust_pill_shared::layout::describe_parked(
        areas,
        (rect.left as f64, rect.top as f64),
        (win_w as f64, win_h as f64),
        footprint_centre,
        state.saved_display_id.get(),
        Some(state.saved_work_area.get()),
    ) else {
        return false;
    };

    let relocation = rust_pill_shared::layout::reconcile(
        parked,
        areas,
        (win_w as f64, win_h as f64),
        |_work, _window| (offset, size),
        // Clamp against the footprint the renderer is actually drawing, not one
        // re-derived from the window size. `live_pill_footprint` is what the
        // visibility test above uses, and the two have to agree: after a DPI
        // change widens the window, a footprint centred in the new width drifts
        // away from the one drawn on the unchanged canvas, and reconciliation
        // would then clamp the pill to a rectangle it is not occupying -- which can
        // leave the visible pill past the work-area edge.
        |work, _window| rust_pill_shared::restore::footprint_bounds(work, offset, size),
    );

    match relocation {
        rust_pill_shared::layout::Relocation::Keep => {
            // The system may have moved a still-visible window itself -- Windows
            // relocates one on a DPI or display change. Keeping the old stored
            // origin would have the next cursor tick put the pill back there,
            // undoing a placement the user could see. This is the system's move,
            // not a drag, so it is adopted without going through the save guard.
            //
            // A drag or an owed drop owns the frame, though: the origin it would
            // adopt is the one the pointer or the pending retry is about to write,
            // so adopting it here would publish a mid-drag position in place of the
            // last completed drop.
            if gesture_owns_window(state, now) {
                // Handled: a gesture owns the frame, so adopting the system's
                // move would publish a mid-drag position.
                return true;
            }
            let (cur_x, cur_y) = current_pill_origin(hwnd);
            // Resolved from the pill's own footprint centre, the same lookup the
            // `Move` branch below uses, so the retained area and the retained
            // token always name one display.
            let centre = visible_pill_centre((cur_x as f64, cur_y as f64), (offset, size));
            let live_area =
                rust_pill_shared::layout::work_area_of(areas, centre).unwrap_or(parked.display);
            let display = rust_pill_shared::layout::display_id_of(areas, centre);
            let saved = state.has_saved_position.get();
            let origin_moved =
                saved && (cur_x != state.saved_x.get() || cur_y != state.saved_y.get());
            // A work area that shrank, or a stationary window handed to the
            // neighbouring display, is a record change on its own. The desktop
            // keeps the last report, so leaving it unpublished means a restart
            // remaps against a rectangle the display no longer has.
            let area_changed = saved
                && (state.saved_work_area.get() != live_area
                    || state.saved_display_id.get() != display);
            if area_changed {
                state.saved_work_area.set(live_area);
                // The origin may not have moved, but the display it names can
                // still have changed under it: a DPI change can hand a stationary
                // window to the neighbouring display. Keeping the old token would
                // pair the adopted geometry with the display the pill just left.
                state.saved_display_id.set(display);
            }
            if origin_moved {
                state.saved_x.set(cur_x);
                state.saved_y.set(cur_y);
                state.saved_display_id.set(display);
            }
            if origin_moved || area_changed {
                // The desktop holds the record, and the record is now wrong: it
                // still names the origin and area from before the system moved the
                // window. Adopting the change in this process only would leave a
                // restart restoring the pill to the old place, so it is published
                // here rather than waiting for a report that may never come.
                let (published, _) = current_pill_geometry(hwnd);
                ipc::send(&OutMessage::PositionChanged {
                    report: rust_pill_shared::restore::PositionReport::new(
                        true,
                        Some(published),
                        Some(Rect {
                            x: live_area.x,
                            y: live_area.y,
                            width: live_area.width,
                            height: live_area.height,
                        }),
                        display,
                    ),
                });
            }
        }
        rust_pill_shared::layout::Relocation::Stranded => {
            // Leave the window where it is and keep the stored position. There is
            // no display to move it to, and moving it to the origin would strand
            // it in a place no later layout would explain.
        }
        rust_pill_shared::layout::Relocation::Move { x, y } => {
            let (x, y) = (x.round() as i32, y.round() as i32);
            if !move_window(hwnd, x, y, rect.left, rect.top) {
                // The window is still where the layout left it, so the change is
                // not handled: the poll defers the previous signature and clamps
                // again on its next tick.
                return false;
            }
            // A forget or a reset leaves the pill deliberately unsaved: the move
            // still has to happen, but it must not write the row back.
            // A stored position has to exist to be kept: a relocation is not a
            // save, and after a reset or a clear there is nothing to record.
            //
            // Nor is a mid-gesture frame a saved position. The move is still
            // applied, because a pill left off-screen is worse than one that moves
            // under the pointer, but the origin it lands on is the frame the system
            // forced, not a drop the user made. The completed drop writes through
            // the guarded save path.
            if !state.has_saved_position.get() || gesture_owns_window(state, now) {
                // Handled: the move was applied, and there is no record to keep.
                return true;
            }
            // The move was the pill's, so the persisted position follows it.
            // A move across a DPI seam delivers `WM_DPICHANGED`, which puts the
            // window at the rectangle Windows suggested and rescales it. The
            // origin this call asked for is then not where the window is, and the
            // footprint read before the move is not the one it draws. Both come
            // from the window as it is now, so the record, the token and the
            // report all describe one frame.
            let mut applied = RECT::default();
            // SAFETY: the call only writes the struct it is given.
            let applied_ok = unsafe { GetWindowRect(hwnd, &mut applied).is_ok() }
                && applied.right > applied.left
                && applied.bottom > applied.top;
            let (applied_x, applied_y) = if applied_ok {
                (applied.left, applied.top)
            } else {
                (x, y)
            };
            let (applied_offset, applied_size) = live_pill_footprint(state);
            state.saved_x.set(applied_x);
            state.saved_y.set(applied_y);
            state.has_saved_position.set(true);
            // Nearest when containment fails, so a pill moved to a shared edge keeps
            // naming the display it is on instead of losing the token.
            let moved_centre = visible_pill_centre(
                (applied_x as f64, applied_y as f64),
                (applied_offset, applied_size),
            );
            state
                .saved_display_id
                .set(rust_pill_shared::layout::display_id_of(areas, moved_centre));
            if let Some(area) = rust_pill_shared::layout::work_area_of(areas, moved_centre) {
                state.saved_work_area.set(area);
            }
            let (published, monitor) = current_pill_geometry(hwnd);
            ipc::send(&OutMessage::PositionChanged {
                report: rust_pill_shared::restore::PositionReport::new(
                    true,
                    Some(published),
                    work_area_for_report(
                        areas,
                        monitor,
                        &published,
                        (applied_offset, applied_size),
                    ),
                    state.saved_display_id.get(),
                ),
            });
        }
    }
    true
}

/// The work area that belongs to the rectangle being published.
///
/// The window is taller than the pill: it keeps transparent rows for the style
/// selector. On displays with vertically offset tops, a pill sitting fully on one
/// panel can still have its window straddle the other, and then
/// `MonitorFromWindow` answers with the neighbour. The record would pair the
/// pill's rectangle with that neighbour's work area -- and with the display token
/// resolved for the pill's own centre -- so the stored record would describe two
/// different panels and a restart would clamp against one it was never on.
///
/// The work area is therefore resolved from the visible pill's own centre, the
/// same point the relocation uses to name the display, and from the same
/// enumerated work areas. Resolving it natively instead let a shrunk work area
/// drop out of the enumerated list while `MonitorFromPoint` still found the
/// display by its full bounds, so one report could carry panel A's name beside
/// panel B's geometry. The window's monitor is only the fallback for a point no
/// enumerated area answers for.
fn work_area_for_report(
    areas: &[rust_pill_shared::edge::MonitorRect],
    monitor: Option<Rect>,
    published: &Rect,
    footprint: ((f64, f64), (f64, f64)),
) -> Option<Rect> {
    rust_pill_shared::layout::work_area_of(
        areas,
        visible_pill_centre((published.x, published.y), footprint),
    )
    .map(|area| Rect {
        x: area.x,
        y: area.y,
        width: area.width,
        height: area.height,
    })
    .or(monitor)
}

/// The centre of the pill the user actually sees, given the window origin and the
/// live footprint, in screen coordinates.
///
/// The window is a transparent canvas that carries extra rows below the pill, so
/// its corner and its size describe a rectangle the renderer is not filling. Every
/// lookup that names a display has to start from this point, or two paths can name
/// different panels for the same pill.
fn visible_pill_centre(origin: (f64, f64), footprint: ((f64, f64), (f64, f64))) -> (f64, f64) {
    let (offset, size) = footprint;
    (
        origin.0 + offset.0 + size.0 / 2.0,
        origin.1 + offset.1 + size.1 / 2.0,
    )
}

// Drawing and the native entry use the fixed typing canvas. Extra selector
// rows belong below it; they must not lift the parked content or panel clamp.
//
// The clamp is the canvas as it appears in the window, so it scales: at 150% the
// canvas occupies 543 rows, and clamping to the logical 362 would let the window
// hang below the work area by the difference.
fn content_canvas_height(win_h: i32, scale: f64) -> i32 {
    let scale = if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    };
    let canvas = (WINDOW_H_TYPING as f64 * scale).round() as i32;
    win_h.clamp(0, canvas.max(0))
}

fn default_pill_x(work_area_left: i32, work_area_width: i32, win_w: i32) -> f64 {
    work_area_left as f64 + (work_area_width as f64 - win_w as f64) / 2.0
}

fn default_pill_y(work_area_top: i32, work_area_height: i32, win_h: i32, scale: f64) -> i32 {
    let scale = if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    };
    let margin = (MARGIN_BOTTOM as f64 * scale).round() as i32;
    let placement = PILL_PLACEMENT.with(Cell::get);
    if placement == PILL_PLACEMENT_TOP {
        let offset = ((WINDOW_H_TYPING - DICTATION_WINDOW_HEIGHT) as f64 * scale).round() as i32;
        work_area_top + margin - offset
    } else {
        work_area_top + work_area_height - content_canvas_height(win_h, scale) - margin
    }
}

fn reposition_to_cursor_monitor(hwnd: HWND, state: &PillState) {
    // The frame loop owns the window while a gesture is held, settling, or owed a
    // save; the cursor tick must not fight it with a stale saved position. Parking
    // it here would move it back to `saved_x`/`saved_y` -- the position from
    // *before* the drop -- and the retry would then store that instead of the
    // drop, so a refused save would quietly succeed at saving the wrong place.
    if gesture_owns_window(state, drag_now()) {
        return;
    }
    unsafe {
        let mut cursor = POINT::default();
        let _ = GetCursorPos(&mut cursor);

        // The main window keeps extra transparent rows below the pill for the
        // below selector slot, so the live rect is taller than the typing
        // constants — but use the live rect anyway so nothing here assumes a
        // specific mode's size.
        let mut current = RECT::default();
        let _ = GetWindowRect(hwnd, &mut current);
        let win_w = current.right - current.left;
        let win_h = current.bottom - current.top;

        // A parked pill belongs to the monitor it actually lives on. Resolving
        // the monitor from the live cursor here is what made a pinned pill hop
        // monitors (and clamp into the wrong work area) whenever the pointer
        // crossed a screen edge. Drags and their release settles never reach
        // this function; the frame loop positions them on the cursor's monitor.
        // The footprint the renderer is drawing, in window pixels. The canvas is
        // mapped onto the surface after a scale change, so canvas offsets added to
        // a screen-pixel origin would name a spot inside a bitmap the window no
        // longer has, and the lookup could resolve the neighbouring monitor.
        let footprint = live_pill_footprint(state);
        let centre_of = |origin: (f64, f64)| {
            let (cx, cy) = visible_pill_centre(origin, footprint);
            POINT {
                x: cx.round() as i32,
                y: cy.round() as i32,
            }
        };
        // One question, answered in one place: is this pill due a placement, and
        // does that placement follow the pointer? The shared model owns both
        // halves so the three pills cannot answer differently.
        // The stored flag outranks the anchor: a position that survived is the
        // place to be, whatever the pill did earlier in this process.
        let anchor = if state.has_saved_position.get() {
            rust_pill_shared::layout::Anchor::Saved
        } else {
            state.anchor.get()
        };
        let reset_to_cursor = anchor.follows_pointer();
        let monitor = if reset_to_cursor {
            MonitorFromPoint(cursor, MONITOR_DEFAULTTOPRIMARY)
        } else if state.has_saved_position.get() {
            let saved_center = centre_of((state.saved_x.get() as f64, state.saved_y.get() as f64));
            MonitorFromPoint(saved_center, MONITOR_DEFAULTTONEAREST)
        } else {
            let probe = centre_of((current.left as f64, current.top as f64));
            MonitorFromPoint(probe, MONITOR_DEFAULTTONEAREST)
        };
        let Some(info) = query_monitor_info(monitor) else {
            return;
        };
        if anchor == rust_pill_shared::layout::Anchor::LaunchAtCursor {
            // Consume the one-shot launch placement only after lookup succeeds, so a
            // failed monitor lookup does not eat it. A reset is not one-shot.
            state
                .anchor
                .set(rust_pill_shared::layout::Anchor::ResetAtCurrent);
        }
        let wa = info.rcWork;
        let wa_w = wa.right - wa.left;
        let wa_h = wa.bottom - wa.top;

        if !anchor.places() {
            // No stored position and nothing asked for a placement: the flag was
            // cleared deliberately, by `ForgetPosition` after a local-data clear.
            // That command's whole contract is that the pill stays where it is, so
            // falling through to the default corner would move a visible pill as a
            // side effect of wiping the database.
            return;
        }
        let bounds = window_clamp_bounds(state, wa, win_w, win_h);
        let (x, y) = if state.has_saved_position.get() {
            // Use persisted position from last drag, clamped into the work area
            // of the monitor that position belongs to.
            bounds.clamp_point(state.saved_x.get() as f64, state.saved_y.get() as f64)
        } else {
            let x = default_pill_x(wa.left, wa_w, win_w);
            let y = default_pill_y(wa.top, wa_h, win_h, state.content_scale.get());
            bounds.clamp_point(x, y as f64)
        };
        // Win32 origins must be integral. The f64 default center can land
        // halfway between pixels when the work-area and window widths differ
        // in parity, so choose the nearest pixel after clamping.
        let (x, y) = (x.round() as i32, y.round() as i32);

        // A move to where the window already is is skipped inside `move_window`,
        // so this is the same call the drag path makes rather than a second copy
        // of its flags.
        if move_window(hwnd, x, y, current.left, current.top) {
            // A cursor reset is spent by being carried out, and only then. Spending
            // it on the lookup alone would drop the request when the move was
            // refused, leaving the pill on the display it was asked to leave.
            //
            // The rule lives in the shared model so the three pills cannot spend
            // different amounts of it.
            state.anchor.set(state.anchor.get().after_placement());
        }
    }
}

/// Clamp bounds for the window top-left inside a monitor work area.
///
/// The OS window is a fixed transparent canvas; the visible pill is drawn
/// inside it, centred horizontally and bottom-anchored. Clamping the *window*
/// into the work area boxes the pill into the middle of the screen, because
/// the invisible canvas margins eat hundreds of pixels on every side. In dictation
/// mode, clamp the pill's visible footprint instead so it can be parked at the
/// true screen edges; panel/typing modes fill the canvas, so they keep
/// whole-window clamping. Shared by the cursor-tick repositioning and the
/// frame-loop drag so the two can never disagree about the work area.
/// The clamp for a window of `window_w` x `window_h` in dictation mode, which is
/// the mode the pill starts in.
///
/// This is the same footprint arithmetic [`window_clamp_bounds`] applies, spelled
/// out for a size the caller supplies instead of reading it from live state, so
/// a restore can clamp against the rect it is about to create. `pill_position` is
/// the drawing origin of the pill inside the window, so the pill body plus its
/// content offset is the footprint that has to stay on screen.
/// The state a freshly created pill starts with.
///
/// A restored window is already parked where the user left it, so the state
/// starts saved. Without that the first cursor tick re-homes the pill to the
/// default corner, undoing the restore 60 ms after launch.
///
/// This is also the state the clamp tests mean by "at rest": an initial
/// `PillState` is the one whose bounds the first cursor tick must not move.
fn initial_state(
    restored: Option<(i32, i32)>,
    restored_display_id: Option<u64>,
    restored_work_area: Option<rust_pill_shared::edge::MonitorRect>,
    pending_restore: Option<ParkedWindow>,
) -> PillState {
    PillState {
        indicator: crate::state::DictationIndicator::default(),
        ring: rust_pill_shared::RingState::new(),
        press_feedback: rust_pill_shared::PressFeedback::new(),
        press_paint_pending: Cell::new(false),
        path_scratch: std::cell::RefCell::new(Vec::new()),
        visibility: Cell::new(Visibility::WhileActive),
        window_mode: Cell::new(WindowMode::Dictation),
        draw_width: Cell::new(DICTATION_WINDOW_WIDTH as f64),
        draw_height: Cell::new(DICTATION_WINDOW_HEIGHT as f64),
        draw_w_velocity: Cell::new(0.0),
        draw_h_velocity: Cell::new(0.0),
        content_scale: Cell::new(1.0),
        assistant_active: Cell::new(false),
        assistant_review: RefCell::new(None),
        assistant_input_mode: RefCell::new("voice".to_string()),
        assistant_compact: Cell::new(true),
        assistant_conversation_id: RefCell::new(None),
        assistant_user_prompt: RefCell::new(None),
        assistant_messages: RefCell::new(Vec::new()),
        assistant_streaming: RefCell::new(None),
        assistant_permissions: RefCell::new(Vec::new()),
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
        hit_mapping: RefCell::new(Default::default()),
        presented_owner: RefCell::new(Default::default()),
        staged_edit_layout: Cell::new(None),
        presented_edit_layout: Cell::new(None),
        mouse_x: Cell::new(-1000.0),
        mouse_y: Cell::new(-1000.0),
        entry_text: RefCell::new(String::new()),
        pause_t: Cell::new(0.0),
        pause_velocity: Cell::new(0.0),
        cancel_t: Cell::new(0.0),
        cancel_velocity: Cell::new(0.0),
        flash_message: RefCell::new(String::new()),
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
        transcript_text: RefCell::new(String::new()),
        transcript_time_since_update: Cell::new(0.0),
        transcript_opacity: Cell::new(0.0),
        transcript_has_message: Cell::new(false),
        long_press_active: Cell::new(false),
        long_press_elapsed: Cell::new(0.0),
        long_press_start_x: Cell::new(0.0),
        long_press_start_y: Cell::new(0.0),
        long_press_origin_x: Cell::new(0.0),
        long_press_origin_y: Cell::new(0.0),
        dragging: Cell::new(false),
        drag_edge_contact: Cell::new(rust_pill_shared::boundary::EdgeContact::NONE),
        drag_cancelled: Cell::new(false),
        drag_cursor_x: Cell::new(0.0),
        drag_cursor_y: Cell::new(0.0),
        drag_grab: Cell::new((f64::NAN, f64::NAN)),
        drag_grab_scale: Cell::new(f64::NAN),
        drag_motion: RefCell::new(DragController::new()),
        last_monitor_topology: RefCell::new(None),
        parked_topology_poll: RefCell::new(Default::default()),
        monitor_scratch: RefCell::new(Vec::new()),
        drag_neighbors: RefCell::new(rust_pill_shared::edge::NeighborBuffer::default()),
        hover_intent: RefCell::new(HoverIntent::new()),
        selector_placement: RefCell::new(rust_pill_shared::placement::SelectorPlacement::new()),
        crossing: RefCell::new(rust_pill_shared::deform::CrossingDeform::new()),
        boundary: RefCell::new(rust_pill_shared::boundary::BoundaryRig::new()),
        boundary_window: Cell::new(rust_pill_shared::boundary::WindowContact::NONE),
        parked_edge_mask: Cell::new(rust_pill_shared::edge::EdgeMask::ALL),
        // A restored window is already parked where the user left it, so the
        // state starts saved. Without this the first cursor tick re-homes the
        // pill to the default corner, undoing the restore 60 ms after launch.
        has_saved_position: Cell::new(restored.is_some()),
        anchor: Cell::new(rust_pill_shared::layout::Anchor::LaunchAtCursor),
        pending_drag_position: Cell::new(false),
        drop_record: Cell::new(None),
        drag_save_due: Cell::new(None),
        saved_x: Cell::new(restored.map_or(0, |origin| origin.0)),
        saved_y: Cell::new(restored.map_or(0, |origin| origin.1)),
        saved_display_id: Cell::new(restored_display_id),
        pending_restore: Cell::new(pending_restore),
        surface: std::cell::RefCell::new(rust_pill_shared::surface::SurfaceRecovery::default()),
        saved_work_area: Cell::new(restored_work_area.unwrap_or_else(|| {
            rust_pill_shared::edge::MonitorRect::without_id(0.0, 0.0, 0.0, 0.0)
        })),
        drag_started_at: Cell::new(None),
        save_guard: RefCell::new(rust_pill_shared::layout::SaveGuard::new()),
        layout_poll: RefCell::new(rust_pill_shared::layout::LayoutPoll::new()),
        inflate_t: Cell::new(0.0),
        inflate_velocity: Cell::new(0.0),
        drag_label_t: Cell::new(0.0),
        drag_label_velocity: Cell::new(0.0),
        pointer_down: Cell::new(false),
        press_began_on_body: Cell::new(false),
        release_was_dragging: Cell::new(false),
        release_decided: Cell::new(false),
        press_arm: Cell::new(rust_pill_shared::PressArm::NotOnBody),
        press_screen_x: Cell::new(f64::NAN),
        press_screen_y: Cell::new(f64::NAN),
        ring_points: RefCell::new(Vec::new()),
        dirty: Cell::new(true),
    }
}

fn window_clamp_bounds_for_size(work: MonitorRect, window_w: f64, window_h: f64) -> DragBounds {
    // At creation `expand_t` and `inflate_t` are zero, so the pill sits at its
    // resting arrangement: centred, COLLAPSED_BOTTOM_INSET above the window's
    // bottom edge. That is exactly what `window_clamp_bounds` derives from
    // `pill_position` once a frame has run, so a restored origin is not nudged
    // by the first cursor tick.
    //
    // The window's own width says which scale it was built at, because the canvas
    // is a fixed logical layout: a physical window is that layout times the scale.
    // The pill and its reserve scale with it, so a 150% window reserves a 150%
    // footprint instead of clamping the pill a third of the way inside.
    let scale = if window_w.is_finite() && window_w > 0.0 {
        window_w / WINDOW_W_TYPING as f64
    } else {
        1.0
    };
    let (offset, size) = rust_pill_shared::restore::centered_bottom_footprint(
        (window_w, window_h),
        (MIN_PILL_WIDTH * scale, MIN_PILL_HEIGHT * scale),
        (COLLAPSED_BOTTOM_INSET + rust_pill_shared::placement::below_slot_extra(TOOLTIP_HEIGHT))
            * scale,
    );
    rust_pill_shared::restore::footprint_bounds(work, offset, size)
}

fn window_clamp_bounds(state: &PillState, wa: RECT, win_w: i32, win_h: i32) -> DragBounds {
    let (min_x, min_y, max_x, max_y) = if state.effective_window_mode() == WindowMode::Dictation
        && !state.assistant_active.get()
    {
        let (offset, size) = live_pill_footprint(state);
        let fx = offset.0.round() as i32;
        let fy = offset.1.round() as i32;
        let fw = size.0.round().max(1.0) as i32;
        let fh = size.1.round().max(1.0) as i32;
        (
            wa.left - fx,
            wa.top - fy,
            wa.right - fx - fw,
            wa.bottom - fy - fh,
        )
    } else {
        (
            wa.left,
            wa.top,
            wa.right - win_w,
            wa.bottom - content_canvas_height(win_h, state.content_scale.get()),
        )
    };

    // Preserve inverted bounds here: drag placement may use them to collapse
    // toward a shared seam, while parked placement normalizes in clamp_point.
    DragBounds {
        min_x: min_x as f64,
        min_y: min_y as f64,
        max_x: max_x as f64,
        max_y: max_y as f64,
    }
}

/// Frame-loop drag input: the cursor position, the current window rect, and
/// the clamp bounds on the active drag monitor. Settling retains the drop
/// monitor instead of following later cursor movement.
fn monitor_rect(rect: RECT) -> rust_pill_shared::edge::MonitorRect {
    rust_pill_shared::edge::MonitorRect::without_id(
        rect.left as f64,
        rect.top as f64,
        (rect.right - rect.left) as f64,
        (rect.bottom - rect.top) as f64,
    )
}

/// Enumeration context shared by both callers.
///
/// One callback serves the topology snapshot and the restore enumeration, because
/// they differ only in which rectangle they want: the full monitor for seam
/// hysteresis, the work area for placement. Two callbacks meant the identity token
/// was attached in one and forgotten in the other, which is exactly how restore
/// ended up matching geometry only.
struct MonitorEnumeration<'a> {
    monitors: &'a mut Vec<MonitorRect>,
    failed: bool,
    /// Use the work area rather than the whole monitor.
    work_area: bool,
    /// Attach the display's stable token.
    identities: bool,
}

unsafe extern "system" fn collect_monitor_rect(
    monitor: HMONITOR,
    _hdc: HDC,
    _rect: *mut RECT,
    data: LPARAM,
) -> BOOL {
    // SAFETY: EnumDisplayMonitors invokes this synchronously with the pointer
    // to the live enumeration context passed in `dwData` below.
    let snapshot = unsafe { &mut *(data.0 as *mut MonitorEnumeration) };
    let Some(info) = query_monitor_info(monitor) else {
        snapshot.failed = true;
        return BOOL(0);
    };
    let rect = if snapshot.work_area {
        info.rcWork
    } else {
        info.rcMonitor
    };
    let mut candidate = monitor_rect(rect);
    if snapshot.identities {
        // SAFETY: `monitor` came from the enumeration above and is live for the
        // duration of the callback.
        candidate.id = monitor_display_id(monitor);
    }
    if !snapshot.monitors.contains(&candidate) {
        snapshot.monitors.push(candidate);
    }
    BOOL(1)
}

/// Run one enumeration into `out`, which keeps its allocation for the next one.
/// `work_area` selects the rectangle and `identities` attaches the display
/// token, which costs a device-name string per monitor. Only the restore and
/// reconcile paths need that token: seam detection compares rectangles, and
/// `MonitorRect` equality ignores the token, so the per-frame drag enumeration
/// asks for rectangles alone and allocates nothing. Returns false when the
/// enumeration failed or found nothing, and leaves `out` empty in that case so a
/// caller cannot read a partial list as an arrangement.
fn enumerate_displays(work_area: bool, identities: bool, out: &mut Vec<MonitorRect>) -> bool {
    out.clear();
    let mut snapshot = MonitorEnumeration {
        monitors: out,
        failed: false,
        work_area,
        identities,
    };
    let data = LPARAM(&mut snapshot as *mut _ as isize);
    // SAFETY: EnumDisplayMonitors completes callbacks synchronously, so `data`
    // remains a valid pointer to `snapshot` for the entire enumeration.
    let succeeded = unsafe { EnumDisplayMonitors(None, None, Some(collect_monitor_rect), data) };
    let complete = succeeded.as_bool() && !snapshot.failed && !snapshot.monitors.is_empty();
    if !complete {
        snapshot.monitors.clear();
    }
    complete
}

/// Enumerate a complete monitor snapshot in virtual-screen pixel coordinates.
/// Any callback or API failure marks the snapshot unknown; callers must not
/// interpret a partial list as a monitor being unplugged.
///
/// `false` asks for `rcMonitor`, not `rcWork`, because these rects feed drag
/// seam detection and a seam is the shared edge of two monitor extents. Two
/// work areas can be separated by a taskbar and never touch, which would erase
/// the seam. It also asks for rectangles without display tokens: this runs on
/// every held drag frame, and a token costs a device-name string per monitor.
/// Restore and reconcile are the callers that need `rcWork` and the token, and
/// `enumerate_work_areas_with_identity` is theirs.
fn enumerate_monitor_topology(current: MonitorRect, scratch: &mut Vec<MonitorRect>) -> bool {
    enumerate_displays(false, false, scratch) && scratch.contains(&current)
}

/// Refresh the cached arrangement from `scratch`, which the enumeration wrote
/// into. A snapshot that is missing the pill's own monitor is not an
/// arrangement this pill can reason about, so the last complete one stands in
/// for it; `known` is only written when the arrangement actually differs, which
/// is what keeps the per-frame path free of copies.
fn refresh_monitor_topology(
    known: &mut Option<Vec<MonitorRect>>,
    current: MonitorRect,
    scratch: &[MonitorRect],
    enumerated: bool,
) {
    if !enumerated {
        return;
    }
    match known {
        Some(cached) => {
            if cached.as_slice() != scratch {
                cached.clear();
                cached.extend_from_slice(scratch);
            }
        }
        None => *known = Some(scratch.to_vec()),
    }
    debug_assert!(known
        .as_ref()
        .is_some_and(|snapshot| snapshot.contains(&current)));
}

/// Ask the drag for a fresh arrangement without giving up the buffer.
///
/// Clearing in place keeps the allocation that the first successful frame of the
/// drag then fills. An empty snapshot opens no seam, which is what
/// `usable_topology` already treats as "no arrangement", so a drag that starts
/// and cannot enumerate behaves like one that has never seen a display.
fn reset_monitor_topology(known: &mut Option<Vec<MonitorRect>>) {
    known.get_or_insert_with(Vec::new).clear();
}

/// The arrangement a drag may read seams from.
///
/// A drag outlives the arrangement it started in. A failed enumeration keeps
/// the last complete snapshot, and that snapshot was written while the pill was
/// on another display. A cache that does not contain the pill's own monitor
/// describes an arrangement the drag is no longer part of, and one of its stale
/// rectangles can still look adjacent, which opens a seam toward a display that
/// is not there any more. Such a cache is ignored rather than read.
fn usable_topology(known: Option<&[MonitorRect]>, current: MonitorRect) -> &[MonitorRect] {
    known
        .filter(|snapshot| snapshot.contains(&current))
        .unwrap_or_default()
}

/// The drag geometry for one frame, all in screen top-down pixels.
///
/// `work` and `footprint` are carried out alongside the bounds because edge pressure
/// has to be measured in the same space the bounds -- and therefore the controller's
/// requested origin -- are expressed in.
struct DragPlacement {
    bounds: DragBounds,
    cursor: POINT,
    current: RECT,
    work: rust_pill_shared::edge::EdgeWork,
    /// The work area rectangle the bounds were built from.
    work_rect: MonitorRect,
    /// The painted pill's size.
    footprint: (f64, f64),
    /// Where the painted pill sits inside the window, in window pixels. The
    /// pressure measurement needs it to find the pill's centre from a window
    /// origin, and it is computed here because this is where the canvas and the
    /// window frame are both known.
    origin_in_window: (f64, f64),
    /// Which sides of the work area are real edges rather than open seams. The
    /// resolver opens a side another display continues past, and pressure has to
    /// agree with it or the pill dents into a wall it can be dragged through.
    edge_mask: rust_pill_shared::edge::EdgeMask,
}

fn drag_placement(hwnd: HWND, state: &PillState) -> Option<DragPlacement> {
    unsafe {
        let mut cursor = POINT::default();
        let _ = GetCursorPos(&mut cursor);
        let mut current = RECT::default();
        let _ = GetWindowRect(hwnd, &mut current);
        let (anchor_x, anchor_y) = state
            .drag_motion
            .borrow()
            .monitor_anchor((cursor.x as f64, cursor.y as f64), state.dragging.get());
        let anchor = POINT {
            x: anchor_x.round() as i32,
            y: anchor_y.round() as i32,
        };
        let monitor = MonitorFromPoint(anchor, MONITOR_DEFAULTTOPRIMARY);
        let info = query_monitor_info(monitor)?;
        let work_rect = monitor_rect(info.rcWork);
        let (offset, size) = live_pill_footprint(state);
        let (center_x, center_y) =
            visible_pill_centre((current.left as f64, current.top as f64), (offset, size));
        let area = if state.dragging.get() {
            let current_monitor = monitor_rect(info.rcMonitor);
            {
                let mut scratch = state.monitor_scratch.borrow_mut();
                let enumerated = enumerate_monitor_topology(current_monitor, &mut scratch);
                let mut known = state.last_monitor_topology.borrow_mut();
                refresh_monitor_topology(&mut known, current_monitor, &scratch, enumerated);
            }
            let known = state.last_monitor_topology.borrow();
            let mut buffer = state.drag_neighbors.borrow_mut();
            let neighbors = buffer.refill(
                current_monitor,
                usable_topology(known.as_deref(), current_monitor),
            );
            state.drag_motion.borrow_mut().resolve_drag_region(
                current_monitor,
                work_rect,
                neighbors,
                (center_x, center_y),
            )
        } else {
            rust_pill_shared::edge::DragRegion {
                bounds: work_rect,
                edge_mask: rust_pill_shared::edge::EdgeMask::ALL,
            }
        };
        let region = RECT {
            left: area.bounds.x.round() as i32,
            top: area.bounds.y.round() as i32,
            right: area.bounds.right().round() as i32,
            bottom: area.bounds.bottom().round() as i32,
        };
        let mut bounds = window_clamp_bounds(
            state,
            region,
            current.right - current.left,
            current.bottom - current.top,
        );
        if state.dragging.get() {
            bounds.apply_shared_seam_bounds(
                area.bounds,
                (
                    center_x - current.left as f64,
                    center_y - current.top as f64,
                ),
                area.edge_mask,
            );
        }
        bounds.collapse_inverted(area.edge_mask, (current.left as f64, current.top as f64));
        let work = rust_pill_shared::edge::EdgeWork {
            width: work_rect.width,
            height: work_rect.height,
            edges: area.edge_mask,
        };
        Some(DragPlacement {
            bounds,
            cursor,
            current,
            work,
            work_rect,
            footprint: size,
            origin_in_window: offset,
            edge_mask: area.edge_mask,
        })
    }
}

/// Advances one frame of drag motion: pushes the newest cursor position into
/// the shared controller and applies its output. Runs on the frame clock (not
/// the cursor timer) so a held drag tracks at display rate. When a release
/// settle finishes, the final position is persisted.
fn tick_drag_frame(hwnd: HWND, state: &PillState, dt: f64) {
    let dragging = state.dragging.get();
    let settling = state.drag_motion.borrow().is_settling();
    if !dragging && !settling {
        return;
    }
    let Some(placement) = drag_placement(hwnd, state) else {
        return;
    };
    let DragPlacement {
        bounds,
        cursor,
        current,
        work,
        work_rect,
        footprint,
        origin_in_window,
        edge_mask,
    } = placement;
    // Remembered for the parked measure in `tick_crossing`, which runs after the drag
    // has already been released and cannot ask the placement again.
    //
    // Only from an *active-drag* placement. This function also runs while the release
    // settle plays out, and a settling pill sits where the ease put it -- often right on
    // a monitor seam -- so the mask taken then would open edges the drag never touched
    // and the parked measure would treat the seam as a wall. The mask describes the
    // arrangement the drag ended in, and only the drag frame knows that.
    if dragging {
        state.parked_edge_mask.set(edge_mask);
    }
    let output = state.drag_motion.borrow_mut().advance(&DragFrame {
        pointer_x: cursor.x as f64,
        pointer_y: cursor.y as f64,
        now: drag_now(),
        dt,
        bounds,
        edge_work: Some(work),
        held: dragging,
        reduced_motion: reduced_motion(),
    });
    // Both the request and the clamp are window origins, but the thing pressing the
    // edge is the pill drawn inside the window. Feeding the origin in as if it were
    // the pill's top-left measures a rectangle the clamp never described: the
    // clamp's own minimum is negative by this offset, so a request parked on the
    // resting line reads as refused travel.
    state
        .drag_edge_contact
        .set(rust_pill_shared::boundary::requested_edge_pressure_masked(
            output.requested,
            origin_in_window,
            (footprint.0 / 2.0, footprint.1 / 2.0),
            work_rect,
            edge_mask,
        ));
    let x = output.x.round() as i32;
    let y = output.y.round() as i32;
    let _ = move_window(hwnd, x, y, current.left, current.top);
    if settling && output.settled {
        // Final frame of the gesture: this origin is the drop. Recorded before the
        // save so a refusal keeps the place the user released at, not the one the
        // window happens to drift to before the retry runs.
        //
        // The whole record is captured here, not just the origin. The retry can
        // run after a display went away, and re-resolving the work area and token
        // then would pair this origin with a display the pill was never on.
        //
        // The size is read after the move: crossing onto a monitor with another
        // DPI delivers `WM_DPICHANGED` during `move_window`, and that handler
        // resizes the window before the call returns. The rect read before the
        // move would pair the new origin with the old size.
        let mut settled = RECT::default();
        // SAFETY: the call only writes the struct it is given.
        let settled_ok = unsafe { GetWindowRect(hwnd, &mut settled).is_ok() }
            && settled.right > settled.left
            && settled.bottom > settled.top;
        // The origin comes from the same read as the size when it is available:
        // a move across a DPI seam delivers `WM_DPICHANGED`, which places the
        // window at the suggested origin, and that is not always the requested
        // one. Recording the requested origin would name a frame the window does
        // not occupy.
        let (origin, width, height) = if settled_ok {
            (
                (settled.left, settled.top),
                (settled.right - settled.left) as f64,
                (settled.bottom - settled.top) as f64,
            )
        } else {
            (
                (x, y),
                (current.right - current.left) as f64,
                (current.bottom - current.top) as f64,
            )
        };
        state
            .drop_record
            .set(Some(drop_record_at(origin, (width, height), state)));
        persist_drag_position(hwnd, state);
    } else if settling || dragging {
        // The frame loop owns the window, but its position is not final yet. Mark
        // it so a destroy arriving before the settle completes still has something
        // to store: the window is going away, so this is the last frame there is.
        state.pending_drag_position.set(true);
    }
}

/// Headroom above the selector's painted anchor, not the transparent canvas.
fn selector_space_above(window_y: f64, work_y: f64, pill_top: f64) -> f64 {
    window_y + pill_top - work_y
}

/// Advances the shared selector-placement controller once per animation
/// frame. Headroom comes from the live window rect against the monitor work
/// area, so the selector drops below the pill exactly when the strip above
/// no longer fits it. A missing work area leaves the side alone instead of
/// flapping it.
fn tick_selector_placement(hwnd: HWND, state: &PillState, dt: f64) {
    let (rect, monitor) = current_pill_geometry(hwnd);
    let (offset, _) = live_pill_footprint(state);
    let scale = {
        let scale = state.content_scale.get();
        if scale > 0.0 {
            scale
        } else {
            1.0
        }
    };
    // The footprint is in window pixels, while `TOOLTIP_HEIGHT` and the shared
    // gap are canvas units. Answer in canvas units, or the decision compares a
    // shrunk surface against a strip that no longer fits it.
    let space_above = monitor.map_or(f64::INFINITY, |work| {
        selector_space_above(rect.y, work.y, offset.1) / scale
    });
    let changed = advance_selector_placement(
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
        state.dirty.set(true);
    }
}

fn advance_selector_placement(
    placement: &mut rust_pill_shared::placement::SelectorPlacement,
    frame: &rust_pill_shared::placement::PlacementFrame,
) -> bool {
    let before = (placement.side(), placement.blend());
    let output = placement.advance(frame);
    (output.side, output.blend) != before
}

/// Full bounds of the monitor containing a screen point, for crossing feedback.
/// The full monitor origin (not the work area) keys identity, so taskbar
/// moves never read as crossings. Unknown points stay unknown instead of
/// guessing.
fn monitor_geometry_at(x: f64, y: f64) -> Option<Rect> {
    if !x.is_finite() || !y.is_finite() {
        return None;
    }
    unsafe {
        let monitor = MonitorFromPoint(
            POINT {
                x: x.round() as i32,
                y: y.round() as i32,
            },
            MONITOR_DEFAULTTONULL,
        );
        query_monitor_info(monitor).map(|info| Rect {
            x: info.rcMonitor.left as f64,
            y: info.rcMonitor.top as f64,
            width: (info.rcMonitor.right - info.rcMonitor.left) as f64,
            height: (info.rcMonitor.bottom - info.rcMonitor.top) as f64,
        })
    }
}

/// The work area of the monitor containing a screen point -- the rectangle the
/// pill is actually clamped into.
///
/// Distinct from [`monitor_geometry_at`], which answers the full monitor bounds
/// on purpose: monitor *identity* keys off the full rect so a taskbar that
/// resizes never reads as a crossing. Edge *pressure* is the opposite question.
/// The drag clamp keeps the pill a safe gap inside the work area, so a pill
/// pressed against the taskbar side of the screen has nothing to press against in
/// the full rect -- it is nowhere near `rcMonitor` -- and the edge went silent
/// exactly where a user pushes hardest. The press has to be measured against the
/// same rectangle the clamp uses.
fn monitor_work_area_at(x: f64, y: f64) -> Option<rust_pill_shared::edge::MonitorRect> {
    if !x.is_finite() || !y.is_finite() {
        return None;
    }
    unsafe {
        let monitor = MonitorFromPoint(
            POINT {
                x: x.round() as i32,
                y: y.round() as i32,
            },
            MONITOR_DEFAULTTONULL,
        );
        query_monitor_info(monitor).map(|info| {
            rust_pill_shared::edge::MonitorRect::without_id(
                info.rcWork.left as f64,
                info.rcWork.top as f64,
                (info.rcWork.right - info.rcWork.left) as f64,
                (info.rcWork.bottom - info.rcWork.top) as f64,
            )
        })
    }
}

/// Advances the shared crossing-deformation controller once per frame from
/// the monitor under the pill center. The transparent canvas may straddle a
/// boundary the pill itself has not crossed, so the window monitor is not
/// enough. A reduced-motion trigger arms the border flash instead.
fn tick_crossing(hwnd: HWND, state: &PillState, dt: f64, elapsed: f64) {
    let (rect, _) = current_pill_geometry(hwnd);
    let (offset, size) = live_pill_footprint(state);
    let (cx, cy) = visible_pill_centre((rect.x, rect.y), (offset, size));
    let monitor = monitor_geometry_at(cx, cy).unwrap_or(Rect {
        x: f64::NAN,
        y: f64::NAN,
        width: f64::NAN,
        height: f64::NAN,
    });
    let rm = reduced_motion();
    let (out, changed) = advance_crossing(
        &mut state.crossing.borrow_mut(),
        &rust_pill_shared::deform::CrossingFrame {
            monitor_x: monitor.x,
            monitor_y: monitor.y,
            monitor_width: monitor.width,
            monitor_height: monitor.height,
            pill_cx: cx,
            pill_cy: cy,
            now: drag_now(),
            dt,
            stiffness: SPRING_STIFFNESS,
            reduced_motion: rm,
        },
    );
    if changed {
        state.dirty.set(true);
    }
    if out.triggered && rm {
        state.flash_blue_active.set(true);
        state.flash_blue_elapsed.set(0.0);
    }

    // The application window the pill is over shapes it as well, on the same
    // paint-only terms as the crossing above (issue #428). `None` is the
    // documented answer for a platform that cannot name one, and for the frame
    // before the first query succeeds; both draw the pill round.
    // The painted pill, not the window: `rect` is the transparent host canvas,
    // which is several times the pill's size, so measuring the boundary against
    // it would report a crossing long before the user sees the pill reach one.
    // `live_pill_footprint` already carries the content offset and the surface
    // scale, so the window origin plus that offset is the pill's own top-left.
    let pill_rect = rust_pill_shared::edge::MonitorRect::without_id(
        rect.x + offset.0,
        rect.y + offset.1,
        size.0,
        size.1,
    );
    // Cache the application-window contact on its poll clock, but compose screen
    // pressure on the active frame path so a short press is not lost between polls.
    // The shared pressure calculation is arithmetic; monitor/work-area queries and
    // parked topology enumeration below are separate native operations.
    let monitor_rect = rust_pill_shared::edge::MonitorRect::without_id(
        monitor.x,
        monitor.y,
        monitor.width,
        monitor.height,
    );
    let now = drag_now();
    // The origin is recorded *before* the gate, not after it. `note_measured_origin`
    // copies `origin` at the moment the contact is measured, so on the first poll it
    // copied the NaN default and every later `stale_since_poll` answered "not stale" --
    // the re-home was dead code that looked alive, and no static check could see it.
    // Recording the position first is what makes that copy meaningful.
    //
    // It also has to run every frame rather than inside the gate, for the same reason:
    // `note_travel` measures lean from `travel_from` and does not set `origin`, so a
    // frame that skipped this line would leave `origin` pointing at an older position
    // than the lean it just measured.
    // The host window's origin, not the pill's: the re-home test asks whether the
    // window was moved by the system. The pill's own rectangle moves inside the
    // window whenever its draw size changes (hover expansion shifts the left corner
    // by half the growth), which is not a relocation and must not reset contact.
    state.boundary.borrow().note_origin(rect.x, rect.y);
    // A drag counts as a reason to look now, not only a moving shape: a pill
    // travelling inside a window measures no contact, so no spring moves and the
    // parked interval would apply to a pill crossing a window at speed.
    if state
        .boundary
        .borrow()
        .is_due_while(now, state.dragging.get())
    {
        state.boundary.borrow().note_poll(now);
        // The origin this measurement belongs to: `note_origin` above records where the
        // pill is on every frame, and pointing at it here is what lets the re-home test
        // ask "has the pill left the place this was measured" rather than "did it move
        // since the previous frame", which every drag frame would answer yes to.
        //
        // The order matters and was wrong. `stale_since_poll` compares `origin` against
        // `measured_at`, and `measured_at` is a copy of `origin` taken at this line.
        // Copying an unset (NaN) origin makes every later comparison answer "not stale",
        // so the re-home was dead code that looked alive -- and no static check could see
        // it, because the call existed and the comparison existed. It has to be recorded
        // *before* this point, which is why the call now sits above the gate rather than
        // after it. `note_travel` does not set `origin` either; it measures lean from
        // `travel_from`.
        // Passed, not snapshotted: `rect` is the window this measurement was taken
        // against, and it is the same value `note_origin` recorded above, so this is
        // equivalent here -- but the signature is what keeps a caller that measures a
        // different frame from stamping the wrong origin, as the macOS path did.
        state.boundary.borrow().note_measured_origin(rect.x, rect.y);
        // The probe is the pill widened by the approach band, not the centre point
        // it used to pass -- see `window_probe`. A point only ever returns a window
        // the pill already sits inside, and the shared crate's approach response is
        // defined for the gap in front of the edge, so with a point probe that
        // response could never start here.
        let probe = rust_pill_shared::boundary::window_probe(pill_rect);
        // SAFETY: the probe is derived from the pill's own on-screen rectangle and
        // the monitor rect it was resolved against; both come from live geometry.
        // The pill itself goes with the probe: the walk uses it to skip a window
        // caught in a probe corner, which meets the probe without meeting the pill.
        let window_rect = unsafe { foreground_window_at(probe, pill_rect, monitor_rect) };
        // The window half gets the full monitor rect: a window that merely touches the
        // monitor edge is a different question from the pill being pressed into it.
        state
            .boundary_window
            .set(rust_pill_shared::boundary::window_contact(
                pill_rect,
                window_rect,
                monitor_rect,
            ));
    }
    // Edge pressure is measured against the work area, the same rectangle the drag
    // clamp holds the pill inside. Using the full monitor rect made the taskbar side
    // of every display silent: the pill can never get near `rcMonitor` there, so the
    // press a user aims at the taskbar read as zero.
    let work_rect = monitor_work_area_at(cx, cy).unwrap_or(monitor_rect);
    // Parked topology has an independent bounded fallback. Display messages,
    // a changed layout poll, a changed current monitor, and a held drag each
    // make the next parked read immediate; otherwise avoid enumeration on every
    // animation frame. A failed read retains the last complete snapshot.
    if !state.dragging.get() {
        if state
            .parked_topology_poll
            .borrow_mut()
            .try_begin(now, monitor_rect)
        {
            let mut scratch = state.monitor_scratch.borrow_mut();
            let enumerated = enumerate_monitor_topology(monitor_rect, &mut scratch);
            let mut known = state.last_monitor_topology.borrow_mut();
            refresh_monitor_topology(&mut known, monitor_rect, &scratch, enumerated);
        }
        let known = state.last_monitor_topology.borrow();
        let mut buffer = state.drag_neighbors.borrow_mut();
        let neighbors = buffer.refill(
            monitor_rect,
            usable_topology(known.as_deref(), monitor_rect),
        );
        // A parked measurement must not advance the drag's stateful seam latch.
        let region = rust_pill_shared::edge::drag_region(
            monitor_rect,
            work_rect,
            neighbors,
            (
                pill_rect.x + pill_rect.width / 2.0,
                pill_rect.y + pill_rect.height / 2.0,
            ),
        );
        state.parked_edge_mask.set(region.edge_mask);
    } else {
        state.parked_topology_poll.borrow_mut().invalidate();
    }
    // While a drag is live the pressure comes from the drag frame's own measurement,
    // which is taken from the pointer's request before the clamp and the ease moved
    // the window. The edge map resists part of the requested travel, so the applied
    // rectangle understates the hand's pressure. Outside a drag, the applied
    // rectangle is the available parked measurement.
    // Only while the gesture is live: `dragging` is cleared by `end_drag`, and
    // the release settle that follows has no pointer request to re-measure from,
    // so the sample is the held pressure and nothing else.
    let edge = rust_pill_shared::boundary::select_edge_contact(
        state.dragging.get().then(|| state.drag_edge_contact.get()),
        || edge_pressure_for(pill_rect, work_rect, state.parked_edge_mask.get()),
    );
    // The origin every frame records, and the re-home test that reads it. Both come
    // after the poll gate, which is the order that works: the gate decides what this
    // frame measures, and the re-home decides whether the last measurement still
    // applies. Clearing the stale window after the poll but before composition
    // preserves this frame's live screen edge instead of resetting it away.
    //
    // `note_origin` above records the frame's origin, and the gate pointed
    // `measured_at` at the origin that measurement belongs to, so this compares the
    // two. A drag is excluded: the
    // pointer's request is applied as the pill's origin before this runs, so every
    // drag frame moves the pill and the reset would fire on all of them -- and
    // `reset` invalidates the poll, which would mean a walk of the window stack per
    // frame for a contact the drag is already animating.
    //
    // What this catches is the move nothing asked for: `poll_display_layout` and the
    // `WM_DISPLAYCHANGE`/`WM_DPICHANGED` paths re-home the window, and without this
    // the cached half kept deforming the pill from the old place, at the old depth
    // and side, until the next poll -- up to 500 ms on the parked interval. GTK and
    // macOS re-home on the same rule.
    // Release settling also moves the pill deliberately after `dragging` clears.
    // Do not reset its contact or force a window walk on every settle frame.
    if !state.dragging.get()
        && !state.drag_motion.borrow().is_settling()
        && state.boundary.borrow().stale_since_poll()
    {
        state.boundary.borrow_mut().reset();
        state.boundary.borrow_mut().invalidate();
        state
            .boundary_window
            .set(rust_pill_shared::boundary::WindowContact::NONE);
    }
    // The screen edge the pill is parked against is a boundary too, and on Windows it
    // is usually the only one: a maximised window covers its monitor exactly, so there
    // is no window edge for the pill to be inside of. The two are composed rather than
    // layered, so a pill caught between a window edge and the taskbar gets one answer
    // instead of two that fight.
    state
        .boundary
        .borrow_mut()
        .set_target(rust_pill_shared::boundary::compose_contact(
            state.boundary_window.get(),
            edge,
        ));
    // The pill's own centre this frame, with the frame's dt, so the silhouette can lean
    // into the move. Outside the poll gate on purpose: travel changes every frame, and
    // a lean sampled at a quarter second would be a stutter rather than a response.
    //
    // The *centre*, not the corner. Expanding from 48 px to 120 px moves the pill's left
    // edge 36 px while the pill has not travelled at all, because the layout grows about
    // the centre -- so a corner sample made every expansion read as a 36 px drag and the
    // silhouette leaned on a window that never moved. GTK and macOS both sample the
    // centre (`cx, cy` and the painted pill's own centre); this was the last corner.
    state.boundary.borrow().note_travel(
        pill_rect.x + pill_rect.width / 2.0,
        pill_rect.y + pill_rect.height / 2.0,
        elapsed,
    );
    state
        .boundary
        .borrow_mut()
        .advance(SPRING_STIFFNESS, dt, rm);
    // Ask whether the *shape* changed, not whether the spring is still moving.
    // `animating()` goes false on the frame the spring lands, which is the frame
    // that has to paint the landed shape, and reduced motion snaps the depths
    // straight to their measurement with no spring at all -- so a gate built on
    // velocity leaves a deformed pill on screen after the contact has gone.
    if state.boundary.borrow().needs_paint() {
        state.dirty.set(true);
    }
}

/// How far the pill is pressed into an exposed monitor edge.
///
/// Shared shape with the GTK adapter: *while edge easing is active* the drag clamp
/// stops the pill one resting gap inside an exposed edge and gives nothing to a
/// hard fling, so the pill never crosses one and the window measure cannot describe
/// it. Easing is not universal: `edge::drag_point` returns the clamped position
/// unchanged when the work area is too small for the band, and in that fallback the
/// pill can reach the edge itself. The pressure read here stays correct either way,
/// because it compares against the same work rectangle the clamp uses. The
/// suppressed travel --
/// how much further than the resting line the pointer is pulling -- is the
/// pressure, read in units of the gap so it is a property of the edge rather than
/// of the display.
fn edge_pressure_for(
    pill: rust_pill_shared::edge::MonitorRect,
    monitor: rust_pill_shared::edge::MonitorRect,
    edges: rust_pill_shared::edge::EdgeMask,
) -> rust_pill_shared::boundary::EdgeContact {
    // Reduced motion is not consulted here. The preference removes the elastic shape,
    // not the indication: `calm` keeps `lift` and `contact` and pins both scales at 1.0,
    // so the border lift and contact ring still show. Answering `NONE` here threw the
    // press away before the shared crate could spend it that way.
    rust_pill_shared::boundary::masked_edge_pressure(pill, monitor, edges)
}

/// The window classes Windows uses for the desktop itself.
///
/// `Progman` is the classic desktop list-view; `WorkerW` is the wallpaper host
/// that Windows 8 and later create next to it, and the one that holds a child when
/// the desktop is drawn by a separate process. Both fill the monitor, so an extent
/// rule cannot tell them from a fullscreen application -- only the class can.
const DESKTOP_CLASSES: [&str; 2] = ["Progman", "WorkerW"];

/// Whether a window class name is the desktop shell.
///
/// Split out as a pure predicate over the name so the rule is testable without a
/// window manager. A window whose class cannot be read answers `false`: it is
/// treated as an application, which is the safe direction (see
/// [`rust_pill_shared::boundary::WindowCover`]).
fn is_desktop_class(class: &str) -> bool {
    DESKTOP_CLASSES
        .iter()
        .any(|desktop| class.trim_end_matches('\0').eq_ignore_ascii_case(desktop))
}

/// Whether a window handle names an application the pill can meet at an edge.
///
/// Split out of the query so the rules are testable without a window manager. Each
/// rejects a specific way the answer would be wrong: a zero owner (what Windows reports
/// for a destroyed handle, which would otherwise be measured at `(0, 0)`), the pill's own
/// process, and an invisible window.
///
/// Screen-sized windows are not rejected here. A maximised window legitimately spans the
/// monitor, and the desktop is named by its window class and reported as
/// `WindowCover::shell`, which the shared model rejects by flag rather than by extent.
fn is_boundary_window(owner: u32, own_pid: u32, visible: bool) -> bool {
    owner != 0 && owner != own_pid && visible
}

/// What a z-order walk knows while it is running.
struct WindowProbe {
    /// The area being asked about, in physical screen pixels.
    ///
    /// A rectangle rather than the point it used to be: the shared crate's approach
    /// response is defined for the gap *in front of* an edge, and a point can only
    /// ever return a window the pill already sits inside, so with a point probe that
    /// response could never start here.
    probe: (f64, f64, f64, f64),
    /// The pill's own rectangle, so a candidate that meets the probe without sharing
    /// an axis with the pill can be walked past instead of answering for the boundary.
    ///
    /// The probe is the pill widened by the approach band, and its corners reach areas
    /// the pill does not: a window caught in one of them overlaps the probe on both
    /// axes while overlapping the pill on neither, and the contact maths answers zero
    /// for it on both. Because the walk stops at the first claimant, such a window hid
    /// the one the pill is really touching. GTK and macOS already continue past it --
    /// [`rust_pill_shared::boundary::reaches_pill`] is the shared predicate.
    pill: rust_pill_shared::edge::MonitorRect,
    /// The monitor the pill is on, so a candidate from another space is walked past
    /// rather than answered for.
    ///
    /// `window_contact_only` rejects a window that shares no extent with this monitor
    /// -- "geometry from another space or from a snapshot that has already been
    /// superseded". But the walk stops at the first window that passes *its* tests, so
    /// a window whose frame spans the pill while reaching outside the selected monitor
    /// stopped the walk and then answered zero: an eligible window behind it was never
    /// measured. On a 1920-wide seam this is the common case, because the window over
    /// the pill starts at the seam and runs along the next monitor.
    monitor: rust_pill_shared::edge::MonitorRect,
    /// The pill's own process. Every window of ours is skipped.
    own_pid: u32,
    /// The first window that answered, once one has, with the rectangle the
    /// overlap test actually passed.
    ///
    /// The rectangle is stored rather than re-read. A window can move between the two
    /// reads, and re-reading hands back a rect the probe may no longer meet -- the
    /// measurement would then describe a boundary the user is not touching.
    found: Option<(HWND, RECT, bool)>,
}

/// The application window meeting `probe`, as a screen rectangle, or `None` when
/// Windows cannot name one.
///
/// This cannot use `WindowFromPoint`. The pill's own window is layered, topmost and
/// opaque over its whole canvas, and it is deliberately not click-through because it
/// has to receive the clicks that start a drag. `WindowFromPoint` therefore answers
/// the pill itself every time, and the guard that rejects the pill's own handle then
/// rejects the only answer it ever gives.
///
/// So this walks the top-level windows front to back and takes the first that is
/// visible, not ours, and whose frame meets the probe. The test is in screen
/// coordinates against each window's frame, which is the rectangle the boundary is
/// measured against, so no per-window space is involved. A top-level frame holds
/// whichever child was clicked, so nested windows need no special case. Nothing
/// behind the probe answers `None`, which the shared code reads as no boundary. The
/// rectangle is returned unclipped so the shared code can tell a window that merely
/// touches the monitor edge from one that is off it.
///
/// `probe` is the pill widened by the approach band, not the single centre point it
/// used to be -- see [`rust_pill_shared::boundary::window_probe`]. A point only ever
/// returned a window the pill already sat inside, so the approach response never
/// started.
///
/// `monitor` is the rectangle the pill was resolved against, and a candidate that
/// shares no extent with it is walked past. The contact maths rejects such a window
/// too, so without this the walk stopped on one that could only answer zero and an
/// eligible window behind it was never measured -- which is what crossing a seam
/// looks like, since the window over the pill there starts at the seam.
unsafe fn foreground_window_at(
    probe: (f64, f64, f64, f64),
    pill: rust_pill_shared::edge::MonitorRect,
    monitor: rust_pill_shared::edge::MonitorRect,
) -> Option<rust_pill_shared::boundary::WindowCover> {
    let (px, py, pw, ph) = probe;
    if !px.is_finite() || !py.is_finite() || !pw.is_finite() || !ph.is_finite() {
        return None;
    }
    let own_pid = std::process::id();
    let hwnd = HWND_CELL.with(Cell::get);
    let mut probe = WindowProbe {
        probe,
        pill,
        monitor,
        own_pid,
        found: None,
    };
    // SAFETY: `EnumWindows` completes its callbacks synchronously, so `probe`
    // stays borrowed for the whole walk and is released before it is read.
    unsafe {
        let _ = EnumWindows(
            Some(collect_foreground_candidate),
            LPARAM(&mut probe as *mut _ as isize),
        );
    }
    let (target, tested, is_shell) = probe.found?;
    if target == HWND::default() || target == hwnd {
        return None;
    }
    // The rectangle the callback tested, not a fresh read. A window can move between
    // the two reads, and re-reading here returns a rect the probe may no longer be
    // inside -- pressure would then be measured against a boundary the user is not
    // touching.
    let candidate = rust_pill_shared::edge::MonitorRect::without_id(
        tested.left as f64,
        tested.top as f64,
        (tested.right - tested.left) as f64,
        (tested.bottom - tested.top) as f64,
    );
    if candidate.width <= 0.0 || candidate.height <= 0.0 {
        return None;
    }
    // The callback classified the same candidate whose bounds passed the walk.
    // A second class read could fail after enumeration already stopped, hiding
    // an eligible window behind this one for the whole poll.
    if is_shell {
        return Some(rust_pill_shared::boundary::WindowCover::shell(candidate));
    }
    Some(rust_pill_shared::boundary::WindowCover::of(candidate))
}

/// Whether a window rectangle meets the probe rectangle.
///
/// Touching counts, the same rule the shared crate's `rect_meets` applies to the same
/// question: the probe is the pill plus the approach band, so a window whose edge is
/// exactly at the probe's edge is the boundary the pill is about to press. Leaving
/// that to the next pixel would lose the one frame the approach response exists for.
/// An inverted probe describes nothing and meets nothing.
///
/// This is an overlap test, not a containment one: a window that *contains* the
/// probe is also a boundary, and containment alone would drop every window the pill
/// is already inside.
fn rect_meets_probe(rect: RECT, probe: (f64, f64, f64, f64)) -> bool {
    let (px, py, pw, ph) = probe;
    if pw < 0.0 || ph < 0.0 {
        return false;
    }
    px <= f64::from(rect.right)
        && px + pw >= f64::from(rect.left)
        && py <= f64::from(rect.bottom)
        && py + ph >= f64::from(rect.top)
}

/// `EnumWindows` callback: remember the first top-level window, front to back,
/// that is visible, not ours, and whose frame meets the probe.
///
/// Returning `BOOL(0)` stops the enumeration, which is how the walk asks for the
/// frontmost match instead of collecting every window and sorting afterwards.
unsafe extern "system" fn collect_foreground_candidate(window: HWND, data: LPARAM) -> BOOL {
    // SAFETY: `data` is the `&mut WindowProbe` the caller keeps alive for the whole
    // synchronous enumeration; see `foreground_window_at`.
    let probe = unsafe { &mut *(data.0 as *mut WindowProbe) };
    if window == HWND::default() {
        return BOOL(1);
    }
    // A window of ours is skipped and the walk continues. Stopping here would
    // reproduce the old bug in a new place: the pill's own frame is the first one
    // the walk sees, and there is always something behind it.
    let mut owner = 0u32;
    unsafe {
        GetWindowThreadProcessId(window, Some(&mut owner));
    }
    if !is_boundary_window(owner, probe.own_pid, unsafe {
        IsWindowVisible(window).as_bool()
    }) {
        return BOOL(1);
    }
    // A cloaked window is one DWM is not showing: a window on another virtual
    // desktop, a UWP app suspended into the background, or a window mid-close.
    // `IsWindowVisible` reports `WS_VISIBLE`, which such a window keeps, so it passes
    // the filter above and its rectangle can contain the probe -- and because the walk
    // stops at the first match, the result is a boundary belonging to a window the user
    // cannot see, hiding the one they are actually looking at.
    if unsafe { is_cloaked(window) } {
        return BOOL(1);
    }
    let Some(rect) = visible_bounds(window) else {
        return BOOL(1);
    };
    // An empty rectangle is not a window the pill can be against, and it has to be
    // rejected *here* rather than by the caller. `rect_meets_probe` and `reaches_pill`
    // both accept a zero-width rect that shares the pill's vertical extent -- a point on
    // the right line satisfies both -- so the walk stopped on it and reported it as the
    // boundary. The caller then rejected the zero width, and a valid window behind it was
    // never looked at: the pill had no contact while sitting against a real window.
    // `IsWindowVisible` and the cloak filter do not exclude it, and DWM will answer an
    // extended frame bounds for a window collapsed to nothing.
    if rect.right <= rect.left || rect.bottom <= rect.top {
        return BOOL(1);
    }
    if !rect_meets_probe(rect, probe.probe) {
        return BOOL(1);
    }
    // The probe's corners reach past the pill, so meeting the probe is not enough.
    // A window caught in one shares neither axis with the pill; the contact maths
    // answers zero for it on both, and stopping here would hide the window the pill
    // is actually against. Sharing *one* axis is enough to keep it -- that is the
    // approach response, which has to start before the pill overlaps the window.
    let candidate = rust_pill_shared::edge::MonitorRect::without_id(
        rect.left as f64,
        rect.top as f64,
        (rect.right - rect.left) as f64,
        (rect.bottom - rect.top) as f64,
    );
    if !rust_pill_shared::boundary::reaches_pill(probe.pill, candidate) {
        return BOOL(1);
    }
    // And it has to be on the pill's monitor. A window that spans the pill while
    // reaching past the selected monitor's edge is rejected by the contact maths
    // anyway, so answering for the boundary here only hid the window behind it -- and
    // crossing a seam is exactly when it happens.
    let m = probe.monitor;
    let off_monitor = candidate.right() <= m.x
        || candidate.x >= m.right()
        || candidate.bottom() <= m.y
        || candidate.y >= m.bottom();
    if off_monitor {
        return BOOL(1);
    }
    // An unreadable class cannot identify an application or the desktop, so
    // keep looking. Retain the successful classification with the tested bounds:
    // a second query after the walk stopped could fail on a closing window.
    let Some(class) = window_class(window) else {
        return BOOL(1);
    };
    probe.found = Some((window, rect, is_desktop_class(&class)));
    BOOL(0)
}

/// The rectangle the window is actually drawn in, in physical screen pixels.
///
/// `GetWindowRect` answers the *window* rect, which for a window with a resize
/// border or a drop shadow extends past the pixels: Windows lets a window be
/// grabbed a few pixels outside where it looks like it ends. Using that rect to
/// decide which window the pointer is over lets a boundary claim a point that is
/// visibly on its neighbour, and because the walk stops at the first claimant the
/// neighbour is then never considered at all.
///
/// `DWMWA_EXTENDED_FRAME_BOUNDS` is the composited frame -- what the user sees.
/// It carries the same physical-pixel origin `GetWindowRect` does, which is the
/// space the probe point and the monitor rect are already in.
///
/// The fallback is deliberate: DWM refuses the query for some windows (a child,
/// a window without a DWM frame). Falling back to the window rect there is the
/// old behaviour for a window that has no composited frame to disagree with,
/// which is better than dropping a real window out of the boundary entirely.
unsafe fn visible_bounds(window: HWND) -> Option<RECT> {
    let mut rect = RECT::default();
    let extended = unsafe {
        DwmGetWindowAttribute(
            window,
            DWMWA_EXTENDED_FRAME_BOUNDS,
            &mut rect as *mut RECT as *mut std::ffi::c_void,
            std::mem::size_of::<RECT>() as u32,
        )
    };
    if extended.is_ok() && rect.right > rect.left && rect.bottom > rect.top {
        return Some(rect);
    }
    let mut window_rect = RECT::default();
    unsafe { GetWindowRect(window, &mut window_rect) }
        .is_ok()
        .then_some(window_rect)
}

/// Whether DWM is hiding this window while `WS_VISIBLE` still says it is shown.
///
/// `IsWindowVisible` answers a style bit, and a cloaked window keeps it. The cases
/// that matter here are a window on another virtual desktop, a UWP app suspended
/// into the background, and a window mid-close: all of them can sit in front of the
/// one the user is looking at with a rectangle that contains the pill, and because
/// the walk stops at the first match, one of them would become the boundary.
///
/// A failed query answers `false`. The information is an improvement on
/// `IsWindowVisible`, not a replacement for it, and treating "DWM would not say" as
/// "cloaked" would discard every real window on a system where DWM is unavailable.
unsafe fn is_cloaked(window: HWND) -> bool {
    let mut cloaked = 0u32;
    let result = unsafe {
        DwmGetWindowAttribute(
            window,
            DWMWA_CLOAKED,
            &mut cloaked as *mut u32 as *mut std::ffi::c_void,
            std::mem::size_of::<u32>() as u32,
        )
    };
    result.is_ok() && cloaked != 0
}

/// The window's class name, or `None` when the call fails or answers nothing.
///
/// `None` is distinct from an empty name on purpose: the caller has to be able to
/// tell "this window has no class" (impossible, and therefore a broken handle)
/// from "the name does not match one I know" (an ordinary application).
fn window_class(window: HWND) -> Option<String> {
    let mut buffer = [0u16; 256];
    let written = unsafe { GetClassNameW(window, &mut buffer) };
    if written <= 0 {
        return None;
    }
    Some(String::from_utf16_lossy(&buffer[..written as usize]))
}

fn advance_crossing(
    crossing: &mut rust_pill_shared::deform::CrossingDeform,
    frame: &rust_pill_shared::deform::CrossingFrame,
) -> (rust_pill_shared::deform::DeformOutput, bool) {
    let before = crossing.scales();
    let output = crossing.advance(frame);
    let changed = before != (output.scale_x, output.scale_y);
    (output, changed)
}

/// Whether a held press may still turn into a drag.
///
/// Only from the idle body. Typing, a transcript under review and assistant mode
/// all own the surface, and a drag would pull it out from under whatever is
/// waiting for an answer. GTK gates its hold tick and its slop branch on the same
/// `drag_available`, and macOS on `owns_panel`; Windows tested `assistant_active`
/// alone, so a transcript under review -- which owns the panel with no assistant
/// session open -- was the one surface the hand could still drag away.
fn drag_available(state: &PillState) -> bool {
    state.phase.get() == Phase::Idle && !state.owns_panel()
}

fn tick_long_press(state: &PillState, dt: f64) {
    if !state.long_press_active.get() {
        return;
    }

    if !drag_available(state) {
        // The pill cannot be dragged now. Two very different presses reach this.
        //
        // A press that *was* offered a drag and has since lost the offer -- a review
        // took the surface, the pill began typing -- is a gesture to refuse, and
        // dropping the hold alone is silent: nothing keeps the release from reading as
        // a click on a body the pill just declined to move. GTK says the same with its
        // cancel ring; this platform has no ring, so the flag is the whole of it.
        //
        // A press that was *never* offered a drag is the ordinary click that stops a
        // take or resumes a paused one. Refusing it here was a real regression: the
        // take starts and the phase leaves `Idle`, so any press on the recording body
        // that spans a frame tick was cancelled, while the same click between ticks
        // still reached the desktop. The press is click-only either way, so there is
        // no gesture to cancel -- nothing was refused, because nothing was offered.
        state.long_press_active.set(false);
        state.long_press_elapsed.set(0.0);
        if rust_pill_shared::refuses_the_click(state.press_arm.get()) {
            state.drag_cancelled.set(true);
        }
        return;
    }

    let elapsed = state.long_press_elapsed.get() + dt;
    state.long_press_elapsed.set(elapsed);

    let hwnd = HWND_CELL.with(Cell::get);
    // Two ways to arm, and movement is one of them. The hand that pushes the
    // pill before the hold completes is asking to move it, so the press is also
    // a drag from the moment it crosses the slop: waiting out the hold first
    // meant a press-and-drag never dragged at all, it only reset the hold.
    let moved = unsafe {
        let mut cursor = POINT::default();
        if GetCursorPos(&mut cursor).is_err() {
            // No observation is not a pointer at (0, 0). Defer arming until a
            // later tick can measure it, including the hold-to-arm path.
            return;
        }
        // Converted with the origin recorded at press time, not one read here. A
        // window that moved under a still pointer would otherwise change only the
        // right-hand side of this comparison and register as travel.
        rust_pill_shared::moved_past_drag_slop(
            (
                state.long_press_start_x.get(),
                state.long_press_start_y.get(),
            ),
            (
                cursor.x as f64 - state.long_press_origin_x.get(),
                cursor.y as f64 - state.long_press_origin_y.get(),
            ),
        )
    };

    // A press that was never offered a drag cannot acquire one by waiting or by
    // moving. The `drag_available` guard above refuses while the phase is *currently*
    // blocking, so a press that opened during a take and had the take end under it
    // would fall through to here and arm -- swallowing the click the user was making,
    // which for a body press during a take is the click that stops it. The arm records
    // what the press was offered, which is the question this asks. macOS and GTK ask it
    // in the same place; this crate was the one without it.
    if !rust_pill_shared::may_still_arm_a_drag(state.press_arm.get()) {
        return;
    }
    if moved || elapsed >= LONG_PRESS_DURATION {
        arm_drag(hwnd, state);
    }
}

/// Turn the held press into a drag.
///
/// Both ways in come through here: the still hand that completes the hold, and
/// the pushing hand that crosses the drag slop. One function means the two
/// cannot disagree about what arming a drag does.
fn arm_drag(hwnd: HWND, state: &PillState) {
    // A failed first placement must not reuse the preceding gesture's sample.
    state
        .drag_edge_contact
        .set(rust_pill_shared::boundary::EdgeContact::NONE);
    state.long_press_active.set(false);
    state.long_press_elapsed.set(0.0);
    // Enter drag mode directly (skip balloon pop for snappy interaction).
    state.dragging.set(true);
    // Re-read the application window on the next frame. The query is polled on an
    // interval, so without this the first frames of a drag are shaped by a
    // measurement up to half a second old -- the pill arrives at a window edge either
    // already pressed into it or still visibly round, at exactly the moment the user
    // is watching it move. GTK has always done this; these two never did.
    state.boundary.borrow_mut().invalidate();
    reset_monitor_topology(&mut state.last_monitor_topology.borrow_mut());
    state.parked_topology_poll.borrow_mut().invalidate();
    state.drag_cancelled.set(false);
    // A save still owed from the previous gesture belongs to a drop the user
    // has already made. Left armed, the frame loop's retry would fire during
    // this drag and store the window while it is moving -- a position nobody
    // chose. This gesture will produce its own drop.
    state.drag_save_due.set(None);
    // The previous gesture's recorded drop goes with its deadline. Left behind,
    // a destroy before this drag settles would have `write_drag_position` consume
    // it and store the place the user moved away from, not where they are.
    state.drop_record.set(None);
    // A display change while this drag is held makes the drop suspect, so the
    // guard has to know a drag is in flight before the change arrives.
    state.save_guard.borrow_mut().drag_started();
    state.drag_started_at.set(Some(drag_now()));
    // Confirm the arm with the expanding halo, on the exact frame it fires.
    state.ring.arm();
    unsafe {
        let mut cursor = POINT::default();
        let _ = GetCursorPos(&mut cursor);
        state.drag_cursor_x.set(cursor.x as f64);
        state.drag_cursor_y.set(cursor.y as f64);

        // Anchor the drag to the point the user grabbed so the pill does
        // not jump to have its centre snap under the cursor.
        let mut rect = RECT::default();
        let _ = GetWindowRect(hwnd, &mut rect);

        // Arm the shared controller with the grab point, and seed it
        // with the arm sample so a quick release still has velocity data.
        //
        // The grab is the one the press recorded, not the pointer now: arming by
        // movement happens a tick after the hand passed the slop, so measuring
        // here silently discards that travel and the pill then trails the pointer
        // by it for the whole drag. The window has also not moved since the press,
        // so the offset is in the same frame as `rect` -- unless a layout change
        // moved it under a still hand, which is exactly the case the press-time
        // origin exists to keep out of the comparison.
        // Convert the press-time grab onto the scale in force now. It is a canvas
        // point, and the canvas is rendered at the surface scale, so a `WM_DPICHANGED`
        // during the hold -- which is possible, since the arm waits for the slop or
        // the long press -- would otherwise arm the controller with an offset that
        // names a point 1.5x further from the window origin than the one the user
        // grabbed. `rebase_grab_for_scale` cannot cover this: it skips an idle
        // controller, and this one has not started yet.
        let (mut grab_x, mut grab_y) = state.drag_grab.get();
        let press_scale = state.drag_grab_scale.get();
        let now_scale = state.content_scale.get();
        if grab_x.is_finite()
            && grab_y.is_finite()
            && press_scale.is_finite()
            && press_scale > 0.0
            && now_scale > 0.0
            && (now_scale - press_scale).abs() > f64::EPSILON
        {
            let ratio = now_scale / press_scale;
            grab_x *= ratio;
            grab_y *= ratio;
        }
        let (grab_x, grab_y) = if grab_x.is_finite() && grab_y.is_finite() {
            (grab_x, grab_y)
        } else {
            (
                cursor.x as f64 - rect.left as f64,
                cursor.y as f64 - rect.top as f64,
            )
        };
        let now = drag_now();
        state.drag_motion.borrow_mut().begin_drag(
            grab_x,
            grab_y,
            rect.left as f64,
            rect.top as f64,
            now,
        );
        state
            .drag_motion
            .borrow_mut()
            .push_sample(cursor.x as f64, cursor.y as f64, now);

        // Take an OS-level pointer capture so we keep receiving mouse
        // input (and, critically, the button release) even when the
        // pointer travels outside the pill window while dragging.
        let _ = SetCapture(hwnd);
    }
}

/// Reads the pill window's screen rect and the work area of the monitor it
/// lives on, so the desktop can anchor the composer next to the real pill
/// instead of relying on OS-centred placement.
/// Where the pill is drawn inside its window, as (offset, size).
///
/// This is the same placement the renderer uses -- the drawing canvas, the
/// content offset and the animated pill position -- so every consumer that has to
/// reason about the *visible* pill (reconciliation, the clamps) is talking about
/// the same rectangle the user sees.
fn live_pill_footprint(state: &PillState) -> ((f64, f64), (f64, f64)) {
    let (px, py, pw, ph) =
        draw::pill_position(state, state.draw_width.get(), state.draw_height.get());
    let (cox, coy) = state.content_offset();
    // Returned in window pixels, because every caller adds it to a window rect or
    // an origin that is already in window pixels. The canvas is mapped onto the
    // surface after a scale change, so an unscaled footprint would name a spot
    // inside a bitmap the window no longer has.
    let scale = state.content_scale.get();
    let scale = if scale > 0.0 { scale } else { 1.0 };
    (
        ((cox + px) * scale, (coy + py) * scale),
        (pw * scale, ph * scale),
    )
}

/// The window's current top-left origin.
///
/// The saved position is a window origin, so this is what a system-driven move
/// has to be compared against -- comparing the pill's *drawn* centre would treat
/// every resting frame as a move.
fn current_pill_origin(hwnd: HWND) -> (i32, i32) {
    let mut wr = RECT::default();
    // SAFETY: a null or stale HWND leaves `wr` at its default; the caller only
    // compares the result against the saved origin.
    unsafe {
        let _ = GetWindowRect(hwnd, &mut wr);
    }
    (wr.left, wr.top)
}

fn current_pill_geometry(hwnd: HWND) -> (Rect, Option<Rect>) {
    unsafe {
        let mut wr = RECT::default();
        let _ = GetWindowRect(hwnd, &mut wr);
        let rect = Rect {
            x: wr.left as f64,
            y: wr.top as f64,
            width: (wr.right - wr.left) as f64,
            height: (wr.bottom - wr.top) as f64,
        };
        let monitor = {
            let mon = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
            query_monitor_info(mon).map(|info| Rect {
                x: info.rcWork.left as f64,
                y: info.rcWork.top as f64,
                width: (info.rcWork.right - info.rcWork.left) as f64,
                height: (info.rcWork.bottom - info.rcWork.top) as f64,
            })
        };
        (rect, monitor)
    }
}

/// The work area of the display a point lands on, in the same space as
/// `current_pill_geometry`'s monitor.
///
/// `monitor_geometry_at` answers with the full monitor rect, which is the right
/// space for drawing and the wrong one for a saved record: restore clamps into
/// work areas, so a record written with a full monitor rect stops matching its
/// display on the next launch. `MONITOR_DEFAULTTONEAREST` rather than `NULL`
/// because this is asked about a place the pill genuinely is, and a point on a
/// shared edge rounds to one side or the other.
/// The monitor that owns a point, or the nearest one.
///
/// The single resolution a report reads, so its work area and its display token
/// cannot come from two different panels.
fn monitor_for_point(point: (f64, f64)) -> Option<HMONITOR> {
    if !point.0.is_finite() || !point.1.is_finite() {
        return None;
    }
    let monitor = unsafe {
        MonitorFromPoint(
            POINT {
                x: point.0.round() as i32,
                y: point.1.round() as i32,
            },
            MONITOR_DEFAULTTONEAREST,
        )
    };
    // The same null test `query_monitor_info` uses, so the two cannot disagree
    // about what "no monitor" is.
    (monitor != HMONITOR::default()).then_some(monitor)
}

/// Cancel without saving the old drop. Clear gesture flags before releasing
/// capture: ReleaseCapture can synchronously re-enter WM_CAPTURECHANGED.
fn cancel_drag_gesture(hwnd: HWND, state: &PillState) {
    state.long_press_active.set(false);
    state.long_press_elapsed.set(0.0);
    state.pointer_down.set(false);
    // Consume a later button-up from the cancelled press without clicking.
    state.drag_cancelled.set(true);
    let _ = end_drag(hwnd, state, false);
    // end_drag also runs when idle; cancel an already-running settle too.
    state.drag_motion.borrow_mut().reset();
    // A gesture that was cancelled rather than dropped must stop owning the
    // window. Left armed after a layout change, the hold has no end time and
    // every later placement is refused.
    state.save_guard.borrow_mut().drag_cancelled();
    // The pressure sample belongs to the gesture too. It is the pointer's request
    // measured before the clamp, kept because the applied origin saturates at the
    // resting line and cannot report a press -- but nothing else writes it, and no
    // settle frame runs to replace it once the gesture is cancelled. Left standing,
    // `tick_crossing` keeps preferring it to the applied rectangle and hands the new
    // position a press that was measured somewhere else.
    state
        .drag_edge_contact
        .set(rust_pill_shared::boundary::EdgeContact::NONE);
}

/// Terminate an in-progress drag, persist the drop position and release the
/// pointer capture. Safe to call when no drag is active.
///
/// Every drag must end through this function so the capture is always
/// released — a leaked capture would swallow mouse input system-wide.
/// Refuses an eligible press whose drag offer was lost while the hold ran, so its
/// release is not classified as a body click. An originally click-only press stays
/// valid, including the click that stops a take. Must run while `pointer_down` is
/// still set, because that is what marks the press as held.
fn refuse_lost_drag_offer(state: &PillState) {
    if state.pointer_down.get()
        && !state.dragging.get()
        && rust_pill_shared::refuses_the_click(state.press_arm.get())
        && !drag_available(state)
    {
        state.drag_cancelled.set(true);
    }
}

fn end_drag(hwnd: HWND, state: &PillState, persist_position: bool) -> bool {
    // A pending eligible press can lose its drag offer between the last tick
    // and the button-up or capture backstop. The backstops that clear
    // `pointer_down` first call this too, so the refusal is not skipped there.
    refuse_lost_drag_offer(state);
    let was_dragging = state.dragging.get();
    // Recorded before anything clears it. The frame tick's release backstop can reach
    // here before the queued `WM_LBUTTONUP` is dispatched, and that message would then
    // read `dragging` as false for a hold the user made as a drag and dispatch a body
    // click at the end of it. macOS keeps the same latch for the same reason.
    // ReleaseCapture can synchronously re-enter through WM_CAPTURECHANGED,
    // after this invocation has cleared `dragging`. Keep the first decision
    // until the queued release or a new press consumes it.
    if !state.release_decided.get() {
        state.release_was_dragging.set(was_dragging);
        state.release_decided.set(true);
    }

    if was_dragging {
        if persist_position {
            // The drop point persists when the release settle finishes (the
            // frame loop calls persist_drag_position on the settled frame),
            // so the saved position always matches where the pill landed.
            state.drag_motion.borrow_mut().end_drag(drag_now());
        } else {
            state.drag_motion.borrow_mut().reset();
        }
    }

    state.dragging.set(false);

    // The edge pressure the held drag was showing belongs to the gesture that
    // just ended. Only a drag frame writes this sample, so once the drag is over
    // nothing refills it -- and the settle frames that follow do not replace it.
    // Left behind, the pill kept denting against an edge the hand had already
    // let go of, which is most visible on a drop into the taskbar.
    state
        .drag_edge_contact
        .set(rust_pill_shared::boundary::EdgeContact::NONE);

    // Release the capture whenever this window still owns it, even if the
    // drag flag was already cleared, so we can never strand it.
    unsafe {
        if GetCapture() == hwnd {
            let _ = ReleaseCapture();
        }
    }

    // A release can land off the body, and no WM_MOUSEMOVE follows to replace
    // the size-all cursor the held drag was showing. Hand the cursor back when
    // the pointer is off the pill; over the body the next move re-arms it, so
    // this only corrects the case that has no next move.
    unsafe {
        let mut point = POINT::default();
        let _ = GetCursorPos(&mut point);
        // `GetCursorPos` answers in screen space and `pointer_to_canvas` only
        // undoes the content scale, so the window origin has to come off first.
        // Without it the hit test is offset by wherever the pill happens to sit,
        // and a pill away from the screen origin leaves the arrow up over its own
        // body until the next move corrects it.
        let _ = ScreenToClient(hwnd, &mut point);
        // `cursor_at` undoes the content scale itself, so this hands it client
        // coordinates and nothing else. Converting here first scaled them twice:
        // at 0.5 the hit test saw a client x of 100 as canvas x 400, which put
        // the release over whatever control happened to sit there and named the
        // wrong cursor until the next mouse event corrected it. The
        // `WM_SETCURSOR` path already passes `point` straight through.
        // The general selector, not just "arrow unless on the body": a drag that ends
        // over an open style selector used to leave the arrow over a control whose own
        // cursor is the hand.
        //
        // The held arm cannot claim this. `pointer_down` is still true at this point --
        // `on_wm_lbuttonup` clears it after `end_drag` returns, and the capture-changed
        // and frame-tick paths call `end_drag` while the button is genuinely still down.
        // So `cursor_at`'s held arm is asked explicitly here instead of being assumed
        // away: this call is the release, and the hand opens either way.
        let cursor = cursor_at_released(state, point.x as f64, point.y as f64);
        SetCursor(LoadCursorW(None, cursor).ok());
    }

    was_dragging
}

/// Persists the position the pill settled at after a drag: stores the live
/// window origin (not the cursor) and tells the desktop, so the saved point
/// matches the parked pill exactly.
fn persist_drag_position(hwnd: HWND, state: &PillState) {
    // Consumed here so a later destroy cannot store it a second time.
    state.pending_drag_position.set(false);
    let now = drag_now();
    // The drop is recorded once per gesture. Retries must not come through this
    // function: `drag_ended` is what starts the drag hold, so a retry calling it
    // would push the hold's start forward every frame and nothing would save.
    state.save_guard.borrow_mut().drag_ended(now);
    write_drag_position(hwnd, state, now);
}

/// Write a drop the guard has allowed, without re-recording when it landed.
///
/// The retry path: it only asks whether the holds have passed, against the drop
/// time recorded by the actual release.
fn write_drag_position(hwnd: HWND, state: &PillState, now: f64) {
    // Read before the save is attempted: a successful save clears it.
    let due = state.save_guard.borrow().save_due_at(now);
    if !state.save_guard.borrow().allows_save(now) {
        // The layout changed under this drag, so the frame it ended on is one the
        // system chose, not the user. Storing it would replace the position the
        // user actually picked with the one Windows improvised during the
        // display change, and there is no way to tell them apart afterwards.
        //
        // The drop itself is the user's, though, and it is reported exactly once.
        // Parking the deadline keeps it rather than discarding it: without this
        // the pill reopens wherever it sat before the user moved it.
        state.drag_save_due.set(due);
        return;
    }
    // Leave the pill where it was dropped instead of snapping back.
    store_recorded_drop(hwnd, state);
}

/// Snapshot everything a drop has to report, resolved from one point at one
/// instant.
///
/// Called at the settle, when the origin is the one the user released at. A
/// single `monitor_for_point` answers the work area and the token, so the record
/// cannot name one panel and carry another's geometry.
fn drop_record_at(origin: (i32, i32), window: (f64, f64), state: &PillState) -> DropRecord {
    let (offset, size) = live_pill_footprint(state);
    let centre = visible_pill_centre((origin.0 as f64, origin.1 as f64), (offset, size));
    let monitor_handle = monitor_for_point(centre);
    DropRecord {
        x: origin.0,
        y: origin.1,
        width: window.0,
        height: window.1,
        work_area: monitor_handle.and_then(query_monitor_info).map(|info| {
            rust_pill_shared::edge::MonitorRect::without_id(
                info.rcWork.left as f64,
                info.rcWork.top as f64,
                (info.rcWork.right - info.rcWork.left) as f64,
                (info.rcWork.bottom - info.rcWork.top) as f64,
            )
        }),
        display_id: monitor_handle.and_then(monitor_display_id),
    }
}

/// Fill in the panel under a recorded drop that lost its own.
///
/// `drop_record_at` takes the work area and the token from one lookup, and a
/// display that disconnects between the two calls leaves both empty. The origin
/// and size are still the user's, so resolving them again completes the record
/// rather than discarding a drop that is reported exactly once.
fn complete_drop_record(record: DropRecord, state: &PillState) -> Option<DropRecord> {
    if record.work_area.is_some() {
        return Some(record);
    }
    let (offset, size) = live_pill_footprint(state);
    let centre = visible_pill_centre((record.x as f64, record.y as f64), (offset, size));
    let monitor_handle = monitor_for_point(centre);
    let work_area = monitor_handle.and_then(query_monitor_info).map(|info| {
        rust_pill_shared::edge::MonitorRect::without_id(
            info.rcWork.left as f64,
            info.rcWork.top as f64,
            (info.rcWork.right - info.rcWork.left) as f64,
            (info.rcWork.bottom - info.rcWork.top) as f64,
        )
    })?;
    Some(DropRecord {
        work_area: Some(work_area),
        display_id: monitor_handle.and_then(monitor_display_id),
        ..record
    })
}

/// Store the recorded drop and publish it, without consulting the save guard.
///
/// Shared by the guarded writer and the shutdown writer, so the two cannot
/// disagree about what a stored drop is. The recorded origin wins over the live
/// rect: between the drop and this call the window can be moved by things that
/// are not the user -- settling, reconciliation, a restore of the old position --
/// and the saved point must be the one they released at.
fn store_recorded_drop(hwnd: HWND, state: &PillState) {
    // `drop_record` is consumed here so a later gesture cannot inherit a stale one.
    // A shutdown that arrives before the settle has no record, and then the live
    // rect is the only origin left to store.
    let record = state.drop_record.take().unwrap_or_else(|| {
        let mut rect = RECT::default();
        unsafe {
            let _ = GetWindowRect(hwnd, &mut rect);
        }
        drop_record_at(
            (rect.left, rect.top),
            (
                (rect.right - rect.left) as f64,
                (rect.bottom - rect.top) as f64,
            ),
            state,
        )
    });
    // A panel that went away between `monitor_for_point` and `GetMonitorInfoW`
    // leaves the record with an origin and no work area, and a report without one
    // cannot be stored. Completing the record from its own origin keeps the drop
    // the user made instead of spending it, and the frame loop comes back for it.
    let Some(record) = complete_drop_record(record, state) else {
        state.drop_record.set(Some(record));
        state
            .drag_save_due
            .set(Some(drag_now() + DROP_RETRY_SECONDS));
        return;
    };
    let origin = (record.x, record.y);
    state.saved_x.set(origin.0);
    state.saved_y.set(origin.1);
    state.has_saved_position.set(true);
    // The pending drop has been recorded, so no retry is owed.
    state.drag_save_due.set(None);
    // The whole report comes from the record captured at the settle, not from the
    // live window and not from a fresh monitor lookup. Restoration pairs the
    // rectangle with the work area it is clamped into, so a rectangle from one
    // display and a work area from another is worse than either alone. Between the
    // drop and this call a display can go away, and then `monitor_for_point`
    // resolves the recorded point to a survivor: the report would put the departed
    // display's origin beside the survivor's area and token, and the next launch
    // would find an exact match for that token and clamp the old origin instead of
    // carrying the relative place over from the panel that went away.
    let display_id = record.display_id;
    state.saved_display_id.set(display_id);
    let monitor = record.work_area.map(|area| Rect {
        x: area.x,
        y: area.y,
        width: area.width,
        height: area.height,
    });
    if let Some(area) = record.work_area {
        state.saved_work_area.set(area);
    }
    // The size comes from the same record as the origin. A DPI change between
    // the drop and this write resizes the live window, and the pair would then
    // describe a window the user never released: restore computes the saved
    // footprint fraction from the stored size, so a post-drop size moves the
    // pill's own edge relative to the work area it is restored into.
    let reported = Rect {
        x: origin.0 as f64,
        y: origin.1 as f64,
        width: record.width,
        height: record.height,
    };
    ipc::send(&OutMessage::PositionChanged {
        report: rust_pill_shared::restore::PositionReport::new(
            true,
            Some(reported),
            monitor,
            display_id,
        ),
    });
}

/// Write the drop without asking the save guard, for a process that is ending.
///
/// Every other save consults the guard, because a layout change can make the
/// frame the window happens to be on something the user did not choose. At
/// `WM_DESTROY` there is no later frame to prefer and no retry to park: refusing
/// here does not avoid a bad record, it only guarantees a missing one. The pill's
/// last position is worth more than the exactness of the frame it was read on.
///
/// The recorded drop still wins over the live rect, guard or no guard: the window
/// can have been moved by reconciliation since the user released it, and storing
/// that move as the user's choice is wrong whether the process is ending or not.
fn write_drag_position_unchecked(hwnd: HWND, state: &PillState) {
    store_recorded_drop(hwnd, state);
}

/// Fallback release detection.
///
/// A capture can be lost without us seeing `WM_LBUTTONUP` (for example when
/// another process steals it, or the session locks). Polling the real button
/// state each tick guarantees a released button can never leave the pill stuck
/// to the cursor — the exact "pill keeps moving after I let go" failure.
fn tick_drag_release_fallback(hwnd: HWND, state: &PillState) {
    if !state.dragging.get() && !state.long_press_active.get() && !state.pointer_down.get() {
        return;
    }

    // The high-order bit marks "currently down"; matches the convention used by
    // the Tauri-side Windows input helpers.
    //
    // GetAsyncKeyState reports the PHYSICAL button, ignoring the SM_SWAPBUTTON
    // remap, so poll the physical key that the (possibly swapped) primary
    // button maps to; otherwise a swapped-button user would see the fallback
    // cancel the gesture on its first tick.
    let primary = if unsafe { GetSystemMetrics(SM_SWAPBUTTON) } != 0 {
        VK_RBUTTON
    } else {
        VK_LBUTTON
    };
    let button_down = unsafe { GetAsyncKeyState(primary.0 as i32) < 0 };
    if button_down {
        return;
    }

    // The physical button is up, so any gesture in flight is finished. This is
    // also the backstop that releases the hover pin if a release event is lost.
    //
    // `press_began_on_body` is deliberately left standing. It names the press, not the
    // hover pin, and the release message that may still be queued behind this tick is
    // what consumes it -- clearing it here is exactly the bug it exists to prevent.
    state.long_press_active.set(false);
    state.long_press_elapsed.set(0.0);
    refuse_lost_drag_offer(state);
    state.pointer_down.set(false);
    let _ = end_drag(hwnd, state, true);
    // Recompute hover against the real cursor position, so a gesture that ended
    // without a release event does not leave the pill pinned expanded.
    check_hover(hwnd, state);
}

/// Advances the drag affordances, the long-press ring and the hold tail for
/// one frame. The policy lives in `rust_pill_shared` so the three platform
/// renderers cannot drift apart.
fn tick_hold_and_ring(state: &PillState, dt: f64) {
    rust_pill_shared::RingHost::tick_hold_and_ring(state, dt);
}

// ── Native text input overlay ────────────────────────────────────────

const ES_AUTOHSCROLL: u32 = 0x0080;
const EN_CHANGE_NOTIFICATION: u16 = 0x0300;
const EM_SETMARGINS: u32 = 0x00D3;
const EM_GETSEL: u32 = 0x00B0;
const EM_SETSEL: u32 = 0x00B1;
const EM_REPLACESEL: u32 = 0x00C2;
const EC_LEFTMARGIN: u32 = 1;
const EC_RIGHTMARGIN: u32 = 2;
const EDIT_COLOR_KEY: u32 = 0x00010001; // RGB(1,0,1) - unique color for transparency
const EDIT_TEXT_COLOR: u32 = 0x00E8E8E8; // RGB(232, 232, 232)

fn create_edit_overlay(hinstance: HMODULE, main_hwnd: HWND) {
    unsafe {
        let brush = CreateSolidBrush(COLORREF(EDIT_COLOR_KEY));
        EDIT_BG_BRUSH.with(|b| b.set(brush));

        let class_name = w!("MausVoiceInput");
        let wc = WNDCLASSEXW {
            cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
            lpfnWndProc: Some(edit_container_proc),
            hInstance: hinstance.into(),
            lpszClassName: class_name,
            hbrBackground: brush,
            ..Default::default()
        };
        RegisterClassExW(&wc);

        let container = CreateWindowExW(
            WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_LAYERED,
            class_name,
            w!(""),
            WS_POPUP | WS_CLIPCHILDREN,
            0,
            0,
            400,
            PANEL_INPUT_HEIGHT as i32,
            Some(main_hwnd),
            None,
            Some(hinstance.into()),
            None,
        )
        .unwrap();

        let edit = CreateWindowExW(
            WS_EX_LEFT,
            w!("EDIT"),
            w!(""),
            WINDOW_STYLE(WS_CHILD.0 | WS_VISIBLE.0 | ES_AUTOHSCROLL),
            0,
            0,
            400,
            PANEL_INPUT_HEIGHT as i32,
            Some(container),
            None,
            Some(hinstance.into()),
            None,
        )
        .unwrap();

        // Always use the embedded Satoshi face for the type-mode editor.
        crate::font::install_embedded_satoshi();
        let mut lf = LOGFONTW::default();
        let face: Vec<u16> = "Satoshi".encode_utf16().collect();
        let n = face.len().min(lf.lfFaceName.len());
        lf.lfFaceName[..n].copy_from_slice(&face[..n]);
        lf.lfHeight = -18;
        lf.lfWeight = 500; // Medium
        let font = CreateFontIndirectW(&lf);
        SendMessageW(
            edit,
            WM_SETFONT,
            Some(WPARAM(font.0 as usize)),
            Some(LPARAM(1)),
        );

        // Set internal margins
        let margins = (8u32 as isize) | ((8u32 as isize) << 16);
        SendMessageW(
            edit,
            EM_SETMARGINS,
            Some(WPARAM((EC_LEFTMARGIN | EC_RIGHTMARGIN) as usize)),
            Some(LPARAM(margins)),
        );

        EDIT_CONTAINER.with(|c| c.set(container));
        EDIT_HWND.with(|e| e.set(edit));
    }
}

unsafe extern "system" fn edit_container_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match msg {
        WM_CTLCOLOREDIT => {
            let hdc = HDC(wparam.0 as *mut std::ffi::c_void);
            SetTextColor(hdc, COLORREF(EDIT_TEXT_COLOR));
            SetBkMode(hdc, TRANSPARENT);
            let brush = EDIT_BG_BRUSH.with(Cell::get);
            LRESULT(brush.0 as isize)
        }
        WM_COMMAND => {
            let notification = ((wparam.0 >> 16) & 0xFFFF) as u16;
            if notification == EN_CHANGE_NOTIFICATION {
                // Sync native Edit text → state.entry_text
                let text = get_edit_text();
                STATE.with(|s| {
                    if let Some(ref state) = *s.borrow() {
                        if edit_input_is_current(state) {
                            *state.entry_text.borrow_mut() = text;
                        }
                    }
                });
            }
            LRESULT(0)
        }
        _ => DefWindowProcW(hwnd, msg, wparam, lparam),
    }
}

/// Queued editor input belongs to the current frame only after its text was loaded
/// and the native editor was positioned successfully.
fn edit_input_is_current(state: &PillState) -> bool {
    state.presented_entry_is_current()
        && state
            .presented_owner
            .borrow()
            .owns_editor(true, TYPING_ACTIVE.with(Cell::get))
}

/// Intercepts messages for the Edit control before TranslateMessage/DispatchMessage.
/// Returns true if the message was consumed and should not be dispatched.
fn handle_edit_message(msg: &MSG) -> bool {
    let edit = EDIT_HWND.with(Cell::get);
    if msg.hwnd != edit {
        return false;
    }
    if matches!(
        msg.message,
        WM_KEYDOWN | WM_CHAR | WM_PASTE | WM_CUT | WM_CLEAR | WM_UNDO
    ) && !STATE.with(|s| s.borrow().as_ref().is_some_and(edit_input_is_current))
    {
        return true;
    }

    match msg.message {
        WM_KEYDOWN => {
            let ctrl = unsafe { (GetKeyState(VK_CONTROL.0 as i32) as u16 & 0x8000) != 0 };

            if msg.wParam.0 == VK_RETURN.0 as usize {
                // Enter submits: an insert decision while a transcript is under
                // review, a message to the assistant otherwise. Nothing was
                // sent when the entry holds only blanks, so the text has to
                // stay put instead of being wiped for no result.
                let sent = STATE.with(|s| match *s.borrow() {
                    Some(ref state) => input::submit_entry(state),
                    None => false,
                });
                if sent {
                    clear_edit_control();
                }
                return true;
            } else if msg.wParam.0 == VK_ESCAPE.0 as usize {
                // Escape while a transcript is under review is a cancel
                // decision: the desktop is waiting for an answer.
                let review_id = STATE.with(|s| {
                    s.borrow()
                        .as_ref()
                        .and_then(|state| state.pending_review_id())
                });
                match review_id {
                    Some(review_id) => {
                        let _ = input::send_review_decision(&review_id, "cancel", None);
                    }
                    None => {
                        let _ = ipc::send(&OutMessage::AssistantClose);
                    }
                }
                return true;
            } else if ctrl && msg.wParam.0 == 'A' as usize {
                // Select all
                unsafe {
                    SendMessageW(edit, EM_SETSEL, Some(WPARAM(0)), Some(LPARAM(-1)));
                }
                return true;
            } else if ctrl && msg.wParam.0 == VK_BACK.0 as usize {
                ctrl_backspace(edit);
                return true;
            }
            false
        }
        _ => false,
    }
}

fn ctrl_backspace(edit: HWND) {
    unsafe {
        // Get caret position from return value: LOWORD=start, HIWORD=end
        let result = SendMessageW(edit, EM_GETSEL, None, None);
        let caret = ((result.0 >> 16) & 0xFFFF) as usize;
        if caret == 0 {
            return;
        }

        // Get text as UTF-16
        let len = GetWindowTextLengthW(edit);
        if len == 0 {
            return;
        }
        let mut buf = vec![0u16; (len + 1) as usize];
        GetWindowTextW(edit, &mut buf);

        let mut pos = caret.min(len as usize);

        // Skip whitespace backwards
        while pos > 0 && (buf[pos - 1] == b' ' as u16 || buf[pos - 1] == b'\t' as u16) {
            pos -= 1;
        }
        // Skip non-whitespace backwards
        while pos > 0 && buf[pos - 1] != b' ' as u16 && buf[pos - 1] != b'\t' as u16 {
            pos -= 1;
        }

        // Select from word start to caret and replace with empty
        SendMessageW(
            edit,
            EM_SETSEL,
            Some(WPARAM(pos)),
            Some(LPARAM(caret as isize)),
        );
        let empty: [u16; 1] = [0];
        SendMessageW(
            edit,
            EM_REPLACESEL,
            Some(WPARAM(1)),
            Some(LPARAM(empty.as_ptr() as isize)),
        );
    }
}

fn update_edit_overlay(main_hwnd: HWND, state: &PillState) {
    let container = EDIT_CONTAINER.with(Cell::get);
    let edit = EDIT_HWND.with(Cell::get);

    // The native editor is a separate window. A new review may have arrived
    // while the bitmap upload failed; exposing that review's text over the old
    // bitmap would let the user edit or submit an owner they have not seen.
    let layout = state.presented_edit_layout.get();
    if !state.presented_entry_is_current() || layout.is_none() {
        invalidate_edit_control();
        return;
    }
    let layout = layout.expect("checked above");
    let mut win_rect = RECT::default();
    if unsafe { GetWindowRect(main_hwnd, &mut win_rect) }.is_err() {
        invalidate_edit_control();
        return;
    }
    let generation = state
        .presented_owner
        .borrow()
        .presented()
        .expect("current owner");
    let activate = TYPING_ACTIVE.with(|active| active.get() != Some(generation));
    if activate {
        // Do not replace the Edit contents until its owner is actually presented.
        let text = state.entry_text.borrow().clone();
        if !set_edit_text(&text) {
            invalidate_edit_control();
            return;
        }
    }

    let positioned = unsafe {
        SetLayeredWindowAttributes(
            container,
            COLORREF(EDIT_COLOR_KEY),
            layout.alpha,
            LWA_COLORKEY | LWA_ALPHA,
        )
        .is_ok()
            && SetWindowPos(
                container,
                None,
                (win_rect.left as f64 + layout.x) as i32,
                (win_rect.top as f64 + layout.y) as i32,
                layout.width as i32,
                layout.height as i32,
                SWP_NOZORDER | SWP_NOACTIVATE | SWP_SHOWWINDOW,
            )
            .is_ok()
            && SetWindowPos(
                edit,
                None,
                0,
                0,
                layout.width as i32,
                layout.height as i32,
                SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOMOVE,
            )
            .is_ok()
    };
    if !positioned {
        invalidate_edit_control();
        return;
    }
    TYPING_ACTIVE.with(|active| active.set(Some(generation)));
    if activate {
        focus_edit_control();
    }

    // If an accepted send cleared the model, clear its native editor too.
    let state_text = state.entry_text.borrow().clone();
    if state_text.is_empty() && !get_edit_text().is_empty() {
        clear_edit_control();
    }
}

fn get_edit_text() -> String {
    let edit = EDIT_HWND.with(Cell::get);
    unsafe {
        let len = GetWindowTextLengthW(edit);
        if len == 0 {
            return String::new();
        }
        let mut buf = vec![0u16; (len + 1) as usize];
        GetWindowTextW(edit, &mut buf);
        String::from_utf16_lossy(&buf[..len as usize])
    }
}

fn set_edit_text(text: &str) -> bool {
    let edit = EDIT_HWND.with(Cell::get);
    let wide: Vec<u16> = text.encode_utf16().chain(std::iter::once(0)).collect();
    unsafe { SetWindowTextW(edit, PCWSTR(wide.as_ptr())).is_ok() }
}

fn invalidate_edit_control() {
    TYPING_ACTIVE.with(|active| active.set(None));
    let container = EDIT_CONTAINER.with(Cell::get);
    unsafe {
        if IsWindowVisible(container).as_bool() {
            let _ = ShowWindow(container, SW_HIDE);
        }
    }
}

pub(crate) fn clear_edit_control() {
    if !set_edit_text("") {
        invalidate_edit_control();
    }
}

pub(crate) fn focus_edit_control() {
    let container = EDIT_CONTAINER.with(Cell::get);
    let edit = EDIT_HWND.with(Cell::get);
    unsafe {
        let _ = SetForegroundWindow(container);
        let _ = SetFocus(Some(edit));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replacement_review_waits_for_the_frame_and_editor_that_own_it() {
        use crate::state::PresentedEditLayout;
        let snapshot = |id: &str, text: &str| InMessage::AssistantState {
            active: false,
            input_mode: "voice".into(),
            compact: false,
            conversation_id: None,
            user_prompt: None,
            messages: Vec::new(),
            streaming: None,
            permissions: Vec::new(),
            review: Some(Box::new(crate::ipc::PillReview {
                id: id.into(),
                text: text.into(),
                edit_label: None,
                insert_label: None,
                copy_label: None,
                cancel_label: None,
                hint: None,
            })),
        };
        let state = initial_state(None, None, None, None);
        let first = PresentedEditLayout {
            x: 10.0,
            y: 20.0,
            width: 100.0,
            height: 30.0,
            alpha: 100,
        };
        let second = PresentedEditLayout {
            x: 40.0,
            y: 50.0,
            width: 120.0,
            height: 25.0,
            alpha: 200,
        };
        on_assistant_state(&state, snapshot("a", "original"));
        state.presented_owner.borrow_mut().stage();
        state.staged_edit_layout.set(Some(first));
        draw::publish_staged_regions(&state);
        assert!(state.presented_entry_is_current());
        TYPING_ACTIVE.with(|active| active.set(None));
        assert!(
            !edit_input_is_current(&state),
            "an unloaded editor must refuse queued input"
        );
        let generation = state.presented_owner.borrow().presented();
        TYPING_ACTIVE.with(|active| active.set(generation));
        assert!(
            edit_input_is_current(&state),
            "the loaded current editor accepts input"
        );
        TYPING_ACTIVE.with(|active| active.set(None));
        assert!(
            !edit_input_is_current(&state),
            "a hidden editor must refuse queued input"
        );
        TYPING_ACTIVE.with(|active| active.set(generation));
        *state.entry_text.borrow_mut() = "edited".into();
        on_assistant_state(&state, snapshot("a", "original"));
        assert!(
            state.presented_entry_is_current(),
            "same owner keeps the accepted frame"
        );
        assert_eq!(state.entry_text.borrow().as_str(), "edited");

        on_assistant_state(&state, snapshot("b", "replacement"));
        assert!(
            !edit_input_is_current(&state),
            "a stale editor must refuse input"
        );
        state.presented_owner.borrow_mut().stage();
        state.staged_edit_layout.set(Some(second)); // rejected upload
        assert!(!state.presented_entry_is_current());
        assert_eq!(state.presented_edit_layout.get(), Some(first));
        assert_eq!(state.entry_text.borrow().as_str(), "replacement");
        draw::publish_staged_regions(&state);
        assert!(state.presented_entry_is_current());
        assert_eq!(state.presented_edit_layout.get(), Some(second));

        // An identifier returning before it is painted is a new generation.
        on_assistant_state(&state, snapshot("a", "again"));
        assert!(!state.presented_entry_is_current());
    }

    /// A surface that never followed a scale change keeps the mapping at 1.0, so
    /// the pointer, the footprint and the renderer stay exactly as they were.
    #[test]
    fn an_unscaled_pill_maps_the_pointer_unchanged() {
        let state = initial_state(None, None, None, None);
        assert_eq!(state.content_scale.get(), 1.0);
        assert_eq!(state.hit_pointer_to_canvas(120.0, 240.0), (120.0, 240.0));
        assert_eq!(state.canvas_to_window(120.0, 240.0), (120.0, 240.0));
    }

    /// After a scale change the canvas is drawn onto a smaller surface, so a
    /// pointer position and the footprint both have to take the same factor. If
    /// they did not, a click would land where the pill is not drawn and the
    /// published geometry would name a spot the window does not have.
    #[test]
    fn a_scaled_pill_maps_the_pointer_and_footprint_together() {
        let state = initial_state(None, None, None, None);
        state.content_scale.set(0.5);
        state
            .hit_mapping
            .borrow_mut()
            .stage(rust_pill_shared::surface::HitMapping::new(
                0.5,
                state.content_offset(),
            ));
        state.hit_mapping.borrow_mut().publish();

        let (x, y) = state.hit_pointer_to_canvas(100.0, 200.0);
        assert_eq!((x, y), (200.0, 400.0));
        let (x, y) = state.canvas_to_window(200.0, 400.0);
        assert_eq!((x, y), (100.0, 200.0));

        let (offset, size) = live_pill_footprint(&state);
        let (unscaled_offset, unscaled_size) = {
            let (px, py, pw, ph) =
                draw::pill_position(&state, state.draw_width.get(), state.draw_height.get());
            let (cox, coy) = state.content_offset();
            ((cox + px, coy + py), (pw, ph))
        };
        assert!((offset.0 - unscaled_offset.0 * 0.5).abs() < 1e-9);
        assert!((offset.1 - unscaled_offset.1 * 0.5).abs() < 1e-9);
        assert!((size.0 - unscaled_size.0 * 0.5).abs() < 1e-9);
        assert!((size.1 - unscaled_size.1 * 0.5).abs() < 1e-9);
    }

    /// The press path splits its units: the hit test is laid out on the fixed
    /// canvas, while the long-press distance check adds the stored press point to
    /// the window origin. A scaled surface makes those two different numbers, so
    /// each has to take the mapping its consumer expects.
    #[test]
    fn a_press_hit_tests_on_the_canvas_and_stores_window_pixels() {
        let state = initial_state(None, None, None, None);
        state.content_scale.set(0.5);
        state
            .hit_mapping
            .borrow_mut()
            .stage(rust_pill_shared::surface::HitMapping::new(
                0.5,
                state.content_offset(),
            ));
        state.hit_mapping.borrow_mut().publish();

        let (press_x, press_y) = (100.0, 200.0);
        let (canvas_x, canvas_y) = state.hit_pointer_to_canvas(press_x, press_y);
        assert_eq!((canvas_x, canvas_y), (200.0, 400.0));

        // The stored point must round-trip back to the window pixel the press
        // arrived on, because `tick_long_press` adds it to the window origin and
        // compares against the cursor in screen coordinates.
        let (back_x, back_y) = state.canvas_to_window(canvas_x, canvas_y);
        assert!((back_x - press_x).abs() < 1e-9);
        assert!((back_y - press_y).abs() < 1e-9);

        // Storing the canvas point instead would name a spot twice as far from the
        // origin, and the press would look like a drag on the first tick.
        assert!(
            (canvas_y - press_y).abs() > 1.0,
            "the two spaces must differ, or this test cannot catch the mix-up"
        );
    }

    /// The two clamps have to agree for a freshly created pill.
    ///
    /// `window_clamp_bounds_for_size` is used before any frame has run, from the
    /// restore path; `window_clamp_bounds` is what every later cursor tick uses.
    /// If they disagree at rest, the first tick nudges a pill that was just
    /// restored to where the user left it -- a saved position that survives a
    /// restart but not the following 60 ms.
    #[test]
    fn both_clamps_agree_for_a_pill_at_rest() {
        let state = initial_state(None, None, None, None);
        let work = MonitorRect::without_id(0.0, 0.0, 1920.0, 1080.0);
        let win_w = WINDOW_W_TYPING;
        let win_h =
            WINDOW_H_TYPING + rust_pill_shared::placement::below_slot_extra(TOOLTIP_HEIGHT) as i32;

        let at_rest = window_clamp_bounds_for_size(work, win_w as f64, win_h as f64);
        let wa = RECT {
            left: work.x as i32,
            top: work.y as i32,
            right: work.right() as i32,
            bottom: work.bottom() as i32,
        };
        let after_a_frame = window_clamp_bounds(&state, wa, win_w, win_h);

        // Compared per edge so a failure names which one drifted.
        assert_eq!(at_rest.min_x, after_a_frame.min_x, "left edge");
        assert_eq!(at_rest.min_y, after_a_frame.min_y, "top edge");
        assert_eq!(at_rest.max_x, after_a_frame.max_x, "right edge");
        assert_eq!(at_rest.max_y, after_a_frame.max_y, "bottom edge");

        // A pill at rest is its collapsed footprint, not the window: the clamp
        // follows the visible pill, so the two must not have converged on
        // "some value" that happens to be equal because both ignore the inset.
        assert!(
            after_a_frame.max_y < work.bottom(),
            "the clamp ignores the collapsed bottom inset, so a restored pill \
             is allowed to sit off the resting spot"
        );
    }

    #[test]
    fn clearing_crossing_deformation_requests_the_final_repaint() {
        use rust_pill_shared::deform::{CrossingDeform, CrossingFrame};
        let mut crossing = CrossingDeform::new();
        let mut frame = CrossingFrame {
            monitor_x: 0.0,
            monitor_y: 0.0,
            monitor_width: 1920.0,
            monitor_height: 1080.0,
            pill_cx: 100.0,
            pill_cy: 500.0,
            now: 0.0,
            dt: 1.0 / 60.0,
            stiffness: SPRING_STIFFNESS,
            reduced_motion: false,
        };
        assert!(!advance_crossing(&mut crossing, &frame).1);
        frame.monitor_x = 1920.0;
        frame.pill_cx = 200.0;
        frame.now += frame.dt;
        let (active, changed) = advance_crossing(&mut crossing, &frame);
        assert!(active.triggered && active.active && changed);
        frame.monitor_x = f64::NAN;
        frame.reduced_motion = true;
        frame.now += frame.dt;
        let (rest, changed) = advance_crossing(&mut crossing, &frame);
        assert!(changed);
        assert!(!rest.active);
        assert_eq!((rest.scale_x, rest.scale_y), (1.0, 1.0));
        assert!(!advance_crossing(&mut crossing, &frame).1);
    }

    /// The click's press clock decays with no spring velocity for
    /// `needs_redraw` to notice, so the restore after release needs its own
    /// liveness check: frames keep coming while the eased-back size is still
    /// moving, the frame that crosses the readable threshold paints the
    /// uncompressed state, and only then does the idle pill stop asking.
    #[test]
    fn the_press_clock_keeps_repainting_until_the_restore_rests() {
        let state = initial_state(None, None, None, None);
        state.dirty.set(false);
        assert!(!state.needs_redraw());

        // The first frame of a press compresses the body: the surface must
        // repaint even though no spring reports motion.
        state.press_feedback.tick(true, 1.0 / 60.0);
        assert!(state.press_feedback.dip(0.0) > 1e-5);
        assert!(state.needs_redraw());

        // After the release the clock decays on its own. Simulate the frame
        // loop: keep drawing while the size is still moving, then exactly
        // one more frame — the one that crosses below the readable
        // threshold — so the last painted state is the uncompressed one.
        let mut painted_at_rest = false;
        let mut frames = 0;
        loop {
            state.press_feedback.tick(false, 1.0 / 60.0);
            if !state.needs_redraw() {
                break;
            }
            frames += 1;
            assert!(frames < 200, "the restore must stop asking for frames");
            if state.press_feedback.dip(0.0) <= 1e-5 {
                painted_at_rest = true;
            }
        }
        assert!(
            painted_at_rest,
            "the final painted frame must be at or below the readable threshold"
        );
        assert!(!state.needs_redraw());
    }

    /// Another redraw condition can end on the very tick the press clock
    /// crosses the readable threshold; the final uncompressed frame is still
    /// owed and must paint before the pill rests.
    #[test]
    fn the_final_uncompressed_frame_survives_a_condition_ending_on_the_crossing() {
        let state = initial_state(None, None, None, None);
        state.dirty.set(false);
        let frame = 1.0 / 60.0;

        for _ in 0..6 {
            state.press_feedback.tick(true, frame);
        }
        state.press_feedback.tick(false, frame);
        assert!(state.press_feedback.dip(0.0) > 1e-5);

        // A second condition keeps frames coming while the clock decays.
        state.pause_velocity.set(2.0);
        let mut painted_at_rest = false;
        let mut frames = 0;
        loop {
            state.press_feedback.tick(false, frame);
            if state.press_feedback.dip(0.0) <= 1e-5 {
                // The other condition ends on the crossing tick.
                state.pause_velocity.set(0.0);
            }
            if !state.needs_redraw() {
                break;
            }
            frames += 1;
            assert!(frames < 200, "the restore must stop asking for frames");
            if state.press_feedback.dip(0.0) <= 1e-5 {
                painted_at_rest = true;
            }
        }
        assert!(
            painted_at_rest,
            "the final painted frame must be at or below the readable threshold"
        );
        assert!(!state.needs_redraw());
    }

    #[test]
    fn failed_animation_query_preserves_the_last_successful_preference() {
        let cache = Cell::new(false);
        assert!(update_reduced_motion_cache(&cache, Some(false)));
        assert!(update_reduced_motion_cache(&cache, None));
        assert!(!update_reduced_motion_cache(&cache, Some(true)));
        assert!(!update_reduced_motion_cache(&cache, None));
    }

    #[test]
    fn reduced_motion_side_changes_request_a_redraw_even_without_velocity() {
        use rust_pill_shared::placement::{PlacementFrame, SelectorPlacement};
        let mut placement = SelectorPlacement::new();
        let mut frame = PlacementFrame {
            space_above: 0.0,
            tooltip_h: TOOLTIP_HEIGHT,
            stiffness: SPRING_STIFFNESS,
            dt: 0.02,
            reduced_motion: true,
        };
        assert!(advance_selector_placement(&mut placement, &frame));
        assert_eq!(placement.blend_velocity(), 0.0);
        assert!(!advance_selector_placement(&mut placement, &frame));
        frame.space_above = 200.0;
        assert!(advance_selector_placement(&mut placement, &frame));
        assert_eq!(placement.blend_velocity(), 0.0);
    }

    #[test]
    fn selector_headroom_uses_the_painted_anchor_across_monitor_origins() {
        // The anchor is the live pill top in window pixels, which
        // `live_pill_footprint` composes from the content offset and the drawn
        // top. Both canvas modes land on the same anchor, so the headroom only
        // depends on where the window sits on its monitor.
        assert_eq!(selector_space_above(20.0, 0.0, 200.0), 220.0);
        assert_eq!(selector_space_above(-530.0, -550.0, 200.0), 220.0);
        assert_eq!(selector_space_above(-250.0, 0.0, 200.0), -50.0);
    }

    #[test]
    fn the_footprint_composes_the_content_offset_with_the_drawn_top() {
        // Two canvas modes reach the same painted anchor, which is the value
        // `selector_space_above` consumes.
        let state = initial_state(None, None, None, None);
        let (offset, _) = live_pill_footprint(&state);
        let (_, py, _, _) =
            draw::pill_position(&state, state.draw_width.get(), state.draw_height.get());
        let (_, coy) = state.content_offset();
        assert!((offset.1 - (coy + py)).abs() < 1e-9);
    }

    #[test]
    fn topmost_reassert_fires_on_first_tick() {
        assert!(should_reassert_topmost(None, Instant::now()));
    }

    #[test]
    fn topmost_reassert_skips_within_interval() {
        let prev = Instant::now();
        let next = prev + Duration::from_millis(500);
        assert!(!should_reassert_topmost(Some(prev), next));
    }

    #[test]
    fn topmost_reassert_fires_after_interval() {
        let prev = Instant::now();
        let next = prev + TOPMOST_REASSERT_INTERVAL + Duration::from_millis(1);
        assert!(should_reassert_topmost(Some(prev), next));
    }

    #[test]
    fn maybe_reassert_topmost_invokes_setwindowpos() {
        TOPMOST_REASSERT_COUNT.with(|c| c.set(0));
        LAST_TOPMOST_REASSERT.with(|c| c.set(None));

        maybe_reassert_topmost(HWND(std::ptr::null_mut()), Instant::now());
        let after_first = TOPMOST_REASSERT_COUNT.with(Cell::get);
        assert_eq!(after_first, 1, "first tick should fire reassert");

        maybe_reassert_topmost(HWND(std::ptr::null_mut()), Instant::now());
        let after_second = TOPMOST_REASSERT_COUNT.with(Cell::get);
        assert_eq!(
            after_second, 1,
            "immediate second tick should be throttled by interval"
        );
    }

    #[test]
    fn failed_monitor_enumeration_reuses_last_complete_topology() {
        let current = MonitorRect {
            x: 0.0,
            y: 0.0,
            width: 1920.0,
            height: 1080.0,
            id: None,
        };
        let neighbor = MonitorRect {
            x: 1920.0,
            y: 0.0,
            width: 1280.0,
            height: 900.0,
            id: None,
        };
        let non_adjacent = MonitorRect {
            x: 5000.0,
            y: 0.0,
            width: 1920.0,
            height: 1080.0,
            id: None,
        };
        let mut last_known = Some(vec![current, neighbor, non_adjacent]);
        let scratch = Vec::new();

        refresh_monitor_topology(&mut last_known, current, &scratch, false);

        assert_eq!(
            last_known,
            Some(vec![current, neighbor, non_adjacent]),
            "a failed enumeration must not erase the arrangement"
        );
        let mut buffer = rust_pill_shared::edge::NeighborBuffer::default();
        assert_eq!(
            buffer.refill(current, last_known.as_deref().unwrap_or(&[])),
            [neighbor, non_adjacent],
            "the reused buffer keeps the non-adjacent displays"
        );
    }

    #[test]
    fn a_cached_arrangement_without_the_pill_monitor_opens_no_seam() {
        // The cache was written while the pill sat on the left display. The drag
        // has since crossed to the right one and the enumeration failed there, so
        // the left display still sits next to the pill in stale coordinates. Read
        // as an arrangement, it would open a seam toward a display the drag is no
        // longer on.
        let left = MonitorRect {
            x: 0.0,
            y: 0.0,
            width: 1920.0,
            height: 1080.0,
            id: None,
        };
        let right = MonitorRect {
            x: 1920.0,
            y: 0.0,
            width: 1920.0,
            height: 1080.0,
            id: None,
        };
        let stale = [left];
        let mut buffer = rust_pill_shared::edge::NeighborBuffer::default();

        assert_eq!(
            buffer.refill(right, usable_topology(Some(&stale), right)),
            [] as [MonitorRect; 0],
            "a cache without the pill's own monitor must not open a seam"
        );
    }

    #[test]
    fn a_cached_arrangement_with_the_pill_monitor_still_opens_its_seam() {
        let left = MonitorRect {
            x: 0.0,
            y: 0.0,
            width: 1920.0,
            height: 1080.0,
            id: None,
        };
        let right = MonitorRect {
            x: 1920.0,
            y: 0.0,
            width: 1920.0,
            height: 1080.0,
            id: None,
        };
        let known = [left, right];
        let mut buffer = rust_pill_shared::edge::NeighborBuffer::default();

        assert_eq!(
            buffer.refill(right, usable_topology(Some(&known), right)),
            [left],
            "an arrangement that still contains the pill keeps its seam"
        );
    }

    #[test]
    fn a_cache_cleared_for_a_new_drag_keeps_its_allocation() {
        // Drag start asks for a fresh arrangement. Clearing the cached list in
        // place costs nothing; dropping it would allocate again on the first
        // successful frame of every drag.
        let current = MonitorRect {
            x: 0.0,
            y: 0.0,
            width: 1920.0,
            height: 1080.0,
            id: None,
        };
        let right = MonitorRect {
            x: 1920.0,
            y: 0.0,
            width: 1280.0,
            height: 900.0,
            id: None,
        };
        let mut last_known = Some(vec![current, right]);
        let pointer = last_known.as_ref().map(|known| known.as_ptr());
        reset_monitor_topology(&mut last_known);

        assert!(
            last_known.as_ref().is_some_and(|known| known.is_empty()),
            "the buffer is kept and emptied, not dropped"
        );
        assert_eq!(
            usable_topology(last_known.as_deref(), current),
            [] as [MonitorRect; 0]
        );

        let scratch = vec![current, right];
        refresh_monitor_topology(&mut last_known, current, &scratch, true);

        assert_eq!(last_known, Some(vec![current, right]));
        assert_eq!(
            last_known.as_ref().map(|known| known.as_ptr()),
            pointer,
            "the cleared cache reuses its allocation"
        );
    }

    #[test]
    fn complete_monitor_enumeration_replaces_removed_neighbors() {
        let current = MonitorRect {
            x: 0.0,
            y: 0.0,
            width: 1920.0,
            height: 1080.0,
            id: None,
        };
        let removed = MonitorRect {
            x: 1920.0,
            y: 0.0,
            width: 1280.0,
            height: 900.0,
            id: None,
        };
        let connected = MonitorRect {
            x: 0.0,
            y: 1080.0,
            width: 1920.0,
            height: 1080.0,
            id: None,
        };
        let mut last_known = Some(vec![current, removed]);
        let scratch = vec![current, connected];

        refresh_monitor_topology(&mut last_known, current, &scratch, true);

        assert_eq!(last_known, Some(vec![current, connected]));
        let mut buffer = rust_pill_shared::edge::NeighborBuffer::default();
        assert_eq!(
            buffer.refill(current, last_known.as_deref().unwrap_or(&[])),
            [connected],
            "a complete enumeration replaces a removed display"
        );
    }

    #[test]
    fn an_unchanged_arrangement_keeps_the_cached_allocation() {
        // The per-frame drag path calls this on every frame. Reallocating only
        // when the arrangement actually changes is what keeps it free.
        let current = MonitorRect {
            x: 0.0,
            y: 0.0,
            width: 1920.0,
            height: 1080.0,
            id: None,
        };
        let right = MonitorRect {
            x: 1920.0,
            y: 0.0,
            width: 1280.0,
            height: 900.0,
            id: None,
        };
        let mut last_known = Some(vec![current, right]);
        let pointer = last_known.as_ref().map(|known| known.as_ptr());
        let scratch = vec![current, right];

        refresh_monitor_topology(&mut last_known, current, &scratch, true);

        assert_eq!(last_known.as_ref().map(|known| known.as_ptr()), pointer);
    }

    #[test]
    fn an_incomplete_snapshot_without_a_cache_only_uses_the_known_monitor() {
        let current = MonitorRect {
            x: 0.0,
            y: 0.0,
            width: 1920.0,
            height: 1080.0,
            id: None,
        };
        let mut last_known = None;
        let scratch = Vec::new();

        refresh_monitor_topology(&mut last_known, current, &scratch, false);

        assert_eq!(last_known, None);
        let mut buffer = rust_pill_shared::edge::NeighborBuffer::default();
        assert_eq!(
            buffer.refill(current, last_known.as_deref().unwrap_or(&[])),
            [] as [MonitorRect; 0],
            "with no arrangement there is no seam to open"
        );
    }

    #[test]
    fn default_horizontal_center_preserves_half_pixel_until_nearest_rounding() {
        let center = default_pill_x(0, 1921, 800);
        assert!((center - 560.5).abs() < f64::EPSILON);
        assert_eq!(center.round() as i32, 561);

        let negative_origin = default_pill_x(-1920, 1921, 800);
        assert!((negative_origin + 1359.5).abs() < f64::EPSILON);
        assert_eq!(negative_origin.round() as i32, -1360);
    }

    #[test]
    fn default_pill_y_bottom_anchors_to_bottom() {
        PILL_PLACEMENT.with(|c| c.set(PILL_PLACEMENT_BOTTOM));
        assert_eq!(
            default_pill_y(0, 1080, 362, 1.0),
            1080 - 362 - MARGIN_BOTTOM
        );
    }

    #[test]
    fn selector_reserve_does_not_lift_the_parked_windows_canvas() {
        PILL_PLACEMENT.with(|c| c.set(PILL_PLACEMENT_BOTTOM));
        let full_h =
            WINDOW_H_TYPING + rust_pill_shared::placement::below_slot_extra(TOOLTIP_HEIGHT) as i32;
        for work_top in [-1080, 0, 50] {
            let y = default_pill_y(work_top, 1080, full_h, 1.0);
            assert_eq!(y, default_pill_y(work_top, 1080, WINDOW_H_TYPING, 1.0));
            assert_eq!(y + WINDOW_H_TYPING, work_top + 1080 - MARGIN_BOTTOM);
            // Panel clamp must not undo the default placement on the next tick.
            assert!(y <= work_top + 1080 - content_canvas_height(full_h, 1.0));
        }
    }

    #[test]
    fn default_pill_y_top_anchors_to_top() {
        PILL_PLACEMENT.with(|c| c.set(PILL_PLACEMENT_TOP));
        let expected_offset = WINDOW_H_TYPING - DICTATION_WINDOW_HEIGHT;
        assert_eq!(
            default_pill_y(0, 1080, 362, 1.0),
            MARGIN_BOTTOM - expected_offset
        );
        assert_eq!(
            default_pill_y(50, 1080, 362, 1.0),
            50 + MARGIN_BOTTOM - expected_offset
        );
    }
}

#[cfg(test)]
mod monitor_query_tests {
    use super::{query_monitor_info, HMONITOR};

    #[test]
    fn null_monitor_is_not_a_zero_sized_work_area() {
        assert!(query_monitor_info(HMONITOR::default()).is_none());
    }
}

#[cfg(test)]
mod boundary_window_tests {
    use super::{is_boundary_window, is_desktop_class, rect_meets_probe};
    use windows::Win32::Foundation::RECT;

    /// The property the walk turns on.
    ///
    /// `WindowFromPoint` answers the topmost window under the point, which is always the
    /// pill: layered, opaque across its canvas, and deliberately not click-through. The
    /// walk therefore skips our own windows rather than stopping at the first one, which
    /// is only correct if every one of ours is skipped -- the pill's own window is only
    /// the first of them.
    #[test]
    fn every_window_of_our_own_is_skipped_and_the_walk_continues() {
        let own_pid = 4242;
        assert!(!is_boundary_window(own_pid, own_pid, true));
        assert!(is_boundary_window(own_pid + 1, own_pid, true));
    }

    /// A probe that only touches a window still selects it, and one clear of the
    /// window does not.
    ///
    /// This calls `rect_meets_probe`, the predicate the enumeration callback uses,
    /// rather than a local copy of the comparison: a copy stayed green when the
    /// callback's bounds were widened, because it was asserting on itself.
    ///
    /// The touching case is the whole point of the rectangle. The probe is the pill
    /// plus the approach band, so a window whose edge is exactly at the probe's edge
    /// is the boundary the pill is about to press; a strict inequality there would
    /// drop it, and with it the frame the approach response is meant to start on.
    #[test]
    fn a_touching_probe_meets_a_window_and_a_clear_one_does_not() {
        let window = RECT {
            left: 100,
            top: 100,
            right: 300,
            bottom: 300,
        };
        // Overlapping.
        assert!(rect_meets_probe(window, (150.0, 150.0, 20.0, 20.0)));
        // The probe's right edge exactly on the window's left edge.
        assert!(rect_meets_probe(window, (80.0, 150.0, 20.0, 20.0)));
        // The far corner, touching on both axes.
        assert!(rect_meets_probe(window, (300.0, 300.0, 10.0, 10.0)));
        // Clear on each side by one pixel.
        assert!(!rect_meets_probe(window, (79.0, 150.0, 20.0, 20.0)));
        assert!(!rect_meets_probe(window, (301.0, 150.0, 20.0, 20.0)));
        assert!(!rect_meets_probe(window, (150.0, 79.0, 20.0, 20.0)));
        assert!(!rect_meets_probe(window, (150.0, 301.0, 20.0, 20.0)));
        // A probe that encloses the window is a boundary too, which a containment
        // test would have rejected -- the pill can sit inside a maximised window.
        assert!(rect_meets_probe(window, (0.0, 0.0, 400.0, 400.0)));
        // An inverted probe describes nothing and meets nothing.
        assert!(!rect_meets_probe(window, (150.0, 150.0, -5.0, 20.0)));
    }

    #[test]
    fn the_windows_desktop_classes_are_the_shell() {
        assert!(is_desktop_class("Progman"));
        assert!(is_desktop_class("WorkerW"));
        // `GetClassNameW` writing a shorter name would otherwise leave the match
        // dependent on how the buffer happened to be trimmed.
        assert!(is_desktop_class("Progman\0"));
    }

    #[test]
    fn an_application_class_is_not_the_shell() {
        // A fullscreen application is an application. This is the whole reason the
        // rule moved off extent: these classes fill the monitor too.
        for class in [
            "Chrome_WidgetWin_1",
            "ApplicationFrameWindow",
            "SDL_app",
            "",
        ] {
            assert!(
                !is_desktop_class(class),
                "{class} must not read as the desktop"
            );
        }
    }

    #[test]
    fn the_class_match_ignores_case() {
        // Class names are case-sensitive in Win32, but a mismatch here silently
        // deletes the feature on one machine, so the comparison is forgiving.
        assert!(is_desktop_class("progman"));
        assert!(is_desktop_class("WORKERW"));
    }

    const OWN_PID: u32 = 4242;

    #[test]
    fn a_stale_handle_is_never_the_boundary() {
        // `GetWindowThreadProcessId` answers zero once a window is destroyed, and
        // that handle would otherwise be measured at the screen origin.
        assert!(!is_boundary_window(0, OWN_PID, true));
    }

    #[test]
    fn the_pills_own_window_is_never_the_boundary() {
        // Without this the pill meets its own edge every frame and never settles.
        assert!(!is_boundary_window(OWN_PID, OWN_PID, true));
        assert!(is_boundary_window(OWN_PID + 1, OWN_PID, true));
    }

    #[test]
    fn an_invisible_window_has_no_edge_to_meet() {
        assert!(!is_boundary_window(OWN_PID + 1, OWN_PID, false));
        assert!(is_boundary_window(OWN_PID + 1, OWN_PID, true));
    }
}

#[cfg(test)]
mod interaction_tests {
    use super::*;

    /// A release asks the cursor selector with the button up, whatever the flag says.
    ///
    /// `on_wm_lbuttonup` calls `end_drag` first and clears `pointer_down` after it, so at
    /// the moment `end_drag` picks the cursor the flag is still set. `cursor_at` answers
    /// the held gesture before any control, which meant every ordinary release came out
    /// as the move cursor regardless of where the pointer landed.
    ///
    /// The mutation this catches: calling `cursor_at` directly on the release path.
    #[test]
    fn a_release_picks_the_cursor_with_the_button_up() {
        let state = initial_state(None, None, None, None);
        // The state a plain click leaves behind when `end_drag` runs: still held, and on
        // the body, so the held arm would answer `IDC_SIZEALL`.
        state.pointer_down.set(true);
        state.long_press_active.set(true);
        state.press_arm.set(rust_pill_shared::PressArm::Eligible);
        assert!(
            drag_available(&state),
            "the fixture must look draggable, or the held arm is not the one being excluded"
        );
        let (x, y) = (10.0, 10.0);
        assert_eq!(
            unsafe { cursor_at(&state, x, y) },
            IDC_SIZEALL,
            "the held selector has to answer the move cursor, or this test proves nothing"
        );
        assert_ne!(
            unsafe { cursor_at_released(&state, x, y) },
            IDC_SIZEALL,
            "a release must not be answered as a held drag"
        );
        // And the flag is put back, because the capture-changed and frame-tick backstops
        // call `end_drag` while the button really is down.
        assert!(
            state.pointer_down.get(),
            "restoring the flag is what keeps a live gesture live"
        );
    }

    #[test]
    fn a_held_cursor_follows_the_original_offer_and_live_ownership() {
        let state = initial_state(None, None, None, None);
        state.pointer_down.set(true);
        state.long_press_active.set(true);
        // This point is intentionally off body: a click-only press does not turn
        // into a drag by leaving the body or by returning to the idle phase.
        let (x, y) = (10.0, 10.0);
        state.press_arm.set(rust_pill_shared::PressArm::ClickOnly);
        assert_eq!(unsafe { cursor_at(&state, x, y) }, IDC_ARROW);
        state.press_arm.set(rust_pill_shared::PressArm::Eligible);
        assert_eq!(unsafe { cursor_at(&state, x, y) }, IDC_SIZEALL);
        state.long_press_active.set(false);
        assert_eq!(unsafe { cursor_at(&state, x, y) }, IDC_ARROW);
        state.dragging.set(true);
        state.phase.set(Phase::Recording);
        assert_eq!(unsafe { cursor_at(&state, x, y) }, IDC_SIZEALL);
    }

    /// A press may only become a drag from the idle, unowned body.
    ///
    /// The other two backends gate on the same question and Windows did not: it
    /// tested `assistant_active` alone, so a transcript under review -- which owns
    /// the panel with no assistant session open -- could be dragged out from under
    /// the buttons the user was about to answer with.
    ///
    /// Each refusal is asserted separately, because a guard written as one
    /// conjunction passes just as happily with a term dropped.
    #[test]
    fn a_drag_is_only_available_from_the_idle_unowned_body() {
        let state = initial_state(None, None, None, None);
        assert_eq!(state.phase.get(), Phase::Idle);
        assert!(
            drag_available(&state),
            "the fixture must start draggable, or every refusal below is vacuous"
        );

        // A transcript under review: no assistant session, but the panel is the
        // user's to answer, and moving the window away loses the question.
        *state.assistant_review.borrow_mut() = Some(rust_pill_shared::messages::PillReview {
            id: "review-1".to_string(),
            text: "a transcript to answer".to_string(),
            edit_label: None,
            insert_label: None,
            copy_label: None,
            cancel_label: None,
            hint: None,
        });
        assert!(
            !state.assistant_active.get(),
            "the fixture must be a review with no session: that is the case that slipped"
        );
        assert!(state.owns_panel(), "a review owns the panel");
        assert!(!drag_available(&state), "a review owns the surface");

        // And a session owns it in its own right.
        *state.assistant_review.borrow_mut() = None;
        state.assistant_active.set(true);
        assert!(
            !drag_available(&state),
            "an assistant session owns the surface"
        );

        // Phase is the other axis. A recording is running on its own; the button
        // that would stop it must not move the window instead.
        state.assistant_active.set(false);
        for phase in [Phase::Recording, Phase::Loading, Phase::Paused] {
            state.phase.set(phase);
            assert!(!drag_available(&state), "{phase:?} is not draggable");
        }
    }

    /// A reset must drop every reading that belonged to the place it left.
    ///
    /// The rig's own `reset` clears its target and depths, but the frame composes
    /// those from a cached window contact and a drag pressure sample, and refills
    /// the cache only on a throttled poll. Left standing, the first frame after a
    /// reset re-deforms the pill toward a window it has just been moved away from,
    /// for up to half a second.
    #[test]
    fn a_reset_drops_the_window_reading_that_belonged_to_the_old_place() {
        let state = initial_state(None, None, None, None);
        state
            .boundary_window
            .set(rust_pill_shared::boundary::WindowContact::on_axes(1.0, 1.0));
        state
            .drag_edge_contact
            .set(rust_pill_shared::boundary::EdgeContact::of_pressure(
                0.0, 0.0, 0.0, 1.0,
            ));
        // A poll that has just happened, so the assertion below is about what the
        // reset cleared rather than about what a due poll would have replaced.
        state.boundary.borrow().note_poll(1.0);
        assert!(
            !state.boundary.borrow().is_due(1.0),
            "the fixture's poll must be fresh, or this test proves nothing"
        );

        forget_boundary(&state);

        assert_eq!(
            state.boundary_window.get(),
            rust_pill_shared::boundary::WindowContact::NONE,
            "the window reading belongs to the place the pill was reset out of"
        );
        assert_eq!(
            state.drag_edge_contact.get(),
            rust_pill_shared::boundary::EdgeContact::NONE,
            "the pressure sample belongs to the gesture the reset cancelled"
        );
        assert!(
            state.boundary.borrow().is_due(1.0),
            "the poll must be due again, so the new place is measured on the next frame"
        );
        assert!(
            !state.boundary.borrow().needs_paint(),
            "a reset must not leave a shape owed: the reading it produced is gone"
        );
    }
}
