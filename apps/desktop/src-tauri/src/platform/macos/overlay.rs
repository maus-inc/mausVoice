use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc;
use std::sync::Mutex;

use tauri::{Emitter, Manager};

use crate::domain::{OverlayPhase, PillWindowSize};
use rust_macos_pill::ipc::{InMessage, OutMessage, Phase, ResetStrategy, Visibility};

/// Monotonic sequence number for phase messages (mirrors `pill_process.rs`);
/// lets the pill ignore stale/duplicate phase writes.
static PHASE_SEQ: AtomicU64 = AtomicU64::new(0);

struct MacosPill {
    /// `None` once the pill's channel has closed. Tauri's manager cannot forget
    /// a managed state, so the sender is the only thing that says the pill is
    /// still there; see `retire`.
    sender: Mutex<Option<mpsc::Sender<InMessage>>>,
    /// Set by the first message that could not be handed over. Audio levels
    /// are sent on every frame, so a pill that has gone away would otherwise
    /// write a warning sixty times a second.
    delivery_failed: AtomicBool,
}

impl MacosPill {
    /// Hand a message to the pill thread.
    ///
    /// Both failures are real: a poisoned lock means another thread panicked
    /// while holding the sender, and a closed channel means the pill is gone.
    /// Either way the message was not delivered, so the caller is told.
    ///
    /// A closed channel is also the only trustworthy end-of-pill signal the
    /// desktop side has, so it is where the pill is retired — see
    /// [`MacosPill::retire`] for why the out channel cannot be that signal.
    fn send(&self, msg: InMessage) -> Result<(), String> {
        // The lock is released before the failure is handled: `retire` takes
        // the same one and `std::sync::Mutex` is not reentrant.
        let delivered = {
            let sender = self
                .sender
                .lock()
                .map_err(|_| "macOS pill channel is poisoned".to_string())?;
            let sender = sender
                .as_ref()
                .ok_or_else(|| "macOS pill is no longer running".to_string())?;
            sender.send(msg).is_ok()
        };
        if !delivered {
            self.retire();
            return Err("macOS pill is no longer receiving messages".to_string());
        }

        Ok(())
    }

    /// Send a message whose sender has nothing to do about a failure. The
    /// message is still lost, so the first one is reported and the rest are
    /// left at debug level.
    fn send_or_log(&self, msg: InMessage) {
        if let Err(err) = self.send(msg) {
            if self.delivery_failed.fetch_or(true, Ordering::Relaxed) {
                log::debug!("Native pill message not delivered: {err}");
            } else {
                log::warn!("Native pill message not delivered: {err}");
            }
        }
    }

    /// Report the pill as gone and take the sender out.
    ///
    /// The pill's own receiver is `in_rx`, handed to `app::run_embedded` on the
    /// main thread, and it is dropped when the pill's run loop dies. That
    /// disconnect is the end of the pill, and [`MacosPill::send`] retires here
    /// because it is the only observer of it that can fire while the app runs.
    ///
    /// The reader thread in `start_out_reader` cannot be: it waits on `out_rx`,
    /// whose only `Sender` was handed to `ipc::set_out_sender`, which stores it
    /// in a `thread_local!` on the main thread (`try_create_native_overlays`
    /// calls `rust_macos_pill::start` there). That sender is dropped when the
    /// main thread exits, so `out_rx.recv()` never returns during the app's
    /// life. Hooking retirement to it — which is what this used to do — left the
    /// hook unreachable and the managed state holding a sender that could never
    /// be cleared.
    ///
    /// The managed state outlives the pill, and leaving the sender installed
    /// meant every later update failed one message at a time while the frontend
    /// went on treating the native pill as available: the position commands
    /// kept reporting a pill they could not reach, and the other notifiers
    /// looked as delivered when nothing was. Clearing the sender is what makes
    /// one state answer both questions. The warning flag goes with it, because
    /// the failure is reported here — a later update that finds no sender is
    /// expected and stays at debug.
    fn retire(&self) {
        if let Ok(mut sender) = self.sender.lock() {
            sender.take();
        }
        self.delivery_failed.store(true, Ordering::Relaxed);
    }
}

