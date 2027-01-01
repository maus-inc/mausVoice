use std::{
    env, mem, thread,
    time::{Duration, Instant},
};
use windows::Win32::Foundation::HWND;
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, MapVirtualKeyW, SendInput, VkKeyScanW, INPUT, INPUT_0, INPUT_KEYBOARD,
    INPUT_MOUSE, KEYBDINPUT, KEYBD_EVENT_FLAGS, KEYEVENTF_KEYUP, KEYEVENTF_SCANCODE,
    KEYEVENTF_UNICODE, MAPVK_VK_TO_VSC, MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP, MOUSEINPUT,
    VIRTUAL_KEY, VK_A, VK_C, VK_CONTROL, VK_DELETE, VK_INSERT, VK_LCONTROL, VK_LMENU, VK_LSHIFT,
    VK_LWIN, VK_MENU, VK_RCONTROL, VK_RETURN, VK_RIGHT, VK_RMENU, VK_RSHIFT, VK_RWIN, VK_SHIFT,
    VK_TAB, VK_V,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetClassNameW, GetForegroundWindow, GetWindowTextLengthW, GetWindowTextW,
};

#[derive(Clone, Debug)]
pub struct WindowTargetInfo {
    pub class_name: Option<String>,
    pub title: Option<String>,
    pub hwnd: Option<isize>,
}

/// Why a clipboard paste did not complete. The two kinds take different
/// recovery paths: a clipboard fault can fall back to simulated typing, while a
/// blocked injection cannot, because typing uses the same `SendInput` path and
/// would report a success that never typed.
enum PasteFailure {
    Clipboard(String),
    Injection(String),
}

pub(crate) fn paste_text_into_focused_field(
    text: &str,
    keybind: Option<&str>,
    skip_clipboard_restore: bool,
) -> Result<(), String> {
    if text.trim().is_empty() {
        return Ok(());
    }

    let override_text = env::var("MAUSVOICE_DEBUG_PASTE_TEXT").ok();
    let target = override_text.as_deref().unwrap_or(text);
    log::info!(
        "attempting to inject text ({} chars)",
        target.chars().count()
    );

    match paste_via_clipboard(target, keybind, skip_clipboard_restore) {
        Ok(()) => Ok(()),
        Err(PasteFailure::Injection(message)) => {
            // Simulated typing sends through the same `SendInput` path, so a
            // blocked injection would be retried into the same block and then
            // reported as success. Return the reason instead.
            log::warn!("Paste keystroke was not delivered: {message}");
            Err(message)
        }
        Err(PasteFailure::Clipboard(message)) => {
            log::warn!("Clipboard paste failed ({message}), falling back to simulated typing");
            use enigo::{Enigo, KeyboardControllable};
            let mut enigo = Enigo::new();
            release_modifier_keys();
            thread::sleep(Duration::from_millis(50));
            enigo.key_sequence(target);
            Ok(())
        }
    }
}

fn is_console_window() -> bool {
    let target_info = get_foreground_window_target_info();
    if let Some(class_name) = target_info.class_name {
        log::debug!("foreground window class: {class_name}");
        return class_name == "ConsoleWindowClass";
    }
    false
}

pub(crate) fn get_foreground_window_target_info() -> WindowTargetInfo {
    unsafe {
        let hwnd: HWND = GetForegroundWindow();
        if hwnd.0.is_null() {
            return WindowTargetInfo {
                class_name: None,
                title: None,
                hwnd: None,
            };
        }

        let mut class_name = [0u16; 256];
        let class_len = GetClassNameW(hwnd, &mut class_name);
        let class_name = if class_len > 0 {
            Some(String::from_utf16_lossy(&class_name[..class_len as usize]))
        } else {
            None
        };

        let title_len = GetWindowTextLengthW(hwnd);
        let title = if title_len > 0 {
            let mut title_buf = vec![0u16; title_len as usize + 1];
            let copied = GetWindowTextW(hwnd, &mut title_buf);
            if copied > 0 {
                Some(String::from_utf16_lossy(&title_buf[..copied as usize]))
            } else {
                None
            }
        } else {
            None
        };

        WindowTargetInfo {
            class_name,
            title,
            hwnd: Some(hwnd.0 as isize),
        }
    }
}

pub(crate) fn simulate_copy_keystroke() {
    release_modifier_keys();
    thread::sleep(Duration::from_millis(30));
    send_key_down(VK_CONTROL);
    send_key_down(VK_C);
    thread::sleep(Duration::from_millis(20));
    send_key_up(VK_C);
    send_key_up(VK_CONTROL);
}

