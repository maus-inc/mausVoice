use crate::platform::PasteTextError;
use std::{
    env, mem,
    sync::atomic::{AtomicBool, Ordering},
    thread,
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
) -> Result<(), PasteTextError> {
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
            // reported as success. Nothing reached the field, so the text stays
            // retryable.
            log::warn!("Paste keystroke was not delivered: {message}");
            Err(PasteTextError::NothingDelivered(message))
        }
        Err(PasteFailure::Clipboard(message)) => {
            // The checked path reports a blocked injection, so text that never
            // reached the field is retained instead of reported as inserted.
            log::warn!("Clipboard paste failed ({message}), falling back to simulated typing");
            type_text_with_checks(target, 0, &AtomicBool::new(false)).map_err(|failure| {
                // Typing can land a prefix before a character fails. Saying
                // nothing arrived would type that prefix again on the retry,
                // so the count travels with the error.
                PasteTextError::from_typing_attempt(
                    failure.typed,
                    format!(
                        "clipboard paste failed ({message}) and typing it did not: {}",
                        failure.detail
                    ),
                )
            })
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
    cancel_flag: &AtomicBool,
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

    type_text_with_checks(target, delay_ms, cancel_flag).map_err(|failure| failure.detail)
}

/// What a typing run left behind when it stopped.
struct TypingFailure {
    /// Characters that were injected before the run stopped.
    typed: usize,
    /// The character that failed, or the cancel, for the log.
    detail: String,
}

/// Types each character through the physical key, then through a Unicode event
/// when that was not injected, and names the first character that reached
/// neither path. A blocked `SendInput` cannot read as a successful insertion.
fn type_text_with_checks(
    target: &str,
    delay_ms: u64,
    cancel_flag: &AtomicBool,
) -> Result<(), TypingFailure> {
    release_modifier_keys();
    thread::sleep(Duration::from_millis(50));

    let total = target.chars().count();
    for (index, c) in target.chars().enumerate() {
        if cancel_flag.load(Ordering::SeqCst) {
            log::info!("Typing cancelled by user");
            return Err(TypingFailure {
                typed: index,
                detail: "Typing cancelled".into(),
            });
        }

        let physical = type_char_as_physical_key(c);
        if !inject_with_unicode_fallback(physical, || send_unicode_char(c)) {
            return Err(TypingFailure {
                typed: index,
                detail: format!("could not inject character {} of {}", index + 1, total),
            });
        }

        if delay_ms > 0 {
            thread::sleep(Duration::from_millis(delay_ms));
        }
    }

    Ok(())
}

/// Falls back to a Unicode event when the physical key was not injected.
/// Returns whether either path put the character in the field, so a blocked
/// `SendInput` cannot be reported as a successful insertion and a character
/// whose release failed cannot be reported as a miss.
fn inject_with_unicode_fallback(physical: bool, unicode: impl FnOnce() -> UnicodeInsert) -> bool {
    physical || unicode().reached_the_field()
}

pub(crate) fn type_text_via_keystrokes(text: &str) -> Result<(), String> {
    if text.is_empty() {
        return Ok(());
    }
    type_text_with_checks(text, 0, &AtomicBool::new(false)).map_err(|failure| failure.detail)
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
                dwFlags: KEYBD_EVENT_FLAGS::default(),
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
                    KEYBD_EVENT_FLAGS::default()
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
        // A key left down repeats until something else releases it, so retry
        // the release once before giving up. The press already produced the
        // character, and replaying it through the Unicode route would type it
        // twice, so the tap still counts as delivered.
        if !send_scancode_key_up(vk) {
            log::warn!("scancode release failed after a successful press");
        }
    }
    true
}

fn send_scancode_key_down(vk: VIRTUAL_KEY) -> bool {
    send_scancode_key(vk, KEYBD_EVENT_FLAGS::default())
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

/// What the Unicode path did with one character.
///
/// The press and the release are separate injections so the outcome can tell a
/// character that never started apart from one that was activated but could not
/// be released. The second still reached the field, so calling it a miss would
/// have the caller send the character again.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum UnicodeInsert {
    /// The press and the release were both inserted.
    Delivered,
    /// The press was inserted and the release was not, so the character is in
    /// the field and the key is logically still down.
    ReleasedNotConfirmed,
    /// The press was not inserted, so nothing reached the field.
    NotDelivered,
}

impl UnicodeInsert {
    /// Classifies one single-event injection. `SendInput` inserts in order, so
    /// one inserted event out of one is the only way a press can land.
    fn from_inserted(inserted: u32) -> Self {
        if inserted == 1 {
            Self::Delivered
        } else {
            Self::NotDelivered
        }
    }

    fn reached_the_field(self) -> bool {
        matches!(self, Self::Delivered | Self::ReleasedNotConfirmed)
    }
}

