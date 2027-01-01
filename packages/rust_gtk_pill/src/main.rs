mod constants;
mod draw;
mod font;
mod input;
mod ipc;
mod layer_shell;
mod pill;
mod state;
mod x11;

fn main() {
    font::install_embedded_satoshi();
    gtk::init().expect("Failed to initialize GTK");

    // Compositors without layer-shell support (notably GNOME/Mutter) fall
    // into the PlainWayland backend, which renders and positions the pill
    // incorrectly (maximized dock-hint window, broken loading phase).
    // XWayland behaves exactly like plain X11, which works well, so re-exec
    // ourselves with the x11 GDK backend there. Compositors with layer-shell
    // (KDE, sway, Hyprland, ...) are unaffected.
    //
    // The host app exports GDK_BACKEND=wayland to its children, so only our
    // own "x11" value is treated as the already-re-executed marker (this
    // also prevents an exec loop).
    let already_x11 = std::env::var("GDK_BACKEND")
        .map(|v| v == "x11")
        .unwrap_or(false);
    use gtk::prelude::*;
    let is_x11_display = gtk::gdk::Display::default()
        .map(|d| d.type_().name() == "GdkX11Display")
        .unwrap_or(false);
    let has_display_env = std::env::var_os("DISPLAY").is_some();
    if wants_x11_reexec(
        already_x11,
        layer_shell::is_supported(),
        is_x11_display,
        has_display_env,
    ) {
        if let Ok(exe) = std::env::current_exe() {
            use std::os::unix::process::CommandExt;
            // Carry the arguments across, or the re-executed process loses
            // `--saved-position` and the pill silently re-homes to its
            // default corner on every launch under XWayland.
            let err = std::process::Command::new(exe)
                .args(std::env::args_os().skip(1))
                .env("GDK_BACKEND", "x11")
                .exec();
            eprintln!("re-exec with GDK_BACKEND=x11 failed ({err}), staying on wayland");
        }
    }

    // Wayland gives a client no way to query where its surface is, so a stored
    // position cannot be applied there. The record is still parsed, and the
    // backend decides whether it can use it.
    let restored_position = rust_pill_shared::restore::saved_position_from_process_args();
    let (sender, receiver) = std::sync::mpsc::channel();
    ipc::start_stdin_reader(sender);
    pill::run(receiver, restored_position);
}

/// Re-exec under XWayland only when the host has layer-shell neither way and an
/// X server is actually reachable. Without `DISPLAY` the child's GTK init would
/// fail, so a pure Wayland session without XWayland stays on PlainWayland.
fn wants_x11_reexec(
    already_x11: bool,
    layer_shell: bool,
    on_x11_display: bool,
    has_display_env: bool,
) -> bool {
    !already_x11 && !layer_shell && !on_x11_display && has_display_env
}

#[cfg(test)]
mod tests {
    use super::wants_x11_reexec;

    #[test]
    fn reexecs_only_when_xwayland_is_reachable() {
        // Pure Wayland without XWayland: no DISPLAY, must not re-exec.
        assert!(!wants_x11_reexec(false, false, false, false));
        // Mutter-style session with XWayland: re-exec.
        assert!(wants_x11_reexec(false, false, false, true));
        // Already on X11, already re-executed, or layer-shell: never re-exec.
        assert!(!wants_x11_reexec(false, false, true, true));
        assert!(!wants_x11_reexec(true, false, false, true));
        assert!(!wants_x11_reexec(false, true, false, true));
    }
}
