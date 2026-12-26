//! The parts of the per-platform modules that are not per-platform.
//!
//! Each of `linux/`, `macos/` and `windows/` must keep its own implementation
//! of anything that touches X11, Wayland, Cocoa or Win32, because those calls
//! cannot be shared. What *can* be shared is everything either side of those
//! calls: the placement arithmetic, the capability values, the
//! spawn-and-fallback flow around the pill subprocess, and the rule that turns
//! two permission states into a setup status. Keeping those here is what stops
//! a fix to the rule from having to be made three times.

use crate::domain::{MonitorAtCursor, OverlayAnchor, PermissionState, PermissionStatus};
use crate::pill_process::{self, PillFailure, PillPhase};
use crate::platform::{
    NativeSetupResult, NativeSetupStatus, OverlayStart, PillSurface, PillSurfaceStatus,
};
use crate::system::diagnostics::StartupTimeline;

/// How long a pill-surface question waits for the readiness handshake.
///
/// Slightly longer than the handshake's own deadline, so a pill that fails at
/// the deadline has already reported and the caller gets the real reason rather
/// than the "still starting" answer.
pub const PILL_SURFACE_WAIT: std::time::Duration =
    crate::pill_process::READY_TIMEOUT.saturating_add(std::time::Duration::from_secs(5));

// ── Overlay placement geometry ──────────────────────────────────────────

/// A rectangle in whichever coordinate space the caller is positioning in:
/// logical points on macOS and Linux, physical pixels on Windows.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Rect {
    /// The part of a monitor that is not covered by a menu bar, dock or other
    /// chrome. This is the area a pill is anchored within.
    pub fn visible_area_of(monitor: &MonitorAtCursor) -> Self {
        Self {
            x: monitor.visible_x,
            y: monitor.visible_y,
            width: monitor.visible_width,
            height: monitor.visible_height,
        }
    }

    /// The same rectangle measured in logical points rather than the physical
    /// pixels Windows reports monitors in. Dividing (rather than multiplying by
    /// a reciprocal) keeps the conversion exact for the `f64` values the
    /// platform hands over.
    pub fn in_logical_points(self, scale_factor: f64) -> Self {
        Self {
            x: self.x / scale_factor,
            y: self.y / scale_factor,
            width: self.width / scale_factor,
            height: self.height / scale_factor,
        }
    }

    /// Whether the point falls inside the rectangle, edges included.
    pub fn contains(&self, x: f64, y: f64) -> bool {
        x >= self.x && x <= self.x + self.width && y >= self.y && y <= self.y + self.height
    }
}

/// The anchored rectangle for a monitor, and the same bounds a hit test uses.
/// Callers that differ only in how they read the cursor position share this so
/// the placement arithmetic is written once.
pub fn anchored_bounds(
    monitor: &MonitorAtCursor,
    anchor: OverlayAnchor,
    width: f64,
    height: f64,
    margin: f64,
) -> Rect {
    anchor_rect(
        Rect::visible_area_of(monitor),
        anchor,
        width,
        height,
        margin,
    )
}

/// The rectangle a `width` x `height` window occupies when pinned to `anchor`
/// inside `visible`, kept `margin` points in from the edge the anchor names.
///
/// This is the whole placement rule and it does not vary by platform: the
/// platforms differ only in the coordinate space their monitor and cursor
/// values arrive in, which the caller converts before calling this. macOS and
/// Linux go through `anchored_bounds`, which resolves the monitor first;
/// Windows converts to logical points and so calls this directly.
pub fn anchor_rect(
    visible: Rect,
    anchor: OverlayAnchor,
    width: f64,
    height: f64,
    margin: f64,
) -> Rect {
    match anchor {
        OverlayAnchor::BottomCenter => Rect {
            x: visible.x + (visible.width - width) / 2.0,
            y: visible.y + visible.height - height - margin,
            width,
            height,
        },
        OverlayAnchor::TopCenter => Rect {
            x: visible.x + (visible.width - width) / 2.0,
            y: visible.y + margin,
            width,
            height,
        },
        OverlayAnchor::TopRight => Rect {
            x: visible.x + visible.width - width - margin,
            y: visible.y + margin,
            width,
            height,
        },
        OverlayAnchor::TopLeft => Rect {
            x: visible.x + margin,
            y: visible.y + margin,
            width,
            height,
        },
    }
}

