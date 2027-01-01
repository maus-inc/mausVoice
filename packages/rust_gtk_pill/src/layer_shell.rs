//! The layer-shell calls the pill makes, declared directly against the system
//! `libgtk-layer-shell`.
//!
//! The `gtk-layer-shell` wrapper crate is unmaintained, and both it and its
//! `-sys` crate pin the GTK/GLib 0.18 family. Staying on either would keep the
//! advisory-affected `glib` 0.18 in the graph after the rest of the pill moved
//! to GTK 0.19 / glib 0.22. The `-sys` crate also cannot coexist with GTK 0.19
//! because `gdk-sys` declares `links = "gdk-3"` and only one version may link
//! that native library. The pill uses six C calls, so they are declared here
//! and link the same system library the `-sys` crate did.

use gtk::glib::translate::ToGlibPtr;

#[link(name = "gtk-layer-shell")]
extern "C" {
    fn gtk_layer_is_supported() -> i32;
    fn gtk_layer_init_for_window(window: *mut gtk::ffi::GtkWindow);
    fn gtk_layer_set_layer(window: *mut gtk::ffi::GtkWindow, layer: i32);
    fn gtk_layer_set_anchor(window: *mut gtk::ffi::GtkWindow, edge: i32, anchor_to_edge: i32);
    fn gtk_layer_set_margin(window: *mut gtk::ffi::GtkWindow, edge: i32, margin: i32);
    fn gtk_layer_set_keyboard_mode(window: *mut gtk::ffi::GtkWindow, mode: i32);
    fn gtk_layer_set_exclusive_zone(window: *mut gtk::ffi::GtkWindow, zone: i32);
    fn gtk_layer_set_namespace(
        window: *mut gtk::ffi::GtkWindow,
        namespace: *const std::ffi::c_char,
    );
    fn gtk_layer_set_monitor(
        window: *mut gtk::ffi::GtkWindow,
        monitor: *mut gtk::gdk::ffi::GdkMonitor,
    );
}

// Stable values from gtk-layer-shell.h. They are spelled here rather than pulled
// from a binding crate, so they must match the C header.
const LAYER_OVERLAY: i32 = 3;
const EDGE_BOTTOM: i32 = 3;
const KEYBOARD_NONE: i32 = 0;
const KEYBOARD_ON_DEMAND: i32 = 2;

#[derive(Clone, Copy)]
pub(crate) enum Layer {
    Overlay,
}

#[derive(Clone, Copy)]
pub(crate) enum Edge {
    Bottom,
}

#[derive(Clone, Copy)]
pub(crate) enum KeyboardMode {
    None,
    OnDemand,
}

fn layer_value(layer: Layer) -> i32 {
    match layer {
        Layer::Overlay => LAYER_OVERLAY,
    }
}

fn edge_value(edge: Edge) -> i32 {
    match edge {
        Edge::Bottom => EDGE_BOTTOM,
    }
}

fn keyboard_value(mode: KeyboardMode) -> i32 {
    match mode {
        KeyboardMode::None => KEYBOARD_NONE,
        KeyboardMode::OnDemand => KEYBOARD_ON_DEMAND,
    }
}

fn window_ptr(window: &gtk::Window) -> *mut gtk::ffi::GtkWindow {
    window.to_glib_none().0
}

pub(crate) fn is_supported() -> bool {
    unsafe { gtk_layer_is_supported() != 0 }
}

pub(crate) fn init_layer_shell(window: &gtk::Window) {
    unsafe { gtk_layer_init_for_window(window_ptr(window)) }
}

pub(crate) fn set_layer(window: &gtk::Window, layer: Layer) {
    unsafe { gtk_layer_set_layer(window_ptr(window), layer_value(layer)) }
}

pub(crate) fn set_anchor(window: &gtk::Window, edge: Edge, anchored: bool) {
    unsafe { gtk_layer_set_anchor(window_ptr(window), edge_value(edge), i32::from(anchored)) }
}

pub(crate) fn set_margin(window: &gtk::Window, edge: Edge, margin: i32) {
    unsafe { gtk_layer_set_margin(window_ptr(window), edge_value(edge), margin) }
}

pub(crate) fn set_keyboard_mode(window: &gtk::Window, mode: KeyboardMode) {
    unsafe { gtk_layer_set_keyboard_mode(window_ptr(window), keyboard_value(mode)) }
}

pub(crate) fn set_exclusive_zone(window: &gtk::Window, zone: i32) {
    unsafe { gtk_layer_set_exclusive_zone(window_ptr(window), zone) }
}

pub(crate) fn set_namespace(window: &gtk::Window, namespace: &std::ffi::CStr) {
    unsafe { gtk_layer_set_namespace(window_ptr(window), namespace.as_ptr()) }
}

pub(crate) fn set_monitor(window: &gtk::Window, monitor: &gtk::gdk::Monitor) {
    unsafe { gtk_layer_set_monitor(window_ptr(window), monitor.to_glib_none().0) }
}