pub fn try_create_native_overlays(
    app: &tauri::AppHandle,
    _timeline: &crate::system::diagnostics::StartupTimeline,
) -> crate::platform::OverlayStart {
    let (in_tx, in_rx) = mpsc::channel::<InMessage>();
    let (out_tx, out_rx) = mpsc::channel::<OutMessage>();

    // The pill is linked into this process, so it gets the stored position
    // directly instead of through a spawn argument. It applies the position
    // before its first frame, so a restore is never a visible jump.
    let saved_position = crate::pill_position::read_saved_position_record(app)
        .and_then(|record| rust_pill_shared::restore::ParkedWindow::decode(&record));

    // Start the pill on the main thread (Tauri setup runs on main thread)
    rust_macos_pill::start(out_tx, in_rx, saved_position);

    let pill = std::sync::Arc::new(MacosPill {
        sender: Mutex::new(Some(in_tx)),
        delivery_failed: AtomicBool::new(false),
    });
    // The app may have asked for a choice before this pill existed. Apply it now. The
    // snapshot, the sends and publication stay under one delivery so a choice made in
    // between is either in this snapshot or is sent to the managed pill after it.
    crate::pill_preferences::with_delivery(|| {
        let remembered = crate::pill_preferences::snapshot();
        if let Some(enabled) = remembered.boundary_deformation {
            if let Err(err) = pill.send(InMessage::BoundaryDeformation { enabled }) {
                log::warn!("Failed to replay the saved boundary preference: {err}");
            }
        }
        if let Some(style) = remembered.loading_indicator {
            if let Err(err) = pill.send(InMessage::LoadingIndicator { style }) {
                log::warn!("Failed to replay the saved loading indicator: {err}");
            }
        }
        app.manage(pill);
    });

    start_out_reader(app.clone(), out_rx);

    log::info!("Using native macOS pill overlay (embedded)");
    crate::platform::OverlayStart::Started
}

/// The macOS pill is linked into this process, so a resume replaces nothing.
///
/// A suspend cannot take the window away from the process that owns it, and the
/// delivery path already reports a failed send rather than silently succeeding.
pub fn restart_after_resume(_app: &tauri::AppHandle) -> crate::platform::PillRestart {
    crate::platform::PillRestart::Skipped("the macOS pill runs inside the app process")
}

/// The linked pill is available as soon as it is managed, so this does not
/// wait the way the sidecar platforms do.
pub fn pill_surface_status(app: &tauri::AppHandle) -> crate::platform::PillSurfaceStatus {
    if pill_is_running(app) {
        crate::platform::PillSurfaceStatus {
            surface: crate::platform::PillSurface::Native,
            reason: None,
        }
    } else {
        crate::platform::PillSurfaceStatus {
            surface: crate::platform::PillSurface::Composer,
            reason: Some("the linked macOS pill is not running".to_string()),
        }
    }
}

pub fn notify_phase(app: &tauri::AppHandle, phase: &OverlayPhase) {
    if let Some(pill) = app.try_state::<std::sync::Arc<MacosPill>>() {
        let phase = match phase {
            OverlayPhase::Idle => Phase::Idle,
            OverlayPhase::Recording => Phase::Recording,
            OverlayPhase::Loading => Phase::Loading,
            OverlayPhase::Paused => Phase::Paused,
        };
        let seq = PHASE_SEQ.fetch_add(1, Ordering::Relaxed) + 1;
        pill.send_or_log(InMessage::Phase { phase, seq });
    }
}

pub fn notify_audio_levels(app: &tauri::AppHandle, levels: &[f32]) {
    if let Some(pill) = app.try_state::<std::sync::Arc<MacosPill>>() {
        pill.send_or_log(InMessage::Levels {
            levels: levels.to_vec(),
        });
    }
}

