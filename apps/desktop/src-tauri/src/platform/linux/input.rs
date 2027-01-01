pub(crate) fn type_text_into_focused_field(
    text: &str,
    delay_ms: u64,
    cancel_flag: &std::sync::atomic::AtomicBool,
) -> Result<(), String> {
    if text.trim().is_empty() {
        return Ok(());
    }

    if super::detect::is_wayland() {
        super::wl::input::type_text_into_focused_field(text, delay_ms, cancel_flag)
    } else {
        super::x11::input::type_text_into_focused_field(text, delay_ms, cancel_flag)
    }
}

pub(crate) fn paste_text_into_focused_field(
    text: &str,
    keybind: Option<&str>,
    skip_clipboard_restore: bool,
) -> Result<(), crate::platform::PasteTextError> {
    if text.trim().is_empty() {
        return Ok(());
    }

    let override_text = std::env::var("MAUSVOICE_DEBUG_PASTE_TEXT").ok();
    let target = override_text.as_deref().unwrap_or(text);
    log::info!(
        "attempting to inject text ({} chars)",
        target.chars().count()
    );

    // Neither the Wayland nor the X11 path types the text here, so a failure
    // always means the field received none of it and the caller may retry.
    let result = if super::detect::is_wayland() {
        log::info!("Wayland session detected");
        super::wl::input::paste_text(target, keybind, skip_clipboard_restore)
    } else {
        super::x11::input::paste_text(target, keybind, skip_clipboard_restore)
    };
    result.map_err(crate::platform::PasteTextError::NothingDelivered)
}
