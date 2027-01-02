use core_graphics::event::{CGEvent, CGEventFlags, CGEventTapLocation, CGKeyCode};
use core_graphics::event_source::{CGEventSource, CGEventSourceStateID};
use std::{thread, time::Duration};

use super::accessibility;
use crate::platform::PasteTextError;

const KEY_A: CGKeyCode = 0;
const KEY_C: CGKeyCode = 8;
const KEY_SPACE: CGKeyCode = 49;
const KEY_V: CGKeyCode = 9;

pub(crate) fn type_text_into_focused_field(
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

    let source = CGEventSource::new(CGEventSourceStateID::CombinedSessionState)
        .map_err(|_| "failed to create event source")?;

    for c in text.chars() {
        if cancel_flag.load(std::sync::atomic::Ordering::SeqCst) {
            log::info!("Typing cancelled by user");
            return Err("Typing cancelled".into());
        }

        if c == '\n' {
            let key_down = CGEvent::new_keyboard_event(source.clone(), 36, true)
                .map_err(|_| "failed to create return key-down event")?;
            key_down.post(CGEventTapLocation::HID);
            thread::sleep(Duration::from_millis(10));
            let key_up = CGEvent::new_keyboard_event(source.clone(), 36, false)
                .map_err(|_| "failed to create return key-up event")?;
            key_up.post(CGEventTapLocation::HID);
        } else {
            let event = CGEvent::new_keyboard_event(source.clone(), 0, true)
                .map_err(|_| "failed to create key event")?;
            event.set_string(&c.to_string());
            event.post(CGEventTapLocation::HID);
            thread::sleep(Duration::from_millis(10));
            let key_up = CGEvent::new_keyboard_event(source.clone(), 0, false)
                .map_err(|_| "failed to create key-up event")?;
            key_up.post(CGEventTapLocation::HID);
        }

        if delay_ms > 0 {
            thread::sleep(Duration::from_millis(delay_ms));
        }
    }

    Ok(())
}

pub(crate) fn paste_text_into_focused_field(
    text: &str,
    _keybind: Option<&str>,
    skip_clipboard_restore: bool,
) -> Result<(), PasteTextError> {
    if text.trim().is_empty() {
        return Ok(());
    }

    // The accessibility insert writes the text itself, so its failure can be
    // followed by a clipboard paste here. The clipboard path classifies its own
    // failures: one before the chord is posted is a clean miss, and one after it
    // is unconfirmed, because the field may already hold the text.
    match accessibility::insert_text_at_cursor(text) {
        Ok(()) => Ok(()),
        Err(err) => {
            log::warn!("Accessibility insert failed ({err}), falling back to clipboard paste");
            paste_via_clipboard(text, skip_clipboard_restore)
        }
    }
}

fn paste_via_clipboard(text: &str, skip_clipboard_restore: bool) -> Result<(), PasteTextError> {
    let trimmed_text = text.trim_end_matches(' ');
    let trailing_spaces = text.len() - trimmed_text.len();

    if !trimmed_text.is_empty() {
        let mut clipboard = arboard::Clipboard::new().map_err(|err| {
            PasteTextError::NothingDelivered(format!("clipboard unavailable: {err}"))
        })?;
        let restore = if skip_clipboard_restore {
            None
        } else {
            Some(
                crate::platform::CLIPBOARD_RESTORE
                    .begin(|| crate::platform::SavedClipboard::save(&mut clipboard)),
            )
        };
        clipboard
            .set_text(trimmed_text.to_string())
            .map_err(|err| {
                PasteTextError::NothingDelivered(format!("failed to store clipboard text: {err}"))
            })?;

        thread::sleep(Duration::from_millis(50));
        // Nothing has been posted yet, so a chord that cannot be built is a miss.
        simulate_cmd_v().map_err(PasteTextError::NothingDelivered)?;

        if let Some(generation) = restore {
            thread::spawn(move || {
                thread::sleep(Duration::from_millis(800));
                if let Some(previous) =
                    crate::platform::CLIPBOARD_RESTORE.take_if_current(generation)
                {
                    previous.restore();
                }
            });
        }
    }

    for _ in 0..trailing_spaces {
        thread::sleep(Duration::from_millis(10));
        // The text is already in the field here. A space that cannot be sent
        // leaves an unconfirmed delivery, not a miss: sending the text again
        // would paste it twice to recover one space.
        simulate_keypress(KEY_SPACE, CGEventFlags::empty()).map_err(|err| {
            PasteTextError::DeliveryUnknown(format!("trailing space not delivered: {err}"))
        })?;
    }

    Ok(())
}

pub(crate) fn simulate_cmd_c() -> Result<(), String> {
    // Use a private event source so physically-held modifier keys (e.g. Fn from the
    // hotkey combo) don't contaminate the synthetic Cmd+C event.
    let source = CGEventSource::new(CGEventSourceStateID::Private)
        .map_err(|_| "failed to create event source")?;

    let flags = CGEventFlags::CGEventFlagCommand;

    // Built before either is posted, for the same reason as the paste chord.
    let key_down = CGEvent::new_keyboard_event(source.clone(), KEY_C, true)
        .map_err(|_| "failed to create key-down event")?;
    key_down.set_flags(flags);
    let key_up = CGEvent::new_keyboard_event(source, KEY_C, false)
        .map_err(|_| "failed to create key-up event")?;
    key_up.set_flags(flags);

    key_down.post(CGEventTapLocation::HID);
    thread::sleep(Duration::from_millis(10));
    key_up.post(CGEventTapLocation::HID);

    Ok(())
}

pub(crate) fn simulate_cmd_v() -> Result<(), String> {
    simulate_keypress(KEY_V, CGEventFlags::CGEventFlagCommand)
}

pub(crate) fn simulate_cmd_a() -> Result<(), String> {
    simulate_keypress(KEY_A, CGEventFlags::CGEventFlagCommand)
}

fn simulate_keypress(key_code: CGKeyCode, flags: CGEventFlags) -> Result<(), String> {
    let source = CGEventSource::new(CGEventSourceStateID::CombinedSessionState)
        .map_err(|_| "failed to create event source")?;

    // Both events are built before either is posted. A construction failure then
    // cannot leave the key pressed with no release, and it cannot report as a
    // failure after the press had already reached the field.
    let key_down = CGEvent::new_keyboard_event(source.clone(), key_code, true)
        .map_err(|_| "failed to create key-down event")?;
    key_down.set_flags(flags);
    let key_up = CGEvent::new_keyboard_event(source, key_code, false)
        .map_err(|_| "failed to create key-up event")?;
    key_up.set_flags(flags);

    key_down.post(CGEventTapLocation::HID);
    thread::sleep(Duration::from_millis(10));
    key_up.post(CGEventTapLocation::HID);

    Ok(())
}
