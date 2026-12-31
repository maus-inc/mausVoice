use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{Manager, WebviewWindow};
use windows::Win32::Foundation::HWND;
use windows::Win32::UI::WindowsAndMessaging::{
    BringWindowToTop, SetForegroundWindow, SetWindowPos, ShowWindow, HWND_NOTOPMOST, HWND_TOPMOST,
    SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW, SW_RESTORE, SW_SHOW,
};

use crate::platform::windows::dispatch_probe::probe_address;
use crate::system::dispatch_health::{self, Backoff, Cause, Liveness, Pump, Surface};
use crate::utils::sync::lock;

/// How often the keepalive re-asserts visibility while the window needs it.
const KEEPALIVE_INTERVAL: Duration = Duration::from_millis(500);
/// The longest wait between attempts once dispatch keeps failing. Doubling to
/// a cap is what stops a stalled event loop being handed a new message every
/// half second for the rest of the session.
const KEEPALIVE_MAX_BACKOFF: Duration = Duration::from_secs(30);
/// How often the main thread is probed while the keepalive runs. tao 0.38
/// queues the event before posting the wake-up and reports no post failure, so
/// a stalled loop is silent without this.
const PROBE_INTERVAL: Duration = Duration::from_secs(2);
/// How long a probe waits before the owning thread counts as not pumping.
const PROBE_TIMEOUT: Duration = Duration::from_millis(250);

static WEBVIEW_KEEPALIVE_ACTIVE: AtomicBool = AtomicBool::new(false);

/// The worker's stop signal. Dropping the sender makes its `recv_timeout`
/// return at once, so shutdown does not wait out a backoff delay.
fn stop_channel() -> &'static Mutex<Option<Sender<()>>> {
    static STOP: OnceLock<Mutex<Option<Sender<()>>>> = OnceLock::new();
    STOP.get_or_init(|| Mutex::new(None))
}

/// Starts the worker that periodically re-asserts WebView visibility while the
/// hosting window is unfocused or hidden. This counters WebView2's automatic
/// occlusion detection, which would otherwise freeze JS execution and IPC
/// event delivery when the window is covered, breaking global hotkey detection.
pub fn start_webview_keepalive(app_handle: &tauri::AppHandle) {
    static STARTED: OnceLock<()> = OnceLock::new();
    let handle = app_handle.clone();
    STARTED.get_or_init(|| {
        // `hwnd()` asks the event loop for the handle and waits for the reply, so
        // it hangs once the loop stalls and cannot be called from the probe. Take
        // the handle here, on the main thread during setup, and hand the worker
        // its address because `HWND` is not `Send`.
        let hwnd = capture_main_hwnd(app_handle);
        if hwnd.is_none() {
            log::warn!("No window handle for the WebView keepalive, so stalls are not probed");
        }
        let (stop, stopped) = mpsc::channel();
        *lock(stop_channel()) = Some(stop);
        let spawned = thread::Builder::new()
            .name("webview-keepalive".into())
            .spawn(move || run_keepalive(handle, stopped, hwnd));
        if let Err(err) = spawned {
            log::error!("Failed to start the WebView keepalive worker: {err}");
        }
    });
}

/// Stops the keepalive worker, so nothing keeps scheduling work against a
/// window that is going away.
pub fn stop_webview_keepalive() {
    *lock(stop_channel()) = None;
}

pub fn set_webview_keepalive(active: bool) {
    WEBVIEW_KEEPALIVE_ACTIVE.store(active, Ordering::Relaxed);
}

/// Release the keepalive for a window the direct surface has just put on
/// screen, on the main thread.
///
/// The platform surface clears it on its own path, and a caller that falls back
/// to the shared tail bypasses that clear. Without this the worker keeps
/// scheduling WebView work every 500 ms for a dashboard the person can already
/// see. The read and the clear run together on the main thread, where the hide
/// handler also runs, because a hide landing between them releases the keepalive
/// for a window that is no longer on screen. The same on-screen agreement decides
/// it, because clearing for a window that is not really visible freezes
/// background JS and with it hotkey detection.
pub fn release_webview_keepalive_after_surface(
    window: &tauri::WebviewWindow,
) -> Result<(), String> {
    let window_for_task = window.clone();
    window
        .run_on_main_thread(move || {
            let visible = window_for_task.is_visible().unwrap_or(false);
            let minimized = window_for_task.is_minimized().unwrap_or(true);
            if keepalive_can_be_released(visible, minimized) {
                set_webview_keepalive(false);
            }
        })
        .map_err(|err| err.to_string())
}