pub(crate) fn select_all_keystroke() {
    release_modifier_keys();
    thread::sleep(Duration::from_millis(30));
    send_key_down(VK_CONTROL);
    send_key_down(VK_A);
    thread::sleep(Duration::from_millis(20));
    send_key_up(VK_A);
    send_key_up(VK_CONTROL);
}

pub(crate) fn type_text_into_focused_field(
    text: &str,
    delay_ms: u64,
    cancel_flag: &std::sync::atomic::AtomicBool,
) -> Result<(), String> {
    if text.trim().is_empty() {
        return Ok(());
    }

    let override_text = env::var("MAUSVOICE_DEBUG_PASTE_TEXT").ok();
    let target = override_text.as_deref().unwrap_or(text);
    log::info!(
        "attempting to type text ({} chars) with {}ms delay",
        target.chars().count(),
        delay_ms
    );

    release_modifier_keys();
    thread::sleep(Duration::from_millis(50));

    let total = target.chars().count();
    for (index, c) in target.chars().enumerate() {
        if cancel_flag.load(std::sync::atomic::Ordering::SeqCst) {
            log::info!("Typing cancelled by user");
            return Err("Typing cancelled".into());
        }

        let physical = type_char_as_physical_key(c);
        if !inject_with_unicode_fallback(physical, || send_unicode_char(c)) {
            return Err(format!(
                "could not inject character {} of {}",
                index + 1,
                total
            ));
        }

        if delay_ms > 0 {
            thread::sleep(Duration::from_millis(delay_ms));
        }
    }

    Ok(())
}

/// Falls back to a Unicode event when the physical key was not injected.
/// Returns whether either path delivered the character, so a blocked
/// `SendInput` cannot be reported as a successful insertion.
fn inject_with_unicode_fallback(physical: bool, unicode: impl FnOnce() -> bool) -> bool {
    physical || unicode()
}

pub(crate) fn type_text_via_keystrokes(text: &str) -> Result<(), String> {
    if text.is_empty() {
        return Ok(());
    }
    use enigo::{Enigo, KeyboardControllable};
    let mut enigo = Enigo::new();
    release_modifier_keys();
    thread::sleep(Duration::from_millis(50));
    enigo.key_sequence(text);
    Ok(())
}

pub(crate) fn shift_select_right(count: usize) {
    if count == 0 {
        return;
    }
    send_key_down(VK_SHIFT);
    for _ in 0..count {
        send_key_down(VK_RIGHT);
        send_key_up(VK_RIGHT);
        thread::sleep(Duration::from_millis(5));
    }
    send_key_up(VK_SHIFT);
}

pub(crate) fn send_delete_keystroke() {
    send_key_down(VK_DELETE);
    thread::sleep(Duration::from_millis(10));
    send_key_up(VK_DELETE);
}

fn release_modifier_keys() {
    let win_held = is_key_pressed(VK_LWIN) || is_key_pressed(VK_RWIN);
    if win_held {
        cancel_pending_start_menu();
    }

    let modifiers = [
        VK_SHIFT,
        VK_CONTROL,
        VK_MENU,
        VK_LSHIFT,
        VK_RSHIFT,
        VK_LCONTROL,
        VK_RCONTROL,
        VK_LMENU,
        VK_RMENU,
        VK_LWIN,
        VK_RWIN,
    ];

    for vk in modifiers {
        if is_key_pressed(vk) {
            send_key_up(vk);
        }
    }
}

fn cancel_pending_start_menu() {
    let down = INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: VIRTUAL_KEY(0xFF),
                wScan: 0,
                dwFlags: Default::default(),
                time: 0,
                dwExtraInfo: 0,
            },
        },
    };
    let up = INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: VIRTUAL_KEY(0xFF),
                wScan: 0,
                dwFlags: KEYEVENTF_KEYUP,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    };
    unsafe {
        SendInput(&[down, up], mem::size_of::<INPUT>() as i32);
    }
}

fn is_key_pressed(vk: VIRTUAL_KEY) -> bool {
    unsafe { GetAsyncKeyState(vk.0 as i32) < 0 }
}

fn key_input(vk: VIRTUAL_KEY, up: bool) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: vk,
                wScan: 0,
                dwFlags: if up {
                    KEYEVENTF_KEYUP
                } else {
                    Default::default()
                },
                time: 0,
                dwExtraInfo: 0,
            },
        },
    }
}

fn send_input(input: &INPUT) -> bool {
    unsafe { SendInput(&[*input], mem::size_of::<INPUT>() as i32) == 1 }
}