pub fn notify_visibility(app: &tauri::AppHandle, visibility: &str) {
    if let Some(pill) = app.try_state::<std::sync::Arc<MacosPill>>() {
        let visibility = match visibility {
            "hidden" => Visibility::Hidden,
            "persistent" => Visibility::Persistent,
            _ => Visibility::WhileActive,
        };
        pill.send_or_log(InMessage::Visibility { visibility });
    }
}

pub fn notify_pill_placement(_app: &tauri::AppHandle, placement: &str) {
    // The macOS pill (rust_macos_pill) is the embedded in-process pill and
    // currently only supports a bottom-anchored layout, so the user's
    // `pillPlacement` preference is recorded by the host but not pushed to
    // the native pill yet. The overlay.rs surface stays consistent across
    // platforms so the host code does not need to special-case macOS.
    log::debug!("Pill placement preference received: {placement}");
}

/// Sends the window-boundary preference to the in-process macOS pill.
pub fn notify_pill_boundary_deformation(
    app: &tauri::AppHandle,
    enabled: bool,
) -> Result<(), String> {
    // Remembered even with no pill, so a pill that starts later applies it.
    crate::pill_preferences::with_delivery(|| {
        crate::pill_preferences::remember_boundary_deformation(enabled);
        match app.try_state::<std::sync::Arc<MacosPill>>() {
            Some(pill) => pill.send(InMessage::BoundaryDeformation { enabled }),
            None => Ok(()),
        }
    })
}

/// Sends the loading indicator choice to the in-process macOS pill. The pill
/// applies it on its next frame, so a change needs no restart.
pub fn notify_pill_loading_indicator(app: &tauri::AppHandle, style: &str) -> Result<(), String> {
    crate::pill_preferences::with_delivery(|| {
        crate::pill_preferences::remember_loading_indicator(style);
        match app.try_state::<std::sync::Arc<MacosPill>>() {
            Some(pill) => pill.send(InMessage::LoadingIndicator {
                style: style.to_string(),
            }),
            None => Ok(()),
        }
    })
}

/// Logs style info instead of forwarding it: the macOS pill is rendered by
/// SwiftUI in-process and reads style state from the app store directly.
pub fn notify_style_info(app: &tauri::AppHandle, count: u32, name: &str) {
    if let Some(pill) = app.try_state::<std::sync::Arc<MacosPill>>() {
        pill.send_or_log(InMessage::StyleInfo {
            count,
            name: name.to_string(),
        });
    }
}

pub fn notify_pill_window_size(app: &tauri::AppHandle, size: &PillWindowSize) {
    if let Some(pill) = app.try_state::<std::sync::Arc<MacosPill>>() {
        let size_str = match size {
            PillWindowSize::Dictation => "dictation",
            PillWindowSize::AssistantCompact => "assistant_compact",
            PillWindowSize::AssistantExpanded => "assistant_expanded",
            PillWindowSize::AssistantTyping => "assistant_typing",
        };
        pill.send_or_log(InMessage::WindowSize {
            size: size_str.to_string(),
        });
    }
}

pub fn notify_assistant_state(app: &tauri::AppHandle, payload: &str) -> Result<(), String> {
    let pill = app
        .try_state::<std::sync::Arc<MacosPill>>()
        .ok_or_else(|| "no managed macOS pill to notify".to_string())?;
    // The payload is built by the desktop side, so a parse failure is a bug in
    // that builder rather than a pill that stopped following the assistant.
    let msg = serde_json::from_str::<InMessage>(payload)
        .map_err(|err| format!("malformed assistant state: {err}"))?;
    // The caller may have another surface to fall back to, so the delivery
    // result is returned rather than logged and dropped here.
    pill.send(msg)
}

/// The linked pill has no startup window, so an outcome either reaches the
/// channel now or the caller shows it elsewhere.
pub fn deliver_outcome(app: &tauri::AppHandle, payload: &str) -> Result<(), String> {
    notify_assistant_state(app, payload)
}

pub fn notify_request_position(app: &tauri::AppHandle) -> Result<(), String> {
    match app.try_state::<std::sync::Arc<MacosPill>>() {
        Some(pill) => pill.send(InMessage::RequestPosition),
        None => Err("Pill position requested with no managed macOS pill".to_string()),
    }
}