/// Keep the WebView2 rendering active after the host window is hidden.
///
/// When Tauri hides the OS window, WebView2 may internally suspend the
/// renderer and stop dispatching IPC messages to JavaScript. This forces the
/// controller's `IsVisible` flag back to `true` so background JS (e.g. global
/// hotkey detection via `keys_held` events) keeps running while the app sits
/// in the system tray.
///
/// IMPORTANT: WebView2 COM interfaces must be accessed from the main thread.
/// Using `run_on_main_thread` ensures the `SetIsVisible` call actually takes
/// effect instead of silently failing from a background thread.
pub fn keep_webview_active(app_handle: &tauri::AppHandle, label: &str) {
    match dispatch_keepalive(app_handle, label) {
        Ok(()) => dispatch_health::note_success(Surface::Keepalive),
        Err(failure) => {
            dispatch_health::note_failure(Surface::Keepalive, failure.cause, &failure.detail)
        }
    }
}

/// Why one keepalive dispatch did not reach the event loop.
struct DispatchFailure {
    cause: Cause,
    detail: String,
}

fn dispatch_keepalive(app_handle: &tauri::AppHandle, label: &str) -> Result<(), DispatchFailure> {
    let Some(window) = app_handle.get_webview_window(label) else {
        return Err(DispatchFailure {
            cause: Cause::TargetGone,
            detail: format!("no webview window labelled {label}"),
        });
    };
    let window_for_main_thread = window.clone();
    window
        .run_on_main_thread(move || {
            if let Err(err) = window_for_main_thread.with_webview(|webview| unsafe {
                if let Err(err) = webview.controller().SetIsVisible(true) {
                    log::error!("Failed to keep WebView active: {err}");
                }
            }) {
                log::error!("Failed to access WebView for keepalive: {err}");
            }
        })
        .map_err(|err| DispatchFailure {
            cause: Cause::Dispatch,
            detail: err.to_string(),
        })
}

fn capture_main_hwnd(app_handle: &tauri::AppHandle) -> Option<usize> {
    match app_handle.get_webview_window("main").map(|w| w.hwnd()) {
        Some(Ok(hwnd)) => Some(hwnd.0 as usize),
        _ => None,
    }
}

/// Probes the main thread, or reports that probing is unavailable.
///
/// A handle that was never captured is not a gone window: startup already warns
/// that stalls will not be probed, and answering `TargetGone` here stopped the
/// keepalive on its first probe and logged a window-gone line the state did not
/// support.
fn probe_main_thread(hwnd: Option<usize>) -> Option<Pump> {
    hwnd.map(|address| probe_address(address, PROBE_TIMEOUT))
}

/// The keepalive loop. One instance per process, stopped by
/// [`stop_webview_keepalive`] or by the window going away.
fn run_keepalive(handle: tauri::AppHandle, stop: Receiver<()>, hwnd: Option<usize>) {
    let mut backoff = Backoff::new(KEEPALIVE_INTERVAL, KEEPALIVE_MAX_BACKOFF);
    let mut liveness = Liveness::new();
    let mut delay = KEEPALIVE_INTERVAL;
    let mut probed_at: Option<Instant> = None;
    let mut stalled = false;
    loop {
        match stop.recv_timeout(delay) {
            Err(RecvTimeoutError::Timeout) => {}
            // A stop request, or the sender was dropped by shutdown.
            _ => return,
        }
        if !WEBVIEW_KEEPALIVE_ACTIVE.load(Ordering::Relaxed) {
            delay = KEEPALIVE_INTERVAL;
            backoff.reset();
            // A stall seen before the keepalive paused says nothing about the
            // loop now, so the first attempt after it resumes is not delayed.
            stalled = false;
            continue;
        }
        let mut dispatch_failed = false;
        if let Err(failure) = dispatch_keepalive(&handle, "main") {
            dispatch_health::note_failure(Surface::Keepalive, failure.cause, &failure.detail);
            if failure.cause == Cause::TargetGone {
                WEBVIEW_KEEPALIVE_ACTIVE.store(false, Ordering::Relaxed);
                return;
            }
            dispatch_failed = true;
        }
        if probed_at.is_none_or(|at| at.elapsed() >= PROBE_INTERVAL) {
            probed_at = Some(Instant::now());
            if let Some(pump) = probe_main_thread(hwnd) {
                if let Some(report) = liveness.observe(pump) {
                    log::log!(report.level, "{}", report.line);
                }
                if pump == Pump::TargetGone {
                    WEBVIEW_KEEPALIVE_ACTIVE.store(false, Ordering::Relaxed);
                    return;
                }
                stalled = pump == Pump::NotPumping;
            }
        }
        if !dispatch_failed && !stalled {
            dispatch_health::note_success(Surface::Keepalive);
        }
        delay = next_delay(&mut backoff, dispatch_failed, stalled);
    }
}