fn send_unicode_char(c: char) -> UnicodeInsert {
    let mut utf16 = [0u16; 2];
    let units = c.encode_utf16(&mut utf16);
    let mut outcome = UnicodeInsert::Delivered;
    for unit in units.iter() {
        match send_unicode_unit(*unit) {
            UnicodeInsert::Delivered => {}
            UnicodeInsert::ReleasedNotConfirmed => outcome = UnicodeInsert::ReleasedNotConfirmed,
            UnicodeInsert::NotDelivered => return UnicodeInsert::NotDelivered,
        }
    }
    outcome
}

fn send_unicode_unit(unit: u16) -> UnicodeInsert {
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
    let pressed = unsafe { SendInput(&[down], mem::size_of::<INPUT>() as i32) };
    if UnicodeInsert::from_inserted(pressed) == UnicodeInsert::NotDelivered {
        return UnicodeInsert::NotDelivered;
    }
    let released = unsafe { SendInput(&[up], mem::size_of::<INPUT>() as i32) };
    match UnicodeInsert::from_inserted(released) {
        UnicodeInsert::Delivered => UnicodeInsert::Delivered,
        // Pressed but not released: the character is in the field and a missing
        // key-up is a state problem, not a delivery problem.
        UnicodeInsert::NotDelivered | UnicodeInsert::ReleasedNotConfirmed => {
            log::warn!("Unicode key-up for unit {unit:#06x} was not inserted");
            UnicodeInsert::ReleasedNotConfirmed
        }
    }
}

fn send_right_click() -> ComboOutcome {
    send_right_click_with(send_input)
}

/// Reports the button press and the button release separately. A console host
/// pastes on the press, so a failed release must not read as a paste that never
/// happened. `send` is injected so the accounting can be tested without
/// touching the real input queue.
fn send_right_click_with(mut send: impl FnMut(&INPUT) -> bool) -> ComboOutcome {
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
    let activated = send(&down);
    thread::sleep(Duration::from_millis(10));
    let released = send(&up);
    ComboOutcome {
        activated,
        released,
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
    if !outcome.activated {
        return Err(PasteFailure::Injection(format!(
            "the {label} paste was not delivered to the focused window"
        )));
    }
    if !outcome.released {
        log::warn!("the {label} paste release was not delivered; the paste itself was");
    }
    Ok(())
}

fn paste_via_clipboard(
    text: &str,
    keybind: Option<&str>,
    skip_clipboard_restore: bool,
) -> Result<(), PasteFailure> {
    let mut clipboard = arboard::Clipboard::new()
        .map_err(|err| PasteFailure::Clipboard(format!("clipboard unavailable: {err}")))?;
    let restore = if skip_clipboard_restore {
        None
    } else {
        Some(
            crate::platform::CLIPBOARD_RESTORE
                .begin(|| crate::platform::SavedClipboard::save(&mut clipboard)),
        )
    };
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
                        // No paste was sent, so the previous clipboard can go
                        // back at once rather than after the restore delay.
                        if let Some(generation) = restore {
                            if let Some(previous) =
                                crate::platform::CLIPBOARD_RESTORE.take_if_current(generation)
                            {
                                previous.restore();
                            }
                        }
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
    if let Some(generation) = restore {
        thread::spawn(move || {
            thread::sleep(Duration::from_millis(800));
            if let Some(previous) = crate::platform::CLIPBOARD_RESTORE.take_if_current(generation) {
                previous.restore();
            }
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
        assert!(inject_with_unicode_fallback(false, || {
            UnicodeInsert::Delivered
        }));
    }

    #[test]
    fn a_failed_physical_key_and_unicode_report_failure() {
        assert!(!inject_with_unicode_fallback(false, || {
            UnicodeInsert::NotDelivered
        }));
    }

    #[test]
    fn a_unicode_press_whose_release_failed_still_counts_as_delivered() {
        assert!(inject_with_unicode_fallback(false, || {
            UnicodeInsert::ReleasedNotConfirmed
        }));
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
    fn a_console_right_click_reports_its_press_and_its_release() {
        let mut sent = Vec::new();
        let outcome = send_right_click_with(|input| {
            let mi = unsafe { input.Anonymous.mi };
            let up = mi.dwFlags.0 & MOUSEEVENTF_RIGHTUP.0 != 0;
            sent.push(up);
            !up
        });
        // The press reached the console, so the paste happened.
        assert!(outcome.activated);
        // The release did not, so the held button is reported.
        assert!(!outcome.released);
        assert_eq!(sent, vec![false, true]);
    }

    #[test]
    fn a_console_right_click_that_never_pressed_is_not_activated() {
        let outcome = send_right_click_with(|_| false);
        assert!(!outcome.activated);
        assert!(!outcome.released);
    }

    #[test]
    fn a_paste_that_never_activated_does_not_claim_it_landed() {
        let outcome = ComboOutcome {
            activated: false,
            released: false,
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
        assert_eq!(
            message, "the right-click paste was not delivered to the focused window",
            "the failure names the gesture the console branch actually sent"
        );
    }
}
