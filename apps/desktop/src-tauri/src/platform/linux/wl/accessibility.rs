use std::{thread, time::Duration};

pub fn get_selected_text() -> Option<String> {
    let mut clipboard = arboard::Clipboard::new().ok()?;
    let previous = crate::platform::SavedClipboard::save(&mut clipboard);
    let _ = clipboard.clear();

    // The clipboard has been cleared, so even a failed copy must take the
    // delayed restoration path below. Keep image clipboard contents too.
    let copy_succeeded = super::input::simulate_copy_keystroke().is_ok();
    let selected = if copy_succeeded {
        thread::sleep(Duration::from_millis(50));
        clipboard.get_text().ok()
    } else {
        None
    };

    thread::spawn(move || {
        thread::sleep(Duration::from_millis(100));
        previous.restore();
    });

    selected.filter(|s| !s.is_empty())
}
