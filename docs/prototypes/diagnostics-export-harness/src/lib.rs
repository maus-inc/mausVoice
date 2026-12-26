//! Isolated compilation of the actual diagnostic archive writer and sanitizer.
//! This is not the Tauri application or an end-to-end support-bundle test.

#[path = "../../../../apps/desktop/src-tauri/src/utils/log_sanitizer.rs"]
pub mod log_sanitizer;

#[path = "../../../../apps/desktop/src-tauri/src/utils/diagnostics_export.rs"]
pub mod diagnostics_export;

// Reproduce the production module path used by diagnostics_export.rs.
mod utils {
    pub use crate::log_sanitizer;
}
