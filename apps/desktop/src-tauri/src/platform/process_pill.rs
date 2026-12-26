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

pub use crate::platform::common::notifications::*;