/// Whether the linked pill is still reachable.
///
/// The channel sender is taken when the pill retires, so a `Some` sender is the
/// only evidence that a message can still reach it.
pub fn pill_is_running(app: &tauri::AppHandle) -> bool {
    app.try_state::<std::sync::Arc<MacosPill>>()
        .is_some_and(|pill| {
            pill.sender
                .lock()
                .map(|sender| sender.is_some())
                .unwrap_or(false)
        })
}

/// Tell the linked pill to stop treating its current spot as saved, without
/// moving it. Sent after a local-data clear so the reloaded window cannot write
/// the cleared position straight back. `ack` is the declaration the pill's answer
/// retires; the caller withdraws it when this returns an error, so a clear that
/// never reached the pill cannot close the latch forever.
pub fn notify_forget_position(app: &tauri::AppHandle, ack: Option<u64>) -> Result<(), String> {
    match app.try_state::<std::sync::Arc<MacosPill>>() {
        Some(pill) => pill.send(InMessage::ForgetPosition { ack }),
        None => Err("Pill position forgotten with no managed macOS pill".to_string()),
    }
}

pub async fn notify_reset_position(app: &tauri::AppHandle, strategy: &str) -> Result<(), String> {
    // The stored record is what the next launch restores, so a reset has to
    // forget it before it tells the pill to re-home. A clear that failed would
    // leave that record to undo the reset on the next launch, so it is reported
    // rather than swallowed.
    // The write gate first, then the delivery order, which is the order the
    // local-data clear uses for its own forget. The other order lets a reset and
    // a clear wait on each other's lock and never finish.
    let Ok(_write) = crate::db::local_data_write_gate::lock_local_data_write(None).await else {
        return Err("Could not clear the pill's stored position, so it was not reset".to_string());
    };
    let _delivery = crate::pill_position::lock_clear_delivery().await;
    let Some(declaration) = crate::pill_position::clear_saved_position(app, &_write).await else {
        return Err("Could not clear the pill's stored position, so it was not reset".to_string());
    };
    let strategy = if strategy == "cursor" {
        ResetStrategy::Cursor
    } else {
        ResetStrategy::Current
    };
    match app.try_state::<std::sync::Arc<MacosPill>>() {
        Some(pill) => {
            if let Err(err) = pill.send(InMessage::ResetPosition {
                strategy,
                ack: Some(declaration),
            }) {
                // `send` retires the pill when the channel is closed, so no
                // report will ever answer this declaration. It has to go back
                // now, or the latch stays closed and every later drag is
                // dropped for the rest of the process.
                crate::pill_position::withdraw_erase(declaration);
                log::warn!("Reset the stored pill position with a failed delivery: {err}");
            }
            // The row is already gone, which is the durable half of a reset: the
            // next launch starts at the default corner whether or not the pill
            // hears about it, so a failed delivery is not a failed reset. The
            // same rule is spelled out in `pill_process`, and reporting the
            // failure here would ask the user to retry an action that took effect.
            Ok(())
        }
        None => {
            crate::pill_position::withdraw_erase(declaration);
            log::debug!("Reset the stored pill position with no managed macOS pill");
            Ok(())
        }
    }
}

