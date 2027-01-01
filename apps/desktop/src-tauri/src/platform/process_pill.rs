//! The overlay adapter for the platforms whose pill runs as a child process.
//!
//! Linux and Windows differ only in the binary they look for, so the adapter
//! lives here once instead of in a copy per platform. macOS has its own module
//! because its pill is linked into the process rather than spawned.

use crate::platform::common::PillOverlay;
use crate::platform::{OverlayStart, PillSurfaceStatus};
use crate::system::diagnostics::StartupTimeline;

#[cfg(target_os = "linux")]
const OVERLAY: PillOverlay = PillOverlay {
    binary_name: "mausvoice-gtk-pill",
    package_dir: "rust_gtk_pill",
    missing_label: "GTK pill binary not found",
    active_label: "Using native overlays via GTK layer-shell",
};

#[cfg(target_os = "windows")]
const OVERLAY: PillOverlay = PillOverlay {
    binary_name: "mausvoice-windows-pill.exe",
    package_dir: "rust_windows_pill",
    missing_label: "Windows pill binary not found",
    active_label: "Using native overlays via Windows pill",
};

pub fn try_create_native_overlays(
    app: &tauri::AppHandle,
    timeline: &StartupTimeline,
) -> OverlayStart {
    crate::platform::common::try_spawn_native_overlays(app, &OVERLAY, timeline)
}

/// The settled pill surface for the availability probe.
pub fn pill_surface_status(app: &tauri::AppHandle) -> PillSurfaceStatus {
    crate::platform::common::process_pill_surface_status(app)
}

/// Restart the pill child after it exited, or report that there was nothing to do.
///
/// The step is skipped when the pill is still running and when the launch has no
/// managed pill at all, which is the binary-missing case: a launch whose pill
/// never started keeps the surface it settled on, and the renderer has cached
/// that answer for the session.
pub fn restart_after_resume(app: &tauri::AppHandle) -> crate::platform::PillRestart {
    use crate::platform::common::resolve_pill_binary;
    use crate::platform::PillRestart;

    match crate::pill_process::pill_state_after_resume(app) {
        crate::pill_process::PillResumeState::NoPill => {
            return PillRestart::Skipped("this launch has no native pill process")
        }
        crate::pill_process::PillResumeState::Unavailable => {
            return PillRestart::Skipped("the native pill was unavailable at startup")
        }
        crate::pill_process::PillResumeState::Running => {
            return PillRestart::Skipped("the pill process is still running")
        }
        crate::pill_process::PillResumeState::Stopped => {}
    }

    let Some(pill_path) = resolve_pill_binary(app, &OVERLAY) else {
        return PillRestart::Failed(OVERLAY.missing_label.to_string());
    };
    match crate::pill_process::restart_pill_after_resume(app, &pill_path) {
        Ok(_) => PillRestart::Restarted,
        Err(err) => PillRestart::Failed(err),
    }
}

pub use crate::platform::common::notifications::*;