fn send_key_down(vk: VIRTUAL_KEY) -> bool {
    send_input(&key_input(vk, false))
}

fn send_key_up(vk: VIRTUAL_KEY) -> bool {
    send_input(&key_input(vk, true))
}

fn type_char_as_physical_key(c: char) -> bool {
    match c {
        '\n' => return send_scancode_tap(VK_RETURN),
        '\t' => return send_scancode_tap(VK_TAB),
        _ => {}
    }

    let mut utf16 = [0u16; 2];
    let encoded = c.encode_utf16(&mut utf16);
    if encoded.len() != 1 {
        return false;
    }

    let vk_scan = unsafe { VkKeyScanW(encoded[0]) };
    if vk_scan == -1 {
        return false;
    }

    let vk_scan = vk_scan as u16;
    let vk = VIRTUAL_KEY(vk_scan & 0xff);
    let shift_state = ((vk_scan >> 8) & 0xff) as u8;
    if shift_state & !0x07 != 0 {
        return false;
    }

    let modifiers = [
        (shift_state & 0x01 != 0, VK_SHIFT),
        (shift_state & 0x02 != 0, VK_CONTROL),
        (shift_state & 0x04 != 0, VK_MENU),
    ];

    let mut pressed_modifiers = [VIRTUAL_KEY(0); 3];
    let mut pressed_modifier_count = 0;

    for &(needed, modifier) in &modifiers {
        if needed {
            if !send_scancode_key_down(modifier) {
                for modifier in pressed_modifiers[..pressed_modifier_count].iter().rev() {
                    send_scancode_key_up(*modifier);
                }
                return false;
            }
            pressed_modifiers[pressed_modifier_count] = modifier;
            pressed_modifier_count += 1;
        }
    }

    let sent = send_scancode_tap(vk);

    for modifier in pressed_modifiers[..pressed_modifier_count].iter().rev() {
        send_scancode_key_up(*modifier);
    }

    sent
}

fn send_scancode_tap(vk: VIRTUAL_KEY) -> bool {
    if !send_scancode_key_down(vk) {
        return false;
    }
    thread::sleep(Duration::from_millis(2));
    if !send_scancode_key_up(vk) {
        // The press already produced the character; replaying it through the
        // Unicode route would type it twice. Report the press as delivered.
        log::warn!("scancode release failed after a successful press");
    }
    true
}

fn send_scancode_key_down(vk: VIRTUAL_KEY) -> bool {
    send_scancode_key(vk, Default::default())
}

fn send_scancode_key_up(vk: VIRTUAL_KEY) -> bool {
    send_scancode_key(vk, KEYEVENTF_KEYUP)
}

fn send_scancode_key(vk: VIRTUAL_KEY, extra_flags: KEYBD_EVENT_FLAGS) -> bool {
    let scan_code = unsafe { MapVirtualKeyW(vk.0 as u32, MAPVK_VK_TO_VSC) };
    if scan_code == 0 {
        return false;
    }

    let input = INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: VIRTUAL_KEY(0),
                wScan: scan_code as u16,
                dwFlags: KEYEVENTF_SCANCODE | extra_flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    };
    unsafe { SendInput(&[input], mem::size_of::<INPUT>() as i32) == 1 }
}

fn send_unicode_char(c: char) -> bool {
    let mut utf16 = [0u16; 2];
    c.encode_utf16(&mut utf16)
        .iter()
        .all(|unit| send_unicode_unit(*unit))
}

fn send_unicode_unit(unit: u16) -> bool {
    let down = INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: VIRTUAL_KEY(0),
                wScan: unit,
                dwFlags: KEYEVENTF_UNICODE,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    };
    let up = INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: VIRTUAL_KEY(0),
                wScan: unit,
                dwFlags: KEYEVENTF_UNICODE | KEYEVENTF_KEYUP,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    };
    unsafe { SendInput(&[down, up], mem::size_of::<INPUT>() as i32) == 2 }
}

fn send_right_click() -> ComboOutcome {
    let down = INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dx: 0,
                dy: 0,
                mouseData: 0,
                dwFlags: MOUSEEVENTF_RIGHTDOWN,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    };
    let up = INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dx: 0,
                dy: 0,
                mouseData: 0,
                dwFlags: MOUSEEVENTF_RIGHTUP,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    };
    unsafe {
        let down_sent = SendInput(&[down], mem::size_of::<INPUT>() as i32) == 1;
        thread::sleep(Duration::from_millis(10));
        let up_sent = SendInput(&[up], mem::size_of::<INPUT>() as i32) == 1;
        // A console host pastes on the button down, so a failed button up must
        // not read as a paste that never happened.
        ComboOutcome {
            activated: down_sent,
            released: up_sent,
        }
    }
}