fn start_out_reader(app: tauri::AppHandle, rx: mpsc::Receiver<OutMessage>) {
    std::thread::spawn(move || {
        while let Ok(msg) = rx.recv() {
            match msg {
                OutMessage::Ready => {
                    log::info!("Native macOS pill ready");
                }
                OutMessage::Click => {
                    let _ = app.emit_to("main", "on-click-dictate", ());
                }
                OutMessage::AgentTalk => {
                    let _ = app.emit_to("main", "on-click-agent-talk", ());
                }
                OutMessage::AssistantClose => {
                    let _ = app.emit_to("main", "assistant-mode-close", ());
                }
                OutMessage::EnableTypeMode => {
                    let _ = app.emit_to("main", "assistant-enable-type-mode", ());
                }
                OutMessage::CancelDictation => {
                    let _ = app.emit_to("main", "cancel-dictation", ());
                }
                OutMessage::PauseDictation => {
                    let _ = app.emit_to("main", "pause-dictation", ());
                }
                OutMessage::ResumeDictation => {
                    let _ = app.emit_to("main", "resume-dictation", ());
                }
                OutMessage::TypedMessage { text } => {
                    let payload = serde_json::json!({ "text": text });
                    let _ = app.emit_to("main", "assistant-typed-message", payload);
                }
                OutMessage::OpenConversation { conversation_id } => {
                    let payload = serde_json::json!({ "conversationId": conversation_id });
                    let _ = app.emit_to("main", "open-pill-conversation", payload);
                    let _ = app.emit_to("main", "assistant-mode-close", ());
                }
                OutMessage::ResolvePermission {
                    permission_id,
                    status,
                    always_allow,
                } => {
                    let payload = serde_json::json!({
                        "permissionId": permission_id,
                        "status": status,
                        "alwaysAllow": always_allow,
                    });
                    let _ = app.emit_to("main", "overlay-resolve-permission", payload);
                }
                OutMessage::ReviewDecision {
                    review_id,
                    action,
                    text,
                } => {
                    // Validate before forwarding, for the same reason the
                    // subprocess bridge does: an action the desktop cannot read
                    // must not be turned into a guess that discards the
                    // transcript.
                    match crate::pill_process::PillReviewAction::parse(&action) {
                        Some(action) if !review_id.is_empty() => {
                            let payload = serde_json::json!({
                                "reviewId": review_id,
                                "action": action.as_str(),
                                "text": text,
                            });
                            if let Err(err) = app.emit_to("main", "pill-review-decision", payload) {
                                log::error!("Failed to deliver a pill review decision: {err}");
                            }
                        }
                        _ => {
                            log::warn!("Ignoring an unreadable review decision from the macOS pill")
                        }
                    }
                }
                OutMessage::StyleSwitch { direction } => {
                    match crate::pill_process::PillStyleSwitchDirection::parse(&direction) {
                        Some(direction) => {
                            crate::pill_process::emit_pill_style_switch(&app, direction);
                        }
                        None => {
                            log::warn!("Ignoring unknown pill style-switch direction: {direction}");
                        }
                    }
                }
                OutMessage::ToastAction { action } => {
                    let payload = serde_json::json!({ "action": action });
                    let _ = app.emit_to("main", "toast-action", payload);
                }
                OutMessage::HapticFeedback { kind } => {
                    crate::system::audio_feedback::play_thock(&kind);
                }
                OutMessage::Hover { .. } => {}
                OutMessage::PositionChanged { report } => {
                    // The four fields are one record on the wire, so they are read
                    // as one: a variant that carried them separately could be
                    // destructured into a position with no display, or a display
                    // with no position.
                    let has_saved_position = report.has_saved_position;
                    let (rect, monitor) = (report.rect, report.monitor);
                    let display_id = report.display.display_id;
                    // The newest clear the pill has applied, echoed from the id this
                    // desktop sent with the clear. `None` retires nothing.
                    let ack = report.ack;
                    let rect_json = rect.map(|r| {
                        serde_json::json!({ "x": r.x, "y": r.y, "width": r.width, "height": r.height })
                    });
                    let monitor_json = monitor.map(|m| {
                        serde_json::json!({ "x": m.x, "y": m.y, "width": m.width, "height": m.height })
                    });
                    let payload = crate::pill_position::apply_published_position(
                        &app,
                        has_saved_position,
                        rect_json,
                        monitor_json,
                        display_id,
                        ack,
                    );
                    let _ = app.emit_to("main", "pill-position-changed", payload);
                }
            }
        }
        // The out channel closing is not the pill ending: its only `Sender` lives
        // in a `thread_local!` on the main thread, so this loop normally only
        // unwinds while the app is shutting down. The pill's own lifetime is
        // observed in `MacosPill::send`, off the in-channel disconnect. Keep
        // this as the teardown log it actually is, rather than a second and
        // unreachable retirement hook.
        log::info!("Native macOS pill out channel closed");
    });
}
