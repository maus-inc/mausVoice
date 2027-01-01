use crate::db::preferences_queries::StartupSurfacePreferences;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{
    LogicalSize, Manager, PhysicalPosition, PhysicalSize, RunEvent, WebviewWindow, Window,
    WindowEvent,
};
use tauri_plugin_log::{RotationStrategy, Target, TargetKind, TimezoneStrategy};
use tauri_plugin_window_state::{AppHandleExt, StateFlags};

const AUTOSTART_HIDDEN_ARG: &str = "--mausvoice-autostart-hidden";

/// What a launch does with the dashboard once native setup has run.
///
/// The window is created hidden (`"visible": false` in `tauri.conf.json`), so
/// this decision is the only thing that ever puts the dashboard on screen. A
/// launch that starts minimized therefore never paints a dashboard it is about
/// to hide, and no timer or delay is involved.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum StartupVisibility {
    /// Show the dashboard, which is how a launch behaved before either
    /// preference existed.
    Dashboard,
    /// Keep the dashboard hidden and leave the tray icon as the way in.
    TrayOnly,
}

/// The one startup visibility decision.
///
/// Two inputs can ask for a hidden launch and they must not contradict each
/// other: the operating-system auto-launch entry passes
/// [`AUTOSTART_HIDDEN_ARG`] so signing in does not open the dashboard, and the
/// "Start minimized" preference asks for the same on every launch, including a
/// manual one. Either input hides the dashboard; a launch with neither shows
/// it.
///
/// A hidden launch is reached by the tray, which owns the existing "Open
/// Dashboard" action, so a third input overrides both: when the person hid the
/// tray icon in Appearance, the dashboard is the only entrance left and is
/// shown whatever the other two asked for. Hiding it there would leave a
/// process with no window and no tray item to open.
fn startup_visibility(
    launched_by_autostart: bool,
    start_minimized: bool,
    tray_icon_hidden: bool,
) -> StartupVisibility {
    if tray_icon_hidden {
        StartupVisibility::Dashboard
    } else if launched_by_autostart || start_minimized {
        StartupVisibility::TrayOnly
    } else {
        StartupVisibility::Dashboard
    }
}

/// The startup decision when the preference read may have failed.
///
/// A failed read leaves both preferences unknown, and the tray state with them.
/// A hidden launch is only safe when the tray is there to open it, so an
/// unknown state falls back to showing the dashboard: a window that should have
/// stayed hidden is a nuisance, while a hidden window whose tray icon is gone is
/// a running app with no way in.
fn startup_visibility_after_read(
    launched_by_autostart: bool,
    preferences: Result<StartupSurfacePreferences, String>,
) -> StartupVisibility {
    match preferences {
        Ok(preferences) => startup_visibility(
            launched_by_autostart,
            preferences.start_minimized,
            preferences.tray_icon_hidden,
        ),
        Err(err) => {
            log::error!("Failed to read the startup surface preferences: {err}");
            StartupVisibility::Dashboard
        }
    }
}

/// Whether a launch asked to start in the background.
///
/// The operating-system auto-launch entry passes [`AUTOSTART_HIDDEN_ARG`], so a
/// launch that carries it must not pull the dashboard forward. Generic over the
/// argument type because the two readers disagree: process start reads
/// `args_os`, which cannot panic on an argument that is not valid Unicode, while
/// the single-instance plugin hands its callback `String`s.
fn autostart_requested<I, S>(args: I) -> bool
where
    I: IntoIterator<Item = S>,
    S: AsRef<std::ffi::OsStr>,
{
    args.into_iter()
        .any(|arg| arg.as_ref() == std::ffi::OsStr::new(AUTOSTART_HIDDEN_ARG))
}

/// What a secondary launch request can do when it arrives.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Activation {
    /// The dashboard is registered, so surface it now.
    Now,
    /// The dashboard is not registered yet, so startup will surface it.
    Deferred,
}

/// Holds a secondary launch request until the dashboard can honour it.
///
/// The single-instance plugin starts accepting requests as soon as its own
/// setup hook runs, and Tauri creates the dashboard window later, in
/// `App::setup`. A request that lands in that interval used to be dropped by the
/// `get_webview_window("main")` guard, so the click did nothing and the
/// dashboard stayed hidden. This records the request instead and lets startup
/// apply it once the window exists.
///
/// Requests that arrive before then collapse into one activation, because one
/// visible dashboard answers all of them and running the platform surface call
/// once per launch is redundant work.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct ActivationGate {
    dashboard_ready: bool,
    pending: bool,
}

impl ActivationGate {
    const fn new() -> Self {
        Self {
            dashboard_ready: false,
            pending: false,
        }
    }

    /// Record a launch request and report what the caller has to do.
    fn request(&mut self) -> Activation {
        if self.dashboard_ready {
            Activation::Now
        } else {
            self.pending = true;
            Activation::Deferred
        }
    }

    /// Mark the dashboard registered, reporting whether a request is waiting.
    fn mark_dashboard_ready(&mut self) -> bool {
        self.dashboard_ready = true;
        std::mem::take(&mut self.pending)
    }
}

/// The one activation gate for this process.
static ACTIVATION_GATE: Mutex<ActivationGate> = Mutex::new(ActivationGate::new());

/// Take [`ACTIVATION_GATE`]. A poisoned mutex means some other thread panicked
/// while holding it, which says nothing about the request being recorded, so the
/// state is recovered rather than propagated as a second failure.
fn activation_gate() -> std::sync::MutexGuard<'static, ActivationGate> {
    ACTIVATION_GATE
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Default logical dimensions for the main window (matches `tauri.conf.json`).
const DEFAULT_MAIN_WIDTH: f64 = 1100.0;
const DEFAULT_MAIN_HEIGHT: f64 = 700.0;
/// Opt-in env var that opens the webview devtools on startup. Only read by
/// debug-assist builds, so it is gated the same way to keep release clippy clean.
#[cfg(feature = "debug-assist")]
const DEVTOOLS_ENV_VAR: &str = "MAUSVOICE_ENABLE_DEVTOOLS";

/// Maximum size of a single log file before the plugin rotates it.
/// At 25 MB and `MAX_LOG_FILES` kept files, the total log directory is
/// capped near 250 MB.
const MAX_LOG_FILE_SIZE: u128 = 25 * 1024 * 1024;

/// Number of rotated log files the plugin keeps on disk. Combined with
/// `MAX_LOG_FILE_SIZE` this bounds the log directory to roughly 250 MB.
const MAX_LOG_FILES: usize = 10;

/// Returns the default log level, or the level requested through the
/// `MAUSVOICE_LOG` environment variable when it parses to a known level.
/// `debug` and `trace` are reachable for opt-in troubleshooting; the
/// production default is `info` to keep file size and noise in check.
const MAUSVOICE_LOG_ENV: &str = "MAUSVOICE_LOG";

fn default_log_level() -> log::LevelFilter {
    if let Ok(raw) = std::env::var(MAUSVOICE_LOG_ENV) {
        match raw.trim().to_ascii_lowercase().as_str() {
            "trace" => return log::LevelFilter::Trace,
            "debug" => return log::LevelFilter::Debug,
            "info" => return log::LevelFilter::Info,
            "warn" | "warning" => return log::LevelFilter::Warn,
            "error" => return log::LevelFilter::Error,
            "off" => return log::LevelFilter::Off,
            _ => {}
        }
    }
    log::LevelFilter::Info
}

/// Minimum gap between two window-move log lines.
const MOVE_LOG_THROTTLE: Duration = Duration::from_millis(250);

/// Records where the window manager actually placed the main window while it
/// is being dragged.
///
/// The main window is frameless on Windows (`decorations: false` in
/// `tauri.conf.json`), so `data-tauri-drag-region` hands the gesture straight to
/// the window manager via `start_dragging` and the app never sees the pointer.
/// That makes a "the window will not drag past X" report impossible to triage
/// from the frontend: the only observable is the position the OS reports back.
/// Logging it next to the monitor geometry separates "the compositor clamped the
/// window" from "the drag never started"
/// (no `Moved` events at all — usually a missing `core:window:allow-start-dragging`
/// capability). Throttled so an ordinary drag does not flood the log.
fn log_main_window_move(window: &Window, position: &PhysicalPosition<i32>) {
    static LAST_LOG: Mutex<Option<Instant>> = Mutex::new(None);

    // Minimizing a window moves it to `(-32000, -32000)` on Windows and emits a
    // synthetic `Moved` event on Linux; skip logging move geometry while minimized.
    if window.is_minimized().unwrap_or(false) {
        return;
    }

    let Ok(mut last) = LAST_LOG.lock() else {
        return;
    };
    let now = Instant::now();
    // `is_some_and`, not `if let Some(previous)`: the throttle only compares, it
    // binds nothing it uses outside the test, and the nested `if let` invites the
    // reader to look for a use of `previous` that does not exist.
    if last.is_some_and(|previous| now.duration_since(previous) < MOVE_LOG_THROTTLE) {
        return;
    }
    *last = Some(now);
    drop(last);

    let window_size = window.inner_size().ok();
    match window.current_monitor() {
        Ok(Some(monitor)) => {
            let origin = monitor.position();
            let size = monitor.size();
            log::debug!(
                "main window moved to ({}, {}) window_size {:?} | monitor {:?} origin ({}, {}) size {}x{} scale {}",
                position.x,
                position.y,
                window_size,
                monitor.name(),
                origin.x,
                origin.y,
                size.width,
                size.height,
                monitor.scale_factor(),
            );
        }
        _ => log::debug!(
            "main window moved to ({}, {}) window_size {:?} | monitor unavailable",
            position.x,
            position.y,
            window_size
        ),
    }
}