/// What a keystroke combo injected. `activated` means every modifier went down
/// and the paste key itself went down, so the target has had its chance to act
/// on the paste. `released` means every key release reached it too: a false
/// here can leave a key held, but the paste itself may already have landed.
struct ComboOutcome {
    activated: bool,
    released: bool,
}

/// Presses a modifier combo and releases it in reverse order.
///
/// Activation covers the key presses only, because the target acts on the
/// paste key's down. Every release, including the paste key's own, is reported
/// through `released` alone. A release that fails leaves a key held, but a
/// paste that already landed must not read as one that never happened: the
/// caller replays a failed paste, and the text would be inserted twice.
///
/// A chord whose modifier never went down cannot paste, and pressing the bare
/// key would type a stray character into the field, so the key is skipped in
/// that case. `send` is injected so the accounting can be tested without
/// touching the real input queue.
fn send_key_combo_with(
    modifiers: &[VIRTUAL_KEY],
    key: VIRTUAL_KEY,
    mut send: impl FnMut(&INPUT) -> bool,
) -> ComboOutcome {
    let mut activated = true;
    for modifier in modifiers {
        activated &= send(&key_input(*modifier, false));
    }
    let key_pressed = activated && send(&key_input(key, false));
    activated &= key_pressed;
    thread::sleep(Duration::from_millis(20));
    let mut released = true;
    if key_pressed {
        released &= send(&key_input(key, true));
    }
    for modifier in modifiers.iter().rev() {
        released &= send(&key_input(*modifier, true));
    }
    ComboOutcome {
        activated,
        released,
    }
}

fn send_paste_keys(keybind: Option<&str>) -> Result<(), PasteFailure> {
    send_paste_keys_with(keybind, is_console_window(), send_right_click, send_input)
}

/// Sends the paste gesture with the console right-click and the key sender
/// injected, so the gesture choice and its accounting are testable without
/// touching the real input queue.
fn send_paste_keys_with(
    keybind: Option<&str>,
    is_console: bool,
    right_click: impl FnOnce() -> ComboOutcome,
    send: impl FnMut(&INPUT) -> bool,
) -> Result<(), PasteFailure> {
    use crate::platform::paste_keybind::{parse_paste_keystroke, PasteKeystroke};

    let gesture = parse_paste_keystroke(keybind);
    // The console branch swaps Ctrl+V for a right-click, so the label and the
    // failure both name what was actually sent rather than the keystroke the
    // keybind asked for.
    let label = if is_console && gesture == PasteKeystroke::CtrlV {
        "right-click"
    } else {
        gesture.label()
    };
    let outcome = match gesture {
        PasteKeystroke::CtrlV if is_console => {
            log::info!("detected console window, using right-click to paste");
            right_click()
        }
        PasteKeystroke::CtrlV => send_key_combo_with(&[VK_CONTROL], VK_V, send),
        PasteKeystroke::CtrlShiftV => send_key_combo_with(&[VK_CONTROL, VK_SHIFT], VK_V, send),
        PasteKeystroke::ShiftInsert => send_key_combo_with(&[VK_SHIFT], VK_INSERT, send),
    };
    paste_outcome(label, outcome)
}

fn paste_outcome(label: &str, outcome: ComboOutcome) -> Result<(), PasteFailure> {
    if !outcome.released {
        log::warn!("the {label} paste release was not delivered; the paste itself was");
    }
    if outcome.activated {
        Ok(())
    } else {
        Err(PasteFailure::Injection(format!(
            "the {label} paste was not delivered to the focused window"
        )))
    }
}