// ── Hotkey and capability values ────────────────────────────────────────

/// The strategy name for platforms that get global hotkeys from an OS-level
/// listener: every one except Linux on Wayland, which uses the bridge.
pub fn listener_hotkey_strategy() -> &'static str {
    LISTENER_HOTKEY_STRATEGY
}

/// Whether the platform can report which app is frontmost.
///
/// The constant answer is the macOS and Windows one, and those are the only two
/// platforms that re-export this function. Linux is the per-platform case and
/// does not come from here: `platform/linux` implements
/// `supports_app_detection` as `!detect::is_wayland()`, because a Wayland
/// compositor will not tell a client which window has focus.
pub fn supports_app_detection() -> bool {
    true
}

/// The strategy string `listener_hotkey_strategy` reports, shared so the value
/// `platform/linux` matches on and the value a platform's `get_hotkey_strategy`
/// returns cannot drift apart.
pub const LISTENER_HOTKEY_STRATEGY: &str = "listener";

/// Strategy for Wayland, which has no global hotkey source: input is read
/// through the accessibility bridge instead.
pub const BRIDGE_HOTKEY_STRATEGY: &str = "bridge";

// ── Native setup status ─────────────────────────────────────────────────

/// Whether the user has granted one of the privacy prompts dictation needs.
pub fn permission_authorized(status: Result<PermissionStatus, String>) -> bool {
    matches!(status, Ok(status) if status.state == PermissionState::Authorized)
}

/// Whether dictation's two privacy prompts — microphone and accessibility —
/// are both granted.
///
/// Reads the current platform's `permissions` module, so the checks stay
/// per-platform (TCC on macOS, the Windows privacy settings) while the rule
/// that combines them does not.
pub fn native_setup_permissions_authorized() -> bool {
    permission_authorized(crate::platform::permissions::check_microphone_permission())
        && permission_authorized(crate::platform::permissions::check_accessibility_permission())
}

/// Setup status for a platform that gates only on those two prompts. Anything
/// beyond the prompts themselves means a restart before dictation works.
pub fn native_setup_status() -> NativeSetupStatus {
    if native_setup_permissions_authorized() {
        NativeSetupStatus::Ready
    } else {
        NativeSetupStatus::NeedsSetup
    }
}

/// The same rule for the setup *run*, where the outcome is a result rather
/// than a status: a granted prompt but a stale state still needs a restart.
pub fn native_setup_result() -> NativeSetupResult {
    if native_setup_permissions_authorized() {
        NativeSetupResult::Success
    } else {
        NativeSetupResult::RequireRestart
    }
}

// ── Pill subprocess bridge (Windows, Linux) ─────────────────────────────

/// The notifiers for platforms whose pill runs as a child process.
///
/// macOS links the pill into the app and talks to it over a channel, so its
/// `overlay` module implements its own; these two platforms only differ in
/// which binary they spawn.
pub mod notifications {
    pub use crate::pill_process::{
        deliver_outcome, notify_assistant_state, notify_audio_levels, notify_forget_position,
        notify_phase, notify_pill_boundary_deformation, notify_pill_loading_indicator,
        notify_pill_placement, notify_pill_window_size, notify_request_position,
        notify_reset_position, notify_style_info, notify_visibility, pill_is_running,
    };
}

/// The platform-specific half of starting the native pill: which binary to
/// look for, and the log lines that name it.
pub struct PillOverlay {
    /// File name of the pill binary, looked up in the bundle resources.
    pub binary_name: &'static str,
    /// Workspace package that builds the pill, for the dev-tree lookup.
    pub package_dir: &'static str,
    /// Logged when the binary cannot be found.
    pub missing_label: &'static str,
    /// Logged once the pill is running.
    pub active_label: &'static str,
}

/// Resolves the pill binary the same way in a bundle and in a dev checkout:
/// bundled resources first, then the package's own `target/debug`.
pub fn resolve_pill_binary(
    app: &tauri::AppHandle,
    overlay: &PillOverlay,
) -> Option<std::path::PathBuf> {
    pill_process::resolve_pill_binary_in_resources(app, overlay.binary_name).or_else(|| {
        pill_process::resolve_pill_binary_in_dev(overlay.package_dir, overlay.binary_name)
    })
}