/// Flags persisted by `tauri-plugin-window-state`.
///
/// Only size and maximized state are persisted; launch position is left to
/// the window configuration so a saved off-screen coordinate does not strand
/// the window. Including `MAXIMIZED` alongside `SIZE` ensures that closing the
/// app while maximized does not restore the full-screen dimensions as the
/// window's unmaximized size.
const WINDOW_STATE_FLAGS: StateFlags = StateFlags::SIZE.union(StateFlags::MAXIMIZED);

/// Last known unmaximized, unminimized physical inner size of the main window.
///
/// `tauri-plugin-window-state` 2.4.1 overwrites `state.width`/`state.height`
/// during `WindowEvent::Resized` on undecorated macOS windows (`!is_decorated()`
/// forces `is_maximized = false`) and on Linux (`configure-event` arrives
/// before `window-state-event` sets `is_maximized = true`). Keeping the last
/// normal size here lets `save_main_window_state` and startup sanitization
/// preserve a real unmaximized restore size across sessions.
static LAST_NORMAL_MAIN_SIZE: Mutex<Option<PhysicalSize<u32>>> = Mutex::new(None);
/// Tracks whether the main window's latest non-minimized resize was maximized or
/// filled the monitor work area, so closing/hiding on undecorated macOS or
/// exiting after `tauri-plugin-window-state`'s `RunEvent::Exit` callback does
/// not lose the maximized state.
static LAST_MAIN_MAXIMIZED: AtomicBool = AtomicBool::new(false);

/// Returns `true` for unminimized normal restore dimensions that fit within
/// the monitor work area without covering the entire work area. Near-work-area
/// dimensions (such as 1919x1039 on a 1920x1040 work area) remain valid.
fn is_normal_window_size(size: PhysicalSize<u32>, work_area: Option<PhysicalSize<u32>>) -> bool {
    if size.width == 0 || size.height == 0 {
        return false;
    }
    let Some(work) = work_area else {
        return true;
    };
    size.width <= work.width
        && size.height <= work.height
        && !is_work_area_window_size(size, work_area)
}

/// Returns `true` when `size` equals the monitor work area on both axes (the
/// geometry produced when the window is maximized on that monitor),
/// distinguishing it from near-work-area normal windows and oversized windows
/// saved on a larger monitor.
///
/// Exact equality (`==`) is intentional: `tao` derives both the borderless
/// maximize frame and `monitor.work_area().size` from the same native work-area
/// rect (`NSScreen.visibleFrame` / `_NET_WORKAREA`), whereas a pixel tolerance
/// would misclassify manually sized near-work-area windows (for example
/// `1919×1039` on a `1920×1040` work area) and discard the user's restore size.
fn is_work_area_window_size(size: PhysicalSize<u32>, work_area: Option<PhysicalSize<u32>>) -> bool {
    if size.width == 0 || size.height == 0 {
        return false;
    }
    let Some(work) = work_area else {
        return false;
    };
    size.width == work.width && size.height == work.height
}

/// Returns `true` on undecorated macOS windows where `tauri-plugin-window-state`
/// hardcodes `is_maximized = false` during `WindowEvent::Resized`.
fn infer_maximized_from_work_area(decorated: bool) -> bool {
    cfg!(target_os = "macos") && !decorated
}

/// Determines whether the restored main window came from a maximized session.
/// When `infer_from_work_area` is `true` (undecorated macOS), a saved or
/// restored size matching the monitor work area also counts as maximized.
fn is_maximized_session(
    saved: (PhysicalSize<u32>, bool),
    live: (PhysicalSize<u32>, bool),
    work_area: Option<PhysicalSize<u32>>,
    infer_from_work_area: bool,
) -> bool {
    saved.1
        || live.1
        || (infer_from_work_area
            && (is_work_area_window_size(saved.0, work_area)
                || is_work_area_window_size(live.0, work_area)))
}

fn current_work_area_size(window: &Window) -> Option<PhysicalSize<u32>> {
    window
        .current_monitor()
        .ok()
        .flatten()
        .map(|monitor| monitor.work_area().size)
}

fn default_main_physical_size(scale_factor: f64) -> PhysicalSize<u32> {
    let scale = if scale_factor > 0.0 {
        scale_factor
    } else {
        1.0
    };
    LogicalSize::new(DEFAULT_MAIN_WIDTH, DEFAULT_MAIN_HEIGHT).to_physical(scale)
}

fn record_main_window_resize(window: &Window, size: PhysicalSize<u32>) {
    if window.is_minimized().unwrap_or(false) || size.width == 0 || size.height == 0 {
        return;
    }
    let work_area = current_work_area_size(window);
    let decorated = window.is_decorated().unwrap_or(false);
    let infer_max = infer_maximized_from_work_area(decorated);
    let live_maximized = window.is_maximized().unwrap_or(false);
    let maximized = live_maximized || (infer_max && is_work_area_window_size(size, work_area));
    LAST_MAIN_MAXIMIZED.store(maximized, Ordering::SeqCst);
    if maximized || !is_normal_window_size(size, work_area) {
        return;
    }
    if let Ok(mut slot) = LAST_NORMAL_MAIN_SIZE.lock() {
        *slot = Some(size);
    }
}

fn window_state_file_path(app_handle: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    let app_dir = app_handle.path().app_config_dir().ok()?;
    Some(app_dir.join(app_handle.filename()))
}

fn read_saved_main_window_entry(app_handle: &tauri::AppHandle) -> (PhysicalSize<u32>, bool) {
    let Some(root) = window_state_file_path(app_handle)
        .and_then(|path| std::fs::read(path).ok())
        .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
    else {
        return (PhysicalSize::new(0, 0), false);
    };
    let Some(entry) = root.get("main") else {
        return (PhysicalSize::new(0, 0), false);
    };
    let width = entry.get("width").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
    let height = entry.get("height").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
    let maximized = entry
        .get("maximized")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    (PhysicalSize::new(width, height), maximized)
}

/// Ensures that the persisted `.window-state.json` entry for `"main"` retains
/// a normal unmaximized `width` and `height` and accurate `maximized` flag even
/// when the window was closed while maximized on macOS or Linux.
fn save_main_window_state(app_handle: &tauri::AppHandle) {
    let _ = app_handle.save_window_state(WINDOW_STATE_FLAGS);
    let Some(main_window) = app_handle.get_webview_window("main") else {
        return;
    };
    let work_area = main_window
        .current_monitor()
        .ok()
        .flatten()
        .map(|monitor| monitor.work_area().size);
    let scale = main_window.scale_factor().unwrap_or(1.0);
    let fallback_size = LAST_NORMAL_MAIN_SIZE
        .lock()
        .ok()
        .and_then(|slot| *slot)
        .filter(|&size| is_normal_window_size(size, work_area))
        .unwrap_or_else(|| default_main_physical_size(scale));
    let Some(state_path) = window_state_file_path(app_handle) else {
        return;
    };
    let Ok(bytes) = std::fs::read(&state_path) else {
        return;
    };
    let Ok(mut root) = serde_json::from_slice::<serde_json::Value>(&bytes) else {
        return;
    };
    let Some(main_entry) = root.get_mut("main").and_then(|v| v.as_object_mut()) else {
        return;
    };
    let saved_width = main_entry
        .get("width")
        .and_then(|v| v.as_u64())
        .unwrap_or(0) as u32;
    let saved_height = main_entry
        .get("height")
        .and_then(|v| v.as_u64())
        .unwrap_or(0) as u32;
    let saved_maximized = main_entry
        .get("maximized")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let saved_size = PhysicalSize::new(saved_width, saved_height);
    let decorated = main_window.is_decorated().unwrap_or(false);
    let infer_max = infer_maximized_from_work_area(decorated);
    let is_maximized = main_window.is_maximized().unwrap_or(false)
        || LAST_MAIN_MAXIMIZED.load(Ordering::SeqCst)
        || (infer_max && is_work_area_window_size(saved_size, work_area));
    let needs_size_fix = !is_normal_window_size(saved_size, work_area);
    let needs_max_fix = saved_maximized != is_maximized;
    if needs_size_fix || needs_max_fix {
        if needs_size_fix {
            let width = serde_json::Value::from(fallback_size.width);
            let height = serde_json::Value::from(fallback_size.height);
            main_entry.insert("width".to_string(), width);
            main_entry.insert("height".to_string(), height);
        }
        if needs_max_fix {
            let max_val = serde_json::Value::from(is_maximized);
            main_entry.insert("maximized".to_string(), max_val);
        }
        if let Ok(updated) = serde_json::to_vec_pretty(&root) {
            let _ = std::fs::write(&state_path, updated);
        }
    }
}

