use crate::platform::linux::keystroke::KeystrokeFailure;
use crate::platform::paste_keybind::{parse_paste_keystroke, PasteKeystroke};
use crate::platform::PasteTextError;
use std::process::Command;
use std::sync::Mutex;
use std::{thread, time::Duration};

static CLIPBOARD_HOLD: Mutex<Option<arboard::Clipboard>> = Mutex::new(None);

pub(crate) fn clipboard_get() -> Result<String, String> {
    arboard::Clipboard::new()
        .and_then(|mut cb| cb.get_text())
        .map_err(|err| format!("clipboard get failed: {err}"))
}

pub(crate) fn clipboard_set(text: &str) -> Result<(), String> {
    let mut cb =
        arboard::Clipboard::new().map_err(|err| format!("clipboard create failed: {err}"))?;
    cb.set_text(text.to_string())
        .map_err(|err| format!("clipboard set failed: {err}"))?;
    let mut guard = CLIPBOARD_HOLD.lock().unwrap_or_else(|p| p.into_inner());
    *guard = Some(cb);
    Ok(())
}

// --- ydotool (works on all Wayland compositors via /dev/uinput) ---
//
// v0.1.x: key combos as "modifier+key" (e.g. "ctrl+v")
// v1.x:   scancode pairs as "code:1" (press) / "code:0" (release)
//         KEY_LEFTCTRL = 29, KEY_LEFTSHIFT = 42, KEY_C = 46, KEY_V = 47, KEY_INSERT = 110

use std::sync::OnceLock;

fn ydotool_available() -> bool {
    Command::new("ydotool")
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .is_ok()
}

fn is_ydotool_v1() -> bool {
    static CACHED: OnceLock<bool> = OnceLock::new();
    *CACHED.get_or_init(|| {
        Command::new("ydotool")
            .args(["key", "--help"])
            .output()
            .map(|out| {
                let combined = format!(
                    "{}{}",
                    String::from_utf8_lossy(&out.stdout),
                    String::from_utf8_lossy(&out.stderr)
                );
                combined.contains("keycode") || combined.contains("--key-down")
            })
            .unwrap_or(false)
    })
}

fn ydotool_key(args: &[&str]) -> Result<(), KeystrokeFailure> {
    let output = Command::new("ydotool")
        .arg("key")
        .args(args)
        .output()
        .map_err(|err| KeystrokeFailure::NotStarted(format!("ydotool failed: {err}")))?;

    if output.status.success() {
        Ok(())
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr);
        Err(KeystrokeFailure::Unconfirmed(format!(
            "ydotool exited with non-zero status: {stderr}"
        )))
    }
}

fn ydotool_paste(style: PasteKeystroke) -> Result<(), KeystrokeFailure> {
    if is_ydotool_v1() {
        match style {
            PasteKeystroke::CtrlV => ydotool_key(&["29:1", "47:1", "47:0", "29:0"]),
            PasteKeystroke::CtrlShiftV => {
                ydotool_key(&["29:1", "42:1", "47:1", "47:0", "42:0", "29:0"])
            }
            PasteKeystroke::ShiftInsert => ydotool_key(&["42:1", "110:1", "110:0", "42:0"]),
        }
    } else {
        match style {
            PasteKeystroke::CtrlV => ydotool_key(&["ctrl+v"]),
            PasteKeystroke::CtrlShiftV => ydotool_key(&["ctrl+shift+v"]),
            PasteKeystroke::ShiftInsert => ydotool_key(&["shift+insert"]),
        }
    }
}

fn ydotool_copy() -> Result<(), String> {
    let copied = if is_ydotool_v1() {
        ydotool_key(&["29:1", "46:1", "46:0", "29:0"])
    } else {
        ydotool_key(&["ctrl+c"])
    };
    copied.map_err(KeystrokeFailure::detail)
}

// --- wtype (works on Sway/Hyprland via virtual-keyboard protocol) ---

fn wtype_bin() -> Result<std::path::PathBuf, String> {
    super::compositor::wtype_path()
        .cloned()
        .ok_or_else(|| "wtype not found (not bundled and not in PATH)".to_string())
}

pub fn wtype_key(modifiers: &[&str], key: &str) -> Result<(), String> {
    wtype_chord(modifiers, key).map_err(KeystrokeFailure::detail)
}

