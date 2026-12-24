//! The verdict every platform returns from `surface_main_window`, and the calls
//! that produce it.
//!
//! A surface that did not land is followed by another attempt: the shared
//! `surface_dashboard_window` finishes it directly for every launch, tray and
//! command caller, and the Windows elevation decline dialog runs its own tail
//! before it answers the renderer. Both need an answer that means on screen
//! rather than asked, so the rule lives here once instead of in three platform
//! modules.
//!
//! Deliberately not `cfg`-gated. The rule is pure data, and no CI job runs
//! `cargo test` on Windows or macOS, so it belongs where every runner can test
//! it.

use std::fmt::Display;

use tauri::WebviewWindow;

/// What a caller sees when the window never reached the screen.
const SURFACE_NOT_ON_SCREEN: &str = "window is not on screen after surfacing";

/// Run one best-effort window call, logging a failure and reporting success.
///
/// A refused focus is expected on every platform, and a failed show is the
/// condition the callers around this module exist for, so neither may be
/// silently swallowed.
pub fn best_effort<T: Display>(action: &str, result: Result<(), T>) -> bool {
    match result {
        Ok(()) => true,
        Err(err) => {
            log::error!("Failed to {action}: {err}");
            false
        }
    }
}

/// A surface call counts as successful only when the platform show call
/// reported no error and the window reports itself visible afterwards.
///
/// A failed focus is not part of this: a visible window keeps running its
/// webview whether or not the desktop lets it take focus.
pub fn surface_reached_screen(show_reported_success: bool, is_visible: bool) -> bool {
    show_reported_success && is_visible
}

/// Unminimize, show and focus, then report whether the window is on screen.
///
/// This is the tail of every platform's `surface_main_window`: the platform
/// raises its own window first, then hands over here.
pub fn finish_surface(window: &WebviewWindow) -> Result<(), String> {
    let restored = best_effort("unminimize window", window.unminimize());
    let shown = best_effort("show window", window.show());
    best_effort("focus window", window.set_focus());
    confirm_on_screen(window, restored && shown)
}

/// Turn a show result into the value `surface_main_window` returns.
pub fn confirm_on_screen(
    window: &WebviewWindow,
    show_reported_success: bool,
) -> Result<(), String> {
    if surface_reached_screen(show_reported_success, window.is_visible().unwrap_or(false)) {
        Ok(())
    } else {
        Err(SURFACE_NOT_ON_SCREEN.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_clean_show_that_left_the_window_visible_has_surfaced() {
        assert!(surface_reached_screen(true, true));
    }

    #[test]
    fn a_show_that_reported_an_error_has_not_surfaced() {
        assert!(!surface_reached_screen(false, true));
    }

    #[test]
    fn a_window_that_still_reports_hidden_has_not_surfaced() {
        // Callers pass `unwrap_or(false)`, so an unreadable state arrives here
        // as hidden and must keep the recovery path alive.
        assert!(!surface_reached_screen(true, false));
    }

    #[test]
    fn a_best_effort_call_reports_whether_it_worked() {
        assert!(best_effort("show window", Ok::<(), String>(())));
        assert!(!best_effort("show window", Err("no window".to_string())));
    }
}