/// Repairs the main window's normal restore geometry if `tauri-plugin-window-state`
/// restored work-area / full-screen dimensions as the window's unmaximized size.
fn sanitize_restored_main_window(main_window: &WebviewWindow) {
    let Ok(inner_size) = main_window.inner_size() else {
        return;
    };
    let work_area = main_window
        .current_monitor()
        .ok()
        .flatten()
        .map(|monitor| monitor.work_area().size);
    let scale = main_window.scale_factor().unwrap_or(1.0);
    let saved = read_saved_main_window_entry(main_window.app_handle());
    let (saved_size, _) = saved;
    let live_maximized = main_window.is_maximized().unwrap_or(false);
    let live = (inner_size, live_maximized);
    let decorated = main_window.is_decorated().unwrap_or(false);
    let infer_max = infer_maximized_from_work_area(decorated);
    let was_maximized = is_maximized_session(saved, live, work_area, infer_max);
    LAST_MAIN_MAXIMIZED.store(was_maximized, Ordering::SeqCst);

    if is_normal_window_size(inner_size, work_area) {
        if let Ok(mut slot) = LAST_NORMAL_MAIN_SIZE.lock() {
            *slot = Some(inner_size);
        }
        if was_maximized && !live_maximized {
            let _ = main_window.maximize();
        }
        return;
    }

    if was_maximized && is_normal_window_size(saved_size, work_area) {
        if let Ok(mut slot) = LAST_NORMAL_MAIN_SIZE.lock() {
            *slot = Some(saved_size);
        }
        if !live_maximized {
            let _ = main_window.maximize();
        }
        return;
    }

    let default_physical = default_main_physical_size(scale);
    if let Ok(mut slot) = LAST_NORMAL_MAIN_SIZE.lock() {
        *slot = Some(default_physical);
    }

    let default_logical = LogicalSize::new(DEFAULT_MAIN_WIDTH, DEFAULT_MAIN_HEIGHT);
    let _ = main_window.unmaximize();
    let _ = main_window.set_size(default_logical);
    let _ = main_window.center();
    if was_maximized {
        let _ = main_window.maximize();
    }
}

/// The warm capture handle, if the app has one.
fn warm_capture(app_handle: &tauri::AppHandle) -> Option<Arc<dyn crate::platform::WarmCapture>> {
    app_handle
        .try_state::<Arc<dyn crate::platform::WarmCapture>>()
        .map(|warm| warm.inner().clone())
}

/// Releases a held microphone before the process tears down.
///
/// A held stream keeps the OS microphone indicator lit. Dropping the stream at
/// process exit is not enough on macOS, where the audio unit only stops in its
/// own drop and the process can be killed before it runs, so the device is
/// released explicitly and the indicator goes out with the window rather than a
/// moment later, or not at all.
///
/// Only a stream that is actually held is released. Closing one that is merely
/// inside a linger window would throw away the pre-roll the linger exists to
/// keep, and the process is exiting anyway.
fn release_held_microphone(app_handle: &tauri::AppHandle) {
    let Some(warm) = warm_capture(app_handle) else {
        return;
    };
    // The structural question, not the usability one. This used to ask
    // `is_ready`, whose own comment says it is the structural question and is
    // wrong: `is_ready` is what the dialog shows, and it answers `false` for a
    // stream that opened and never delivered. That is precisely the stream that
    // holds the device with the indicator lit and that this call exists to
    // release, so the one case that needed it was the one it skipped.
    if warm.has_held_stream() {
        log::info!("releasing the held microphone before exit");
        warm.warm_close();
    }
}

/// Reopens a held microphone after the device set may have changed.
///
/// Plugging in a headset while the microphone is held is the common case: the
/// old stream is still running on the old device, so without this the next press
/// records from the device that is no longer the default. This runs when the
/// window gains focus, which is the moment a user has most likely just come back
/// from plugging something in, and it costs one device enumeration.
///
/// The work happens on its own thread because focus is delivered on the event
/// loop and enumeration can take tens of milliseconds.
fn refresh_warm_device(app_handle: &tauri::AppHandle) {
    let Some(warm) = warm_capture(app_handle) else {
        return;
    };
    // Even reading the warm slot now crosses the CPAL owner thread. Keep both
    // the structural check and the potentially blocking refresh off this loop.
    let spawned = std::thread::Builder::new()
        .name("warm-refresh".to_string())
        .spawn(move || {
            // A panic here would otherwise unwind out of this detached thread and
            // leave only a stderr line the app log never sees. Catch it so a driver
            // fault while re-enumerating devices is recorded against the app.
            let refreshed = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                if warm.has_held_stream() {
                    warm.refresh_device();
                }
            }));
            if refreshed.is_err() {
                log::error!(
                    "Refreshing the held microphone panicked; the next press opens a device"
                );
            }
        });
    if let Err(err) = spawned {
        log::warn!("could not check the held device after focus: {err}");
    }
}

/// Puts the existing dashboard on screen and records the outcome.
///
/// Every request-driven activation goes through here, so the log separates a
/// launch request from a dashboard activation, which is the pair a
/// duplicate-window report has to tell apart. The startup visibility decision
/// below keeps its own log context for the same call.
fn activate_dashboard(app_handle: &tauri::AppHandle) {
    let Some(window) = app_handle.get_webview_window("main") else {
        log::error!("Dashboard activation failed: the main window is not registered");
        return;
    };
    match crate::platform::surface_dashboard_window(&window) {
        Ok(()) => log::info!("Dashboard activated"),
        Err(err) => log::error!("Dashboard activation failed: {err}"),
    }
}

/// What a secondary launch asked for once its arguments have been read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SecondaryLaunch {
    /// An auto-launch, which must leave the dashboard exactly as it is.
    StayHidden,
    /// Surface the dashboard now.
    Activate,
    /// Record the request for startup to surface the dashboard.
    Defer,
}

/// Decides what a secondary launch request does, and records it if it cannot be
/// honoured yet.
///
/// Split from the window call so both the decision and its effect on the gate
/// can be tested. An auto-launch returns `StayHidden` without touching the gate,
/// so it cannot make a later startup surface the window either.
fn secondary_launch_action(args: &[String], gate: &mut ActivationGate) -> SecondaryLaunch {
    if autostart_requested(args) {
        return SecondaryLaunch::StayHidden;
    }
    match gate.request() {
        Activation::Now => SecondaryLaunch::Activate,
        Activation::Deferred => SecondaryLaunch::Defer,
    }
}

/// Handles a launch that reached an already running mausVoice.
///
/// This runs on the single-instance plugin's own thread, which is the main
/// thread on Windows and a background thread on macOS and Linux, so it may
/// arrive before Tauri has created the dashboard window.
fn handle_secondary_launch(app_handle: &tauri::AppHandle, args: Vec<String>, _cwd: String) {
    log::debug!("Secondary launch request arguments: {args:?}");
    // Bound to a local so the guard is released before any window call: the
    // platform surface call blocks until the main thread runs it, and the main
    // thread is the one that marks the dashboard ready.
    let action = secondary_launch_action(&args, &mut activation_gate());
    match action {
        SecondaryLaunch::StayHidden => {
            // An auto-launch that arrives while the app is already running asked
            // to stay in the background, so it must not pull the dashboard
            // forward.
            log::info!(
                "Secondary launch request is an auto-launch, so the dashboard stays as it is"
            );
        }
        SecondaryLaunch::Activate => {
            log::info!("Secondary launch request accepted, activating the dashboard");
            activate_dashboard(app_handle);
        }
        SecondaryLaunch::Defer => log::info!(
            "Secondary launch request arrived before the dashboard was ready, so startup will activate it"
        ),
    }
}

