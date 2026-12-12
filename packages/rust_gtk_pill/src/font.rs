//! Embedded Satoshi — the only typeface the pill uses.

use std::ffi::CString;
use std::os::unix::ffi::OsStrExt;
use std::sync::OnceLock;

// Fontconfig FFI.
//
// `FcConfigAppFontAddFile` takes a NULLABLE config: NULL means "the current config", which
// fontconfig creates on demand and which is the one Pango and Cairo actually resolve fonts
// through. Nothing here owns a config, so there is nothing to free.
#[link(name = "fontconfig")]
extern "C" {
    fn FcConfigAppFontAddFile(config: *mut std::ffi::c_void, file: *const std::ffi::c_char) -> i32;
}

const SATOSHI_MEDIUM_TTF: &[u8] = include_bytes!("../fonts/Satoshi-Medium.ttf");

static FONT_PATH: OnceLock<std::path::PathBuf> = OnceLock::new();

/// Materialize and register Satoshi with fontconfig for this process.
pub fn install_embedded_satoshi() {
    FONT_PATH.get_or_init(|| {
        let dir = std::env::temp_dir().join("mausvoice-fonts");
        let _ = std::fs::create_dir_all(&dir);
        let path = dir.join("Satoshi-Medium.ttf");
        std::fs::write(&path, SATOSHI_MEDIUM_TTF)
            .unwrap_or_else(|e| panic!("failed to materialize embedded Satoshi: {e}"));

        // Add the file to fontconfig's current configuration. Pango and Cairo
        // resolve through this configuration, so no process-wide environment
        // mutation or generated fontconfig file is needed. In particular, this
        // stays safe if native startup has already created another thread.
        let bytes = path.as_os_str().as_bytes();
        if bytes.contains(&0) {
            rust_pill_shared::log_font_error("Satoshi path contains interior null bytes — cannot build C string");
        } else {
            match CString::new(bytes) {
                Ok(c_path) => {
                    let ok = unsafe {
                        FcConfigAppFontAddFile(std::ptr::null_mut(), c_path.as_ptr())
                    };
                    if ok == 0 {
                        rust_pill_shared::log_font_error("FcConfigAppFontAddFile returned false for Satoshi (may fall back to system font)");
                    }
                }
                Err(_) => {
                    rust_pill_shared::log_font_error("CString::new failed for Satoshi path — encoding issue");
                }
            }
        }
        path
    });
}
