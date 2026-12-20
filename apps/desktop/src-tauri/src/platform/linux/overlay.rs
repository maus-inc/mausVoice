use crate::platform::common::PillOverlay;
use crate::platform::{OverlayStart, PillSurfaceStatus};
use crate::system::diagnostics::StartupTimeline;

const OVERLAY: PillOverlay = PillOverlay {
    binary_name: "mausvoice-gtk-pill",
    package_dir: "rust_gtk_pill",
    missing_label: "GTK pill binary not found",
    active_label: "Using native overlays via GTK layer-shell",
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

/// `notify_pill_placement` forwards the pill anchor preference (`top` / `bottom`)
/// to the GTK pill process, which currently ignores it; see the settings gate.
pub use crate::platform::common::notifications::*;