/// Handles application lifecycle events.
///
/// On exit the window size/position are persisted, the global keyboard listener
/// is stopped, and a held microphone is released; on macOS `Reopen` the main
/// window is surfaced again.
fn handle_run_event(app_handle: &tauri::AppHandle, event: RunEvent) {
    match &event {
        RunEvent::ExitRequested { .. } => {
            save_main_window_state(app_handle);
            release_held_microphone(app_handle);
            #[cfg(target_os = "windows")]
            crate::platform::window::stop_webview_keepalive();
            // A pill that is still starting is not published anywhere, and a
            // wedged one never reads the closed pipe, so an exit has to stop it
            // through the handle its startup still holds.
            crate::pill_process::kill_pending_pill(app_handle);
            if let Err(err) = crate::platform::keyboard::stop_key_listener() {
                log::error!("Failed to stop keyboard listener on exit: {err}");
            }
        }
        RunEvent::Exit => {
            save_main_window_state(app_handle);
            #[cfg(target_os = "windows")]
            crate::platform::window::stop_webview_keepalive();
            // Belt and braces: `ExitRequested` may never fire on a hard quit,
            // and a stream still open here would keep the device lit until the
            // process is gone. The same applies to a pill still starting, which
            // dropping the child would leave running as an orphan. The kill
            // takes the child out of its slot, so the second call is a no-op.
            release_held_microphone(app_handle);
            crate::pill_process::kill_pending_pill(app_handle);
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => {
            log::info!("Application reopen request, activating the dashboard");
            activate_dashboard(app_handle);
        }
        _ => {}
    }
}

/// The navigation URL as a log may record it: scheme, host and path only.
///
/// A floating window's URL is validated before it is loaded, but the query is
/// not part of that validation, so it never reaches the log. Startup
/// diagnostics should stay shareable without recording what the user was
/// looking at. The origin alone is not enough: userinfo is caller-supplied and
/// a floating window may load a `data:` URL, which carries the whole document,
/// so only the schemes the app itself loads keep their host and path.
fn navigation_url_for_log(url: &tauri::Url) -> String {
    match url.scheme() {
        "http" | "https" | "tauri" | "asset" => format!(
            "{}://{}{}",
            url.scheme(),
            url.host_str().unwrap_or_default(),
            url.path()
        ),
        scheme => format!("{scheme}:"),
    }
}

fn handle_window_event(window: &Window, event: &WindowEvent) {
    // `matches!` rather than an `if let`: there is no binding to capture, and a
    // refutable binding that captures nothing reads as if it might.
    if matches!(event, WindowEvent::Focused(true)) {
        refresh_warm_device(window.app_handle());
    }
    match event {
        WindowEvent::Destroyed => crate::commands::retire_recording_window(window),
        WindowEvent::CloseRequested { api, .. } if window.label() == "main" => {
            api.prevent_close();
            save_main_window_state(window.app_handle());
            // Use the webview window for hide_main_window (which
            // needs &WebviewWindow, not &Window from on_window_event).
            if let Some(main_ww) = window.app_handle().get_webview_window("main") {
                if let Err(err) = crate::platform::window::hide_main_window(&main_ww) {
                    log::error!("Failed to hide main window: {err}");
                }
            }
        }
        WindowEvent::Resized(size) if window.label() == "main" => {
            record_main_window_resize(window, *size);
        }
        // On Windows, WebView2 automatically freezes JS execution when the
        // hosting window is occluded (fully covered by another window) or
        // minimized. This breaks global hotkey detection via keys_held events.
        // Counter this by re-asserting WebView visibility whenever focus is lost,
        // and running a periodic keepalive to defeat ongoing occlusion detection.
        WindowEvent::Moved(position) if window.label() == "main" => {
            log_main_window_move(window, position);
        }
        #[cfg(target_os = "windows")]
        WindowEvent::Focused(focused) => {
            if window.label() == "main" && !focused {
                crate::platform::window::keep_webview_active(window.app_handle(), "main");
                crate::platform::window::set_webview_keepalive(true);
            }
            if window.label() == "main" && *focused {
                crate::platform::window::set_webview_keepalive(false);
            }
        }
        _ => {}
    }
}

/// Removes voice activation clips whose descriptor never saved, such as after a
/// crash between writing the WAV and the preference write. Failures are logged,
/// not fatal: a leftover clip is harmless until the next sweep.
fn sweep_orphaned_voice_samples(handle: &tauri::AppHandle, pool: sqlx::SqlitePool) {
    let Ok(data_dir) = handle.path().app_data_dir() else {
        log::warn!("Skipped the voice activation sample sweep: no app data directory");
        return;
    };
    let samples_dir = data_dir.join("voice-activation-samples");
    let stored =
        tauri::async_runtime::block_on(crate::db::preferences_queries::fetch_user_preferences(
            pool,
            crate::db::preferences_queries::LOCAL_USER_ID,
        ));
    let raw = match stored {
        Ok(Some(prefs)) => prefs.voice_activation_samples,
        Ok(None) => String::new(),
        Err(error) => {
            log::warn!("Skipped the voice activation sample sweep: {error}");
            return;
        }
    };
    match crate::voice_activation::sample::sweep_orphaned_samples(&samples_dir, &raw) {
        Ok(0) => {}
        Ok(removed) => log::info!("Removed {removed} orphaned voice activation sample(s)"),
        Err(error) => log::warn!("Voice activation sample sweep failed: {error}"),
    }
}

fn setup_app(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    // Chained rather than replaced. The previous hook wrote only to the log
    // file, and a setup failure exits without a console on Windows and
    // when launched from Finder or a desktop entry, so the reason was
    // invisible everywhere except a log nothing points the user at.
    let previous_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        log::error!("PANIC: {info}");
        previous_hook(info);
    }));

    log::info!("Starting application setup...");
    // Read once, before anything can consume it: the startup diagnostics record
    // it, and the dashboard visibility decision below is the same value. The
    // auto-launch marker is the only thing that separates an operating-system
    // launch from one the person started, so both readings must agree.
    let autostart_launch = autostart_requested(std::env::args_os());
    let timeline = crate::system::diagnostics::StartupTimeline::new();
    log::info!("Primary launch (autostart={autostart_launch})");
    // Before any command can read a stored API key: a host with no OS device id keeps its
    // fallback secret here, and the first read of a key must find the same one every run.
    match app.path().app_config_dir() {
        Ok(dir) => crate::system::crypto::init_fallback_secret_dir(dir),
        Err(error) => log::warn!("no config dir for the fallback secret: {error}"),
    }
    timeline.begin("setup-backup-recovery");
    crate::system::backup::cleanup_stale_staging(app.handle());
    if let Err(error) = crate::system::backup::recover_interrupted_restore(app.handle()) {
        log::error!("Could not recover an interrupted profile restore: {error}");
        return Err(error.into());
    }

    timeline.begin("setup-clear-recovery");
    // A clear can be interrupted after this process has deleted some
    // local data. Restore the native barrier before opening the DB or
    // accepting renderer commands; the clear dialog will retry and
    // remove the marker only after both native and browser cleanup.
    let clear_recovery_pending =
        match crate::system::local_data_clear_marker::is_pending(app.handle()) {
            Ok(true) => {
                log::warn!("Recovering an interrupted local-data clear");
                crate::db::local_data_write_gate::recover_pending_local_data_clear();
                true
            }
            Ok(false) => false,
            Err(error) => {
                log::error!("Unable to inspect the local-data clear marker: {error}");
                crate::db::local_data_write_gate::recover_pending_local_data_clear();
                // A marker we cannot inspect must fail closed just like a
                // marker confirmed to be pending.
                true
            }
        };

    // Preserve GGML files from the old app-data/models location before
    // the desktop sidecars start using app-data/transcription-models.
    if let Err(err) = crate::system::paths::migrate_legacy_models(app.handle()) {
        log::error!("Failed to migrate legacy transcription models: {err}");
    }

    // Record the Windows elevation state once. An unelevated low-level
    // keyboard hook cannot observe input delivered to a higher-integrity
    // window (UIPI), so this is the first thing to check when a user
    // reports hotkeys failing over an elevated app.
    //
    // Spin up the OS-level sleep/wake and session-unlock watcher so
    // the global keyboard hook can be re-armed after resume. Without
    // this the hotkey stops firing after a laptop sleep or a fast
    // user-switch unlock.
    #[cfg(target_os = "windows")]
    {
        crate::platform::windows::permissions::log_elevation_state();
        crate::platform::windows::lifecycle::start_watcher(app.handle());
    }

    timeline.begin("setup-diagnostics");
    // Purge old log files, keeping the latest 10
    crate::system::diagnostics::purge_old_logs(app.handle());

    // Write startup diagnostics for debugging
    crate::system::diagnostics::write_startup_diagnostics(app.handle(), autostart_launch);

    timeline.begin("setup-database-gate");
    // `database_path` may copy a legacy database, and `open_app_database`
    // runs data-moving SQL migrations. Hold the native write mutex across
    // both. During clear recovery, this special startup lease does not open
    // the gate: it only lets setup reach the retry dialog, while all normal
    // renderer and remote writes remain rejected.
    let _startup_database_write_guard = tauri::async_runtime::block_on(
        crate::db::local_data_write_gate::lock_startup_database_migration(clear_recovery_pending),
    )
    .map_err(|error| -> Box<dyn std::error::Error> { Box::new(error) })?;

    // Run staged Voquill migration before opening `mausvoice.db`, unless we are
    // recovering an interrupted local-data clear (which must finish wiping
    // before any new data is admitted). Fail closed if migration directories
    // cannot be resolved so we never initialize a fresh DB that would mask a
    // legacy profile or bypass unrestored pre-retry backup checks.
    timeline.begin("setup-voquill-migration");
    if !clear_recovery_pending {
        let migration_dirs = crate::system::voquill_migration::MigrationDirs::from_app(
            app.handle(),
        )
        .map_err(|err| -> Box<dyn std::error::Error> {
            log::error!("Failed to resolve Voquill migration directories: {err}");
            err.into()
        })?;
        let report = tauri::async_runtime::block_on(
            crate::system::voquill_migration::run_startup_migration(&migration_dirs),
        );
        if report.legacy_detected {
            log::info!(
                "Voquill startup migration completed with status={:?}, db={:?}, attention_keys={}",
                report.status,
                report.database_phase,
                report.counts.providers_needing_attention
            );
        }
        crate::system::voquill_migration::ensure_no_unrestored_pre_retry_backup(&migration_dirs)
            .map_err(|err| -> Box<dyn std::error::Error> {
                log::error!("{err}");
                err.into()
            })?;
        crate::system::voquill_migration::ensure_no_pending_promotion_recovery(&migration_dirs)
            .map_err(|err| -> Box<dyn std::error::Error> {
                log::error!("{err}");
                err.into()
            })?;
        crate::system::voquill_migration::ensure_no_uncheckpointed_initial_migration(
            &migration_dirs,
            &report,
        )
        .map_err(|err| -> Box<dyn std::error::Error> {
            log::error!("{err}");
            err.into()
        })?;
    }

    timeline.begin("setup-database-open");
    let db_path = {
        let handle = app.handle();
        crate::system::paths::database_path(handle)
            .map_err(|err| -> Box<dyn std::error::Error> { Box::new(err) })?
    };

    // The path belongs in the failure. A database that cannot be opened leaves the
    // app unable to start, so this error is the only account of what
    // happened, and without the path neither the log nor a crash report
    // says which file to look at.
    let pool = tauri::async_runtime::block_on(crate::db::open::open_app_database(&db_path))
        .map_err(|err| -> Box<dyn std::error::Error> {
            let message = format!(
                "could not open the database at {}: {err}",
                db_path.display()
            );
            log::error!("{message}");
            message.into()
        })?;

    timeline.begin("setup-retention");
    // History has a hard limit, and an installation that predates it can hold
    // more rows than the limit allows. This runs while the startup write guard
    // is still held, so the cleanup finishes before the renderer can read
    // History or admit a new row, and it never runs over a clear that is still
    // being recovered: that database is about to be wiped.
    if !clear_recovery_pending {
        match tauri::async_runtime::block_on(crate::commands::run_startup_transcription_retention(
            app.handle().clone(),
            pool.clone(),
        )) {
            Ok(report) => log::info!(
                "History retention at startup evicted {} rows and cleared {} audio snapshots",
                report.evicted_ids.len(),
                report.cleared_audio_ids.len()
            ),
            Err(err) => log::error!("Failed to enforce the History retention limit: {err}"),
        }
    }
    drop(_startup_database_write_guard);
    timeline.begin("setup-state");
    app.manage(crate::state::OptionKeyDatabase::new(pool.clone()));
    app.manage(crate::state::OpenAiCompatibleRequestScopes::default());
    // Setup runs before any command, so no recording can be writing a clip now.
    sweep_orphaned_voice_samples(app.handle(), pool.clone());
    app.manage(crate::state::OverlayState::new());
    app.manage(crate::state::RemoteReceiverState::new());
    app.manage(crate::state::UpdaterDownloads::default());
    app.manage(crate::state::FloatingWindowState::new());
    app.manage(crate::voice_activation::service::VoiceActivationState::default());
    #[cfg(desktop)]
    {
        // Whether startup itself put the dashboard on screen. A launch request
        // that arrived during startup is already answered in that case.
        let mut dashboard_on_screen = false;
        timeline.begin("setup-window");
        if let Some(main_window) = app.get_webview_window("main") {
            sanitize_restored_main_window(&main_window);
            // The preferences are read here rather than from the renderer
            // because the first show happens before the frontend has loaded. A
            // launch that needs the dashboard shown keeps exactly the behaviour
            // it had before either preference existed.
            let startup = tauri::async_runtime::block_on(
                crate::db::preferences_queries::fetch_startup_surface_preferences(pool.clone()),
            )
            .map_err(|err| err.to_string());
            let visibility = startup_visibility_after_read(autostart_launch, startup);
            log::info!("Startup dashboard visibility: {visibility:?}");
            let applied = match visibility {
                StartupVisibility::Dashboard => {
                    crate::platform::surface_dashboard_window(&main_window)
                }
                StartupVisibility::TrayOnly => {
                    crate::platform::window::hide_main_window(&main_window)
                }
            };
            dashboard_on_screen = visibility == StartupVisibility::Dashboard && applied.is_ok();
            if let Err(err) = applied {
                log::error!("Failed to apply startup window visibility {visibility:?}: {err}");
            }
        }

        // This is the first moment a secondary launch request can be honoured:
        // the dashboard is registered and its startup visibility is applied, so
        // a request that arrived earlier is applied now instead of being lost.
        // Marking readiness outside the window guard keeps a missing window from
        // deferring every later request forever.
        let deferred_activation = activation_gate().mark_dashboard_ready();
        if deferred_activation {
            if dashboard_on_screen {
                log::info!("A launch request that arrived during startup is already on screen");
            } else {
                log::info!("Activating the dashboard for a request that arrived during startup");
                activate_dashboard(app.handle());
            }
        }

        #[cfg(target_os = "windows")]
        crate::platform::window::start_webview_keepalive(app.handle());

        timeline.begin("setup-tray");
        crate::system::tray::setup_tray(app)
            .map_err(|err| -> Box<dyn std::error::Error> { Box::new(err) })?;

        let app_handle = app.handle();

        // One manager, registered under two capabilities. The press adopts the
        // held stream inside the recorder's start path, so a second manager
        // would open a second device and defeat the hold entirely.
        timeline.begin("setup-audio");
        let (recorder, warm) = crate::platform::audio::new_audio_backends();
        app.manage(recorder);
        app.manage(warm);
        app.manage(std::sync::Arc::new(
            crate::platform::recording_ownership::RecordingOwnership::default(),
        ));

        // Pre-warm audio output for instant chime playback
        crate::system::audio_feedback::warm_audio_output();
        timeline.begin("setup-native-pill");
        // The result is acted on: a pill that cannot even be attempted settles
        // the pill surface to the composer straight away, and one that fails
        // later reports through `PillStartup`. Either way setup continues, so a
        // missing or unresponsive optional sidecar never blocks the dashboard.
        // The readiness wait finishes on its own thread, so the spawn takes a
        // clone of this timeline rather than borrowing the setup stack.
        let overlay_start = crate::overlay::try_create_native_overlays(app_handle, &timeline);
        if let crate::platform::OverlayStart::Unavailable(failure) = overlay_start {
            crate::pill_process::report_pill_unavailable(app_handle, failure);
        }
    }

    timeline.begin("setup-background-services");
    if crate::platform::get_hotkey_strategy() == "bridge" {
        crate::platform::init::ensure_background_services();
        crate::system::bridge_server::start(app.handle().clone());
        crate::platform::compositor::deploy_trigger_script(app.handle());
    }
    // The capability itself is omitted from stable binaries. Keeping this
    // behind the same compile-time feature makes the environment variable
    // intentionally ineffective if it is set for a release build.
    #[cfg(feature = "debug-assist")]
    if std::env::var(DEVTOOLS_ENV_VAR).is_ok() {
        log::info!("{DEVTOOLS_ENV_VAR} detected, opening dev tools...");
        if let Some(main_window) = app.get_webview_window("main") {
            main_window.open_devtools();
        }
    }

    timeline.begin("setup-complete");
    Ok(())
}