/// The wait before the next attempt.
///
/// tao 0.38 queues the message and reports no post failure, so a dispatch that
/// returns `Ok` says nothing about the loop. The probe is the only signal that
/// sees a stall, so a stall has to slow the retries; otherwise a stalled loop is
/// handed a new message every half second for the rest of the session.
fn next_delay(backoff: &mut Backoff, dispatch_failed: bool, stalled: bool) -> Duration {
    if dispatch_failed || stalled {
        backoff.delay()
    } else {
        backoff.reset();
        KEEPALIVE_INTERVAL
    }
}

pub fn hide_main_window(window: &WebviewWindow) -> Result<(), String> {
    window.hide().map_err(|err| err.to_string())?;
    keep_webview_active(window.app_handle(), "main");
    set_webview_keepalive(true);
    Ok(())
}

pub fn surface_main_window(window: &WebviewWindow) -> Result<(), String> {
    let window_for_handle = window.clone();
    let (tx, rx) = mpsc::channel();

    window
        .run_on_main_thread(move || {
            let result = (|| -> Result<(), String> {
                let hwnd: HWND = window_for_handle.hwnd().map_err(|err| err.to_string())?;
                let was_minimized = window_for_handle.is_minimized().unwrap_or(false);

                unsafe {
                    // Only call `SW_RESTORE` when the window is minimized: in
                    // Win32, `SW_RESTORE` on a maximized non-minimized window
                    // unmaximizes it to its normal rect.
                    if was_minimized {
                        let _ = ShowWindow(hwnd, SW_RESTORE);
                    }
                    let _ = ShowWindow(hwnd, SW_SHOW);
                    let _ = SetForegroundWindow(hwnd);
                    let _ = SetWindowPos(
                        hwnd,
                        Some(HWND_TOPMOST),
                        0,
                        0,
                        0,
                        0,
                        SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW,
                    );
                    let _ = SetWindowPos(
                        hwnd,
                        Some(HWND_NOTOPMOST),
                        0,
                        0,
                        0,
                        0,
                        SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW,
                    );
                    let _ = BringWindowToTop(hwnd);
                }

                let restored = crate::platform::window_surface::best_effort(
                    "unminimize window",
                    window_for_handle.unminimize(),
                );
                let shown = crate::platform::window_surface::best_effort(
                    "show window",
                    window_for_handle.show(),
                );
                if let Err(err) = window_for_handle.set_focus() {
                    // Focus is best-effort: `SetForegroundWindow` is refused
                    // whenever this process is not the foreground one, and a
                    // visible unfocused window still runs its webview, so a
                    // refused focus is not treated as a failure to surface.
                    log::error!("Failed to focus window: {err}");
                }

                // A12: Clear the WebView2 keepalive only once the window is
                // confirmed to be on screen. `is_visible` alone is not that
                // confirmation: a minimized window keeps the WS_VISIBLE style,
                // so it reports visible while WebView2 is free to stop
                // dispatching, and clearing the keepalive then freezes
                // background JS and with it global hotkey detection. Both
                // the surface calls and the window's own minimized state have
                // to agree, and an unreadable state counts as minimized so
                // the keepalive stays on. The same agreement decides what this
                // call reports, because a window the person cannot see has not
                // surfaced.
                let visible = window_for_handle.is_visible().unwrap_or(false);
                let minimized = window_for_handle.is_minimized().unwrap_or(true);
                if restored && shown && keepalive_can_be_released(visible, minimized) {
                    set_webview_keepalive(false);
                } else {
                    log::warn!(
                        "Window not confirmed on screen; leaving the WebView2 keepalive running"
                    );
                }

                // "Surfaced" has to mean on screen: the startup first show and
                // the elevation decline dialog both recover from a failed one,
                // and neither can if a logged and swallowed error reports
                // success.
                crate::platform::window_surface::confirm_on_screen(
                    &window_for_handle,
                    restored && shown && !minimized,
                )
            })();

            let _ = tx.send(result);
        })
        .map_err(|err| err.to_string())?;

    rx.recv()
        .map_err(|_| "failed to surface window on main thread".to_string())?
}

/// Whether the WebView2 keepalive can be released, given the window's
/// reported visibility and minimized state.
///
/// A minimized window still reports itself visible, so visibility on its own
/// clears the keepalive for a window that is not actually on screen, which is
/// the state WebView2 is allowed to stop rendering in. Being merely
/// unfocused is not part of this: an unfocused window that is on screen runs
/// its webview normally, and `SetForegroundWindow` is refused whenever this
/// process is not the foreground one, so requiring focus would leave the
/// keepalive running for the ordinary case.
fn keepalive_can_be_released(is_visible: bool, is_minimized: bool) -> bool {
    is_visible && !is_minimized
}