fn paste_via_clipboard(
    text: &str,
    keybind: Option<&str>,
    skip_clipboard_restore: bool,
) -> Result<(), PasteFailure> {
    let mut clipboard = arboard::Clipboard::new()
        .map_err(|err| PasteFailure::Clipboard(format!("clipboard unavailable: {err}")))?;
    let previous = crate::platform::SavedClipboard::save(&mut clipboard);
    clipboard
        .set_text(text.to_string())
        .map_err(|err| PasteFailure::Clipboard(format!("failed to store clipboard text: {err}")))?;

    // Windows' clipboard-change broadcast reaches other processes via the
    // message pump, not synchronously. If we fire Ctrl+V before the target
    // app has observed the new contents, paste fetches the previous value —
    // which during batched writes leaks earlier fields' values into later
    // ones. Poll the clipboard until readback matches what we wrote.
    if !text.is_empty() {
        let deadline = Instant::now() + Duration::from_millis(1000);
        loop {
            match clipboard.get_text() {
                Ok(ref read) if read == text => break,
                _ => {
                    if Instant::now() >= deadline {
                        return Err(PasteFailure::Clipboard(
                            "clipboard verification timed out".into(),
                        ));
                    }
                    thread::sleep(Duration::from_millis(10));
                }
            }
        }
    }

    release_modifier_keys();
    thread::sleep(Duration::from_millis(30));

    let paste_result = send_paste_keys(keybind);

    // Restore even when the keystroke was blocked: otherwise a failed paste
    // leaves the transcript on the clipboard and the user's previous clipboard
    // is lost.
    if !skip_clipboard_restore {
        thread::spawn(move || {
            thread::sleep(Duration::from_millis(800));
            previous.restore();
        });
    }

    paste_result?;
    Ok(())
}

#[cfg(test)]
mod injection_tests {
    use super::*;

    #[test]
    fn a_failed_physical_key_falls_back_to_unicode() {
        assert!(inject_with_unicode_fallback(false, || true));
    }

    #[test]
    fn a_failed_physical_key_and_unicode_report_failure() {
        assert!(!inject_with_unicode_fallback(false, || false));
    }

    #[test]
    fn a_delivered_physical_key_does_not_also_type_unicode() {
        assert!(inject_with_unicode_fallback(true, || {
            panic!("unicode must not run when the physical key was delivered")
        }));
    }

    #[test]
    fn a_failed_paste_key_release_still_counts_as_activated() {
        let mut sent = Vec::new();
        let outcome = send_key_combo_with(&[VK_CONTROL], VK_V, |input| {
            let ki = unsafe { input.Anonymous.ki };
            let up = ki.dwFlags.0 & KEYEVENTF_KEYUP.0 != 0;
            sent.push((ki.wVk, up));
            !(ki.wVk == VK_V && up)
        });
        // The paste key went down, so the target may already have pasted.
        assert!(outcome.activated);
        // The failed release is still reported, so a held key is not hidden.
        assert!(!outcome.released);
        // Every remaining release was still attempted.
        assert!(sent.contains(&(VK_V, true)));
        assert!(sent.contains(&(VK_CONTROL, true)));
    }

    #[test]
    fn a_failed_modifier_press_does_not_press_the_bare_key() {
        let mut sent = Vec::new();
        let outcome = send_key_combo_with(&[VK_CONTROL], VK_V, |input| {
            let ki = unsafe { input.Anonymous.ki };
            let up = ki.dwFlags.0 & KEYEVENTF_KEYUP.0 != 0;
            sent.push((ki.wVk, up));
            !(ki.wVk == VK_CONTROL && !up)
        });
        assert!(!outcome.activated);
        // Without its modifier the key would type a stray character.
        assert!(!sent.contains(&(VK_V, false)));
    }

    #[test]
    fn a_failed_paste_key_release_is_not_an_injection_failure() {
        let outcome = ComboOutcome {
            activated: true,
            released: false,
        };
        assert!(paste_outcome("Ctrl+V", outcome).is_ok());
    }

    #[test]
    fn an_undelivered_paste_key_is_an_injection_failure() {
        let outcome = ComboOutcome {
            activated: false,
            released: true,
        };
        assert!(matches!(
            paste_outcome("Ctrl+V", outcome),
            Err(PasteFailure::Injection(_))
        ));
    }

    #[test]
    fn a_console_paste_survives_a_failed_button_release() {
        // The console swap only replaces Ctrl+V, so the keybind names it. A
        // default binding would take the Shift+Insert path instead. The console
        // host pastes on the button down, so a failed button up must not make
        // the paste eligible for replay.
        let result = send_paste_keys_with(
            Some("ctrl+v"),
            true,
            || ComboOutcome {
                activated: true,
                released: false,
            },
            |_| panic!("the console branch must not press the key combo"),
        );
        assert!(result.is_ok());
    }

    #[test]
    fn a_console_paste_that_never_pressed_is_an_injection_failure() {
        let result = send_paste_keys_with(
            Some("ctrl+v"),
            true,
            || ComboOutcome {
                activated: false,
                released: true,
            },
            |_| panic!("the console branch must not press the key combo"),
        );
        let message = match result {
            Err(PasteFailure::Injection(message)) => message,
            Err(PasteFailure::Clipboard(_)) => panic!("expected an injection failure"),
            Ok(()) => panic!("expected an injection failure"),
        };
        assert!(message.contains("right-click"), "{message}");
    }
}
