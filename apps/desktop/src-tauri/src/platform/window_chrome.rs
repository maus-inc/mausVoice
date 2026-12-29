//! Native hit-test overlay for the custom maximize cell.
//!
//! Windows 11 shows the Snap Layouts flyout when the window under the pointer
//! answers `WM_NCHITTEST` with `HTMAXBUTTON`. This app draws its own caption
//! cells inside the WebView2 document, and a child window answers the hit test
//! for the pixels it covers, so the parent window is never asked. The answer is
//! a small native child window parented to the app window and positioned over
//! the maximize cell: it never paints, it answers `HTMAXBUTTON`, and it reports
//! hover, press and click back to the renderer, which is the only way that cell
//! can look and behave like the two beside it.
//!
//! The overlay owns the pointer inside its rectangle, so the cell's CSS `:hover`
//! and its `onClick` never fire. `useNativeCaptionButton` in the renderer is the
//! other half of this contract.
//!
//! Every other platform leaves this a no-op: Snap Layouts is a Windows feature,
//! macOS keeps its native traffic lights, and Linux keeps the window manager's
//! decorations, so neither has a custom maximize cell to hit-test.

use serde::Deserialize;

/// The maximize cell's rectangle, in CSS pixels inside the webview.
///
/// Reported by the renderer rather than computed here. The cell is laid out by
/// the same flex row as the rest of the bar, and a second copy of that
/// arithmetic in Rust is exactly what goes stale when the bar is restyled.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct MaximizeHitRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[cfg(target_os = "windows")]
pub use windows_impl::set_maximize_hit_rect;

#[cfg(not(target_os = "windows"))]
pub fn set_maximize_hit_rect(
    _window: &tauri::WebviewWindow,
    _rect: Option<MaximizeHitRect>,
) -> Result<(), String> {
    Ok(())
}

#[cfg(target_os = "windows")]
mod windows_impl {
    use std::sync::{Mutex, OnceLock};