/// Spawns the pill subprocess and returns as soon as it has been started.
///
/// The readiness handshake runs on its own thread, so this never waits for the
/// sidecar. The outcome reaches the app through [`crate::pill_process::PillStartup`],
/// and a failure is reported once there instead of being discarded here. A
/// missing binary is still detected synchronously: there is nothing to wait for.
pub fn try_spawn_native_overlays(
    app: &tauri::AppHandle,
    overlay: &PillOverlay,
    timeline: &StartupTimeline,
) -> OverlayStart {
    let Some(pill_path) = resolve_pill_binary(app, overlay) else {
        log::warn!("{}", overlay.missing_label);
        return OverlayStart::Unavailable(PillFailure::BinaryMissing);
    };

    log::info!(
        "{} (waiting for the readiness report)",
        overlay.active_label
    );
    crate::pill_process::spawn_pill_async(app, pill_path, timeline.clone());
    OverlayStart::Started
}

/// The pill surface for a platform whose pill runs as a child process.
///
/// Waits for the readiness handshake to settle, because a caller asking this
/// question is choosing where to open a review: a "still starting" answer would
/// send every review to the composer for the rest of the session.
pub fn process_pill_surface_status(app: &tauri::AppHandle) -> PillSurfaceStatus {
    surface_for(
        crate::pill_process::wait_for_pill_phase(app, PILL_SURFACE_WAIT),
        crate::pill_process::pill_is_running(app),
    )
}

/// The decision behind [`process_pill_surface_status`], separated from the two
/// reads that feed it so every arm can be checked without a running app.
fn surface_for(phase: Option<PillPhase>, running: bool) -> PillSurfaceStatus {
    match phase {
        // The phase alone cannot answer this: a pill that reported ready and
        // then exited leaves it at `Ready` while the reader stops, and the
        // renderer caches the first answer for the session.
        Some(PillPhase::Ready) if running => PillSurfaceStatus {
            surface: PillSurface::Native,
            reason: None,
        },
        Some(PillPhase::Ready) => PillSurfaceStatus {
            surface: PillSurface::Composer,
            reason: Some("the native pill stopped after it reported ready".to_string()),
        },
        Some(PillPhase::Unavailable(failure)) => PillSurfaceStatus {
            surface: PillSurface::Composer,
            reason: Some(failure.to_string()),
        },
        // Only reachable if the readiness thread itself is stuck, which the
        // deadline in `wait_for_ready_with_timeout` cannot cover. The composer
        // is the safe answer: it is the surface that always works.
        Some(PillPhase::Starting) => PillSurfaceStatus {
            surface: PillSurface::Composer,
            reason: Some("the native pill is still starting".to_string()),
        },
        None => PillSurfaceStatus {
            surface: PillSurface::Composer,
            reason: Some("this launch did not start a native pill".to_string()),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::surface_for;
    use crate::pill_process::{PillFailure, PillPhase};
    use crate::platform::PillSurface;

    fn reason_of(phase: Option<PillPhase>, running: bool) -> Option<String> {
        surface_for(phase, running).reason
    }

    #[test]
    fn only_a_running_pill_keeps_the_native_surface() {
        let status = surface_for(Some(PillPhase::Ready), true);
        assert_eq!(status.surface, PillSurface::Native);
        assert_eq!(status.reason, None);
    }

    #[test]
    fn every_other_phase_names_the_composer_and_its_reason() {
        let stopped = surface_for(Some(PillPhase::Ready), false);
        assert_eq!(stopped.surface, PillSurface::Composer);
        assert_eq!(
            stopped.reason.as_deref(),
            Some("the native pill stopped after it reported ready")
        );

        let failed = PillFailure::BinaryMissing;
        let unavailable = surface_for(Some(PillPhase::Unavailable(failed.clone())), false);
        assert_eq!(unavailable.surface, PillSurface::Composer);
        assert_eq!(unavailable.reason, Some(failed.to_string()));

        assert_eq!(
            reason_of(Some(PillPhase::Starting), true).as_deref(),
            Some("the native pill is still starting")
        );
        assert_eq!(
            reason_of(None, false).as_deref(),
            Some("this launch did not start a native pill")
        );
    }
}