#[cfg(target_os = "linux")]
#[derive(Debug)]
enum MainFrameProbe {
    Reachable,
    Missing,
    Indeterminate(gtk::glib::Error),
}

#[cfg(target_os = "linux")]
fn probe_linux_recording_document(
    view: &webkit2gtk::WebView,
    complete: impl FnOnce(MainFrameProbe) + 'static,
) {
    use webkit2gtk::WebViewExt;

    // The signal doesn't name a document and can also describe a subframe.
    // Probe the current main frame with a serializable constant in an isolated
    // world. WebKit returns InvalidResult for no running process; a living main
    // frame returns the constant. Don't treat other errors/timeouts as a crash.
    #[allow(deprecated)] // Keep the same GTK API floor as Tauri/Wry.
    view.run_javascript_in_world(
        "true",
        "maus-recording-lifecycle",
        None::<&gtk::gio::Cancellable>,
        move |reply| {
            complete(match reply {
                Ok(_) => MainFrameProbe::Reachable,
                Err(error) if error.matches(webkit2gtk::JavascriptError::InvalidResult) => {
                    MainFrameProbe::Missing
                }
                Err(error) => MainFrameProbe::Indeterminate(error),
            });
        },
    );
}

#[cfg(target_os = "linux")]
fn recording_lifecycle_plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri::plugin::Builder::new("recording-lifecycle")
        .on_webview_ready(|webview| {
            use webkit2gtk::WebViewExt;
            let window = webview.window();
            if let Err(error) = webview.with_webview(move |native| {
                native
                    .inner()
                    .connect_web_process_terminated(move |view, _| {
                        if let Some(cleanup) =
                            crate::commands::prepare_recording_crash_cleanup(&window)
                        {
                            probe_linux_recording_document(view, move |probe| match probe {
                                MainFrameProbe::Missing => cleanup(),
                                MainFrameProbe::Indeterminate(error) => {
                                    log::debug!("Recording crash probe was inconclusive: {error}");
                                }
                                MainFrameProbe::Reachable => {}
                            });
                        }
                    });
            }) {
                log::error!("Failed to watch recording webview termination: {error}");
            }
        })
        .build()
}

#[cfg(all(test, target_os = "linux"))]
mod recording_lifecycle_tests {
    use super::{probe_linux_recording_document, MainFrameProbe};
    use gtk::{glib, prelude::*};
    use std::{
        cell::{Cell, RefCell},
        rc::Rc,
        time::Duration,
    };
    use webkit2gtk::{LoadEvent, WebView, WebViewExt};

