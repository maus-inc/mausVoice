use arboard::Clipboard;
use enigo::{Enigo, Key, KeyboardControllable};
use std::{thread, time::Duration};

pub fn get_selected_text() -> Option<String> {
    let mut clipboard = Clipboard::new().ok()?;
    let previous = crate::platform::SavedClipboard::save(&mut clipboard);
    clipboard.clear().ok();

    let mut enigo = Enigo::new();
    enigo.key_up(Key::Shift);
    enigo.key_up(Key::Control);
    enigo.key_up(Key::Alt);
    thread::sleep(Duration::from_millis(30));

    enigo.key_down(Key::Control);
    enigo.key_down(Key::Layout('c'));
    thread::sleep(Duration::from_millis(15));
    enigo.key_up(Key::Layout('c'));
    enigo.key_up(Key::Control);

    thread::sleep(Duration::from_millis(50));

    let selected = clipboard.get_text().ok();

    thread::spawn(move || {
        thread::sleep(Duration::from_millis(100));
        previous.restore();
    });

    selected.filter(|s| !s.is_empty())
}
