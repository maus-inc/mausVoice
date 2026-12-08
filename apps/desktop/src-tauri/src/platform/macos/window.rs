use crate::platform::macos::dock;
use cocoa::appkit::{NSApp, NSApplication, NSWindow};
use cocoa::base::{id, nil, YES};
use std::sync::mpsc;
use tauri::WebviewWindow;

pub fn hide_main_window(window: &WebviewWindow) -> Result<(), String> {
    window.hide().map_err(|err| err.to_string())?;
    dock::hide_dock_icon()
}

pub fn surface_main_window(window: &WebviewWindow) -> Result<(), String> {
    let window_for_handle = window.clone();
    let (tx, rx) = mpsc::channel();

    window
        .run_on_main_thread(move || {
            let result = (|| -> Result<(), String> {
                if let Err(err) = dock::show_dock_icon() {
                    log::error!("Failed to show dock icon: {err}");
                }

                let ns_window_ptr = window_for_handle
                    .ns_window()
                    .map_err(|err| err.to_string())?;

                unsafe {
                    let ns_window = ns_window_ptr as id;
                    let ns_app = NSApp();
                    if ns_app != nil {
                        NSApplication::activateIgnoringOtherApps_(ns_app, YES);
                    }

                    ns_window.deminiaturize_(nil);
                    ns_window.makeKeyWindow();
                    ns_window.orderFrontRegardless();
                }

                let restored = match window_for_handle.unminimize() {
                    Ok(()) => true,
                    Err(err) => {
                        log::error!("Failed to unminimize window: {err}");
                        false
                    }
                };
                let shown = match window_for_handle.show() {
                    Ok(()) => true,
                    Err(err) => {
                        log::error!("Failed to show window: {err}");
                        false
                    }
                };
                if let Err(err) = window_for_handle.set_focus() {
                    log::error!("Failed to focus window: {err}");
                }

                // "Surfaced" has to mean on screen: the startup first show and
                // the elevation decline dialog both recover from a failed one.
                if !crate::platform::window_surface::surface_reached_screen(
                    restored && shown,
                    window_for_handle.is_visible().unwrap_or(false),
                ) {
                    return Err("window is not on screen after surfacing".to_string());
                }

                Ok(())
            })();

            let _ = tx.send(result);
        })
        .map_err(|err| err.to_string())?;

    rx.recv()
        .map_err(|_| "failed to surface window on main thread".to_string())?
}