    use tauri::{Emitter, EventTarget, Manager};
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
    use windows::Win32::Graphics::Gdi::{GetStockObject, NULL_BRUSH};
    use windows::Win32::System::LibraryLoader::{GetModuleHandleW, GetProcAddress, LoadLibraryW};
    use windows::Win32::UI::HiDpi::GetDpiForWindow;
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        ReleaseCapture, SetCapture, TrackMouseEvent, TME_LEAVE, TME_NONCLIENT, TRACKMOUSEEVENT,
    };
    use windows::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, GetWindowRect, IsWindow, RegisterClassExW,
        SetWindowPos, HTMAXBUTTON, HWND_TOP, SWP_NOACTIVATE, WINDOW_EX_STYLE, WM_CAPTURECHANGED,
        WM_DPICHANGED, WM_NCDESTROY, WM_NCHITTEST, WM_NCLBUTTONDOWN, WM_NCLBUTTONUP,
        WM_NCMOUSELEAVE, WM_NCMOUSEMOVE, WM_SIZE, WNDCLASSEXW, WS_CHILD, WS_CLIPSIBLINGS,
        WS_VISIBLE,
    };
    use windows::Win32::UI::WindowsAndMessaging::{WM_LBUTTONUP, WM_MOUSEMOVE};

    use super::MaximizeHitRect;

    /// Renderer events. The names are mirrored in
    /// `apps/desktop/src/components/root/useNativeCaptionButton.ts`.
    const HOVER_EVENT: &str = "caption-maximize-hover";
    const PRESS_EVENT: &str = "caption-maximize-press";
    const CLICK_EVENT: &str = "caption-maximize-click";

    /// The hit-test answer that passes the message to the window below.
    const HIT_TEST_TRANSPARENT: isize =
        windows::Win32::UI::WindowsAndMessaging::HTTRANSPARENT as isize;

    const CHILD_CLASS: PCWSTR = windows::core::w!("mausvoice_caption_overlay");
    const PARENT_SUBCLASS_ID: usize = 2;

    /// First Windows 11 build. Snap Layouts does not exist before it, so the
    /// overlay is not created at all rather than created and never answered.
    const FIRST_SNAP_LAYOUTS_BUILD: u32 = 22_000;

    /// One overlay, for one window.
    ///
    /// Handles are stored as addresses rather than `HWND`s because the slot is a
    /// `static` and a raw pointer is not `Send`. Nothing here is dereferenced;
    /// every use rebuilds the handle for the call it makes.
    struct Overlay {
        child: isize,
        parent: isize,
        app: tauri::AppHandle,
        label: String,
        rect: MaximizeHitRect,
        pressed: bool,
        /// The hover state last sent to the renderer. `None` until the first
        /// move, so the first inside move and the first leave both go out.
        hovered: Option<bool>,
    }

    impl Overlay {
        fn child_handle(&self) -> HWND {
            HWND(self.child as _)
        }

        fn parent_handle(&self) -> HWND {
            HWND(self.parent as _)
        }

        fn is_parent(&self, hwnd: HWND) -> bool {
            self.parent == hwnd.0 as isize
        }

        fn is_child(&self, hwnd: HWND) -> bool {
            self.child == hwnd.0 as isize
        }

        /// What an emit needs, so the slot can be released first.
        ///
        /// A window procedure takes the same slot, and emitting runs renderer
        /// code, so nothing is emitted while the slot is borrowed.
        fn emit_target(&self) -> EmitTarget {
            EmitTarget {
                app: self.app.clone(),
                label: self.label.clone(),
            }
        }
    }

    struct EmitTarget {
        app: tauri::AppHandle,
        label: String,
    }

    impl EmitTarget {
        fn emit(&self, event: &str, payload: bool) {
            // Addressed to the window that owns the bar. The app can have
            // several webviews open (the dashboard, the floating window), and a
            // broadcast would light up every title bar at once.
            let _ = self.app.emit_to(
                EventTarget::webview_window(self.label.as_str()),
                event,
                payload,
            );
        }
    }

    static OVERLAY: OnceLock<Mutex<Option<Overlay>>> = OnceLock::new();

    /// What the slot holds for the window that is asking.
    enum Existing {
        /// This window already owns an overlay, which only needs moving.
        Reuse(HWND),
        /// Another window owns it, so it has to be released first.
        OtherWindow,
        /// There is no overlay.
        None,
    }

    fn overlay_slot() -> &'static Mutex<Option<Overlay>> {
        OVERLAY.get_or_init(|| Mutex::new(None))
    }

    /// Height of the renderer's top resize strip in physical pixels.
    ///
    /// `EDGE` in `apps/desktop/src/components/root/titleBarGeometry.ts` is 4
    /// logical pixels, and this is the only native surface over that strip, so
    /// it scales the same number rather than reading the system frame metrics.
    fn resize_strip_height(dpi: u32) -> i32 {
        let scale = if dpi == 0 { 1.0 } else { f64::from(dpi) / 96.0 };
        ((4.0 * scale).round() as i32).max(1)
    }

    /// Whether a screen point is inside the strip the resize grip owns.
    fn in_top_resize_strip(hwnd: HWND, point: POINT) -> bool {
        let mut rect = RECT::default();
        if unsafe { GetWindowRect(hwnd, &mut rect) }.is_err() {
            return false;
        }
        let strip = resize_strip_height(unsafe { GetDpiForWindow(hwnd) });
        point.y >= rect.top && point.y < rect.top + strip
    }

    /// Logical rect to physical pixels for the window's current DPI.
    fn to_physical(rect: MaximizeHitRect, window: HWND) -> RECT {
        let dpi = unsafe { GetDpiForWindow(window) };
        let scale = if dpi == 0 { 1.0 } else { f64::from(dpi) / 96.0 };
        let round = |value: f64| (value * scale).round() as i32;
        RECT {
            left: round(rect.x),
            top: round(rect.y),
            right: round(rect.x + rect.width),
            bottom: round(rect.y + rect.height),
        }
    }

    fn position_child(child: HWND, rect: RECT) {
        unsafe {
            let _ = SetWindowPos(
                child,
                Some(HWND_TOP),
                rect.left,
                rect.top,
                rect.right - rect.left,
                rect.bottom - rect.top,
                SWP_NOACTIVATE,
            );
        }
    }

    /// Moves the overlay onto the cell's current position.
    fn reposition(parent: HWND) {
        // The slot is released before any window call. `SetWindowPos` sends
        // messages synchronously and the window procedures below take the same
        // slot, so holding it here would deadlock on the first reposition.
        let target = {
            let slot = overlay_slot();
            let Ok(guard) = slot.lock() else { return };
            match guard.as_ref() {
                Some(overlay) if overlay.is_parent(parent) => {
                    Some((overlay.child_handle(), to_physical(overlay.rect, parent)))
                }
                _ => None,
            }
        };
        if let Some((child, rect)) = target {
            position_child(child, rect);
        }
    }

    /// Sets or clears the hover state.
    ///
    /// Hover never clears the press. A press that leaves the cell and comes back
    /// still counts, which is what a native caption button does, and the press
    /// ends on release or on losing the capture, not on moving.
    fn set_hovered(hwnd: HWND, hovered: bool) {
        let target = {
            let slot = overlay_slot();
            let Ok(mut guard) = slot.lock() else { return };
            match guard.as_mut() {
                Some(overlay) if overlay.is_child(hwnd) => {
                    // A drag delivers a move message for every pixel, and each
                    // one that re-emitted would cost a Tauri event and a
                    // renderer update for a state that did not change.
                    if overlay.hovered == Some(hovered) {
                        return;
                    }
                    overlay.hovered = Some(hovered);
                    Some(overlay.emit_target())
                }
                _ => None,
            }
        };
        if let Some(target) = target {
            target.emit(HOVER_EVENT, hovered);
        }
    }

    fn set_pressed(hwnd: HWND, pressed: bool) {
        let target = {
            let slot = overlay_slot();
            let Ok(mut guard) = slot.lock() else { return };
            match guard.as_mut() {
                Some(overlay) if overlay.is_child(hwnd) => {
                    overlay.pressed = pressed;
                    Some(overlay.emit_target())
                }
                _ => None,
            }
        };
        if let Some(target) = target {
            target.emit(PRESS_EVENT, pressed);
        }
    }

    /// Emits a click if a press is in flight, which is what makes a release
    /// outside the cell a cancel rather than a maximize.
    fn take_click(hwnd: HWND) {
        let target = {
            let slot = overlay_slot();
            let Ok(mut guard) = slot.lock() else { return };
            match guard.as_mut() {
                Some(overlay) if overlay.is_child(hwnd) && overlay.pressed => {
                    overlay.pressed = false;
                    Some(overlay.emit_target())
                }
                _ => None,
            }
        };
        if let Some(target) = target {
            target.emit(CLICK_EVENT, true);
        }
    }

    /// Whether a screen point is still inside the overlay. A press that ends
    /// outside the cell is a cancel, which is what a native caption button does.
    fn point_inside(hwnd: HWND, point: POINT) -> bool {
        let mut rect = RECT::default();
        unsafe {
            if GetWindowRect(hwnd, &mut rect).is_err() {
                return false;
            }
        }
        point.x >= rect.left && point.x < rect.right && point.y >= rect.top && point.y < rect.bottom
    }

    /// Pointer position from a non-client message, which is already in screen
    /// coordinates.
    fn non_client_point(lparam: LPARAM) -> POINT {
        POINT {
            x: (lparam.0 & 0xFFFF) as i16 as i32,
            y: ((lparam.0 >> 16) & 0xFFFF) as i16 as i32,
        }
    }

    /// Whether a release delivered as a client message is still inside the
    /// overlay. Client coordinates are relative to the window, and the overlay
    /// is a borderless child, so its client area is its whole window rect.
    fn client_point_inside(hwnd: HWND, lparam: LPARAM) -> bool {
        let point = non_client_point(lparam);
        let mut rect = RECT::default();
        unsafe {
            if GetWindowRect(hwnd, &mut rect).is_err() {
                return false;
            }
        }
        point.x >= 0
            && point.x < rect.right - rect.left
            && point.y >= 0
            && point.y < rect.bottom - rect.top
    }

    /// Ends a press that started on the overlay. A release inside the cell is a
    /// click; one outside is the cancel a native caption button performs.
    fn finish_press(hwnd: HWND, inside: bool) {
        if inside {
            take_click(hwnd);
        }
        set_hovered(hwnd, inside);
        set_pressed(hwnd, false);
        unsafe {
            let _ = ReleaseCapture();
        }
    }

    unsafe extern "system" fn child_proc(
        hwnd: HWND,
        message: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        match message {
            // The renderer's North resize grip sits above the bar and covers
            // the top few pixels of this cell, so the overlay reports itself
            // transparent there and the WebView receives the hit. Returning
            // HTMAXBUTTON over the whole cell took that strip away from the one
            // edge the frame cannot reach through its own border.
            WM_NCHITTEST => {
                if in_top_resize_strip(hwnd, non_client_point(lparam)) {
                    return LRESULT(HIT_TEST_TRANSPARENT);
                }
                return LRESULT(HTMAXBUTTON as isize);
            }
            WM_NCMOUSEMOVE => {
                set_hovered(hwnd, true);
                // Non-client tracking needs its own request. Without it the
                // leave message below never arrives and the cell stays lit after
                // the pointer has gone.
                let mut track = TRACKMOUSEEVENT {
                    cbSize: std::mem::size_of::<TRACKMOUSEEVENT>() as u32,
                    dwFlags: TME_LEAVE | TME_NONCLIENT,
                    hwndTrack: hwnd,
                    dwHoverTime: 0,
                };
                let _ = TrackMouseEvent(&mut track);
            }
            WM_NCMOUSELEAVE => set_hovered(hwnd, false),
            WM_NCLBUTTONDOWN => {
                // Capture here rather than leaving it to `DefWindowProc`. The
                // default handler never starts caption-button tracking for a
                // child window, so the matching up message would not arrive.
                unsafe {
                    let _ = SetCapture(hwnd);
                }
                set_hovered(hwnd, true);
                set_pressed(hwnd, true);
                return LRESULT(0);
            }
            WM_NCLBUTTONUP => {
                finish_press(hwnd, point_inside(hwnd, non_client_point(lparam)));
                return LRESULT(0);
            }
            // Windows documents `WM_NCLBUTTONUP` as not posted to a window that
            // holds the mouse capture, and the press above takes it so the
            // release lands somewhere. The release therefore arrives as a client
            // message with client coordinates, and without this arm the click
            // would never fire and the capture would never be released.
            WM_LBUTTONUP => {
                finish_press(hwnd, client_point_inside(hwnd, lparam));
                return LRESULT(0);
            }
            // Moves arrive as client messages while the capture is held, so
            // hover has to follow the same rectangle the release uses.
            WM_MOUSEMOVE => set_hovered(hwnd, client_point_inside(hwnd, lparam)),
            WM_CAPTURECHANGED => set_pressed(hwnd, false),
            _ => {}
        }
        unsafe { DefWindowProcW(hwnd, message, wparam, lparam) }
    }

    unsafe extern "system" fn parent_proc(
        hwnd: HWND,
        message: u32,
        wparam: WPARAM,
        lparam: LPARAM,
        _id: usize,
        _data: usize,
    ) -> LRESULT {
        match message {
            // The cell moves when the window is resized or dragged to a monitor
            // with different scaling. Both are repositioned from the same
            // logical rect, so one handler covers them.
            WM_SIZE | WM_DPICHANGED => reposition(hwnd),
            WM_NCDESTROY => unsafe {
                let _ = RemoveWindowSubclass(hwnd, Some(parent_proc), PARENT_SUBCLASS_ID);
            },
            _ => {}
        }
        unsafe { DefSubclassProc(hwnd, message, wparam, lparam) }
    }

    /// Build of the running Windows, or 0 when it cannot be read.
    ///
    /// `GetVersionEx` lies unless the binary carries a compatibility manifest,
    /// so the build number comes from `RtlGetVersion`, which reports the truth.
    ///
    /// Cached, because `apply` runs once per rect change and a resize drag
    /// changes the rect on every tick. Loading `ntdll` per call would raise its
    /// reference count and never lower it.
    fn windows_build() -> u32 {
        static BUILD: OnceLock<u32> = OnceLock::new();
        *BUILD.get_or_init(read_windows_build)
    }

    fn read_windows_build() -> u32 {
        #[repr(C)]
        struct OsVersionInfoW {
            size: u32,
            major: u32,
            minor: u32,
            build: u32,
            platform: u32,
            service_pack: [u16; 128],
        }

        unsafe {
            let Ok(ntdll) = LoadLibraryW(windows::core::w!("ntdll.dll")) else {
                return 0;
            };
            let Some(proc) = GetProcAddress(ntdll, windows::core::s!("RtlGetVersion")) else {
                return 0;
            };
            let rtl_get_version: unsafe extern "system" fn(*mut OsVersionInfoW) -> i32 =
                std::mem::transmute(proc);
            let mut info = OsVersionInfoW {
                size: std::mem::size_of::<OsVersionInfoW>() as u32,
                major: 0,
                minor: 0,
                build: 0,
                platform: 0,
                service_pack: [0; 128],
            };
            if rtl_get_version(&mut info) == 0 {
                info.build
            } else {
                0
            }
        }
    }

    fn create_child(parent: HWND) -> Result<HWND, String> {
        unsafe {
            let instance = GetModuleHandleW(None).map_err(|error| error.to_string())?;
            let class = WNDCLASSEXW {
                cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
                lpfnWndProc: Some(child_proc),
                hInstance: instance.into(),
                // A null brush is what makes the window invisible. Layering it
                // with `WS_EX_LAYERED` instead changes composition, and the
                // system stops asking it for the hit test.
                hbrBackground: windows::Win32::Graphics::Gdi::HBRUSH(GetStockObject(NULL_BRUSH).0),
                lpszClassName: CHILD_CLASS,
                ..Default::default()
            };
            // A second registration for the same class fails harmlessly.
            RegisterClassExW(&class);
            CreateWindowExW(
                WINDOW_EX_STYLE(0),
                CHILD_CLASS,
                windows::core::w!(""),
                // `WS_CLIPSIBLINGS` is what stops the WebView2 child from
                // answering the hit test for this rectangle. Without it the
                // overlay exists and is simply never consulted.
                WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
                0,
                0,
                0,
                0,
                Some(parent),
                None,
                Some(instance.into()),
                None,
            )
            .map_err(|error| error.to_string())
        }
    }

    /// Creates the overlay, or moves the existing one, for `window`.
    fn apply(
        window: HWND,
        app: tauri::AppHandle,
        label: String,
        rect: Option<MaximizeHitRect>,
    ) -> Result<(), String> {
        if windows_build() < FIRST_SNAP_LAYOUTS_BUILD {
            return Ok(());
        }
        let Some(rect) = rect else {
            // Any window can mount a bar, and every one of them clears its rect
            // on unmount. Only the window the slot belongs to may release it.
            if owns_overlay(window, &label) {
                detach();
            }
            return Ok(());
        };

        let existing = {
            let slot = overlay_slot();
            let Ok(mut guard) = slot.lock() else {
                return Ok(());
            };
            match guard.as_mut() {
                Some(overlay) if overlay.is_parent(window) && overlay.label == label => {
                    overlay.rect = rect;
                    Existing::Reuse(overlay.child_handle())
                }
                Some(_) => Existing::OtherWindow,
                None => Existing::None,
            }
        };

        match existing {
            Existing::Reuse(child) => {
                position_child(child, to_physical(rect, window));
                return Ok(());
            }
            // The child and the old parent's subclass both outlive a plain
            // `take`, so the previous owner is released in full before this one
            // is built.
            Existing::OtherWindow => detach(),
            Existing::None => {}
        }

        let child = create_child(window)?;
        if unsafe { SetWindowSubclass(window, Some(parent_proc), PARENT_SUBCLASS_ID, 0) }.0 == 0 {
            unsafe {
                let _ = DestroyWindow(child);
            }
            return Err("could not subclass the app window for resize tracking".into());
        }
        position_child(child, to_physical(rect, window));
        let slot = overlay_slot();
        let Ok(mut guard) = slot.lock() else {
            return Ok(());
        };
        *guard = Some(Overlay {
            child: child.0 as isize,
            parent: window.0 as isize,
            app,
            label,
            rect,
            pressed: false,
            hovered: None,
        });
        Ok(())
    }

    /// Whether a stored overlay belongs to the window asking for it.
    fn owner_matches(
        overlay_parent: isize,
        overlay_label: &str,
        window: HWND,
        label: &str,
    ) -> bool {
        overlay_parent == window.0 as isize && overlay_label == label
    }

    /// Whether the slot holds the overlay this window owns.
    fn owns_overlay(window: HWND, label: &str) -> bool {
        let slot = overlay_slot();
        let Ok(guard) = slot.lock() else {
            return false;
        };
        let Some(overlay) = guard.as_ref() else {
            return false;
        };
        let parent = overlay.parent;
        let owner = overlay.label.as_str();
        owner_matches(parent, owner, window, label)
    }

    /// Removes the overlay, leaving the app window as it was.
    fn detach() {
        let overlay = {
            let slot = overlay_slot();
            let Ok(mut guard) = slot.lock() else { return };
            guard.take()
        };
        let Some(overlay) = overlay else { return };
        unsafe {
            let _ = RemoveWindowSubclass(
                overlay.parent_handle(),
                Some(parent_proc),
                PARENT_SUBCLASS_ID,
            );
            let child = overlay.child_handle();
            if IsWindow(Some(child)).as_bool() {
                let _ = DestroyWindow(child);
            }
        }
    }

    pub fn set_maximize_hit_rect(
        window: &tauri::WebviewWindow,
        rect: Option<MaximizeHitRect>,
    ) -> Result<(), String> {
        let app = window.app_handle().clone();
        let label = window.label().to_string();
        // `HWND` wraps a raw pointer and is not `Send`, so it cannot cross into
        // the main-thread closure. Carry the address and rebuild the handle
        // there, which is also the only thread the Win32 calls below may run on.
        let address = window.hwnd().map_err(|error| error.to_string())?.0 as isize;
        let app_for_main_thread = app.clone();
        let (sender, receiver) = std::sync::mpsc::channel();
        app.run_on_main_thread(move || {
            let _ = sender.send(apply(HWND(address as _), app_for_main_thread, label, rect));
        })
        .map_err(|error| error.to_string())?;
        receiver.recv().map_err(|error| error.to_string())?
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn a_window_with_no_dpi_does_not_scale_the_rect_to_nothing() {
            // `to_physical` is the one piece of arithmetic the overlay depends
            // on, and a window that reports no DPI must still place a real
            // rectangle rather than a zero-sized one.
            let rect = MaximizeHitRect {
                x: 10.0,
                y: 0.0,
                width: 40.0,
                height: 40.0,
            };
            let physical = to_physical(rect, HWND::default());
            assert_eq!(physical.left, 10);
            assert_eq!(physical.right, 50);
            assert_eq!(physical.bottom, 40);
        }

        #[test]
        fn the_resize_strip_matches_the_renderers_edge_at_every_scale() {
            // `EDGE` is 4 logical pixels in the renderer, so the strip this
            // window yields back to the WebView has to be the same 4 at 96 DPI,
            // and must never round down to nothing on a scaled display.
            assert_eq!(resize_strip_height(96), 4);
            assert_eq!(resize_strip_height(120), 5);
            assert_eq!(resize_strip_height(144), 6);
            assert_eq!(resize_strip_height(192), 8);
            assert_eq!(resize_strip_height(0), 4);
            assert_eq!(resize_strip_height(1), 1);
        }

        #[test]
        fn only_the_owning_window_can_release_the_overlay() {
            // A second window clears its rect on unmount, and an overlay that
            // belongs to another window must survive that.
            let owner = HWND(1 as _);
            assert!(owner_matches(1, "main", owner, "main"));
            assert!(!owner_matches(2, "main", owner, "main"));
            assert!(!owner_matches(1, "settings", owner, "main"));
        }
    }
}