pub fn find_pid_by_window_title(title_substring: &str) -> Option<i32> {
    use windows::Win32::UI::WindowsAndMessaging::{
        FindWindowExW, GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId,
        IsWindowVisible,
    };

    let needle = title_substring.to_lowercase();

    unsafe {
        let mut hwnd = match FindWindowExW(None, None, None, None) {
            Ok(h) => h,
            Err(_) => return None,
        };
        loop {
            if IsWindowVisible(hwnd).as_bool() {
                let len = GetWindowTextLengthW(hwnd);
                if len > 0 {
                    let mut buf = vec![0u16; (len + 1) as usize];
                    let got = GetWindowTextW(hwnd, &mut buf);
                    if got > 0 {
                        let title = String::from_utf16_lossy(&buf[..got as usize]);
                        if title.to_lowercase().contains(&needle) {
                            let mut pid: u32 = 0;
                            GetWindowThreadProcessId(hwnd, Some(&mut pid));
                            if pid > 0 {
                                return Some(pid as i32);
                            }
                        }
                    }
                }
            }
            match FindWindowExW(None, Some(hwnd), None, None) {
                Ok(next) => hwnd = next,
                Err(_) => break,
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::{
        keepalive_can_be_released, next_delay, probe_main_thread, KEEPALIVE_INTERVAL,
        KEEPALIVE_MAX_BACKOFF,
    };
    use crate::system::dispatch_health::Backoff;

    fn backoff() -> Backoff {
        Backoff::new(KEEPALIVE_INTERVAL, KEEPALIVE_MAX_BACKOFF)
    }

    #[test]
    fn a_minimized_window_keeps_the_keepalive_running() {
        // The regression: a minimized window reports WS_VISIBLE, so
        // visibility on its own released the keepalive for a window that was
        // not on screen.
        assert!(!keepalive_can_be_released(true, true));
    }

    #[test]
    fn a_restored_visible_window_releases_the_keepalive() {
        assert!(keepalive_can_be_released(true, false));
    }

    #[test]
    fn a_hidden_window_keeps_the_keepalive_running() {
        assert!(!keepalive_can_be_released(false, false));
        assert!(!keepalive_can_be_released(false, true));
    }

    #[test]
    fn a_stalled_loop_slows_the_keepalive() {
        // The regression: `run_on_main_thread` returns Ok on a stalled loop, so
        // resetting the delay on a dispatch success handed the stalled loop a
        // new message every half second for the rest of the session.
        let mut backoff = backoff();
        assert_eq!(next_delay(&mut backoff, false, true), KEEPALIVE_INTERVAL);
        assert_eq!(
            next_delay(&mut backoff, false, true),
            KEEPALIVE_INTERVAL * 2
        );
        assert_eq!(
            next_delay(&mut backoff, false, true),
            KEEPALIVE_INTERVAL * 4
        );
    }

    #[test]
    fn the_stall_backoff_stops_at_the_cap() {
        let mut backoff = backoff();
        let mut delay = KEEPALIVE_INTERVAL;
        for _ in 0..12 {
            delay = next_delay(&mut backoff, false, true);
        }
        assert_eq!(delay, KEEPALIVE_MAX_BACKOFF);
    }

    #[test]
    fn a_pumping_loop_restores_the_ordinary_interval() {
        let mut backoff = backoff();
        next_delay(&mut backoff, false, true);
        next_delay(&mut backoff, false, true);
        assert_eq!(next_delay(&mut backoff, false, false), KEEPALIVE_INTERVAL);
        // The reset lasts, so the pass after recovery is ordinary again.
        assert_eq!(next_delay(&mut backoff, false, false), KEEPALIVE_INTERVAL);
    }

    #[test]
    fn a_failed_dispatch_slows_the_keepalive() {
        let mut backoff = backoff();
        assert_eq!(next_delay(&mut backoff, true, false), KEEPALIVE_INTERVAL);
        assert_eq!(
            next_delay(&mut backoff, true, false),
            KEEPALIVE_INTERVAL * 2
        );
    }

    #[test]
    fn a_missing_handle_is_not_a_gone_window() {
        // Startup warns once when the handle cannot be captured. Answering
        // `TargetGone` here stopped the keepalive on its first probe instead.
        assert!(probe_main_thread(None).is_none());
    }
}