    #[test]
    #[ignore = "requires a GTK display and a working WebKit renderer"]
    fn webkit_main_frame_probe_distinguishes_live_page_and_process_exit() {
        gtk::init().unwrap();
        let view = WebView::new();
        let window = gtk::Window::new(gtk::WindowType::Toplevel);
        window.add(&view);
        window.show_all();
        let event_loop = glib::MainLoop::new(None, false);
        let living = Rc::new(RefCell::new(None));
        let exited = Rc::new(RefCell::new(None));

        let on_load = view.connect_load_changed({
            let living = Rc::clone(&living);
            move |view, event| {
                if event != LoadEvent::Finished {
                    return;
                }
                let living = Rc::clone(&living);
                let active_view = view.clone();
                probe_linux_recording_document(view, move |missing| {
                    living.replace(Some(missing));
                    active_view.terminate_web_process();
                });
            }
        });
        let on_exit = view.connect_web_process_terminated({
            let exited = Rc::clone(&exited);
            let event_loop = event_loop.clone();
            move |view, _| {
                let exited = Rc::clone(&exited);
                let event_loop = event_loop.clone();
                probe_linux_recording_document(view, move |missing| {
                    exited.replace(Some(missing));
                    event_loop.quit();
                });
            }
        });
        let timed_out = Rc::new(Cell::new(false));
        let timeout = glib::timeout_add_local_once(Duration::from_secs(15), {
            let event_loop = event_loop.clone();
            let timed_out = Rc::clone(&timed_out);
            move || {
                timed_out.set(true);
                event_loop.quit();
            }
        });
        view.load_html("<!doctype html><title>Live document</title>", None);
        event_loop.run();
        if !timed_out.get() {
            timeout.remove();
        }
        view.disconnect(on_load);
        view.disconnect(on_exit);
        assert!(
            !timed_out.get(),
            "no WebKit termination probe reply; live probe was {:?}",
            living.borrow()
        );
        let living = living.take();
        let exited = exited.take();
        assert!(
            matches!(living, Some(MainFrameProbe::Reachable)),
            "live main frame: {living:?}"
        );
        assert!(
            matches!(exited, Some(MainFrameProbe::Missing)),
            "terminated main frame: {exited:?}"
        );
    }
}

/// Builds the Tauri application: plugins (single instance, logging, autostart,
/// updater, window state), the invoke handler, and window event wiring.
pub fn build() -> tauri::Builder<tauri::Wry> {
    let updater_builder = tauri_plugin_updater::Builder::new();

    // Registered before every other plugin, which is the plugin's documented
    // requirement: its setup hook is what takes the single-instance lock, so a
    // launch that arrives before that lock exists is not recognised as a second
    // launch at all. It then starts a complete instance of its own, and each
    // instance creates its own dashboard window. Tauri runs plugin setup hooks
    // in registration order, during `build`, and creates the configured
    // windows later in `App::setup`, so this is the earliest the lock can exist.
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(handle_secondary_launch));

    #[cfg(target_os = "linux")]
    let builder = builder.plugin(recording_lifecycle_plugin());

    builder
        .plugin({
            let file_name = chrono::Local::now()
                .format("mausvoice_%Y-%m-%d_%H%M%S")
                .to_string();
            tauri_plugin_log::Builder::new()
                .targets([
                    Target::new(TargetKind::LogDir {
                        file_name: Some(file_name),
                    }),
                    Target::new(TargetKind::Stdout),
                    Target::new(TargetKind::Webview),
                ])
                .max_file_size(MAX_LOG_FILE_SIZE)
                .rotation_strategy(RotationStrategy::KeepSome(MAX_LOG_FILES))
                .level(default_log_level())
                .level_for("hyper_util", log::LevelFilter::Info)
                .level_for("reqwest", log::LevelFilter::Info)
                .timezone_strategy(TimezoneStrategy::UseLocal)
                .format(|out, message, record| {
                    let now = chrono::Local::now();
                    let raw_message = message.to_string();
                    let sanitized = crate::utils::log_sanitizer::sanitize_log_content(&raw_message);
                    out.finish(format_args!(
                        "[{}][{}][{}] {}",
                        now.format("%Y-%m-%d][%H:%M:%S%.3f"),
                        record.level(),
                        record.target(),
                        sanitized
                    ))
                })
                .build()
        })
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![AUTOSTART_HIDDEN_ARG]),
        ))
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_dialog::init())
        // Database management and migrations are handled in setup via `open_app_database`.
        // The legacy tauri_plugin_sql plugin is intentionally omitted to avoid preloading
        // file locks that prevent quarantine recovery on Windows.
        .plugin(updater_builder.build())
        .plugin(tauri_plugin_os::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_websocket::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(
            tauri_plugin_window_state::Builder::new()
                // Only persist/restore the window SIZE and MAXIMIZED state. The
                // launch position is owned by `center: true` in tauri.conf.json
                // — restoring a saved position used to spawn the window wherever
                // it last sat (and defaulted to the top-left corner on a fresh
                // install).
                .with_state_flags(WINDOW_STATE_FLAGS)
                .with_denylist(&["pill"])
                .with_filter(|label| label == "main")
                .build(),
        )
        .on_page_load(|webview, payload| {
            // Navigation is the last thing between a started process and a
            // painted dashboard, so both ends are logged. A blank window with
            // no "finished" line names the navigation as the stall instead of
            // leaving the whole window layer unaccounted for.
            log::info!(
                "startup stage=webview-navigation result={} label={} url={}",
                match payload.event() {
                    tauri::webview::PageLoadEvent::Started => "started",
                    tauri::webview::PageLoadEvent::Finished => "finished",
                },
                webview.label(),
                navigation_url_for_log(payload.url())
            );
            if payload.event() == tauri::webview::PageLoadEvent::Started {
                // Wry emits Started at document commit (WKWebView/WebKitGTK)
                // or ContentLoading (WebView2), not at provisional navigation.
                // The previous document can no longer release its capture lease.
                // Crash probes can stop an exact native take, but only commit
                // or destruction retires the document and its browser lease.
                crate::commands::retire_recording_window(&webview.window());
            }
        })
        .on_window_event(handle_window_event)
        .setup(setup_app)
        .invoke_handler(tauri::generate_handler![
            crate::commands::user_get_one,
            crate::commands::user_record_usage,
            crate::commands::daily_activity_list,
            crate::commands::user_set_one,
            crate::commands::user_preferences_get,
            crate::commands::user_preferences_set,
            crate::commands::user_preferences_set_expansion_flags,
            crate::commands::user_preferences_compare_set_expansion_flags,
            crate::commands::list_microphones,
            crate::commands::list_gpus,
            crate::commands::get_system_capabilities,
            crate::commands::get_screen_visible_area,
            crate::commands::get_monitor_at_cursor,
            crate::commands::check_microphone_permission,
            crate::commands::request_microphone_permission,
            crate::commands::check_accessibility_permission,
            crate::commands::request_accessibility_permission,
            crate::commands::get_current_app_info,
            crate::commands::app_target_upsert,
            crate::commands::app_target_list,
            crate::commands::paired_remote_device_upsert,
            crate::commands::paired_remote_device_list,
            crate::commands::paired_remote_device_delete,
            crate::commands::remote_receiver_start,
            crate::commands::remote_receiver_stop,
            crate::commands::remote_receiver_status,
            crate::commands::remote_sender_deliver_final_text,
            crate::commands::remote_sender_pair_with_receiver,
            crate::commands::recording_generation,
            crate::commands::claim_browser_recording,
            crate::commands::release_browser_recording,
            crate::commands::start_recording,
            crate::commands::voice_activation_start,
            crate::commands::voice_activation_stop,
            crate::commands::voice_activation_decline,
            crate::commands::voice_activation_status,
            crate::commands::voice_activation_test_phrase,
            crate::commands::voice_activation_record_sample,
            crate::commands::voice_activation_sample_audio,
            crate::commands::voice_activation_delete_sample,
            crate::commands::stop_recording,
            crate::commands::acknowledge_recording,
            crate::commands::discard_recording,
            crate::commands::force_stop_recording,
            crate::commands::pause_recording,
            crate::commands::resume_recording,
            crate::commands::store_transcription_audio,
            crate::commands::storage_upload_data,
            crate::commands::storage_get_download_url,
            crate::commands::surface_main_window,
            crate::commands::set_pill_window_size,
            crate::commands::paste,
            crate::commands::private_http_request,
            crate::commands::openai_compatible_create_request_scope,
            crate::commands::openai_compatible_http_request,
            crate::commands::simulate_type,
            crate::commands::cancel_private_http_request,
            crate::commands::cancel_typing,
            crate::commands::copy_to_clipboard,
            crate::commands::transcription_create,
            crate::commands::transcription_list,
            crate::commands::transcription_delete,
            crate::commands::transcription_update,
            crate::commands::transcription_append_warnings,
            crate::commands::transcription_audio_load,
            crate::commands::transcription_import_audio,
            crate::commands::purge_stale_transcription_audio,
            crate::commands::export_transcription,
            crate::commands::export_diagnostics,
            crate::commands::term_create,
            crate::commands::term_update,
            crate::commands::term_list,
            crate::commands::term_delete,
            crate::commands::hotkey_list,
            crate::commands::hotkey_save,
            crate::commands::hotkey_delete,
            crate::commands::hotkey_replace_style_hotkeys,
            crate::commands::hotkey_replace_dictation_language_hotkeys,
            crate::commands::set_tray_title,
            crate::commands::set_menu_icon,
            crate::commands::set_tray_language_menu,
            crate::commands::set_register_app_label,
            crate::commands::set_dashboard_menu_labels,
            crate::commands::set_pill_visibility_menu_state,
            crate::commands::set_reset_pill_position_enabled,
            crate::commands::request_pill_position,
            crate::commands::reset_pill_position,
            crate::commands::set_tray_visible,
            crate::commands::api_key_create,
            crate::commands::api_key_list,
            crate::commands::api_key_delete,
            crate::commands::api_key_update,
            crate::commands::voquill_migration_status,
            crate::commands::voquill_migration_dismiss,
            crate::commands::voquill_migration_retry,
            crate::commands::tone_upsert,
            crate::commands::tone_list,
            crate::commands::tone_get,
            crate::commands::tone_delete,
            crate::commands::clear_local_data,
            crate::commands::backup_pick_destination,
            crate::commands::backup_pick_archive,
            crate::commands::backup_create,
            crate::commands::backup_inspect,
            crate::commands::backup_restore,
            crate::commands::backup_abort_restore,
            crate::commands::backup_recover_restore,
            crate::commands::backup_acknowledge_restore_rollback,
            crate::commands::backup_mark_restore_applied,
            crate::commands::backup_complete_restore,
            crate::commands::backup_cancel,
            crate::commands::complete_local_data_clear,
            crate::commands::set_phase,
            crate::commands::set_pill_visibility,
            crate::commands::set_pill_placement,
            crate::commands::set_pill_loading_indicator,
            crate::commands::notify_pill_style_info,
            crate::commands::sync_native_pill_assistant,
            crate::commands::get_pill_surface_status,
            crate::commands::deliver_pill_outcome,
            crate::commands::start_key_listener,
            crate::commands::stop_key_listener,
            crate::commands::restart_key_listener,
            crate::commands::get_hotkey_sync_generation,
            crate::commands::sync_hotkey_combos,
            crate::commands::sync_compositor_hotkeys,
            crate::commands::reset_key_listener_state,
            crate::commands::get_key_listener_health,
            crate::commands::retry_key_listener,
            crate::commands::play_audio,
            crate::commands::set_interaction_chime_enabled,
            crate::commands::set_interaction_feedback_volume,
            crate::commands::get_text_field_info,
            crate::commands::get_screen_context,
            crate::commands::find_pid_by_window_title,
            crate::commands::get_selected_text,
            crate::commands::gather_accessibility_dump,
            crate::commands::get_focused_field_info,
            crate::commands::write_accessibility_fields,
            crate::commands::focus_accessibility_field,
            crate::commands::read_accessibility_field_values,
            crate::commands::resolve_app_pids,
            crate::commands::check_focused_paste_target,
            crate::commands::check_typing_tip_target_eligibility,
            crate::commands::run_terminal_command,
            crate::commands::get_hotkey_strategy,
            crate::commands::supports_app_detection,
            crate::commands::supports_paste_keybinds,
            crate::commands::enable_java_access_bridge,
            crate::commands::get_native_setup_status,
            crate::commands::run_native_setup,
            crate::commands::request_admin_relaunch,
            crate::commands::quit_app,
            crate::commands::get_keyboard_language,
            crate::commands::conversation_create,
            crate::commands::conversation_list,
            crate::commands::conversation_update,
            crate::commands::conversation_delete,
            crate::commands::chat_message_create,
            crate::commands::chat_message_list,
            crate::commands::chat_message_update,
            crate::commands::chat_message_delete_many,
            crate::commands::check_app_location_writable,
            crate::commands::check_for_channel_update,
            crate::commands::updater_download,
            crate::commands::updater_cancel_download,
            crate::commands::updater_install,
            crate::commands::download_and_open_mac_installer,
            crate::commands::set_microphone_linger,
            crate::commands::set_microphone_preroll,
            crate::commands::warm_microphone,
            crate::commands::close_microphone,
            crate::commands::microphone_ready,
            crate::commands::prepare_microphone,
            crate::commands::microphone_readiness_report,
            crate::commands::capture_startup_timing,
            crate::commands::microphone_usage,
            crate::commands::get_system_volume,
            crate::commands::set_system_volume,
            crate::commands::composer_register_text,
            crate::commands::composer_peek_text,
            crate::commands::composer_discard_text,
            crate::commands::floating_window_create,
            crate::commands::floating_window_destroy,
            crate::commands::floating_window_list,
            crate::commands::window_chrome_set_maximize_hit_rect,
        ])
}

