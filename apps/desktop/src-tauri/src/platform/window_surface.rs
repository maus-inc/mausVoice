//! Whether a surface call actually put the window on screen.
//!
//! Two callers recover from a surface that did not land: the startup first show
//! and the Windows elevation decline dialog. Both need an answer that means on
//! screen rather than asked, so the rule lives here.
//!
//! Deliberately not `cfg`-gated. The rule is pure data, and no CI job runs
//! `cargo test` on Windows or macOS, so it belongs where every runner can test
//! it.

/// A surface call counts as successful only when the platform show call
/// reported no error and the window reports itself visible afterwards.
///
/// A failed focus is not part of this: a visible window keeps running its
/// webview whether or not the desktop lets it take focus.
pub fn surface_reached_screen(show_reported_success: bool, is_visible: bool) -> bool {
    show_reported_success && is_visible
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
        assert!(!surface_reached_screen(true, false));
    }

    #[test]
    fn an_unreadable_visibility_counts_as_not_surfaced() {
        // Callers pass `unwrap_or(false)`, so an unreadable state arrives here
        // as hidden and must keep the recovery path alive.
        assert!(!surface_reached_screen(true, false));
    }
}