fn wtype_chord(modifiers: &[&str], key: &str) -> Result<(), KeystrokeFailure> {
    let binary = wtype_bin().map_err(KeystrokeFailure::NotStarted)?;
    let mut cmd = Command::new(binary);
    for m in modifiers {
        cmd.arg("-M").arg(*m);
    }
    cmd.arg("-k").arg(key);
    for m in modifiers.iter().rev() {
        cmd.arg("-m").arg(*m);
    }
    let status = cmd
        .status()
        .map_err(|err| KeystrokeFailure::NotStarted(format!("wtype failed: {err}")))?;
    if status.success() {
        Ok(())
    } else {
        Err(KeystrokeFailure::Unconfirmed(
            "wtype exited with non-zero status".into(),
        ))
    }
}

// --- Simulate paste/copy keystrokes ---

fn simulate_paste_keystroke(style: PasteKeystroke) -> Result<(), KeystrokeFailure> {
    if ydotool_available() {
        log::info!("Using ydotool for paste keystroke ({style:?})");
        return ydotool_paste(style);
    }

    log::info!("ydotool not available, trying wtype for paste keystroke");
    match style {
        PasteKeystroke::CtrlV => wtype_chord(&["ctrl"], "v"),
        PasteKeystroke::CtrlShiftV => wtype_chord(&["ctrl", "shift"], "v"),
        PasteKeystroke::ShiftInsert => wtype_chord(&["shift"], "Insert"),
    }
}

pub(crate) fn simulate_copy_keystroke() -> Result<(), String> {
    if ydotool_available() {
        return ydotool_copy();
    }
    wtype_key(&["ctrl"], "c")
}

// --- Public API ---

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

    if ydotool_available() {
        for c in text.chars() {
            if cancel_flag.load(std::sync::atomic::Ordering::SeqCst) {
                log::info!("Typing cancelled by user");
                return Err("Typing cancelled".into());
            }

            let c_str = c.to_string();
            let output = Command::new("ydotool")
                .arg("type")
                .arg(&c_str)
                .output()
                .map_err(|err| format!("ydotool type failed: {err}"))?;

            if !output.status.success() {
                let stderr = String::from_utf8_lossy(&output.stderr);
                return Err(format!(
                    "ydotool type exited with non-zero status: {stderr}"
                ));
            }

            if delay_ms > 0 {
                thread::sleep(Duration::from_millis(delay_ms));
            }
        }
        return Ok(());
    }

    Err(
        "Simulated typing on Wayland requires ydotool. Switch text insertion to Paste or install and configure ydotool."
            .to_string(),
    )
}

pub fn paste_text(
    text: &str,
    keybind: Option<&str>,
    skip_clipboard_restore: bool,
) -> Result<(), PasteTextError> {
    match paste_via_clipboard(text, keybind, skip_clipboard_restore) {
        Ok(()) => Ok(()),
        // A chord that never started posted nothing. The text goes back on the
        // clipboard so it can be pasted by hand, which is what this path did
        // before the keystroke attempt existed.
        Err(PasteTextError::NothingDelivered(detail)) => {
            log::warn!("Wayland paste via keystroke failed ({detail}), leaving text on clipboard");
            clipboard_set(text).map_err(|err| {
                PasteTextError::NothingDelivered(format!(
                    "{detail}; the clipboard could not hold the text either: {err}"
                ))
            })
        }
        // A chord that ran and failed may have landed. Returning it as a
        // retryable miss would paste the text twice, so it stays unconfirmed and
        // the text is still put on the clipboard for a manual paste.
        Err(error @ PasteTextError::DeliveryUnknown(_)) => {
            log::warn!("Wayland paste keystroke was posted and unconfirmed ({error})");
            if let Err(err) = clipboard_set(text) {
                log::warn!("Could not leave the text on the clipboard either: {err}");
            }
            Err(error)
        }
        Err(error) => Err(error),
    }
}

fn paste_via_clipboard(
    text: &str,
    keybind: Option<&str>,
    skip_clipboard_restore: bool,
) -> Result<(), PasteTextError> {
    let style = parse_paste_keystroke(keybind);
    let previous = if skip_clipboard_restore {
        None
    } else {
        clipboard_get().ok()
    };

    clipboard_set(text).map_err(PasteTextError::NothingDelivered)?;
    thread::sleep(Duration::from_millis(40));

    simulate_paste_keystroke(style).map_err(KeystrokeFailure::into_paste_error)?;

    if let Some(old) = previous {
        thread::spawn(move || {
            thread::sleep(Duration::from_millis(800));
            let _ = clipboard_set(&old);
        });
    }

    Ok(())
}