pub fn run(context: tauri::Context) -> Result<(), tauri::Error> {
    // If this process is the Windows elevation bootstrap helper, it waits for
    // the original process to exit and then launches the elevated copy. It must
    // run before the Tauri app initializes (and takes the single-instance lock).
    #[cfg(target_os = "windows")]
    if crate::platform::windows::init::run_elevate_helper_if_requested() {
        return Ok(());
    }

    let app = build().build(context)?;
    app.run(handle_run_event);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{
        autostart_requested, default_main_physical_size, infer_maximized_from_work_area,
        is_maximized_session, is_normal_window_size, is_work_area_window_size,
        navigation_url_for_log, secondary_launch_action, startup_visibility,
        startup_visibility_after_read, Activation, ActivationGate, SecondaryLaunch,
        StartupVisibility, AUTOSTART_HIDDEN_ARG, WINDOW_STATE_FLAGS,
    };
    use crate::db::preferences_queries::StartupSurfacePreferences;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex};
    use tauri::PhysicalSize;
    use tauri_plugin_window_state::StateFlags;

    #[test]
    fn a_default_launch_shows_the_dashboard() {
        assert_eq!(
            startup_visibility(false, false, false),
            StartupVisibility::Dashboard
        );
    }

    #[test]
    fn start_minimized_hides_the_dashboard_without_autostart() {
        // The preference is a launch mode of its own, so it cannot depend on
        // operating-system auto-launch being enabled.
        assert_eq!(
            startup_visibility(false, true, false),
            StartupVisibility::TrayOnly
        );
    }

    #[test]
    fn a_failed_preference_read_shows_the_dashboard_even_on_autostart() {
        // Both preferences are unknown, and so is whether the tray icon is
        // there to open a hidden window. A dashboard that should have stayed
        // hidden is a nuisance; a hidden window with no tray is a running app
        // with no way in.
        assert_eq!(
            startup_visibility_after_read(true, Err("database is locked".to_string())),
            StartupVisibility::Dashboard
        );
        assert_eq!(
            startup_visibility_after_read(false, Err("database is locked".to_string())),
            StartupVisibility::Dashboard
        );
    }

    #[test]
    fn a_successful_read_keeps_the_preferences_in_charge() {
        let tray_only = StartupSurfacePreferences {
            start_minimized: true,
            tray_icon_hidden: false,
        };
        assert_eq!(
            startup_visibility_after_read(false, Ok(tray_only)),
            StartupVisibility::TrayOnly
        );
        let hidden_tray = StartupSurfacePreferences {
            start_minimized: true,
            tray_icon_hidden: true,
        };
        assert_eq!(
            startup_visibility_after_read(false, Ok(hidden_tray)),
            StartupVisibility::Dashboard
        );
    }

    #[test]
    fn autostart_still_hides_the_dashboard_with_the_preference_off() {
        assert_eq!(
            startup_visibility(true, false, false),
            StartupVisibility::TrayOnly
        );
    }

    #[test]
    fn both_reasons_agree_on_a_hidden_launch() {
        assert_eq!(
            startup_visibility(true, true, false),
            StartupVisibility::TrayOnly
        );
    }

    #[test]
    fn a_hidden_tray_icon_shows_the_dashboard_even_when_start_minimized() {
        // With the tray icon hidden there is no "Open Dashboard" item, so
        // honouring the preference would leave nothing on screen to open.
        assert_eq!(
            startup_visibility(false, true, true),
            StartupVisibility::Dashboard
        );
        // Nothing asked for a hidden launch, so the tray only removes a reason
        // to hide, it does not create one.
        assert_eq!(
            startup_visibility(false, false, true),
            StartupVisibility::Dashboard
        );
    }

    #[test]
    fn a_hidden_tray_icon_shows_the_dashboard_on_an_autostart_launch() {
        // The same rule applies to the auto-launch argument: neither reason to
        // hide may act when the tray is the only entrance and it is gone. With
        // this case and the three in the tests above, all eight input
        // combinations have an expected result.
        assert_eq!(
            startup_visibility(true, true, true),
            StartupVisibility::Dashboard
        );
        assert_eq!(
            startup_visibility(true, false, true),
            StartupVisibility::Dashboard
        );
    }

    #[test]
    fn a_request_before_the_dashboard_is_ready_is_deferred() {
        // The single-instance plugin takes the lock before Tauri creates the
        // dashboard window, so this is the ordinary arrival order on macOS and
        // Linux for a click during startup.
        let mut gate = ActivationGate::new();
        assert_eq!(gate.request(), Activation::Deferred);
    }

    #[test]
    fn a_deferred_request_is_fulfilled_once_when_the_dashboard_is_ready() {
        let mut gate = ActivationGate::new();
        assert_eq!(gate.request(), Activation::Deferred);
        assert!(gate.mark_dashboard_ready());
        // The request is consumed here; a second readiness report must not
        // surface the window again.
        assert!(!gate.mark_dashboard_ready());
    }

    #[test]
    fn a_request_after_the_dashboard_is_ready_is_applied_immediately() {
        let mut gate = ActivationGate::new();
        assert!(!gate.mark_dashboard_ready());
        assert_eq!(gate.request(), Activation::Now);
        // Repeated launches each activate the existing window. Surfacing an
        // already registered window is the same window, so this cannot create a
        // second dashboard.
        assert_eq!(gate.request(), Activation::Now);
    }

    #[test]
    fn readiness_without_a_request_does_not_activate() {
        let mut gate = ActivationGate::new();
        assert!(!gate.mark_dashboard_ready());
    }

    #[test]
    fn requests_before_readiness_collapse_into_one_activation() {
        // Several quick launches during startup are one request for a visible
        // dashboard. Fulfilling them one by one would run the same platform
        // surface call once per launch for one person's click, so they collapse.
        let mut gate = ActivationGate::new();
        for _ in 0..5 {
            assert_eq!(gate.request(), Activation::Deferred);
        }
        assert!(gate.mark_dashboard_ready());
        assert!(!gate.mark_dashboard_ready());
    }

    #[test]
    fn a_request_that_races_readiness_is_never_lost_and_never_doubled() {
        // The callback runs on a background thread on macOS and Linux while
        // startup marks the dashboard ready on the main thread, so the gate is
        // entered from both at once. Every request has to end in exactly one
        // activation: its own, or the single one startup applies for the batch.
        let gate = Arc::new(Mutex::new(ActivationGate::new()));
        let immediate = Arc::new(AtomicUsize::new(0));
        let deferred = Arc::new(AtomicUsize::new(0));
        let requesters: Vec<_> = (0..8)
            .map(|_| {
                let gate = Arc::clone(&gate);
                let immediate = Arc::clone(&immediate);
                let deferred = Arc::clone(&deferred);
                std::thread::spawn(move || {
                    let outcome = gate.lock().unwrap().request();
                    match outcome {
                        Activation::Now => {
                            immediate.fetch_add(1, Ordering::SeqCst);
                        }
                        Activation::Deferred => {
                            deferred.fetch_add(1, Ordering::SeqCst);
                        }
                    }
                })
            })
            .collect();
        let fulfilled = gate.lock().unwrap().mark_dashboard_ready();
        for requester in requesters {
            requester.join().unwrap();
        }

        let immediate = immediate.load(Ordering::SeqCst);
        let deferred = deferred.load(Ordering::SeqCst);
        // The deferred batch is answered by one activation, so the count of
        // activations is every immediate one, plus the fulfilment, plus the
        // requests it stood in for.
        let activations = immediate + usize::from(fulfilled) + deferred.saturating_sub(1);
        assert_eq!(
            activations, 8,
            "immediate={immediate} deferred={deferred} fulfilled={fulfilled}"
        );
        assert!(
            deferred == 0 || fulfilled,
            "a deferred request must be fulfilled by readiness"
        );
        assert!(!gate.lock().unwrap().mark_dashboard_ready());
    }

    #[test]
    fn the_autostart_marker_is_recognised_on_a_secondary_launch() {
        assert!(autostart_requested([
            "mausVoice".to_string(),
            AUTOSTART_HIDDEN_ARG.to_string()
        ]));
        assert!(!autostart_requested(["mausVoice".to_string()]));
        // The marker is compared byte for byte, so an argument that merely
        // starts with it is a manual launch.
        assert!(!autostart_requested([format!("{AUTOSTART_HIDDEN_ARG}=1")]));
        // Process start passes `OsString`s, so the same marker has to match
        // through that item type as well.
        assert!(autostart_requested([std::ffi::OsString::from(
            AUTOSTART_HIDDEN_ARG
        )]));
    }

    #[test]
    fn an_autostart_secondary_launch_leaves_the_dashboard_alone() {
        // The auto-launch entry passes the marker, so a second auto-launch
        // arriving while the app runs must not surface the dashboard and must
        // not queue an activation for startup either.
        let mut gate = ActivationGate::new();
        let args = vec![
            "/usr/bin/mausVoice".to_string(),
            AUTOSTART_HIDDEN_ARG.to_string(),
        ];
        assert_eq!(
            secondary_launch_action(&args, &mut gate),
            SecondaryLaunch::StayHidden
        );
        assert!(
            !gate.mark_dashboard_ready(),
            "an auto-launch must not leave an activation queued"
        );
    }

    #[test]
    fn a_manual_secondary_launch_activates_or_defers_by_readiness() {
        let args = vec!["/usr/bin/mausVoice".to_string()];
        let mut gate = ActivationGate::new();
        assert_eq!(
            secondary_launch_action(&args, &mut gate),
            SecondaryLaunch::Defer
        );
        assert!(gate.mark_dashboard_ready());
        assert_eq!(
            secondary_launch_action(&args, &mut gate),
            SecondaryLaunch::Activate
        );
    }

    #[test]
    fn window_state_flags_persist_both_size_and_maximized() {
        assert!(WINDOW_STATE_FLAGS.contains(StateFlags::SIZE));
        assert!(WINDOW_STATE_FLAGS.contains(StateFlags::MAXIMIZED));
        assert!(!WINDOW_STATE_FLAGS.contains(StateFlags::POSITION));
    }

    #[test]
    fn normal_window_size_preserves_near_work_area_and_rejects_full_work_area() {
        let work_area = Some(PhysicalSize::new(1920, 1040));
        let zero = PhysicalSize::new(0, 0);
        let full = PhysicalSize::new(1920, 1040);
        let almost_full = PhysicalSize::new(1919, 1039);
        let normal = PhysicalSize::new(1100, 700);

        assert!(!is_normal_window_size(zero, work_area));
        assert!(!is_normal_window_size(full, work_area));
        assert!(is_normal_window_size(almost_full, work_area));
        assert!(is_normal_window_size(normal, work_area));
        assert!(is_normal_window_size(normal, None));
    }

    #[test]
    fn work_area_inference_is_limited_to_undecorated_macos_windows() {
        assert!(!infer_maximized_from_work_area(true));
        assert_eq!(
            infer_maximized_from_work_area(false),
            cfg!(target_os = "macos")
        );
    }

    #[test]
    fn is_maximized_session_detects_work_area_size_when_flags_are_false() {
        let work = Some(PhysicalSize::new(1920, 1040));
        let small = Some(PhysicalSize::new(1280, 720));
        let zero = PhysicalSize::new(0, 0);
        let full = PhysicalSize::new(1920, 1040);
        let near = PhysicalSize::new(1919, 1039);
        let norm = PhysicalSize::new(1100, 700);
        let over = PhysicalSize::new(1600, 900);

        assert!(!is_work_area_window_size(zero, work));
        assert!(is_work_area_window_size(full, work));
        assert!(!is_work_area_window_size(near, work));
        assert!(!is_work_area_window_size(norm, work));
        assert!(!is_work_area_window_size(over, small));
        assert!(!is_normal_window_size(over, small));

        let full_s = (full, false);
        let near_s = (near, false);
        let norm_s = (norm, false);
        let zero_s = (zero, false);
        let over_s = (over, false);
        let flag_s = (norm, true);

        assert!(is_maximized_session(full_s, full_s, work, true));
        assert!(is_maximized_session(norm_s, full_s, work, true));
        assert!(is_maximized_session(full_s, norm_s, work, true));
        assert!(!is_maximized_session(full_s, full_s, work, false));
        assert!(!is_maximized_session(near_s, near_s, work, true));
        assert!(is_maximized_session(flag_s, norm_s, work, false));
        assert!(!is_maximized_session(norm_s, norm_s, work, true));
        assert!(!is_maximized_session(zero_s, zero_s, work, true));
        assert!(!is_maximized_session(over_s, over_s, small, true));
    }

    #[test]
    fn default_main_physical_size_scales_logical_dimensions() {
        let one_x = PhysicalSize::new(1100, 700);
        let two_x = PhysicalSize::new(2200, 1400);

        assert_eq!(default_main_physical_size(1.0), one_x);
        assert_eq!(default_main_physical_size(2.0), two_x);
    }

    #[test]
    fn the_navigation_log_keeps_only_the_origin_and_path() {
        let url = tauri::Url::parse("https://user:secret@example.com:8443/window?token=abc#part")
            .expect("probe URL parses");
        assert_eq!(
            navigation_url_for_log(&url),
            "https://example.com/window",
            "userinfo, the port, the query and the fragment are not shareable"
        );
    }

    #[test]
    fn the_navigation_log_reduces_other_schemes_to_their_name() {
        // A floating window may load a `data:` URL, which carries a whole
        // document rather than an address.
        let url = tauri::Url::parse("data:text/html,<p>private</p>").expect("probe URL parses");
        assert_eq!(navigation_url_for_log(&url), "data:");
    }

    #[test]
    fn the_navigation_log_keeps_the_brackets_of_an_ipv6_host() {
        // `host_str` keeps the brackets the authority needs, so rebuilding the
        // origin does not turn `http://[::1]/` into the malformed `http://::1/`.
        let url = tauri::Url::parse("http://[::1]:1420/window").expect("probe URL parses");
        assert_eq!(navigation_url_for_log(&url), "http://[::1]/window");
    }
}
