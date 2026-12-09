use gtk::gdk::ffi::GDK_CURRENT_TIME;
use gtk::prelude::*;
use std::sync::mpsc;
use tauri::WebviewWindow;

pub fn hide_main_window(window: &WebviewWindow) -> Result<(), String> {
    window.hide().map_err(|err| err.to_string())
}

pub fn surface_main_window(window: &WebviewWindow) -> Result<(), String> {
    let window_for_handle = window.clone();
    let (tx, rx) = mpsc::channel();

    window
        .run_on_main_thread(move || {
            let result = (|| -> Result<(), String> {
                let gtk_window = window_for_handle
                    .gtk_window()
                    .map_err(|err| err.to_string())?;

                gtk_window.deiconify();
                gtk_window.present();
                gtk_window.present_with_time(GDK_CURRENT_TIME as u32);
                gtk_window.set_keep_above(true);
                gtk_window.set_keep_above(false);

                crate::platform::window_surface::finish_surface(&window_for_handle)
            })();

            let _ = tx.send(result);
        })
        .map_err(|err| err.to_string())?;

    rx.recv()
        .map_err(|_| "failed to surface window on main thread".to_string())?
}
