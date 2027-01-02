use crate::platform::linux::keystroke::KeystrokeFailure;
use crate::platform::paste_keybind::{parse_paste_keystroke, PasteKeystroke};
use enigo::{Enigo, Key, KeyboardControllable};
use std::process::Command;
use std::{thread, time::Duration};

pub fn type_text_into_focused_field(
    text: &str,
    delay_ms: u64,
    cancel_flag: &std::sync::atomic::AtomicBool,
) -> Result<(), String> {
    if text.trim().is_empty() {
        return Ok(());
    }

    log::info!(
        "attempting to type text ({} chars) with {}ms delay",
        text.chars().count(),
        delay_ms
    );

    let mut enigo = Enigo::new();
    enigo.key_up(Key::Shift);
    enigo.key_up(Key::Control);
    enigo.key_up(Key::Alt);
    std::thread::sleep(std::time::Duration::from_millis(30));

    for c in text.chars() {
        if cancel_flag.load(std::sync::atomic::Ordering::SeqCst) {
            log::info!("Typing cancelled by user");
            return Err("Typing cancelled".into());
        }

        enigo.key_sequence(&c.to_string());

        if delay_ms > 0 {
            std::thread::sleep(std::time::Duration::from_millis(delay_ms));
        }
    }

    Ok(())
}

pub fn paste_text(
    text: &str,
    keybind: Option<&str>,
    skip_clipboard_restore: bool,
) -> Result<(), crate::platform::PasteTextError> {
    match paste_via_clipboard(text, keybind, skip_clipboard_restore) {
        Ok(()) => Ok(()),
        // Nothing reached the field, so typing the text cannot duplicate it.
        Err(crate::platform::PasteTextError::NothingDelivered(err)) => {
            log::warn!("Clipboard paste failed ({err}), falling back to simulated typing");
            enigo_type_text(text);
            Ok(())
        }
        // The chord ran and failed, so it may have landed. Typing the same text
        // after it would deliver it twice, and the caller gets the unconfirmed
        // outcome instead of a fallback.
        Err(error) => {
            log::warn!("Paste keystroke was posted and unconfirmed ({error})");
            Err(error)
        }
    }
}

/// Types the whole text through enigo. enigo reports no per-character result, so
/// a return from here is a delivery this path cannot confirm, and the caller
/// treats it as delivered rather than sending the text a second time.
fn enigo_type_text(text: &str) {
    let mut enigo = Enigo::new();
    enigo.key_up(Key::Shift);
    enigo.key_up(Key::Control);
    enigo.key_up(Key::Alt);
    thread::sleep(Duration::from_millis(30));
    enigo.key_sequence(text);
}

fn xdotool_available() -> bool {
    Command::new("xdotool")
        .arg("version")
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

fn xdotool_key(combo: &str) -> Result<(), KeystrokeFailure> {
    let output = Command::new("xdotool")
        .arg("key")
        .arg("--clearmodifiers")
        .arg(combo)
        .output()
        .map_err(|err| KeystrokeFailure::NotStarted(format!("xdotool failed: {err}")))?;

    if output.status.success() {
        Ok(())
    } else {
        Err(KeystrokeFailure::Unconfirmed(format!(
            "xdotool exited {}: {}",
            output.status,
            String::from_utf8_lossy(&output.stderr)
        )))
    }
}

fn simulate_paste_keystroke(style: PasteKeystroke) -> Result<(), KeystrokeFailure> {
    if xdotool_available() {
        let combo = match style {
            PasteKeystroke::CtrlV => "ctrl+v",
            PasteKeystroke::CtrlShiftV => "ctrl+shift+v",
            PasteKeystroke::ShiftInsert => "shift+Insert",
        };
        log::info!("Using xdotool for paste keystroke ({combo})");
        return xdotool_key(combo);
    }

    log::info!("xdotool not available, falling back to enigo");
    enigo_paste_keystroke(style).map_err(KeystrokeFailure::NotStarted)
}

fn enigo_paste_keystroke(style: PasteKeystroke) -> Result<(), String> {
    let mut enigo = Enigo::new();
    enigo.key_up(Key::Shift);
    enigo.key_up(Key::Control);
    enigo.key_up(Key::Alt);
    thread::sleep(Duration::from_millis(30));

    match style {
        PasteKeystroke::CtrlV => {
            enigo.key_down(Key::Control);
            enigo.key_down(Key::Layout('v'));
            thread::sleep(Duration::from_millis(15));
            enigo.key_up(Key::Layout('v'));
            enigo.key_up(Key::Control);
        }
        PasteKeystroke::CtrlShiftV => {
            enigo.key_down(Key::Control);
            enigo.key_down(Key::Shift);
            enigo.key_down(Key::Layout('v'));
            thread::sleep(Duration::from_millis(15));
            enigo.key_up(Key::Layout('v'));
            enigo.key_up(Key::Shift);
            enigo.key_up(Key::Control);
        }
        PasteKeystroke::ShiftInsert => {
            enigo.key_down(Key::Shift);
            enigo.key_down(Key::Insert);
            thread::sleep(Duration::from_millis(15));
            enigo.key_up(Key::Insert);
            enigo.key_up(Key::Shift);
        }
    }
    Ok(())
}

fn paste_via_clipboard(
    text: &str,
    keybind: Option<&str>,
    skip_clipboard_restore: bool,
) -> Result<(), crate::platform::PasteTextError> {
    let style = parse_paste_keystroke(keybind);
    let mut clipboard = arboard::Clipboard::new().map_err(|err| {
        crate::platform::PasteTextError::NothingDelivered(format!("clipboard unavailable: {err}"))
    })?;
    let restore = if skip_clipboard_restore {
        None
    } else {
        Some(
            crate::platform::CLIPBOARD_RESTORE
                .begin(|| crate::platform::SavedClipboard::save(&mut clipboard)),
        )
    };
    clipboard.set_text(text.to_string()).map_err(|err| {
        crate::platform::PasteTextError::NothingDelivered(format!(
            "failed to store clipboard text: {err}"
        ))
    })?;

    crate::platform::hold_clipboard(clipboard);

    thread::sleep(Duration::from_millis(40));

    simulate_paste_keystroke(style).map_err(KeystrokeFailure::into_paste_error)?;

    // On the skip path the caller restores the clipboard itself once the
    // application it pasted into has read it, so this saved copy is dropped.
    if let Some(generation) = restore {
        thread::spawn(move || {
            thread::sleep(Duration::from_millis(800));
            if let Some(previous) = crate::platform::CLIPBOARD_RESTORE.take_if_current(generation) {
                crate::platform::release_clipboard_hold();
                previous.restore();
            }
        });
    }

    Ok(())
}
