use crate::platform::{OverlayStart, PillSurfaceStatus};
use crate::system::diagnostics::StartupTimeline;

pub fn try_create_native_overlays(
    app: &tauri::AppHandle,
    timeline: &StartupTimeline,
) -> OverlayStart {
    crate::platform::overlay::try_create_native_overlays(app, timeline)
}

/// The settled pill surface, with the reason when it is not native.
pub fn pill_surface_status(app: &tauri::AppHandle) -> PillSurfaceStatus {
    crate::platform::overlay::pill_surface_status(app)
}

/// Replace the pill process a wake found dead, or report why there was nothing to do.
pub fn restart_after_resume(app: &tauri::AppHandle) -> crate::platform::PillRestart {
    crate::platform::overlay::restart_after_resume(app)
}
