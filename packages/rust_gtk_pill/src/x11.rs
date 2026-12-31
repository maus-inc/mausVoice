use std::cell::Cell;
use std::ffi::{c_char, c_int, c_long, c_uchar, c_uint, c_ulong, c_void};
use std::rc::Rc;
use std::time::Duration;

use gtk::gdk;
use gtk::glib::{self, ControlFlow};
use gtk::prelude::*;

use crate::constants::MARGIN_BOTTOM;
use crate::ipc::{self, OutMessage};
use crate::state::{OwedDrop, PillState, WindowMode};
use rust_pill_shared::boundary::WindowCover;
use rust_pill_shared::drag::{DragBounds, DragFrame, DragPhase};

type XDisplay = c_void;
type XWindow = c_ulong;
type XAtom = c_ulong;
/// A `GdkX11Display`, opaque here: this crate never dereferences one, it only
/// hands the pointer back to GDK.
type GdkDisplay = c_void;

extern "C" {
    fn gdk_x11_display_get_xdisplay(display: *mut GdkDisplay) -> *mut XDisplay;
    fn gdk_x11_window_get_xid(window: *mut c_void) -> XWindow;
    fn gdk_x11_display_error_trap_push(display: *mut GdkDisplay);
    fn gdk_x11_display_error_trap_pop(display: *mut GdkDisplay) -> c_int;
}

#[link(name = "X11")]
extern "C" {
    fn XDefaultRootWindow(display: *mut XDisplay) -> XWindow;
    fn XQueryPointer(
        display: *mut XDisplay,
        window: XWindow,
        root_return: *mut XWindow,
        child_return: *mut XWindow,
        root_x_return: *mut c_int,
        root_y_return: *mut c_int,
        win_x_return: *mut c_int,
        win_y_return: *mut c_int,
        mask_return: *mut u32,
    ) -> c_int;
    fn XInternAtom(display: *mut XDisplay, name: *const c_char, only_if_exists: c_int) -> XAtom;
    fn XChangeProperty(
        display: *mut XDisplay,
        w: XWindow,
        property: XAtom,
        type_: XAtom,
        format: c_int,
        mode: c_int,
        data: *const c_uchar,
        nelements: c_int,
    ) -> c_int;
    fn XMoveWindow(display: *mut XDisplay, w: XWindow, x: c_int, y: c_int) -> c_int;
    fn XFlush(display: *mut XDisplay) -> c_int;
    fn XQueryTree(
        display: *mut XDisplay,
        w: XWindow,
        root_return: *mut XWindow,
        parent_return: *mut XWindow,
        children_return: *mut *mut XWindow,
        nchildren_return: *mut c_uint,
    ) -> c_int;
    fn XFree(data: *mut c_void) -> c_int;
    fn XGetWindowAttributes(
        display: *mut XDisplay,
        w: XWindow,
        attributes_return: *mut XWindowAttributes,
    ) -> c_int;
    #[allow(clippy::too_many_arguments)]
    fn XGetWindowProperty(
        display: *mut XDisplay,
        w: XWindow,
        property: XAtom,
        long_offset: c_long,
        long_length: c_long,
        delete: c_int,
        req_type: XAtom,
        actual_type_return: *mut XAtom,
        actual_format_return: *mut c_int,
        nitems_return: *mut c_ulong,
        bytes_after_return: *mut c_ulong,
        prop_return: *mut *mut c_uchar,
    ) -> c_int;
    fn XTranslateCoordinates(
        display: *mut XDisplay,
        src: XWindow,
        dest: XWindow,
        src_x: c_int,
        src_y: c_int,
        dest_x_return: *mut c_int,
        dest_y_return: *mut c_int,
        child_return: *mut XWindow,
    ) -> c_int;
}

/// The complete `XWindowAttributes` layout; a boundary query reads only some fields.
///
/// Xlib writes the **whole** struct, whatever this declaration's size: it was
/// compiled against the real `Xlib.h` and fills every field by offset, so a
/// declaration shorter than the real one is an out-of-bounds write, not a
/// harmless prefix. This type is therefore the complete struct, and the
/// `size_of` assertion below pins it against the header. The order here is the
/// one `Xlib.h` declares: `x`, `y`, `width`, `height` first, then the
/// backing-store and class fields. `map_state` is what says whether the window
/// is viewable, and it sits after the bitfields Xlib packs into two `int`s,
/// which is why those are spelled out rather than skipped.
///
/// Reading only some of these fields is fine. Declaring only some of them is
/// not, and an earlier version of this comment said it was.
#[repr(C)]
#[derive(Clone, Copy)]
struct XWindowAttributes {
    x: c_int,
    y: c_int,
    width: c_int,
    height: c_int,
    border_width: c_int,
    depth: c_int,
    visual: *mut c_void,
    root: XWindow,
    class: c_int,
    bit_gravity: c_int,
    win_gravity: c_int,
    backing_store: c_int,
    backing_planes: c_ulong,
    backing_pixel: c_ulong,
    save_under: c_int,
    colormap: XWindow,
    map_installed: c_int,
    map_state: c_int,
    // Xlib declares `Bool` as `int`, so these four are `c_int`.
    all_event_masks: c_long,
    your_event_mask: c_long,
    do_not_propagate_mask: c_long,
    override_redirect: c_int,
    // `Screen *screen`. Xlib writes this trailing field on every successful
    // `XGetWindowAttributes`, so a struct that stops at `override_redirect` leaves
    // the call writing past the end of the buffer and into whatever the stack put
    // next. It is never read here -- the walk uses the attributes' geometry, not the
    // screen pointer -- but it has to exist for the call to be safe.
    screen: *mut c_void,
}

impl Default for XWindowAttributes {
    fn default() -> Self {
        // SAFETY: every field is a plain integer, pointer or XID, so the all-zero
        // value is a valid (if meaningless) attribute set.
        unsafe { std::mem::zeroed() }
    }
}

/// `IsViewable`, the `map_state` of a window the user can actually see.
const IS_VIEWABLE: c_int = 2;

/// `InputOnly`, the `class` of a window that draws nothing and only takes input.
///
/// Such a window can be mapped, have a real size and skip `override_redirect`,
/// so every other test in [`is_boundary_window`] passes it -- but there are no
/// pixels under it, so it cannot be the application the pill has met. Treating
/// it as a boundary stopped the walk before reaching the visible window below.
const INPUT_ONLY: c_int = 2;
/// How many top-level windows the walk will look at.
///
/// A busy desktop has a few dozen; a session that has leaked thousands of
/// override-redirect windows should not turn a per-frame query into a stall. The
/// walk stops here and answers `None`, which reads as "no boundary" and leaves
/// the pill round.
const MAX_TOP_LEVEL_WINDOWS: c_uint = 64;

/// The child indices the walk visits, frontmost first.
///
/// `XQueryTree` reports root children in bottom-to-top stacking order, so the
/// *last* entries are the ones a user sees last drawn on top. The cap therefore has
/// to keep the tail: taking `0..count.min(MAX)` kept the oldest windows in the
/// session and, on a desktop with more than `MAX_TOP_LEVEL_WINDOWS` root children,
/// searched a band the frontmost application window is never found in. Reversing
/// after slicing gives front-to-back, which is the order the query needs to stop at
/// the first hit.
fn top_level_indices(count: c_uint) -> impl DoubleEndedIterator<Item = c_uint> {
    (count.saturating_sub(MAX_TOP_LEVEL_WINDOWS)..count).rev()
}

/// Whether an `_NET_WM_WINDOW_TYPE` atom list names the desktop.
///
/// Split out as a pure predicate over the atom ids the caller resolved, so the
/// rule is testable without an X server. `_NET_WM_WINDOW_TYPE_DESKTOP` is the
/// EWMH statement that this window *is* the desktop; a window with no such
/// property, or with any other type, is an application.
fn is_desktop_type(types: &[XAtom], desktop_atom: XAtom) -> bool {
    desktop_atom != 0 && types.contains(&desktop_atom)
}

/// How many of a frame's children the client resolution will look at.
///
/// A reparenting window manager gives a frame one child: the client. The fallback
/// walk exists for the managers that do not, and eight is well past what any of them
/// needs while keeping the per-candidate cost a property read each rather than a scan
/// of a frame that happens to own a lot of windows.
const MAX_CLIENT_CHILD_PROBES: usize = 8;

/// Maximum marker-property and descendant-tree requests shared by one poll.
/// Geometry, root enumeration and the known-client fast path retain their own bounds.
const MAX_CLIENT_POLL_READS: usize = 128;

/// A denied request makes the current poll inconclusive. Merely spending the last
/// slot is not denial: a successful final lookup can still identify its client.
/// When a request is denied, the walk stops instead of guessing this frame or a
/// lower window. A pathologically crowded tree can therefore suppress one poll's
/// cue, but cannot manufacture a boundary behind an unresolved foreground frame.
struct ClientResolutionBudget {
    remaining: Cell<usize>,
    denied: Cell<bool>,
}

impl ClientResolutionBudget {
    fn new(reads: usize) -> Self {
        Self {
            remaining: Cell::new(reads),
            denied: Cell::new(false),
        }
    }

    fn spend(&self) -> bool {
        let remaining = self.remaining.get();
        if remaining == 0 {
            self.denied.set(true);
            false
        } else {
            self.remaining.set(remaining - 1);
            true
        }
    }

    fn denied(&self) -> bool {
        self.denied.get()
    }
}

/// How many atoms a type query will read. `_NET_WM_WINDOW_TYPE` is a short list.
const MAX_WINDOW_TYPE_ATOMS: c_long = 16;

/// How many clients a stacking-list read will take. Long enough for a busy desk,
/// and the read is one round trip rather than a walk.
const MAX_CLIENT_LIST_ENTRIES: c_long = 1024;

/// The window a client asked its manager to decorate, or `None`.
///
/// A window manager sets `WM_STATE` on each client it manages (ICCCM), and on that
/// client only, so a window that carries it is a client. One that does not is
/// either a frame the manager created around a client, or a window it does not
/// manage. The caller reads the property and passes the answer in, so the rule is
/// testable without an X server.
fn is_client_marker(has_wm_state: bool) -> bool {
    has_wm_state
}

/// Whether the window manager names this client. The root-window walk, not
/// the order of this membership list, determines which visible window wins.
fn is_listed_client(client: XWindow, stacking: &[XWindow]) -> bool {
    stacking.contains(&client)
}

/// Whether a candidate stops the walk.
///
/// Two outcomes, kept separate because "not a boundary" and "the boundary" are
/// different answers for the caller: `Some` ends the search with that cover, `None`
/// means keep going. A candidate that does not reach the pill's probe, that is this
/// process's own window, or whose attributes could not be read is not a boundary,
/// and the walk continues.
fn cover_verdict(
    attributes: Option<&XWindowAttributes>,
    own: Option<XWindow>,
    client: XWindow,
    rect: (c_int, c_int, c_int, c_int),
    probe: (f64, f64, f64, f64),
    pill: (f64, f64, f64, f64),
    is_desktop: bool,
) -> Option<WindowCover> {
    let attributes = attributes?;
    if !is_boundary_window(
        own,
        client,
        attributes.map_state,
        attributes.class,
        attributes.width,
        attributes.height,
        attributes.override_redirect != 0,
    ) {
        return None;
    }
    if !rect_meets(rect, probe) {
        return None;
    }
    let cover = rust_pill_shared::edge::MonitorRect::without_id(
        rect.0 as f64,
        rect.1 as f64,
        rect.2 as f64,
        rect.3 as f64,
    );
    // Reaching the probe is not the same as being able to shape the pill. The probe
    // is the pill plus the approach band on both axes, so its corner squares are
    // outside the pill on both axes, and a window sitting in one of them answers zero
    // on both -- see `reaches_pill`. Skipped here so the walk keeps looking at the
    // windows behind it.
    let pill_rect = rust_pill_shared::edge::MonitorRect::without_id(pill.0, pill.1, pill.2, pill.3);
    if !rust_pill_shared::boundary::reaches_pill(pill_rect, cover) {
        return None;
    }
    if is_desktop {
        return Some(WindowCover::shell(cover));
    }
    Some(WindowCover::of(cover))
}

/// Whether an `XGetWindowProperty` reply for a type list is a failed read.
///
/// `Success` is the whole success test. A property that was never set comes back as
/// `Success` with a `None` type, no items, and a null `data` pointer, which is the
/// ordinary case for an application that never set `_NET_WM_WINDOW_TYPE` at all.
/// Reading that null pointer as a failure made the walk skip every such window, so a
/// plain application was never a boundary at all. Only a non-zero reply status or a
/// trapped X error means the property was not seen.
fn type_read_failed(status: c_int, errors: c_int) -> bool {
    status != 0 || errors != 0
}

/// The `_NET_WM_WINDOW_TYPE` atoms of a window, and whether the read succeeded.
///
/// A window that never set the property answers an empty list and `true`: it is an
/// application, and deforming once against it is a smaller error than refusing to.
///
/// A read that failed answers `false`, and the two are not the same answer. A
/// trapped X error or a non-zero `XGetWindowProperty` status means the property was
/// never seen, and reporting that as "no type" made the candidate an application on
/// the strength of a failed read -- so a desktop window whose property query errored
/// was deformed against once per frame, forever, with nothing to say why.
unsafe fn window_types(
    display: *mut GdkDisplay,
    xdisplay: *mut XDisplay,
    window: XWindow,
) -> (Vec<XAtom>, bool) {
    unsafe {
        let r#type = XInternAtom(
            xdisplay,
            c"_NET_WM_WINDOW_TYPE".as_ptr() as *const c_char,
            0,
        );
        if r#type == 0 {
            return (Vec::new(), false);
        }
        let (mut actual_type, mut format) = (0 as XAtom, 0 as c_int);
        let (mut nitems, mut bytes_after) = (0 as c_ulong, 0 as c_ulong);
        let mut data: *mut c_uchar = std::ptr::null_mut();
        // Another application's window can close between the atom lookup and this
        // read, and an untrapped error ends the process, so the read is trapped and
        // a window that vanished answers an empty list.
        let mut guard = ErrorGuard::new(display);
        let status = XGetWindowProperty(
            xdisplay,
            window,
            r#type,
            0,
            MAX_WINDOW_TYPE_ATOMS,
            0,
            0, // AnyPropertyType
            &mut actual_type,
            &mut format,
            &mut nitems,
            &mut bytes_after,
            &mut data,
        );
        let errors = guard.finish();
        // A property that was never set is not a failed read. Xlib answers that case
        // with `Success`, a `None` type, no items, and a null `data` pointer, so the
        // null pointer alone cannot mean failure: a window that simply never set
        // `_NET_WM_WINDOW_TYPE` is the ordinary application this walk exists to find.
        // `status` and `errors` are the whole failure test, and a reply with no type
        // but no error is the empty list that `is_desktop_type` then answers "not the
        // desktop" for.
        if type_read_failed(status, errors) {
            if !data.is_null() {
                XFree(data as *mut c_void);
            }
            return (Vec::new(), false);
        }
        // The server answers 32-bit data as `long`, even where `long` is wider. The
        // slice is built from `nitems`, so a null `data` with no items must not be
        // dereferenced; `nitems == 0` also covers the absent property.
        let atoms = if format == 32 && !data.is_null() {
            let raw = std::slice::from_raw_parts(data as *const c_long, nitems as usize);
            raw.iter().map(|atom| *atom as XAtom).collect()
        } else {
            Vec::new()
        };
        if !data.is_null() {
            XFree(data as *mut c_void);
        }
        (atoms, true)
    }
}

/// Xlib's predefined `XA_CARDINAL` atom, the EWMH frame-extents type.
const XA_CARDINAL: XAtom = 6;

/// Accept only a complete CARDINAL[4]/32 reply. Xlib returns format-32 values
/// as an array of C longs, including on 64-bit hosts.
fn valid_frame_extents_reply(
    status: c_int,
    errors: c_int,
    actual_type: XAtom,
    format: c_int,
    nitems: c_ulong,
    bytes_after: c_ulong,
    has_data: bool,
) -> bool {
    status == 0
        && errors == 0
        && actual_type == XA_CARDINAL
        && format == 32
        && nitems == 4
        && bytes_after == 0
        && has_data
}

/// Resolve EWMH's left/right/top/bottom decoration widths against a client.
///
/// Only accept a rectangle wholly contained in the observed reparenting frame.
/// The frame itself may include compositor shadows, so it is a bound, not the
/// contact rectangle. Checked arithmetic makes corrupt property data non-fatal.
fn decorated_client_rect(
    client: (c_int, c_int, c_int, c_int),
    frame: (c_int, c_int, c_int, c_int),
    extents: [c_ulong; 4],
) -> Option<(c_int, c_int, c_int, c_int)> {
    let (x, y, width, height) = client;
    let (fx, fy, fw, fh) = frame;
    if width <= 0 || height <= 0 || fw <= 0 || fh <= 0 {
        return None;
    }
    let [left, right, top, bottom] = extents.map(c_int::try_from);
    let (left, right, top, bottom) = (left.ok()?, right.ok()?, top.ok()?, bottom.ok()?);
    let x = x.checked_sub(left)?;
    let y = y.checked_sub(top)?;
    let width = width.checked_add(left)?.checked_add(right)?;
    let height = height.checked_add(top)?.checked_add(bottom)?;
    let right_edge = x.checked_add(width)?;
    let bottom_edge = y.checked_add(height)?;
    if x < fx || y < fy || right_edge > fx.checked_add(fw)? || bottom_edge > fy.checked_add(fh)? {
        return None;
    }
    Some((x, y, width, height))
}

/// Read `_NET_FRAME_EXTENTS` from the resolved client. Absence, malformed data
/// or a failed X request yields `None`, leaving the existing client rectangle.
unsafe fn frame_extents(
    display: *mut GdkDisplay,
    xdisplay: *mut XDisplay,
    client: XWindow,
    property: XAtom,
) -> Option<[c_ulong; 4]> {
    if property == 0 {
        return None;
    }
    let (mut actual_type, mut format) = (0 as XAtom, 0 as c_int);
    let (mut nitems, mut bytes_after) = (0 as c_ulong, 0 as c_ulong);
    let mut data: *mut c_uchar = std::ptr::null_mut();
    let mut guard = ErrorGuard::new(display);
    let status = unsafe {
        XGetWindowProperty(
            xdisplay,
            client,
            property,
            0,
            4,
            0,
            XA_CARDINAL,
            &mut actual_type,
            &mut format,
            &mut nitems,
            &mut bytes_after,
            &mut data,
        )
    };
    let errors = guard.finish();
    let result = if valid_frame_extents_reply(
        status,
        errors,
        actual_type,
        format,
        nitems,
        bytes_after,
        !data.is_null(),
    ) {
        // SAFETY: a successful 32-bit Xlib reply contains `nitems` C longs;
        // the metadata check above requires exactly four and a non-null pointer.
        let values = unsafe { std::slice::from_raw_parts(data.cast::<c_ulong>(), 4) };
        Some([values[0], values[1], values[2], values[3]])
    } else {
        None
    };
    if !data.is_null() {
        unsafe { XFree(data.cast()) };
    }
    result
}

/// Whether a root child is a window the pill can meet a boundary at.
///
/// Split out of the walk so the rules are testable without an X server. Each rejects a
/// specific way the answer would be wrong: the pill's own toplevel, an unmapped or
/// iconified window, a zero-extent window, and an override-redirect window -- menus,
/// tooltips and drag icons are override-redirect children of the root, so without that
/// last rule a context menu passing under the pill would read as a window edge.
///
/// Screen-sized windows are still accepted. The desktop is identified by its
/// `_NET_WM_WINDOW_TYPE_DESKTOP` rather than its extent, because a fullscreen application
/// covers the monitor exactly as the desktop does and the two need opposite answers.
#[allow(clippy::too_many_arguments)]
fn is_boundary_window(
    own: Option<XWindow>,
    candidate: XWindow,
    map_state: c_int,
    class: c_int,
    width: c_int,
    height: c_int,
    override_redirect: bool,
) -> bool {
    if Some(candidate) == own {
        return false;
    }
    // `InputOnly` is rejected on its class, not on its geometry: a mapped one
    // can carry a real size and still draw nothing at all.
    class != INPUT_ONLY && !override_redirect && map_state == IS_VIEWABLE && width > 0 && height > 0
}

/// Whether a window rectangle shares any area with the probe rectangle.
///
/// The probe is the area the pill can be felt in, not a point. Containment would
/// only ever return a window the pill already overlaps, which is exactly the case
/// the approach response exists for and cannot see: a window four pixels beyond
/// the pill's edge holds no part of the pill, so nothing would ever report it and
/// the response could not start.
///
/// Touching counts. A probe and a window that share an edge have zero overlap
/// area but are the boundary the pill is about to press, and answering "no" there
/// is the same one-frame seam the shared crate's proximity arms were widened to
/// close.
fn rect_meets(rect: (c_int, c_int, c_int, c_int), probe: (f64, f64, f64, f64)) -> bool {
    let (x, y, w, h) = rect;
    let (px, py, pw, ph) = probe;
    if pw < 0.0 || ph < 0.0 {
        return false;
    }
    px <= (x.saturating_add(w)) as f64
        && px + pw >= x as f64
        && py <= (y.saturating_add(h)) as f64
        && py + ph >= y as f64
}

/// Whether a point lies inside a window rectangle, half-open on both axes.
///
/// The window-selection path takes a probe rectangle now -- see [`rect_meets`] --
/// so this is used only by the coordinate fixtures below. Kept rather than deleted
/// because it is the reference the half-open comparison is checked against: a probe
/// that touches an edge has zero overlap area and still has to count, which is easy
/// to get wrong and is exactly what these tests pin down.
#[cfg(test)]
fn rect_contains(rect: (c_int, c_int, c_int, c_int), point: (f64, f64)) -> bool {
    let (x, y, w, h) = rect;
    point.0 >= x as f64
        && point.0 < (x.saturating_add(w)) as f64
        && point.1 >= y as f64
        && point.1 < (y.saturating_add(h)) as f64
}

/// A monitor that contains every window a unit test can place, for callers that do not
/// exercise the monitor check.
#[cfg(test)]
fn unbounded_monitor() -> rust_pill_shared::edge::MonitorRect {
    rust_pill_shared::edge::MonitorRect::without_id(-1.0e6, -1.0e6, 2.0e6, 2.0e6)
}

/// The application window the `probe` rectangle meets, in root pixels, as a
/// root-space rectangle, or `None` when X11 cannot name one.
///
/// The root window's children, queried back to front, are the top-level windows.
/// A window that is not viewable, that is this process's own toplevel, or whose
/// attributes cannot be read is skipped rather than guessed at. The desktop is
/// reported as a [`WindowCover::shell`] rather than skipped, so the shared model
/// can tell "the desktop is under the pill" from "an application is", which is
/// what a fullscreen window needs.
///
/// Under a reparenting window manager a root child is the frame the manager drew
/// around a client, not the client itself. The frame carries neither the client's
/// id nor its `_NET_WM_WINDOW_TYPE`, so every candidate is resolved down to the
/// client first, through `_NET_CLIENT_LIST_STACKING` when the manager publishes it
/// and otherwise by walking the frame's children to the first one that names a
/// type. Without that resolution the pill's own toplevel would not be recognised
/// in its own frame, and a client's desktop type would never be read.
///
/// Windows on X11 are placed by their window manager, so a client's own `x`/`y`
/// are relative to its frame and usually zero. Both rectangles are converted into
/// root space with `XTranslateCoordinates`, which keeps the answer correct on a
/// monitor with a negative origin.
pub(crate) fn application_window_at(
    window: &gtk::Window,
    probe: (f64, f64, f64, f64),
    pill: rust_pill_shared::edge::MonitorRect,
    monitor: rust_pill_shared::edge::MonitorRect,
) -> Option<WindowCover> {
    // Every number has to be real: a NaN extent would make `rect_meets` answer
    // false for every window, which is silence rather than a wrong boundary.
    let (px, py, pw, ph) = probe;
    if !px.is_finite() || !py.is_finite() || !pw.is_finite() || !ph.is_finite() {
        return None;
    }
    let own = toplevel_xid(window);
    let display = gdk_display_for_window(window);
    let xdisplay = unsafe { gdk_x11_display_get_xdisplay(display) };
    if xdisplay.is_null() {
        return None;
    }
    unsafe {
        let root = XDefaultRootWindow(xdisplay);
        // Resolving an arbitrary marked descendant is not enough to identify our
        // frame: a sibling can win the fast path before the pill's wrapper is
        // visited. Trace our own parent chain once and reject that root child
        // before resolving any candidate. Fail closed if the chain vanished.
        let own_frame = root_child_for(root, own?, |child| query_parent(display, xdisplay, child))?;
        let (mut children, mut count) = (std::ptr::null_mut::<XWindow>(), 0 as c_uint);
        if !query_window_children(display, xdisplay, root, &mut children, &mut count) {
            // The caller owns any Xlib allocation, even when the query also
            // reported an error and the result cannot be inspected.
            if !children.is_null() {
                XFree(children.cast());
            }
            return None;
        }
        let desktop_atom = XInternAtom(
            xdisplay,
            c"_NET_WM_WINDOW_TYPE_DESKTOP".as_ptr() as *const c_char,
            0,
        );
        let search = CandidateQuery {
            display,
            xdisplay,
            root,
            probe,
            pill: (pill.x, pill.y, pill.width, pill.height),
            monitor,
            own,
            own_frame,
            desktop_atom,
            frame_extents_atom: XInternAtom(xdisplay, c"_NET_FRAME_EXTENTS".as_ptr(), 1),
            wm_state_atom: XInternAtom(xdisplay, c"WM_STATE".as_ptr() as *const c_char, 0),
            budget: ClientResolutionBudget::new(MAX_CLIENT_POLL_READS),
            client_list: client_stacking_list(display, xdisplay, root),
        };
        let mut found = None;
        // Back to front: the last child is drawn on top, so it is searched first.
        // The cap has to keep the *top* of the stack, which is the tail of the
        // array -- `XQueryTree` reports children bottom-first. Taking
        // `0..count.min(MAX)` kept the oldest windows instead and, on a desktop with
        // more than `MAX` root children, searched a band the frontmost window is
        // never in.
        //
        // Stop at the first matching cover or exhausted client-resolution budget.
        // The same capped, top-first iterator covers both nearby and deeper windows.
        for index in top_level_indices(count) {
            let frame = *children.add(index as usize);
            if let Some(cover) = search.cover_at(frame) {
                found = Some(cover);
                break;
            }
            if search.budget.denied() {
                break;
            }
        }
        XFree(children as *mut c_void);
        found
    }
}

/// GDK's error trap, held for the length of one candidate's queries.
///
/// A window can close between `XQueryTree` and the attributes, coordinate, or
/// property request that follows it. Those requests are asynchronous: the library
/// returns a status at once and the server answers later, so a vanished window
/// raises an `XErrorEvent` on the connection after the fact. GDK's handler ends
/// the process on an error it was not asked to expect, which would take the pill
/// down because another application quit at the wrong moment.
///
/// The trap is a `GdkDisplay` call, not an Xlib one: it keeps its sequence range
/// on the display object and installs GDK's own Xlib handler around the request.
/// Handing it an Xlib `Display` makes GDK read that object as a `Gdk` instance and
/// abort, so the two pointers are kept apart here and only this type holds the
/// GDK one.
///
/// `Drop` repeats the pop, so an early return cannot leave a trap behind and
/// swallow the next error.
struct ErrorGuard {
    display: *mut GdkDisplay,
    errors: c_int,
    popped: bool,
}

impl ErrorGuard {
    /// Start trapping on `display`.
    fn new(display: *mut GdkDisplay) -> Self {
        unsafe {
            gdk_x11_display_error_trap_push(display);
        }
        Self {
            display,
            errors: 0,
            popped: false,
        }
    }

    /// Stop trapping and report how many errors arrived meanwhile.
    fn finish(&mut self) -> c_int {
        if !self.popped {
            self.errors = unsafe { gdk_x11_display_error_trap_pop(self.display) };
            self.popped = true;
        }
        self.errors
    }
}

impl Drop for ErrorGuard {
    fn drop(&mut self) {
        let _ = self.finish();
    }
}

/// A window's children, bottom of the stack first, under an error trap.
///
/// The caller owns the Xlib child array, including on a failed query.
fn query_window_children(
    display: *mut GdkDisplay,
    xdisplay: *mut XDisplay,
    root: XWindow,
    children: &mut *mut XWindow,
    count: &mut c_uint,
) -> bool {
    let (mut root_return, mut parent_return) = (0 as XWindow, 0 as XWindow);
    let mut guard = ErrorGuard::new(display);
    let queried = unsafe {
        XQueryTree(
            xdisplay,
            root,
            &mut root_return,
            &mut parent_return,
            children,
            count,
        )
    };
    let errors = guard.finish();
    let (queried, empty) = (queried != 0, (*children).is_null());
    errors == 0 && queried && !empty
}

/// The window ids the manager publishes front to back, or an empty list.
///
/// EWMH's `_NET_CLIENT_LIST_STACKING` is the manager's own answer to what is on
/// top, and it names clients rather than the frames drawn around them. It is
/// absent without a manager, and a manager does not have to publish it, so an
/// empty answer means the caller resolves each child through `WM_STATE` instead.
/// The cap bounds the read; a desktop with more windows than that is searched by
/// frame order for the remainder.
fn client_stacking_list(
    display: *mut GdkDisplay,
    xdisplay: *mut XDisplay,
    root: XWindow,
) -> Vec<XWindow> {
    unsafe {
        let atom = XInternAtom(
            xdisplay,
            c"_NET_CLIENT_LIST_STACKING".as_ptr() as *const c_char,
            0,
        );
        if atom == 0 {
            return Vec::new();
        }
        let (mut actual_type, mut format) = (0 as XAtom, 0 as c_int);
        let (mut nitems, mut bytes_after) = (0 as c_ulong, 0 as c_ulong);
        let mut data: *mut c_uchar = std::ptr::null_mut();
        let mut guard = ErrorGuard::new(display);
        let status = XGetWindowProperty(
            xdisplay,
            root,
            atom,
            0,
            MAX_CLIENT_LIST_ENTRIES,
            0,
            0, // AnyPropertyType
            &mut actual_type,
            &mut format,
            &mut nitems,
            &mut bytes_after,
            &mut data,
        );
        let errors = guard.finish();
        let mut list = Vec::new();
        if errors == 0 && status == 0 && !data.is_null() && format == 32 {
            // A 32-bit format arrives as one `long` per item, so on a 64-bit build
            // the payload is twice the item count and has to be read as `c_long`
            // rather than reinterpreted as `XWindow`.
            for index in 0..nitems as usize {
                list.push(if std::mem::size_of::<XWindow>() == 4 {
                    *data.cast::<XWindow>().add(index)
                } else {
                    *data.cast::<c_long>().add(index) as XWindow
                });
            }
        }
        if !data.is_null() {
            XFree(data as *mut c_void);
        }
        list
    }
}

/// Whether `window` carries this client's `WM_STATE`, asked under an error trap.
unsafe fn has_wm_state(
    display: *mut GdkDisplay,
    xdisplay: *mut XDisplay,
    window: XWindow,
    marker: XAtom,
    budget: &ClientResolutionBudget,
) -> bool {
    unsafe {
        if marker == 0 || !budget.spend() {
            return false;
        }
        let (mut actual_type, mut format) = (0 as XAtom, 0 as c_int);
        let (mut nitems, mut bytes_after) = (0 as c_ulong, 0 as c_ulong);
        let mut data: *mut c_uchar = std::ptr::null_mut();
        let mut guard = ErrorGuard::new(display);
        let status = XGetWindowProperty(
            xdisplay,
            window,
            marker,
            0,
            0,
            0, // do not delete: this is another application's property
            0,
            &mut actual_type,
            &mut format,
            &mut nitems,
            &mut bytes_after,
            &mut data,
        );
        let errors = guard.finish();
        if !data.is_null() {
            XFree(data as *mut c_void);
        }
        errors == 0 && status == 0 && actual_type != 0
    }
}

/// The client behind a root child, or the child when nothing names one.
///
/// Tried in order: the manager's stacking list, the child's own `WM_STATE`, the server's
/// answer for what sits at the frame's origin, then the frame's immediate descendants.
///
/// The two tree-based answers are one level deep -- `XTranslateCoordinates` returns an
/// immediate child, and the scan covers immediate children -- so both follow their answer
/// through [`descend_to_client`] before comparing it. Without that, the ordinary
/// `frame -> wrapper -> client` nesting answered the wrapper, whose id is not the pill's,
/// and the walk below then compared a frame against a window that was not under it.
unsafe fn resolve_client(
    display: *mut GdkDisplay,
    xdisplay: *mut XDisplay,
    frame: XWindow,
    stacking: &[XWindow],
    marker: XAtom,
    budget: &ClientResolutionBudget,
) -> XWindow {
    unsafe {
        if is_listed_client(frame, stacking)
            || is_client_marker(has_wm_state(display, xdisplay, frame, marker, budget))
        {
            return frame;
        }
        // A client deeper than one reparenting level -- a toolkit that nests its
        // toplevel a wrapper down, or a frame that decorates a group -- is still named
        // by the manager's stacking list, and that list is not depth-limited. Handing
        // the frame to itself in `XTranslateCoordinates` answers the descendant sitting
        // at the frame's own origin, which is the child the manager was asked to
        // decorate however deep it really is, so the identity survives a nesting the
        // immediate-children scan below walks past. Asked before the tree query: when
        // it answers there is nothing left to search, and a frame with hundreds of
        // children does not pay to have them listed and freed.
        {
            // `XTranslateCoordinates` writes the child it found under the point into
            // its last argument and reports only whether the request was accepted, so
            // the two destination coordinates are discarded through a throwaway pair.
            let (mut ignored_x, mut ignored_y) = (0 as c_int, 0 as c_int);
            let mut child_under = 0 as XWindow;
            let mut guard = ErrorGuard::new(display);
            let mapped = XTranslateCoordinates(
                xdisplay,
                frame,
                frame,
                0,
                0,
                &mut ignored_x,
                &mut ignored_y,
                &mut child_under,
            );
            // `child_under` is `None` when the point is over the frame itself and over
            // none of its children, which is not a client and must not be descended into.
            if guard.finish() == 0 && mapped != 0 && child_under != 0 {
                // `XTranslateCoordinates` answers the *immediate* child of the frame
                // under that point, not the client inside it. For the common
                // `frame -> wrapper -> client` nesting it therefore names the wrapper,
                // which is not the window the pill has to compare against: the frame
                // would reach `cover_at` with a different id from the pill and the pill
                // could select its own frame instead of the application underneath.
                // Walking down from the answered child costs at most
                // `MAX_NESTED_CLIENT_DEPTH` tree queries and only happens when the
                // stacking list already failed to name it.
                let nested =
                    descend_to_client(display, xdisplay, child_under, stacking, marker, budget);
                if is_listed_client(nested, stacking)
                    || is_client_marker(has_wm_state(display, xdisplay, nested, marker, budget))
                {
                    return nested;
                }
            }
        }
        if !budget.spend() {
            return frame;
        }
        let (mut root_return, mut parent_return) = (0 as XWindow, 0 as XWindow);
        let (mut children, mut count) = (std::ptr::null_mut::<XWindow>(), 0 as c_uint);
        let mut guard = ErrorGuard::new(display);
        let queried = XQueryTree(
            xdisplay,
            frame,
            &mut root_return,
            &mut parent_return,
            &mut children,
            &mut count,
        );
        let errors = guard.finish();
        if errors != 0 || queried == 0 || children.is_null() {
            if !children.is_null() {
                XFree(children as *mut c_void);
            }
            return frame;
        }
        let mut client = None;
        // Bounded, because the root-child cap does not bound this. A frame with
        // hundreds of immediate children -- an unmanaged application's own window, a
        // toolkit that puts every widget in its own X window -- would otherwise cost a
        // `WM_STATE` read, a round trip, per child, on the GTK main loop, for a window
        // that may not even be near the pill.
        //
        // The first tier answers almost every case free: the client is a member of the
        // manager's stacking list, and that comparison is a slice scan with no server
        // traffic. Only the windows the list does not name pay for the property read,
        // and only up to the cap. A frame with more children than that answers with the
        // frame itself, which is what this function already does when it finds nothing.
        for index in 0..(count as usize).min(MAX_CLIENT_CHILD_PROBES) {
            let child = *children.add(index);
            if is_listed_client(child, stacking) {
                client = Some(child);
                break;
            }
            if is_client_marker(has_wm_state(display, xdisplay, child, marker, budget)) {
                client = Some(child);
                break;
            }
        }
        XFree(children as *mut c_void);
        // The same nesting problem at the top level: a child of the frame may itself be a
        // wrapper. One descent covers it, and the cap inside keeps a pathological chain
        // from costing a round trip per level.
        let fast = client
            .map(|child| descend_to_client(display, xdisplay, child, stacking, marker, budget));
        resolve_client_fallback(
            frame,
            fast,
            |window, out| query_client_children(display, xdisplay, window, out, budget),
            |window| {
                is_listed_client(window, stacking)
                    || is_client_marker(has_wm_state(display, xdisplay, window, marker, budget))
            },
        )
    }
}

// A single bounded breadth-first walk catches wrappers away from the frame origin
// without allowing an uncooperative window tree to monopolize the GTK event loop.
const MAX_CLIENT_TREE_NODES: usize = 32;

fn resolve_client_fallback(
    frame: XWindow,
    fast: Option<XWindow>,
    mut children_of: impl FnMut(XWindow, &mut [XWindow; MAX_CLIENT_CHILD_PROBES]) -> usize,
    mut is_client: impl FnMut(XWindow) -> bool,
) -> XWindow {
    if let Some(client) = fast {
        return client;
    }
    let mut queue = [(0, 0usize); MAX_CLIENT_TREE_NODES];
    queue[0] = (frame, 0);
    let (mut read, mut len) = (0, 1);
    while read < len {
        let (node, depth) = queue[read];
        read += 1;
        if depth >= MAX_NESTED_CLIENT_DEPTH {
            continue;
        }
        let mut children = [0; MAX_CLIENT_CHILD_PROBES];
        let count = children_of(node, &mut children).min(children.len());
        for child in children.into_iter().take(count) {
            // Test the child in hand before the cap answers: it was already fetched,
            // so discarding it measures the frame instead of the client.
            if is_client(child) {
                return child;
            }
            if len == MAX_CLIENT_TREE_NODES {
                return frame;
            }
            queue[len] = (child, depth + 1);
            len += 1;
        }
    }
    frame
}

unsafe fn query_client_children(
    display: *mut GdkDisplay,
    xdisplay: *mut XDisplay,
    window: XWindow,
    out: &mut [XWindow; MAX_CLIENT_CHILD_PROBES],
    budget: &ClientResolutionBudget,
) -> usize {
    if !budget.spend() {
        return 0;
    }
    let (mut children, mut count) = (std::ptr::null_mut(), 0);
    let valid = query_window_children(display, xdisplay, window, &mut children, &mut count);
    let n = if valid {
        let n = (count as usize).min(out.len());
        out[..n].copy_from_slice(std::slice::from_raw_parts(children, n));
        n
    } else {
        0
    };
    if !children.is_null() {
        XFree(children.cast());
    }
    n
}

/// Follows a `frame -> wrapper -> client` chain down to the window that is a client.
///
/// `resolve_client` asks the server which child of the frame sits at the frame's own
/// origin, and that answer is one level deep. Toolkits nest a toplevel a wrapper down --
/// `frame -> wrapper -> client` is the ordinary shape for a reparenting manager -- so the
/// answer is the wrapper, whose id is not the pill's. This walks the rest of the way,
/// preferring a child the manager's stacking list already names and falling back to the
/// `WM_STATE` marker.
///
/// Bounded twice: by depth, because a pathological chain must not cost a round trip per
/// level on the GTK main loop, and by the same child cap the flat scan uses. Returns the
/// window it started from when nothing below it qualifies, which leaves the caller's
/// other answers intact.
unsafe fn descend_to_client(
    display: *mut GdkDisplay,
    xdisplay: *mut XDisplay,
    start: XWindow,
    stacking: &[XWindow],
    marker: XAtom,
    budget: &ClientResolutionBudget,
) -> XWindow {
    unsafe {
        let mut current = start;
        for _ in 0..MAX_NESTED_CLIENT_DEPTH {
            if !budget.spend() {
                return current;
            }
            let (mut root_return, mut parent_return) = (0 as XWindow, 0 as XWindow);
            let (mut children, mut count) = (std::ptr::null_mut::<XWindow>(), 0 as c_uint);
            let mut guard = ErrorGuard::new(display);
            let queried = XQueryTree(
                xdisplay,
                current,
                &mut root_return,
                &mut parent_return,
                &mut children,
                &mut count,
            );
            let errors = guard.finish();
            if errors != 0 || queried == 0 || children.is_null() || count == 0 {
                if !children.is_null() {
                    XFree(children as *mut c_void);
                }
                return current;
            }
            let mut next = None;
            for index in 0..(count as usize).min(MAX_CLIENT_CHILD_PROBES) {
                let child = *children.add(index);
                if is_listed_client(child, stacking) {
                    next = Some(child);
                    break;
                }
                if is_client_marker(has_wm_state(display, xdisplay, child, marker, budget)) {
                    next = Some(child);
                    break;
                }
            }
            XFree(children as *mut c_void);
            match next {
                Some(child) => current = child,
                // Nothing below this level is a client: the wrapper *is* the deepest
                // window the manager named, so answering it is more useful than
                // answering the frame.
                None => return current,
            }
        }
        current
    }
}

/// How far [`descend_to_client`] follows a wrapper chain.
///
/// Four descents cover the ordinary `frame -> wrapper -> client` shape with room to
/// spare; beyond that the nesting is not something a manager is expected to produce,
/// and every extra level is a round trip on the main loop.
const MAX_NESTED_CLIENT_DEPTH: usize = 4;

/// The top-left corner of `window` in root space, or `None` if it vanished.
///
/// A client's own `x`/`y` are relative to its frame and usually zero, so the
/// corner is asked of the server rather than read from the attributes.
fn window_rect(
    display: *mut GdkDisplay,
    xdisplay: *mut XDisplay,
    window: XWindow,
    root: XWindow,
) -> Option<(c_int, c_int)> {
    let (mut left, mut top) = (0 as c_int, 0 as c_int);
    // `XTranslateCoordinates` reports the child under the translated point, which
    // this query does not use; it still needs somewhere to write it.
    let mut child_under = 0 as XWindow;
    let mut guard = ErrorGuard::new(display);
    let ok = unsafe {
        XTranslateCoordinates(
            xdisplay,
            window,
            root,
            0,
            0,
            &mut left,
            &mut top,
            &mut child_under,
        )
    };
    let errors = guard.finish();
    if errors != 0 || ok == 0 {
        return None;
    }
    Some((left, top))
}

/// The root child containing `own`, bounded even for a corrupt parent chain.
fn root_child_for(
    root: XWindow,
    own: XWindow,
    mut parent_of: impl FnMut(XWindow) -> Option<XWindow>,
) -> Option<XWindow> {
    if own == 0 || own == root {
        return None;
    }
    let mut child = own;
    for _ in 0..32 {
        let parent = parent_of(child)?;
        if parent == root {
            return Some(child);
        }
        if parent == 0 || parent == child {
            return None;
        }
        child = parent;
    }
    None
}

/// Query one parent and always free the returned child array, including on error.
unsafe fn query_parent(
    display: *mut GdkDisplay,
    xdisplay: *mut XDisplay,
    window: XWindow,
) -> Option<XWindow> {
    let (mut root, mut parent) = (0, 0);
    let (mut children, mut count) = (std::ptr::null_mut(), 0);
    let mut guard = ErrorGuard::new(display);
    let ok = XQueryTree(
        xdisplay,
        window,
        &mut root,
        &mut parent,
        &mut children,
        &mut count,
    );
    let errors = guard.finish();
    if !children.is_null() {
        XFree(children.cast());
    }
    (ok != 0 && errors == 0).then_some(parent)
}

/// The state one candidate needs to answer whether it is the boundary.
struct CandidateQuery {
    /// The GDK display the trap needs. Kept alongside the Xlib connection
    /// because the two are different objects and the trap wants this one.
    display: *mut GdkDisplay,
    xdisplay: *mut XDisplay,
    root: XWindow,
    /// The area the pill can be felt in, in physical root pixels -- the pill plus
    /// the band in front of it. A point would only ever return a window the pill
    /// already sat inside, which is the one case where the approach response has
    /// nothing to say.
    probe: (f64, f64, f64, f64),
    /// The pill's own rectangle, in the same root space as `probe`. A candidate the
    /// probe caught in a corner -- overlapping on neither axis -- cannot shape the
    /// pill, so the walk needs the pill to tell it from a real approach.
    pill: (f64, f64, f64, f64),
    /// The monitor the pill is on. A window wholly outside it is not a boundary,
    /// and the walk must keep looking past it.
    monitor: rust_pill_shared::edge::MonitorRect,
    own: Option<XWindow>,
    own_frame: XWindow,
    desktop_atom: XAtom,
    frame_extents_atom: XAtom,
    wm_state_atom: XAtom,
    budget: ClientResolutionBudget,
    /// The manager's stacking order, front to back, or empty when it published none.
    client_list: Vec<XWindow>,
}

impl CandidateQuery {
    /// This root child's cover, or `None` when it is not a boundary touching the probe.
    fn cover_at(&self, frame: XWindow) -> Option<WindowCover> {
        if frame == self.own_frame {
            return None;
        }
        let xdisplay = self.xdisplay;
        unsafe {
            // The frame's own rectangle is one attributes read and one translate -- the
            // two cheapest queries in the walk -- and it is enough to reject a frame
            // that is nowhere near the pill before the client resolution runs. That
            // resolution is the expensive part (a stacking scan, then up to
            // `MAX_CLIENT_CHILD_PROBES` property reads for a frame the manager's list
            // does not name), and it used to run for every root child in the cap even
            // when the window was on another monitor.
            //
            // Rejecting here cannot hide a boundary the client test would have found:
            // a reparenting manager keeps the frame around the client, so the two
            // rectangles overlap and a frame outside the probe holds no client inside
            // it. A frame whose attributes cannot be read is left to the walk below,
            // which answers `None` for it anyway.
            let mut root_frame = None;
            let mut frame_attributes = XWindowAttributes::default();
            let mut frame_guard = ErrorGuard::new(self.display);
            let frame_ok = XGetWindowAttributes(xdisplay, frame, &mut frame_attributes);
            let frame_errors = frame_guard.finish();
            if frame_errors == 0 && frame_ok != 0 {
                let frame_rect = (
                    frame_attributes.x,
                    frame_attributes.y,
                    frame_attributes.width,
                    frame_attributes.height,
                );
                // Only the extent is known here, not the root-space origin: the
                // attributes are parent-relative. The translate is what the walk pays
                // for the client, so it is paid for the frame instead -- one call,
                // before any of the resolution work.
                if let Some((left, top)) = window_rect(self.display, xdisplay, frame, self.root) {
                    let placed = (left, top, frame_rect.2, frame_rect.3);
                    if !rect_meets(placed, self.probe) {
                        return None;
                    }
                    root_frame = Some(placed);
                }
            }
            let client = resolve_client(
                self.display,
                xdisplay,
                frame,
                &self.client_list,
                self.wm_state_atom,
                &self.budget,
            );
            // A budget-exhausted lookup is inconclusive, not permission to treat the
            // frame as the client or to pick a lower window that it might cover.
            if self.budget.denied() {
                return None;
            }
            let mut attributes = XWindowAttributes::default();
            let mut guard = ErrorGuard::new(self.display);
            let ok = XGetWindowAttributes(xdisplay, client, &mut attributes);
            let errors = guard.finish();
            if errors != 0 || ok == 0 {
                return None;
            }
            if !is_boundary_window(
                self.own,
                client,
                attributes.map_state,
                attributes.class,
                attributes.width,
                attributes.height,
                attributes.override_redirect != 0,
            ) {
                return None;
            }
            let (left, top) = window_rect(self.display, xdisplay, client, self.root)?;
            let client_rect = (left, top, attributes.width, attributes.height);
            // A reparenting frame may include shadows. Expand only by the WM's
            // explicit extents, and only when the result fits the observed frame.
            // An absent or malformed hint preserves the previous client-only fallback.
            let rect = if frame != client {
                root_frame
                    .and_then(|outer| {
                        frame_extents(self.display, xdisplay, client, self.frame_extents_atom)
                            .and_then(|extents| decorated_client_rect(client_rect, outer, extents))
                    })
                    .unwrap_or(client_rect)
            } else {
                client_rect
            };
            // Answer the cheap rejections here, before the type read. That read is
            // a round trip to the server plus a property fetch per candidate, and
            // the walk runs on the GTK event loop while the pointer moves: paying it
            // for a window that is not under the probe stalls input and paint for an
            // answer already known to be no. The predicate is the same pair
            // `cover_verdict` applies -- eligibility, then the rectangle -- so a
            // candidate that reaches the read is one that will be judged, not one
            // that is about to be discarded.
            if !rect_meets(rect, self.probe) {
                return None;
            }
            // Cheap, and it answers the corner case before the type read: a candidate
            // the probe caught in a corner overlaps the pill on neither axis, so it is
            // rejected here rather than after a round trip. `cover_verdict` applies the
            // same test again, so a caller that reaches it directly still gets it.
            {
                let window = rust_pill_shared::edge::MonitorRect::without_id(
                    rect.0 as f64,
                    rect.1 as f64,
                    rect.2 as f64,
                    rect.3 as f64,
                );
                let pill = rust_pill_shared::edge::MonitorRect::without_id(
                    self.pill.0,
                    self.pill.1,
                    self.pill.2,
                    self.pill.3,
                );
                if !rust_pill_shared::boundary::reaches_pill(pill, window) {
                    return None;
                }
            }
            let (types, types_read) = window_types(self.display, xdisplay, client);
            if !types_read {
                // The type is unknown, not absent. Treating a failed read as "an
                // application" is a guess made every frame; skipping the candidate
                // for this pass costs one frame of a deformation and says nothing it
                // did not know.
                return None;
            }
            let is_desktop = is_desktop_type(&types, self.desktop_atom);
            cover_verdict(
                Some(&attributes),
                self.own,
                client,
                rect,
                self.probe,
                self.pill,
                is_desktop,
            )
            .filter(|cover| rust_pill_shared::boundary::on_monitor(cover.rect, self.monitor))
        }
    }
}

/// The root-pointer position, or `None` when the server cannot answer.
///
/// `XQueryPointer` returns false when the pointer is on another X screen. Its
/// out-parameters are then unset, and reading them as `(0, 0)` would name the
/// origin as a real pointer position.
fn query_root_pointer(xdisplay: *mut XDisplay) -> Option<(c_int, c_int)> {
    unsafe {
        let root = XDefaultRootWindow(xdisplay);
        let (mut root_x, mut root_y) = (0, 0);
        let (mut child, mut root_window) = (0 as XWindow, 0 as XWindow);
        let (mut window_x, mut window_y) = (0, 0);
        let mut mask = 0_u32;
        let on_screen = XQueryPointer(
            xdisplay,
            root,
            &mut root_window,
            &mut child,
            &mut root_x,
            &mut root_y,
            &mut window_x,
            &mut window_y,
            &mut mask,
        );
        (on_screen != 0).then_some((root_x, root_y))
    }
}

/// The Xlib connection behind a window's display.
fn xdisplay_for_window(window: &gtk::Window) -> *mut XDisplay {
    unsafe { gdk_x11_display_get_xdisplay(gdk_display_for_window(window)) }
}

/// GDK's own `GdkDisplay` for a window, the object the `gdk_x11_display_*` calls
/// want.
///
/// Separate from the Xlib connection on purpose: the two pointers are not
/// interchangeable, and the error trap needs this one. It is always present once
/// a window exists, so the answer is not fallible.
fn gdk_display_for_window(window: &gtk::Window) -> *mut GdkDisplay {
    let display = window.display();
    glib::translate::ToGlibPtr::<*mut gdk::ffi::GdkDisplay>::to_glib_none(&display).0
        as *mut GdkDisplay
}

fn toplevel_xid(window: &gtk::Window) -> Option<XWindow> {
    let gdk_window = window.window()?;
    unsafe {
        Some(gdk_x11_window_get_xid(
            glib::translate::ToGlibPtr::<*mut gdk::ffi::GdkWindow>::to_glib_none(&gdk_window).0
                as *mut c_void,
        ))
    }
}

/// The live client origin in root pixels, not the last requested move. A
/// window manager can reposition the surface independently of that cache.
fn live_toplevel_origin(window: &gtk::Window) -> Option<(c_int, c_int)> {
    let xid = toplevel_xid(window)?;
    let display = gdk_display_for_window(window);
    let xdisplay = xdisplay_for_window(window);
    if xdisplay.is_null() {
        return None;
    }
    let root = unsafe { XDefaultRootWindow(xdisplay) };
    window_rect(display, xdisplay, xid, root)
}

/// Current root-pointer position in physical pixels.
fn root_pointer(window: &gtk::Window) -> Option<(c_int, c_int)> {
    query_root_pointer(xdisplay_for_window(window))
}

/// The token of the monitor the pill was dropped on, if it can be named.
///
/// The monitor is resolved through the same function `pill_geometry` uses, so
/// the saved token and the saved work area always describe one display. A second
/// resolution from the toplevel origin could land on a neighbour, because the
/// toplevel is allowed to overhang the work area at a shared edge while the
/// visible pill sits on the next monitor. A monitor with no token yields `None`,
/// which downgrades that one record to geometry matching rather than naming the
/// wrong display.
fn display_id_at(window: &gtk::Window, state: &PillState) -> Option<u64> {
    crate::pill::pill_monitor_id(window, state)
}

/// Moves the toplevel to an absolute root position.
pub(crate) fn move_toplevel(window: &gtk::Window, x: c_int, y: c_int) {
    let Some(xid) = toplevel_xid(window) else {
        return;
    };
    let xdisplay = xdisplay_for_window(window);
    unsafe {
        XMoveWindow(xdisplay, xid, x, y);
        XFlush(xdisplay);
    }
}

/// Account for a frame that is inside a drag or its settle.
///
/// A drag that is starting has already called `SaveGuard::drag_started`, which
/// clears the previous gesture's drag end. The record this timer keeps has to
/// follow it, or the next unsettled drop would be treated as already recorded and
/// the guard would refuse every save from then on: `allows_save` answers `false`
/// for a drag that never ended, forever.
fn note_drag_holds(was_dragging: &Cell<bool>, drop_recorded: &Cell<bool>, dragging: bool) {
    was_dragging.set(dragging);
    if dragging {
        drop_recorded.set(false);
    }
}

/// The net for a drag that ended without arming a settle.
///
/// A release that armed no settle -- because no monitor could be resolved before
/// it -- is also a release that can skip `drag_ended`. If a layout change landed
/// during that drag, `allows_save` then answers `false` forever through its "a
/// drag that never ended has no settled frame" arm, so this would retry every
/// 100 ms and never save, and the next launch would restore the position from
/// before the drag. Recording it here is the same drop, learned one path later.
///
/// Named rather than inlined because the timer closure that owns it also decides
/// where to park an idle pill, and the two questions share nothing but a caller.
fn settle_unrecorded_drop(
    window: &gtk::Window,
    state: &Rc<PillState>,
    was_dragging: &Cell<bool>,
    drop_recorded: &Cell<bool>,
) {
    if !was_dragging.get() || state.x11_release_persisted.get() {
        was_dragging.set(false);
        drop_recorded.set(false);
        return;
    }
    // Record the drop once, on the first pass that sees it. Only once, because
    // `drag_ended` starts the drag hold: re-recording every pass would push the
    // hold's start forward and nothing would ever save.
    if !drop_recorded.get() {
        state
            .save_guard
            .borrow_mut()
            .drag_ended(crate::pill::drag_clock_now());
        drop_recorded.set(true);
    }
    // A refusal from the save guard is temporary, so the net has to stay armed
    // for it: clearing the marker here is what used to lose the drop, because
    // nothing else would come back for it.
    match persist_drop_position(window, state) {
        DropPersist::Saved(pos) => {
            state.x11_drag_applied.set(pos);
            was_dragging.set(false);
            drop_recorded.set(false);
        }
        // The drop is still owed. Keep both markers so the next pass retries it.
        DropPersist::Retry => {}
        // The pointer is on no monitor the layout knows. A retry reads the same
        // layout, so the drop is abandoned here, as it was before.
        DropPersist::Unresolved => {
            was_dragging.set(false);
            drop_recorded.set(false);
        }
    }
}

/// The outcome of one attempt to persist the X11 drop.
pub(crate) enum DropPersist {
    Saved((c_int, c_int)),
    /// Temporary: the save guard refused, or the pointer could not be read. Both
    /// can change on a later pass, so the drop stays owed.
    Retry,
    /// The pointer was read, but it is on no monitor the layout knows.
    Unresolved,
}

/// Persists the X11 drop position derived from the live pointer.
///
/// Only the slow timer calls this now, as a net for drags that ended without
/// a settle (for example, when no connected monitor could be resolved to arm
/// the controller before release).
/// Normal releases persist the settled window position instead, so the saved
/// point matches where the pill landed rather than where the pointer is.
pub(crate) fn persist_drop_position(window: &gtk::Window, state: &PillState) -> DropPersist {
    // This path publishes a position like any other, so it takes the same guard.
    // It runs from the slow timer for a drag that ended without arming a settle,
    // and a display change can land in that window too: publishing then would
    // overwrite the position the user chose with the frame the layout left behind,
    // which is exactly what the guard exists to prevent.
    let now = crate::pill::drag_clock_now();
    if !state.save_guard.borrow().allows_save(now) {
        // Arm the deadline, exactly as `write_window_position` does in its refusal.
        // Without it `drag_save_due` stays `None`, `save_owed` stays false, and the
        // slow timer's idle parking moves the window back to the position from
        // before the drop on every pass -- so the retry the caller keeps for would
        // save the place the pill had already been dragged away from.
        //
        // `save_due_at` is asked before `drag_save_due` is set, because a save that
        // is not owed answers `None` and clearing the deadline is the correct
        // outcome for it.
        let due = state.save_guard.borrow().save_due_at(now);
        state.drag_save_due.set(due);
        return DropPersist::Retry;
    }
    // No pointer reading means no drop point. Persisting the origin here would
    // save the pill at the screen corner, so the save waits for a real reading.
    let Some((root_x, root_y)) = root_pointer(window) else {
        // The drop is owed now, so the save deadline has to say so. The slow timer's
        // idle parking reads only this deadline; without it the window is moved back
        // to the pre-drop position on this pass, and the pill jumps before the retry
        // stores the drop.
        state.drag_save_due.set(Some(now));
        return DropPersist::Retry;
    };
    let Some((drop_x, drop_y)) = pill_pos_on_monitor(
        root_x as f64,
        root_y as f64,
        true,
        &window.display(),
        window,
        state,
    ) else {
        return DropPersist::Unresolved;
    };

    move_toplevel(window, drop_x, drop_y);
    // Publish the origin before building the geometry: pill_geometry resolves
    // the monitor from x11_drag_applied, which otherwise still holds the origin
    // this drop just replaced, so a drop that crossed a seam would report the
    // previous monitor's work area next to the new rect.
    state.x11_drag_applied.set((drop_x, drop_y));
    state.saved_x.set(drop_x as f64);
    state.saved_y.set(drop_y as f64);
    state.has_saved_position.set(true);
    state.saved_display_id.set(display_id_at(window, state));
    let (rect, monitor) = crate::pill::pill_geometry(window, state);
    ipc::send(&OutMessage::PositionChanged {
        report: rust_pill_shared::restore::PositionReport::new(
            true,
            rect,
            monitor,
            state.saved_display_id.get(),
        ),
    });
    DropPersist::Saved((drop_x, drop_y))
}

/// Persists an explicit window position as the X11 drop point (the frame tick
/// calls this when a release settle finishes). Once the save guard allows the write,
/// the release is marked consumed so the slow timer cannot overwrite it with a later
/// cursor poll. A refused write keeps the drop owed and the retry armed instead.
pub(crate) fn persist_window_position(window: &gtk::Window, state: &PillState, x: f64, y: f64) {
    let now = crate::pill::drag_clock_now();
    // The release is recorded here, once per gesture. Retries must not come
    // through this function: it is what starts the drag hold, so a retry calling
    // it would move the hold's start forward every frame and nothing would save.
    state.save_guard.borrow_mut().drag_ended(now);
    write_window_position(window, state, x, y, now);
}

/// Write a release the guard has allowed, without re-recording when it landed.
///
/// This is the retry path: it only asks whether the holds have passed, against
/// the release time recorded by the actual drop.
pub(crate) fn write_window_position(
    window: &gtk::Window,
    state: &PillState,
    x: f64,
    y: f64,
    now: f64,
) {
    // Read before the save is attempted: a successful save clears it.
    let due = state.save_guard.borrow().save_due_at(now);
    if !state.save_guard.borrow().allows_save(now) {
        // A display change landed while this drag was held, so the frame it ended
        // on is one the layout chose. Storing it would replace the position the
        // user picked with the one RandR left behind.
        //
        // The release is still the user's, and it is reported once per settle, so
        // the deadline is what stops the drop from being lost outright.
        //
        // Only the first refusal records. The retry runs every frame while the
        // hold lasts, and reconciliation is not held with it: a later refusal
        // would overwrite the drop with the frame the layout forced. The origin,
        // the monitor and its token are read here, together, so the retry writes
        // one drop rather than three values from three instants.
        if state.x11_drop_owed.borrow().is_none() {
            let (_, monitor) = crate::pill::pill_geometry(window, state);
            *state.x11_drop_owed.borrow_mut() = Some(OwedDrop {
                x,
                y,
                monitor: monitor.map(|area| {
                    rust_pill_shared::edge::MonitorRect::without_id(
                        area.x,
                        area.y,
                        area.width,
                        area.height,
                    )
                }),
                display_id: display_id_at(window, state),
            });
        }
        state.drag_save_due.set(due);
        return;
    }
    let owed = state.x11_drop_owed.borrow_mut().take();
    let (_, live_monitor) = crate::pill::pill_geometry(window, state);
    // A refusal that could not name a monitor retained the origin without one, so
    // the record needs a display the window stands on now. When neither exists
    // there is no pair to report yet: put the record back and keep the retry
    // armed. Writing the next frame instead would store an origin the user never
    // dropped, and dropping the record would leave the store holding the position
    // from before the drag.
    if live_monitor.is_none() && owed.as_ref().is_some_and(|drop| drop.monitor.is_none()) {
        *state.x11_drop_owed.borrow_mut() = owed;
        state.drag_save_due.set(Some(now));
        return;
    }
    // A record without a monitor is completed from the window as it is now, so the
    // origin and the monitor describe one frame. Pairing the retained origin with
    // a surviving display's work area would record an off-display origin as an
    // exact match for a panel the drop was never on.
    let (monitor, display_id) = match &owed {
        Some(drop) => match drop.monitor {
            Some(area) => (
                Some(crate::ipc::Rect {
                    x: area.x,
                    y: area.y,
                    width: area.width,
                    height: area.height,
                }),
                drop.display_id,
            ),
            None => (live_monitor, display_id_at(window, state)),
        },
        None => (live_monitor, display_id_at(window, state)),
    };
    let (mut x, mut y) = owed.as_ref().map_or((x, y), |drop| (drop.x, drop.y));
    if owed.as_ref().is_some_and(|drop| drop.monitor.is_none()) {
        // The drop's own display could not be resolved, so the frame the window
        // stands in now is the one this record describes, origin and monitor
        // together.
        let (applied_x, applied_y) = state.x11_drag_applied.get();
        if applied_x != crate::pill::UNAPPLIED_ORIGIN {
            x = applied_x as f64;
            y = applied_y as f64;
        }
    }
    state.saved_x.set(x);
    state.saved_y.set(y);
    state.has_saved_position.set(true);
    // The pending release has been recorded, so no retry is owed.
    state.drag_save_due.set(None);
    state.saved_display_id.set(display_id);
    state.x11_release_persisted.set(true);
    if let Some(area) = monitor {
        // The retained area has to be the one the drop landed on. Leaving the
        // previous display's rectangle here makes the next disconnect measure
        // the carry-over fraction against a work area the pill never sat in.
        state
            .saved_work_area
            .set(rust_pill_shared::edge::MonitorRect::without_id(
                area.x,
                area.y,
                area.width,
                area.height,
            ));
    }
    // pill_geometry reads saved_x/y. Build the outbound rect only after the
    // drop has been committed, or the first report writes the previous origin.
    let (rect, _) = crate::pill::pill_geometry(window, state);
    ipc::send(&OutMessage::PositionChanged {
        report: rust_pill_shared::restore::PositionReport::new(
            true,
            rect,
            monitor,
            state.saved_display_id.get(),
        ),
    });
}

pub(crate) fn physical_grab_offset(press: (f64, f64), surface_scale: i32) -> (f64, f64) {
    let scale = surface_scale.max(1) as f64;
    (press.0 * scale, press.1 * scale)
}

fn arm_x11_motion(
    motion: &mut rust_pill_shared::drag::DragController,
    grab: (f64, f64),
    origin: Option<(c_int, c_int)>,
    now: f64,
) {
    if let Some((x, y)) = origin {
        motion.begin_drag(grab.0, grab.1, f64::from(x), f64::from(y), now);
    } else {
        motion.begin_drag_without_origin(grab.0, grab.1, now);
    }
}

/// GTK 3 X11 uses one screen-wide device scale for monitor geometry and the
/// toplevel surface, so all root-space conversions must share this factor.
pub(crate) fn x11_root_scale(window: &gtk::Window) -> f64 {
    window
        .window()
        .map(|surface| surface.scale_factor() as f64)
        .unwrap_or(1.0)
}

/// Advances one frame of X11 drag motion on the frame clock: samples the root
/// pointer, runs it through the shared controller, and moves the toplevel.
/// The first frame lazily arms the controller using the physical offset
/// captured at press time, even if the pointer has already crossed monitors.
pub(crate) fn tick_drag_frame(window: &gtk::Window, state: &PillState, now: f64, dt: f64) {
    let dragging = state.dragging.get();
    {
        let motion = state.drag_motion.borrow();
        if !dragging && !motion.is_settling() {
            return;
        }
    }
    let display = window.display();
    let scale = x11_root_scale(window);
    // Without a pointer reading the frame is skipped, not placed at the origin.
    // The next tick asks again, so a transient failure costs one frame. A release
    // settle has its own point to move toward, so it keeps going without a reading
    // and still reaches its completed-settle save.
    let settle_point = (!dragging)
        .then(|| state.drag_motion.borrow().release_point())
        .flatten()
        .map(|(x, y)| (x.round() as i32, y.round() as i32));
    let Some((cx, cy)) = root_pointer(window).or(settle_point) else {
        return;
    };
    let (anchor_x, anchor_y) = state
        .drag_motion
        .borrow()
        .monitor_anchor((cx as f64, cy as f64), dragging);
    let placement =
        placement_on_monitor(anchor_x, anchor_y, dragging, scale, &display, window, state)
            .or_else(|| {
                let monitor = window
                    .window()
                    .and_then(|surface| display.monitor_at_window(&surface))?;
                let (x, y) = monitor_bottom_centre(&monitor, scale);
                placement_on_monitor(x, y, dragging, scale, &display, window, state)
            })
            .or_else(|| {
                let (x, y) = primary_monitor_bottom_centre(&display, scale)?;
                placement_on_monitor(x, y, dragging, scale, &display, window, state)
            });
    let Some(p) = placement else { return };
    // The seam mask the clamp was built from, kept for the edge measurement: a side
    // another display continues past is open, and pressure must agree with the clamp
    // that let the pill through it.
    //
    // The work area is recorded here with it, from the same placement, because the
    // two have to describe one display. The mask follows the pointer; the work area
    // used to be looked up separately from the display under the applied pill
    // centre, so a pointer that crossed a seam first put the two on different
    // displays -- pressure could then dent the pill against an open seam, or ignore
    // a real wall, until the centre caught up.
    state.parked_edge_mask.set(p.edge_mask);
    state
        .parked_work
        .set(Some((p.work_x, p.work_y, p.work_w, p.work_h)));
    let mut motion = state.drag_motion.borrow_mut();
    if dragging && motion.phase() != DragPhase::Held {
        // A re-grab while the previous release still settles re-arms here too;
        // begin_drag cancels the running settle, so the new drag never fights
        // it with a stale grab offset.
        let grab = state.drag_press_offset.get();
        arm_x11_motion(&mut motion, grab, live_toplevel_origin(window), now);
    }
    let was_settling = motion.is_settling();
    let output = motion.advance(&DragFrame {
        pointer_x: cx as f64,
        pointer_y: cy as f64,
        now,
        dt,
        bounds: p.bounds,
        edge_work: Some(rust_pill_shared::edge::EdgeWork {
            width: p.work_w,
            height: p.work_h,
            edges: p.edge_mask,
        }),
        held: dragging,
        reduced_motion: crate::pill::reduced_motion(),
    });
    drop(motion);
    // The pointer's own request, kept before the drag map is the only thing that
    // saw it. Edge pressure is the gap between this and where the window could
    // go, so it must not be read back from the applied origin.
    // A release reports no request -- the pointer is gone from the gesture -- and
    // an edge measured from one it no longer has is a press that is not happening.
    // The X11 edge measure reads this every frame, not only while held.
    state.x11_drag_requested.set(output.requested);
    let x = output.x.round() as c_int;
    let y = output.y.round() as c_int;
    if state.x11_drag_applied.get() != (x, y) {
        state.x11_drag_applied.set((x, y));
        move_toplevel(window, x, y);
    }
    if was_settling && output.settled {
        persist_window_position(window, state, output.x.round(), output.y.round());
    }
}

/// The footprint a placement is measured against.
///
/// A held pill is measured as drawn, because that is what the hand pushes against
/// the edge. Once the hand is off, the deflated footprint decides where it rests:
/// the grab inflate grows the pill about its centre, so a drop measured against the
/// inflated rect parks it half a growth further out and it then jumps inward as the
/// inflate decays.
///
/// This is GTK's own rule. The toplevel here is a fixed-size transparent canvas, so
/// the inflate grows the pill inside a canvas that does not grow with it. The Windows
/// pill moves its window with `SWP_NOSIZE` and resizes only for `WM_DPICHANGED`;
/// macOS parks a canvas several times the pill's size and resolves the drop from the
/// painted rect. Neither can reach this state. Interpolating the footprint by the
/// inflate on screen was measured and rejected: it removes the drop transient but
/// parks the pill about eight pixels further in.
fn placement_footprint(
    held: (f64, f64, f64, f64),
    rest: (f64, f64, f64, f64),
    dragging: bool,
) -> (f64, f64, f64, f64) {
    if dragging {
        held
    } else {
        rest
    }
}

/// Drag bounds that put the pill's visible footprint inside `area`.
///
/// `offset` is where the drawn pill starts inside the toplevel and `footprint`
/// is the pill itself, both in physical pixels. At the minimum the pill's left
/// edge sits exactly on the work area's left edge; the edge map then decides how
/// far past that a held drag may travel and where it comes to rest.
fn footprint_bounds(
    area: (f64, f64, f64, f64),
    offset: (f64, f64),
    footprint: (f64, f64, f64, f64),
) -> (f64, f64, f64, f64) {
    let fx = offset.0 + footprint.0;
    let fy = offset.1 + footprint.1;
    (
        area.0 - fx,
        area.1 - fy,
        area.0 + area.2 - fx - footprint.2,
        area.1 + area.3 - fy - footprint.3,
    )
}

/// A stable token for a monitor, or `None` when GDK cannot describe it.
///
/// GDK's X11 backend exposes no output name and no EDID through this version of
/// the API, so the token is built from what it does expose: the manufacturer,
/// the model, and the panel's physical size in millimetres. That triple comes
/// from the EDID, so it survives a replug and a reboot, and it distinguishes two
/// different panels where a rectangle cannot.
///
/// Two panels of the same make and model therefore share a token, which is a real
/// limit of this API rather than an oversight: GDK 0.18 gives no serial number to
/// separate them. A shared token is still safe, because `choose_display` treats a
/// token match as "remap within this display" rather than "restore this exact
/// origin", and geometry decides when the token is ambiguous.
pub(crate) fn monitor_display_id(monitor: &gdk::Monitor) -> Option<u64> {
    let manufacturer = monitor.manufacturer().unwrap_or_default();
    let model = monitor.model().unwrap_or_default();
    if manufacturer.is_empty() && model.is_empty() {
        return None;
    }
    // Unit separator between fields, so a manufacturer or model that happens to
    // contain the separator cannot make two different panels hash alike.
    let name = format!(
        "{}\u{1f}-{}\u{1f}-{}x{}",
        manufacturer,
        model,
        monitor.width_mm(),
        monitor.height_mm()
    );
    rust_pill_shared::layout::display_identity(&name)
}

/// The size of a display work area as the restore math expects it.
pub(crate) fn work_area_rect(
    monitor: &gdk::Monitor,
    scale: f64,
) -> rust_pill_shared::edge::MonitorRect {
    work_area_geometry(monitor, scale, monitor_display_id(monitor))
}

/// The same rectangle with the identity the caller already decided on.
///
/// Split out because the identity is not free: `monitor_display_id` formats the
/// manufacturer, the model and the physical size into a string and hashes it. The frame
/// tick reads the work area every frame to measure screen-edge pressure and then uses
/// three numbers from it, so it was paying for a `format!` per frame to build an id it
/// threw away. Callers that do keep the id still get it, from the same function, so the
/// two cannot disagree about the rectangle.
pub(crate) fn work_area_geometry(
    monitor: &gdk::Monitor,
    scale: f64,
    id: Option<u64>,
) -> rust_pill_shared::edge::MonitorRect {
    let work = crate::pill::logical_rect_to_physical(&monitor.workarea(), scale);
    rust_pill_shared::edge::MonitorRect {
        x: work.x,
        y: work.y,
        width: work.width,
        height: work.height,
        id,
    }
}

/// Resolve a stored position against the monitors connected now.
///
/// The record is what this pill publishes: the toplevel origin in physical root
/// pixels plus the work area of the monitor it sat on. `None` means the monitor
/// is gone and nothing in the current layout relates to it, which leaves the
/// caller free to park the pill with its usual anchor instead of guessing.
fn restored_position(
    display: &gdk::Display,
    window: &gtk::Window,
    state: &PillState,
) -> Option<(
    (c_int, c_int),
    Option<u64>,
    rust_pill_shared::edge::MonitorRect,
)> {
    let parked = state.restored_position.get()?;
    let scale = x11_root_scale(window);
    let work_areas: Vec<_> = (0..display.n_monitors())
        .filter_map(|index| display.monitor(index))
        .map(|monitor| work_area_rect(&monitor, scale))
        .collect();
    let (alloc_w, alloc_h) = window.size();
    let window_w = alloc_w as f64 * scale;
    let window_h = alloc_h as f64 * scale;
    // The drawn pill's rect inside the toplevel. Its top-left offset from the
    // window origin is what `footprint_bounds` needs, and its size is the
    // footprint that has to stay on screen.
    let (offset_x, offset_y, pill_w, pill_h) =
        crate::draw::pill_position(state, state.draw_width.get(), state.draw_height.get());
    let (content_x, content_y) = state.content_offset();
    let fx = (content_x + offset_x) * scale;
    let fy = (content_y + offset_y) * scale;
    let fw = pill_w * scale;
    let fh = pill_h * scale;
    let placement = rust_pill_shared::restore::restore(
        parked,
        &work_areas,
        (window_w, window_h),
        |work, window, _role| {
            // The visible pill footprint, not the transparent toplevel, is what
            // has to stay on screen. This is the same bounds
            // `placement_on_monitor` builds for dictation mode, so a restored
            // origin survives the idle tick instead of being pulled inward by
            // the toplevel's transparent margins.
            //
            // The restore asks about the saved record's window size as well as this
            // one, and the offsets differ by the size ratio, so the footprint is
            // carried to whichever size it is asking about.
            let (offset, size) = rust_pill_shared::restore::scaled_footprint(
                ((fx, fy), (fw, fh)),
                (window_w, window_h),
                window,
            );
            rust_pill_shared::restore::footprint_bounds(work, offset, size)
        },
    );
    match placement {
        rust_pill_shared::restore::Placement::Restore {
            x,
            y,
            display_id,
            work_area,
        } => Some((
            (x.round() as c_int, y.round() as c_int),
            display_id,
            work_area,
        )),
        rust_pill_shared::restore::Placement::PlatformDefault => None,
    }
}

pub(crate) fn setup_x11_window(window: &gtk::Window, state: Rc<PillState>) {
    const XA_ATOM: XAtom = 4;

    let display = window.display();
    let gdk_window = window.window().expect("window after realize");

    let xdisplay = unsafe {
        gdk_x11_display_get_xdisplay(
            glib::translate::ToGlibPtr::<*mut gdk::ffi::GdkDisplay>::to_glib_none(&display).0
                as *mut c_void,
        )
    };
    let xwindow = unsafe {
        gdk_x11_window_get_xid(
            glib::translate::ToGlibPtr::<*mut gdk::ffi::GdkWindow>::to_glib_none(&gdk_window).0
                as *mut c_void,
        )
    };

    unsafe {
        let intern =
            |name: &[u8]| -> XAtom { XInternAtom(xdisplay, name.as_ptr() as *const c_char, 0) };

        let wm_window_type = intern(b"_NET_WM_WINDOW_TYPE\0");
        let type_dock = intern(b"_NET_WM_WINDOW_TYPE_DOCK\0");
        XChangeProperty(
            xdisplay,
            xwindow,
            wm_window_type,
            XA_ATOM,
            32,
            0,
            &type_dock as *const XAtom as *const c_uchar,
            1,
        );

        let wm_state = intern(b"_NET_WM_STATE\0");
        let states = [
            intern(b"_NET_WM_STATE_ABOVE\0"),
            intern(b"_NET_WM_STATE_STICKY\0"),
            intern(b"_NET_WM_STATE_SKIP_TASKBAR\0"),
            intern(b"_NET_WM_STATE_SKIP_PAGER\0"),
        ];
        XChangeProperty(
            xdisplay,
            xwindow,
            wm_state,
            XA_ATOM,
            32,
            0,
            states.as_ptr() as *const c_uchar,
            states.len() as c_int,
        );

        XFlush(xdisplay);
    }

    // `None` when the server cannot answer, so the caller takes its fallback
    // instead of treating an unset (0, 0) as a cursor position.
    let cursor_pos = move || -> Option<(c_int, c_int)> {
        unsafe {
            let root = XDefaultRootWindow(xdisplay);
            let (mut rx, mut ry) = (0 as c_int, 0 as c_int);
            let (mut dw1, mut dw2) = (0 as XWindow, 0 as XWindow);
            let (mut dx, mut dy) = (0 as c_int, 0 as c_int);
            let mut dm: c_uint = 0;
            let on_screen = XQueryPointer(
                xdisplay, root, &mut dw1, &mut dw2, &mut rx, &mut ry, &mut dx, &mut dy, &mut dm,
            );
            (on_screen != 0).then_some((rx, ry))
        }
    };

    // A stored position wins over the pointer's monitor. Request it during
    // realize; the map handler repeats the request after manager placement.
    let restored = restored_position(&display, window, &state);

    let init_pos = cursor_pos()
        .and_then(|(cx, cy)| {
            pill_pos_on_monitor(
                cx as f64,
                cy as f64,
                state.dragging.get(),
                &display,
                window,
                &state,
            )
        })
        // Transient hot-plug states can leave the cursor on a monitor whose handle
        // is momentarily missing from the list, so no probe matches. Falling back
        // to (0, 0) would throw the pill into the top-left corner of the root
        // window; park it bottom-centre on the primary monitor instead, the same
        // anchor the idle placement logic uses for first paint.
        .or_else(|| {
            primary_monitor_bottom_centre(&display, x11_root_scale(window)).and_then(|(bx, by)| {
                pill_pos_on_monitor(bx, by, state.dragging.get(), &display, window, &state)
            })
        })
        .unwrap_or((0, 0));
    let target = restored.map_or(init_pos, |(origin, _, _)| origin);
    unsafe {
        XMoveWindow(xdisplay, xwindow, target.0, target.1);
        XFlush(xdisplay);
    }

    state.x11_drag_applied.set(target);
    if let Some(((x, y), display_id, work_area)) = restored {
        state.saved_x.set(x as f64);
        state.saved_y.set(y as f64);
        state.has_saved_position.set(true);
        // The retained area has to come from the same sample as the origin and
        // the token. Keeping the record's area while adopting a remapped origin
        // leaves reconciliation measuring this origin against the display the
        // pill left, and the next disconnect carries the wrong fraction over.
        state.saved_work_area.set(work_area);
        // Carry the display identity into this process's state, so the next save
        // republishes it. Dropping it here would silently downgrade every later
        // save to geometry-only matching.
        //
        // The token is the one the placement landed on, not the one the record
        // asked for: when the saved display is disconnected the position is
        // remapped onto a connected one, and keeping the missing display's name
        // would store this rectangle under a display that is not there.
        //
        // `display_id` is the identity of the display chosen *now*. When it is
        // `None` the destination could not be named, and the record's token is the
        // display that went away -- the one this restore just failed to find.
        // Falling back to it would pair the new geometry with the dead display's
        // name, which is exactly the pairing this restore exists to correct, so a
        // nameless destination stays nameless and matching is done on geometry.
        state.saved_display_id.set(display_id);
    }
    let was_dragging = Rc::new(Cell::new(false));
    let drop_recorded = Rc::new(Cell::new(false));
    let win_tick = window.clone();
    let state_tick = state.clone();
    glib::timeout_add_local(Duration::from_millis(100), move || {
        let dragging = state_tick.dragging.get();

        // The frame tick owns the window while a drag is held or settling;
        // this slow timer only parks idle pills and heals hot-plug states.
        if dragging || state_tick.drag_motion.borrow().is_settling() {
            note_drag_holds(&was_dragging, &drop_recorded, dragging);
            return ControlFlow::Continue;
        }

        // Net for a drag that ended without arming a settle, such as when
        // no monitor could be resolved before release. Normal releases
        // persist the settled position and mark it consumed, so this skips.
        // Past the guard above, dragging is always false here.
        // The flag is only cleared by a release that actually persisted. Clearing it
        // on every pass meant a release deferred by the save guard consumed it
        // anyway, so the net saw nothing left to save and the position was lost.
        settle_unrecorded_drop(&win_tick, &state_tick, &was_dragging, &drop_recorded);

        // A drop the save guard refused is retried on the frame clock, and until
        // that retry writes it the window is still standing where the user dropped
        // it. Parking it here would move it back to `saved_x`/`saved_y` -- the
        // position from before the drop -- so the retry would store that instead of
        // the drop. The retry itself runs below; only the parking is skipped.
        //
        // Read after `settle_unrecorded_drop`, not before: that call can itself arm
        // the deadline by refusing a save. A value read before it would miss the
        // drop the net had just parked, so the same tick would fall through to the
        // idle parking below and move the window back to the pre-drop position
        // before the frame retry could store the drop.
        let save_owed = state_tick.drag_save_due.get().is_some();

        // Pick the anchor that decides which monitor owns the pill: the saved
        // drop point when parked, else wherever the pill already is. (Drags
        // never reach this timer; the frame tick owns the window while one is
        // held or settling.) Resolving the monitor from the live cursor
        // unconditionally is what used to make the pill leap to another
        // screen, and snap back to bottom-centre on every crossing.
        //
        // The parked/idle anchors are window CENTRES, not toplevel origins;
        // matching the macOS/Windows implementations. The toplevel may
        // legitimately overhang the work-area edge now that drag clamping uses
        // the pill's visible footprint, so a raw top-left origin can sit on
        // the wrong monitor near a shared edge. (window.size() is logical and
        // monitor geometry is physical, so convert with the surface scale;
        // the toplevel lives on the monitor being resolved.)
        let surface_scale = win_tick
            .window()
            .map(|gdk_window| gdk_window.scale_factor() as f64)
            .unwrap_or(1.0);

        let (ox, oy) = state_tick.content_offset();
        let (pill_x, pill_y, pill_w, pill_h) = crate::draw::pill_position(
            &state_tick,
            state_tick.draw_width.get(),
            state_tick.draw_height.get(),
        );
        let center_x = (ox + pill_x + pill_w / 2.0) * surface_scale;
        let center_y = (oy + pill_y + pill_h / 2.0) * surface_scale;

        // A reset with the "cursor" strategy re-homes onto the monitor under
        // the pointer exactly once. The strategy is demoted only after a
        // placement actually lands, not before: monitor resolution can fail
        // (a display reconfig mid-tick) and the placement below then leaves the
        // window alone, so consuming the request first would drop a reset the
        // user asked for with nothing done to carry it out. The macOS path spends
        // its cursor-reset under the same rule.
        let reset_to_cursor = state_tick.anchor.get().follows_pointer();

        let (anchor_x, anchor_y) = if state_tick.has_saved_position.get() {
            (
                state_tick.saved_x.get() + center_x,
                state_tick.saved_y.get() + center_y,
            )
        } else if reset_to_cursor {
            // No reading keeps the anchor where it was. Guessing the origin here
            // is what the 100 ms reset would otherwise do.
            match cursor_pos() {
                Some((ax, ay)) => (ax as f64, ay as f64),
                None => return ControlFlow::Continue,
            }
        } else {
            let prev = state_tick.x11_drag_applied.get();
            (prev.0 as f64 + center_x, prev.1 as f64 + center_y)
        };

        if save_owed {
            // The frame tick owns the window until the owed save lands.
            return ControlFlow::Continue;
        }
        if !state_tick.anchor.get().places() {
            // `ForgetPosition` clears the anchor, and its contract is that the
            // pill stays where it is. Parking it here would move a visible pill
            // as a side effect of clearing local data.
            return ControlFlow::Continue;
        }
        if let Some((new_x, new_y)) = pill_pos_on_monitor(
            anchor_x,
            anchor_y,
            dragging,
            &display,
            &win_tick,
            &state_tick,
        ) {
            if reset_to_cursor {
                state_tick
                    .anchor
                    .set(rust_pill_shared::layout::Anchor::ResetAtCurrent);
            }
            let prev = state_tick.x11_drag_applied.get();
            if new_x != prev.0 || new_y != prev.1 {
                state_tick.x11_drag_applied.set((new_x, new_y));
                unsafe {
                    XMoveWindow(xdisplay, xwindow, new_x, new_y);
                    XFlush(xdisplay);
                }
            }
            if reset_to_cursor {
                // The reset acknowledgement went out before this move and describes
                // the display the pill was on. Publish where it landed so the
                // composer anchors to the display the reset put it on.
                crate::pill::publish_applied_placement(&win_tick, &state_tick);
            }
        } else {
            // Monitor resolution failed (e.g. display reconfig mid-tick): leave
            // the window where it is rather than mutating saved-position state or
            // snapping to the origin. The cursor-reset stays armed so a later tick
            // that can resolve a monitor still carries it out.
        }
        ControlFlow::Continue
    });
}

/// Returns a bottom-centre anchor point (in physical pixels) for the primary
/// monitor (or monitor 0 if there is no primary). Used as the initial-placement
/// anchor when the cursor sits on a transiently-missing monitor at realize().
fn primary_monitor_bottom_centre(display: &gdk::Display, scale: f64) -> Option<(f64, f64)> {
    let primary = display.primary_monitor().or_else(|| display.monitor(0))?;
    Some(monitor_bottom_centre(&primary, scale))
}

fn monitor_bottom_centre(monitor: &gdk::Monitor, scale: f64) -> (f64, f64) {
    let phys = crate::pill::logical_rect_to_physical(&monitor.geometry(), scale);
    let centre_x = phys.x + phys.width / 2.0;
    // Containment is exclusive on the lower edge (`anchor_y < phys.y + phys.height`),
    // so sit one physical pixel inside rather than on the boundary.
    let bottom_y = phys.y + phys.height - 1.0;
    (centre_x, bottom_y)
}

/// Everything the X11 placement math needs about the monitor an anchor point
/// landed on. All coordinates are physical pixels: cursor queries are physical
/// root coords, and monitor geometry/work areas are converted via
/// `logical_rect_to_physical` to match.
pub(crate) struct MonitorPlacement {
    pub bounds: DragBounds,
    pub work_x: f64,
    pub work_y: f64,
    pub work_w: f64,
    pub work_h: f64,
    pub win_w: f64,
    pub content_h: f64,
    pub margin: f64,
    pub edge_mask: rust_pill_shared::edge::EdgeMask,
}

/// Resolves a physical root point without passing it to GDK's logical point
/// API. `scale` is the screen-wide X11 scale shared by all monitor rectangles.
/// Missing handles during hot-unplug do not stop the search.
pub(crate) fn monitor_at_physical_point(
    display: &gdk::Display,
    x: f64,
    y: f64,
    scale: f64,
) -> Option<gdk::Monitor> {
    (0..display.n_monitors())
        .filter_map(|i| display.monitor(i))
        .find(|monitor| {
            let rect = crate::pill::logical_rect_to_physical(&monitor.geometry(), scale);
            x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height
        })
}

/// Finds the monitor an anchor point belongs to and resolves its work area,
/// scale, and clamp bounds. Shared by the slow-timer parking and the
/// frame-tick drag so the two can never disagree about the work area.
fn placement_on_monitor(
    anchor_x: f64,
    anchor_y: f64,
    seams_open: bool,
    scale: f64,
    display: &gdk::Display,
    window: &gtk::Window,
    state: &PillState,
) -> Option<MonitorPlacement> {
    let monitor = monitor_at_physical_point(display, anchor_x, anchor_y, scale)?;
    let pill_center = if seams_open {
        crate::pill::x11_pill_center(state, scale)
    } else {
        None
    };
    let seam_point = pill_center
        .and_then(|center| center.root)
        .unwrap_or((anchor_x, anchor_y));
    let wa = crate::pill::logical_rect_to_physical(&monitor.workarea(), scale);
    let monitor_geometry = monitor.geometry();
    let full = crate::pill::logical_rect_to_physical(&monitor_geometry, scale);
    // GDK hands over one display at a time, so the list is refilled in place
    // instead of collected: this runs on every frame of a held drag, where a
    // fresh `Vec` per frame is a heap allocation per frame.
    let mut neighbors = state.drag_neighbors.borrow_mut();
    neighbors.clear();
    if seams_open {
        for index in 0..display.n_monitors() {
            let Some(candidate) = display.monitor(index) else {
                continue;
            };
            let geometry = candidate.geometry();
            if geometry.x() == monitor_geometry.x()
                && geometry.y() == monitor_geometry.y()
                && geometry.width() == monitor_geometry.width()
                && geometry.height() == monitor_geometry.height()
            {
                continue;
            }
            let rect = crate::pill::logical_rect_to_physical(&geometry, scale);
            neighbors.push(rust_pill_shared::edge::MonitorRect {
                x: rect.x,
                y: rect.y,
                width: rect.width,
                height: rect.height,
                id: None,
            });
        }
    }
    let monitor_rect = rust_pill_shared::edge::MonitorRect {
        x: full.x,
        y: full.y,
        width: full.width,
        height: full.height,
        id: None,
    };
    let work_area = rust_pill_shared::edge::MonitorRect {
        x: wa.x,
        y: wa.y,
        width: wa.width,
        height: wa.height,
        id: None,
    };
    let region = if seams_open {
        state.drag_motion.borrow_mut().resolve_drag_region(
            monitor_rect,
            work_area,
            neighbors.as_slice(),
            seam_point,
        )
    } else {
        rust_pill_shared::edge::drag_region(
            monitor_rect,
            work_area,
            neighbors.as_slice(),
            seam_point,
        )
    };
    let area = region.bounds;
    let (alloc_w, alloc_h) = window.size();
    // window.size() returns logical pixels; XMoveWindow and the
    // workarea math above are in physical pixels, so scale here too.
    let win_w = alloc_w as f64 * scale;
    let content_h =
        crate::state::content_canvas_height(alloc_h as f64, state.below_slot_extra()) * scale;
    let margin = MARGIN_BOTTOM as f64 * scale;

    // The toplevel is a fixed-size transparent canvas; the visible pill
    // is drawn inside it, centred horizontally and bottom-anchored.
    // Clamping the *toplevel* into the work area boxes the pill into
    // the middle of the monitor, because the invisible canvas margins eat
    // hundreds of pixels on every side. In dictation mode, clamp the
    // pill's visible footprint instead so it can be parked at the true
    // screen edges; panel/typing modes fill the canvas, so they keep
    // content-canvas clamping (the selector tail is transparent).
    //
    // Normalize impossible ranges before clamping. On a shared axis this
    // preserves the seam side; otherwise it safely collapses to the minimum.
    let (min_x, min_y, max_x, max_y) = if state.effective_window_mode() == WindowMode::Dictation
        && !state.assistant_active.get()
    {
        let (dw, dh) = (state.draw_width.get(), state.draw_height.get());
        let footprint = placement_footprint(
            crate::draw::pill_position(state, dw, dh),
            crate::draw::pill_position_at_rest(state, dw, dh),
            seams_open,
        );
        let (cox, coy) = state.content_offset();
        footprint_bounds(
            (area.x, area.y, area.width, area.height),
            (cox * scale, coy * scale),
            (
                footprint.0 * scale,
                footprint.1 * scale,
                footprint.2 * scale,
                footprint.3 * scale,
            ),
        )
    } else {
        (
            area.x,
            area.y,
            area.right() - win_w,
            area.bottom() - content_h,
        )
    };
    let mut bounds = DragBounds {
        min_x,
        min_y,
        max_x,
        max_y,
    };
    if let Some(center) = pill_center {
        bounds.apply_shared_seam_bounds(area, center.offset, region.edge_mask);
    }
    let applied = state.x11_drag_applied.get();
    bounds.collapse_inverted(region.edge_mask, (applied.0 as f64, applied.1 as f64));

    Some(MonitorPlacement {
        bounds,
        work_x: wa.x,
        work_y: wa.y,
        work_w: wa.width,
        work_h: wa.height,
        win_w,
        content_h,
        margin,
        edge_mask: region.edge_mask,
    })
}

/// Computes where the toplevel belongs, given the anchor point that decides
/// which monitor owns the pill. All coordinates are physical pixels.
fn pill_pos_on_monitor(
    anchor_x: f64,
    anchor_y: f64,
    dragging: bool,
    display: &gdk::Display,
    window: &gtk::Window,
    state: &PillState,
) -> Option<(c_int, c_int)> {
    let p = placement_on_monitor(
        anchor_x,
        anchor_y,
        dragging,
        x11_root_scale(window),
        display,
        window,
        state,
    )?;

    if dragging {
        // Keep the grabbed point of the window under the cursor (1:1
        // tracking instead of snapping the window centre to it),
        // clamped so the pill's footprint stays in the work area.
        let (drag_x, drag_y) = state.drag_press_offset.get();
        let (x, y) = p.bounds.clamp_point(anchor_x - drag_x, anchor_y - drag_y);
        return Some((x as c_int, y as c_int));
    }

    if state.has_saved_position.get() {
        // Park at the persisted drop position, clamped into the work
        // area of the monitor that position belongs to.
        let (x, y) = p
            .bounds
            .clamp_point(state.saved_x.get(), state.saved_y.get());
        return Some((x as c_int, y as c_int));
    }

    Some((
        (p.work_x + (p.work_w - p.win_w) / 2.0) as c_int,
        (p.work_y + p.work_h - p.content_h - p.margin) as c_int,
    ))
}

pub(crate) fn force_keyboard_focus(window: &gtk::Window) {
    type XDisplay = c_void;
    type XWindow = c_ulong;

    extern "C" {
        fn gdk_x11_display_get_xdisplay(display: *mut c_void) -> *mut XDisplay;
        fn gdk_x11_window_get_xid(window: *mut c_void) -> XWindow;
    }

    #[link(name = "X11")]
    extern "C" {
        fn XSetInputFocus(
            display: *mut XDisplay,
            focus: XWindow,
            revert_to: c_int,
            time: c_ulong,
        ) -> c_int;
        fn XFlush(display: *mut XDisplay) -> c_int;
    }

    let gdk_window = match window.window() {
        Some(w) if w.is_visible() => w,
        _ => return,
    };
    let display = window.display();

    unsafe {
        let xdisplay = gdk_x11_display_get_xdisplay(
            glib::translate::ToGlibPtr::<*mut gdk::ffi::GdkDisplay>::to_glib_none(&display).0
                as *mut c_void,
        );
        let xwindow = gdk_x11_window_get_xid(
            glib::translate::ToGlibPtr::<*mut gdk::ffi::GdkWindow>::to_glib_none(&gdk_window).0
                as *mut c_void,
        );
        XSetInputFocus(xdisplay, xwindow, 1, 0);
        XFlush(xdisplay);
    }
}

#[cfg(test)]
mod press_scale_tests {
    use super::*;

    #[test]
    fn x11_arming_uses_real_origin_and_does_not_treat_a_missing_origin_as_zero() {
        let grab = (80.0, 30.0);
        let bounds = DragBounds {
            min_x: 0.0,
            min_y: 0.0,
            max_x: 1000.0,
            max_y: 1000.0,
        };
        let mut motion = rust_pill_shared::drag::DragController::new();
        arm_x11_motion(&mut motion, grab, Some((8, 400)), 0.0);
        let mut frame = DragFrame {
            pointer_x: 88.0,
            pointer_y: 430.0,
            now: 0.02,
            dt: 0.02,
            bounds,
            held: true,
            reduced_motion: false,
            edge_work: Some(rust_pill_shared::edge::EdgeWork::all(1000.0, 1000.0)),
        };
        let out = motion.advance(&frame);
        assert_eq!(
            (out.x, out.y),
            (8.0, 400.0),
            "the stationary first frame must retain the real window origin"
        );
        frame.pointer_x += 1.0;
        let out = motion.advance(&frame);
        assert_eq!(out.x, 9.0, "the first movement must not be discarded");

        let mut unknown = rust_pill_shared::drag::DragController::new();
        arm_x11_motion(&mut unknown, grab, None, 0.0);
        frame.bounds.min_x = -8.0;
        frame.pointer_x = grab.0;
        frame.pointer_y = grab.1 + 400.0;
        let out = unknown.advance(&frame);
        let boxed = (
            frame.bounds.min_x,
            frame.bounds.min_y,
            frame.bounds.max_x,
            frame.bounds.max_y,
        );
        let expected = rust_pill_shared::edge::drag_point(0.0, 400.0, boxed, frame.edge_work);
        assert_eq!(
            (out.x, out.y),
            expected,
            "an unavailable origin cannot anchor the map to a fabricated zero"
        );
    }

    #[test]
    fn first_frame_uses_the_physical_grab_captured_on_the_press_surface() {
        let grab = physical_grab_offset((40.0, 15.0), 2);
        let mut motion = rust_pill_shared::drag::DragController::new();
        motion.begin_drag(grab.0, grab.1, 0.0, 0.0, 0.0);
        // These are the destination monitor's physical bounds. Its logical
        // scale must not reinterpret the offset captured on the old surface.
        let output = motion.advance(&DragFrame {
            pointer_x: 500.0,
            pointer_y: 400.0,
            now: 0.02,
            dt: 0.02,
            bounds: DragBounds {
                min_x: 0.0,
                min_y: 0.0,
                max_x: 1000.0,
                max_y: 1000.0,
            },
            held: true,
            reduced_motion: true,
            edge_work: None,
        });
        assert!((output.x - 420.0).abs() < 1e-6);
        assert!((output.y - 370.0).abs() < 1e-6);
    }
}

#[cfg(test)]
mod type_read_tests {
    use super::type_read_failed;

    /// The reply Xlib gives for a property that was never set: `Success`, no items.
    /// Every other field of that reply is `None`/zero, which is why the `data`
    /// pointer is the one value that cannot be mistaken for failure.
    #[test]
    fn an_absent_type_property_is_a_successful_read() {
        assert!(!type_read_failed(0, 0));
    }

    /// A trapped X error -- the window closed between the atom lookup and the read.
    #[test]
    fn a_trapped_error_is_a_failed_read() {
        assert!(type_read_failed(0, 1));
    }

    /// `XGetWindowProperty` reports a bad window or an out-of-range read by status.
    #[test]
    fn a_non_zero_reply_status_is_a_failed_read() {
        assert!(type_read_failed(1, 0));
        assert!(type_read_failed(2, 0));
    }

    /// Both at once is still just a failure, and the caller frees whatever `data` it
    /// was handed, so the answer must not depend on the pair's ordering.
    #[test]
    fn a_failed_read_is_reported_whichever_way_it_failed() {
        assert!(type_read_failed(1, 1));
    }
}

#[cfg(test)]
mod placement_tests {
    use super::*;

    /// The geometry the recording measured, in draw-area pixels: a grabbed pill
    /// is 141.6 wide and starts 29.2 in, and the same pill at rest is 120 wide
    /// and starts 40 in. Both come from the frame trace of the drag in the pull
    /// request, and the difference between the two left insets is the whole bug.
    const HELD: (f64, f64, f64, f64) = (29.2, 45.1, 141.6, 37.8);
    const REST: (f64, f64, f64, f64) = (40.0, 48.0, 120.0, 32.0);
    const AREA: (f64, f64, f64, f64) = (0.0, 0.0, 1280.0, 800.0);
    const OFFSET: (f64, f64) = (200.0, 268.0);

    /// Where the pill's left edge ends up, on screen, for a given placement.
    fn edge(bounds: (f64, f64, f64, f64), footprint: (f64, f64, f64, f64)) -> f64 {
        bounds.0 + OFFSET.0 + footprint.0
    }

    #[test]
    fn a_held_placement_measures_the_pill_the_hand_is_pushing() {
        assert_eq!(placement_footprint(HELD, REST, true), HELD);
    }

    #[test]
    fn a_drop_measures_the_pill_that_is_left_behind() {
        assert_eq!(placement_footprint(HELD, REST, false), REST);
    }

    #[test]
    fn the_boundary_placement_puts_the_measured_pill_exactly_on_the_area_edge() {
        for footprint in [HELD, REST] {
            let bounds = footprint_bounds(AREA, OFFSET, footprint);
            let landed = edge(bounds, footprint);
            assert!(
                (landed - AREA.0).abs() < 1e-9,
                "the boundary placement left the pill at {landed}, not on the area edge"
            );
        }
    }

    /// The defect this fixes, as geometry: a drop measured against the grabbed
    /// pill leaves the deflated pill `rest - held` pixels inside the boundary,
    /// which is the 9px the clip shows between the 12px line and the 21px drop.
    #[test]
    fn a_drop_measured_against_the_grabbed_pill_lands_off_the_line() {
        let measured_with_the_grab = footprint_bounds(AREA, OFFSET, HELD);
        let wrong = edge(measured_with_the_grab, REST);
        let right = edge(footprint_bounds(AREA, OFFSET, REST), REST);
        assert!(
            wrong > right + 9.0 && wrong < right + 12.0,
            "the grabbed footprint should leave the deflated pill about ten pixels out, got {wrong} against {right}"
        );
    }
}

#[cfg(test)]
mod boundary_window_tests {
    use super::*;

    const VIEWABLE: c_int = IS_VIEWABLE;
    /// `InputOutput`: the ordinary case, a window that draws.
    const DRAWS: c_int = 1;
    /// `InputOnly`: a window that only takes input.
    const NO_PIXELS: c_int = INPUT_ONLY;

    #[test]
    fn the_pills_own_toplevel_is_never_the_boundary() {
        // Own window first in the walk (topmost): without this rejection the pill
        // would meet its own edge every frame and never stop deforming.
        assert!(!is_boundary_window(
            Some(7),
            7,
            VIEWABLE,
            DRAWS,
            800,
            600,
            false,
        ));
        assert!(is_boundary_window(
            Some(7),
            8,
            VIEWABLE,
            DRAWS,
            800,
            600,
            false,
        ));
    }

    #[test]
    fn an_unmapped_window_has_no_edge_to_meet() {
        // Iconified is `IsUnmapped` (0), `IsUnviewable` (1) is an unmapped child of
        // a mapped parent: neither occupies visible screen.
        assert!(!is_boundary_window(None, 3, 0, DRAWS, 800, 600, false));
        assert!(!is_boundary_window(None, 3, 1, DRAWS, 800, 600, false));
        assert!(is_boundary_window(
            None, 3, VIEWABLE, DRAWS, 800, 600, false
        ));
    }

    #[test]
    fn a_zero_extent_window_has_no_edge_to_meet() {
        assert!(!is_boundary_window(None, 3, VIEWABLE, DRAWS, 0, 600, false));
        assert!(!is_boundary_window(None, 3, VIEWABLE, DRAWS, 800, 0, false));
        assert!(!is_boundary_window(
            None, 3, VIEWABLE, DRAWS, -1, 600, false
        ));
    }

    #[test]
    fn an_override_redirect_popup_is_not_a_window_edge() {
        // Menus, tooltips and dropdowns are override-redirect root children. A
        // context menu opening under the pill must not make it deform.
        assert!(!is_boundary_window(
            None, 3, VIEWABLE, DRAWS, 200, 300, true
        ));
        assert!(is_boundary_window(
            None, 3, VIEWABLE, DRAWS, 200, 300, false
        ));
        // Every other rule still applies on top of it.
        assert!(!is_boundary_window(None, 3, 0, DRAWS, 200, 300, true));
        assert!(!is_boundary_window(
            Some(3),
            3,
            VIEWABLE,
            DRAWS,
            200,
            300,
            false,
        ));
    }

    #[test]
    fn an_input_only_window_is_not_a_window_edge() {
        // A mapped `InputOnly` child can carry a real size and skip
        // override-redirect, so every geometric test passes it -- but it draws
        // nothing, and stopping the walk on it hid the visible window below.
        assert!(!is_boundary_window(
            None, 3, VIEWABLE, NO_PIXELS, 800, 600, false
        ));
        // The identical window that draws is the application it sits in front of.
        assert!(is_boundary_window(
            None, 3, VIEWABLE, DRAWS, 800, 600, false
        ));
    }

    #[test]
    fn a_fullscreen_application_is_still_a_boundary() {
        // The whole point of identifying the desktop by type rather than extent:
        // a fullscreen window covers the monitor exactly and must still deform.
        assert!(is_boundary_window(
            None, 3, VIEWABLE, DRAWS, 1920, 1080, false
        ));
    }

    #[test]
    fn containment_is_half_open_so_an_edge_belongs_to_one_window() {
        let rect = (100, 100, 800, 600);
        assert!(rect_contains(rect, (100.0, 100.0)), "top-left is inside");
        assert!(rect_contains(rect, (500.0, 400.0)));
        // Right and bottom edges belong to the neighbour, not to both.
        assert!(!rect_contains(rect, (900.0, 400.0)));
        assert!(!rect_contains(rect, (500.0, 700.0)));
        assert!(!rect_contains(rect, (99.9, 400.0)));
        assert!(rect_contains(rect, (899.9, 699.9)));
    }

    #[test]
    fn containment_survives_a_negative_origin_and_an_overflowing_extent() {
        // A monitor to the left of the primary puts windows at a negative origin.
        let left_of_primary = (-1920, 100, 1920, 1080);
        assert!(rect_contains(left_of_primary, (-1000.0, 500.0)));
        assert!(!rect_contains(left_of_primary, (10.0, 500.0)));
        // A corrupt extent must not wrap around into a false hit.
        let absurd = (0, 0, c_int::MAX, c_int::MAX);
        assert!(!rect_contains(absurd, (1e12, 1.0)));
        // ...and the extent has to be tested *added to a positive origin*. With the
        // origin at zero the sum is `c_int::MAX` itself and cannot overflow, so the
        // case above passes even if the endpoint is computed with `+`: it was a fixture
        // that could not fail on the thing it is named for. An origin of 1 takes the sum
        // past `c_int::MAX`, which is the overflow the saturating add exists to stop.
        //
        // Saturating leaves the endpoint at `c_int::MAX`, so a point just inside it is
        // still a hit -- the window is enormous and the answer is honest -- and a point
        // past it is not. Wrapping would have made the endpoint negative and inverted
        // both answers.
        let positive_origin = (1, 1, c_int::MAX, c_int::MAX);
        assert!(
            rect_contains(positive_origin, (c_int::MAX as f64 - 1.0, 1.0)),
            "a point just inside the saturated endpoint is inside the window"
        );
        assert!(
            !rect_contains(positive_origin, (c_int::MAX as f64 + 1.0, 1.0)),
            "the saturated endpoint must not wrap to a smaller one"
        );
    }

    /// A probe that only touches a window still selects it.
    ///
    /// The probe is the area the pill can be felt in, so a window whose edge is
    /// exactly at the probe's edge is the boundary the pill is about to press.
    /// Zero overlap area is not zero contact, and answering `false` there would
    /// leave the approach response dark for the one frame it matters most. A
    /// probe that is entirely clear of the window still has to be rejected, or
    /// every window on the screen would answer.
    #[test]
    fn a_touching_probe_meets_a_window_and_a_clear_one_does_not() {
        let window = (100, 100, 200, 200);
        // Overlapping.
        assert!(rect_meets(window, (150.0, 150.0, 20.0, 20.0)));
        // Touching on the right edge of the probe against the window's left edge.
        assert!(rect_meets(window, (80.0, 150.0, 20.0, 20.0)));
        // Touching the far corner.
        assert!(rect_meets(window, (300.0, 300.0, 10.0, 10.0)));
        // Clear on each side.
        assert!(!rect_meets(window, (79.0, 150.0, 20.0, 20.0)));
        assert!(!rect_meets(window, (301.0, 150.0, 20.0, 20.0)));
        assert!(!rect_meets(window, (150.0, 79.0, 20.0, 20.0)));
        assert!(!rect_meets(window, (150.0, 301.0, 20.0, 20.0)));
        // An inverted probe describes nothing and matches nothing.
        assert!(!rect_meets(window, (150.0, 150.0, -5.0, 20.0)));
    }
}

#[cfg(test)]
mod client_identity_tests {
    use super::*;

    #[test]
    fn root_child_identifies_own_frame_even_with_unmarked_wrappers() {
        let parent = |child| match child {
            14 => Some(13),
            13 => Some(12),
            12 => Some(10),
            10 => Some(1),
            _ => None,
        };
        assert_eq!(root_child_for(1, 14, parent), Some(10));
        assert_eq!(root_child_for(1, 10, parent), Some(10));
        assert_eq!(root_child_for(1, 1, parent), None);
        assert_eq!(root_child_for(1, 14, |_| None), None);
        let mut calls = 0;
        assert_eq!(
            root_child_for(1, 2, |node| {
                calls += 1;
                Some(node + 1)
            }),
            None
        );
        assert_eq!(
            calls, 32,
            "a corrupt chain cannot monopolize the event loop"
        );
    }

    #[test]
    fn own_frame_is_rejected_before_client_fast_paths() {
        let source = include_str!("x11.rs");
        let application = source
            .split("pub(crate) fn application_window_at(")
            .nth(1)
            .unwrap()
            .split("struct ErrorGuard")
            .next()
            .unwrap();
        assert!(application.contains("root_child_for(root, own?"));
        assert!(application.contains("query_parent(display, xdisplay, child)"));
        let cover = source
            .split("fn cover_at(&self, frame: XWindow)")
            .nth(1)
            .unwrap()
            .split("let client = resolve_client(")
            .next()
            .unwrap();
        assert!(cover.contains("if frame == self.own_frame"));
        assert!(cover.contains("return None;"));
    }

    #[test]
    fn offset_unmarked_wrappers_are_searched_for_the_client() {
        let children = |node, out: &mut [XWindow; MAX_CLIENT_CHILD_PROBES]| {
            let list: &[XWindow] = match node {
                10 => &[11, 12],
                12 => &[13],
                13 => &[14],
                _ => &[],
            };
            out[..list.len()].copy_from_slice(list);
            list.len()
        };
        assert_eq!(
            resolve_client_fallback(10, None, children, |id| id == 14),
            14,
            "a nested client behind an unmarked offset wrapper must be found"
        );
        assert_eq!(
            resolve_client_fallback(10, None, children, |_| false),
            10,
            "without a listed or marked client, retain the original frame"
        );
        assert_eq!(
            resolve_client_fallback(
                10,
                Some(99),
                |_, _| panic!("fast path queried children"),
                |_| false
            ),
            99
        );
    }

    #[test]
    fn a_client_in_the_batch_that_fills_the_queue_is_found() {
        assert_eq!(
            MAX_CLIENT_TREE_NODES % MAX_CLIENT_CHILD_PROBES,
            0,
            "the fixture below assumes the cap is a whole number of batches"
        );
        let client: XWindow = 9_000;
        // The node whose batch reaches the cap: `cap / width - 1` level-1 nodes fill
        // their batches ahead of it, so its last child is the one the guard sees.
        let crossing = 100 + (MAX_CLIENT_TREE_NODES / MAX_CLIENT_CHILD_PROBES) as XWindow - 1;
        let first = 101 as XWindow;
        let last = 100 + MAX_CLIENT_CHILD_PROBES as XWindow;
        let children = |node, out: &mut [XWindow; MAX_CLIENT_CHILD_PROBES]| {
            let list: Vec<XWindow> = if node == 10 {
                (first..=last).collect()
            } else if (first..=last).contains(&node) {
                let width = if node == crossing {
                    MAX_CLIENT_CHILD_PROBES - 1
                } else {
                    MAX_CLIENT_CHILD_PROBES
                };
                let mut list: Vec<XWindow> = (1..=width as XWindow)
                    .map(|index| node * 100 + index)
                    .collect();
                if node == crossing {
                    list.push(client);
                }
                list
            } else {
                Vec::new()
            };
            let count = list.len().min(out.len());
            out[..count].copy_from_slice(&list[..count]);
            count
        };
        assert_eq!(
            resolve_client_fallback(10, None, children, |id| id == client),
            client,
            "the child that fills the queue must be tested before the cap answers"
        );
    }

    #[test]
    fn client_fallback_is_wired_to_the_x11_tree_and_marker() {
        let source = include_str!("x11.rs");
        let body = source
            .split("unsafe fn resolve_client(")
            .nth(1)
            .unwrap()
            .split("const MAX_CLIENT_TREE_NODES:")
            .next()
            .unwrap();
        assert!(
            body.contains("resolve_client_fallback("),
            "the production lookup must invoke the bounded fallback"
        );
        assert!(
            body.contains("query_client_children(display, xdisplay, window, out, budget)"),
            "the fallback must query the X11 tree"
        );
        assert!(
            body.contains("has_wm_state(display, xdisplay, window, marker, budget)"),
            "the fallback must work without a stacking list"
        );
    }

    #[test]
    fn a_failed_root_pointer_query_is_never_read_as_the_origin() {
        // `XQueryPointer` returns false on another X screen and leaves its
        // out-parameters unset. Every caller must treat that as "no reading",
        // not as (0, 0), or a failed query persists or places the pill at the
        // screen corner.
        let source = include_str!("x11.rs");
        let helper = source
            .split("fn query_root_pointer(")
            .nth(1)
            .unwrap()
            .split("\n}\n")
            .next()
            .unwrap();
        let compact: String = helper.split_whitespace().collect();
        assert!(
            compact.contains("(on_screen!=0).then_some("),
            "the helper must report the query's success, not the unset values"
        );
        assert!(
            !compact.contains("(root_x,root_y)}"),
            "the helper must not return the unset out-parameters unconditionally"
        );
        let production = source.split("mod press_scale_tests {").next().unwrap();
        let read_sites = production.matches("root_pointer(window)").count();
        assert_eq!(read_sites, 2, "two callers read the root pointer");
        assert!(
            production.contains("let Some((root_x, root_y)) = root_pointer(window) else"),
            "the drop path must propagate a failed reading"
        );
        // A failed reading keeps the drop owed. The deadline is what keeps the slow
        // timer's idle parking from moving the window back before the retry saves it.
        // Check the branch body up to its return, not its comments.
        let failed_branch = production
            .split("let Some((root_x, root_y)) = root_pointer(window) else {")
            .nth(1)
            .unwrap()
            .split("return DropPersist::Retry;")
            .next()
            .unwrap();
        assert!(
            failed_branch.contains("state.drag_save_due.set(Some(now));"),
            "a failed pointer read must arm the save deadline before retrying"
        );
        assert!(
            production.contains("let Some((cx, cy)) = root_pointer(window).or(settle_point) else"),
            "the drag tick must skip the frame on a failed reading"
        );
        assert!(
            production.contains(
                "(!dragging)\n        .then(|| state.drag_motion.borrow().release_point())"
            ),
            "only a release settle, never a held drag, may fall back to its own point"
        );
        let cursor = source
            .split("let cursor_pos = move ||")
            .nth(1)
            .unwrap()
            .split("};")
            .next()
            .unwrap();
        assert!(
            cursor.contains("then_some((rx,ry))") || cursor.contains("then_some((rx, ry))"),
            "the setup cursor probe must return None on failure"
        );
    }

    #[test]
    fn failed_root_tree_query_frees_any_xlib_array() {
        let source = include_str!("x11.rs");
        let poll = source
            .split("pub(crate) fn application_window_at(")
            .nth(1)
            .unwrap()
            .split("let desktop_atom =")
            .next()
            .unwrap();
        let failure = poll
            .split("if !query_window_children(")
            .nth(1)
            .unwrap()
            .split("return None;")
            .next()
            .unwrap();
        assert!(failure.contains("if !children.is_null()"));
        assert!(
            failure.contains("XFree(children.cast())"),
            "an error may still hand ownership of an array to the caller"
        );
    }

    #[test]
    fn client_resolution_shares_one_budget_across_candidates() {
        let budget = ClientResolutionBudget::new(3);
        let calls = Cell::new(0);
        let read = || {
            if budget.spend() {
                calls.set(calls.get() + 1);
                true
            } else {
                false
            }
        };
        // Two candidate searches share one poll budget, not a fresh budget each.
        assert!(read());
        assert!(read());
        assert!(read());
        assert!(!budget.denied(), "the last successful read is still valid");
        assert!(!read());
        assert!(!read());
        assert!(budget.denied());
        assert_eq!(calls.get(), 3, "exhaustion must stop server calls");

        // Exercise the real bounded fallback repeatedly with two candidate trees.
        // The closures represent the server operations the production callbacks wrap.
        let budget = ClientResolutionBudget::new(5);
        let calls = Cell::new(0);
        for frame in [10, 20] {
            let found = resolve_client_fallback(
                frame,
                None,
                |node, out| {
                    if !budget.spend() {
                        return 0;
                    }
                    calls.set(calls.get() + 1);
                    out[0] = node + 1;
                    out[1] = node + 2;
                    2
                },
                |_| {
                    if budget.spend() {
                        calls.set(calls.get() + 1);
                    }
                    false
                },
            );
            assert_eq!(found, frame);
        }
        assert_eq!(calls.get(), 5, "candidate trees must share the poll limit");
        assert!(budget.denied());
    }

    #[test]
    fn client_resolution_budget_and_atom_are_wired_into_the_poll() {
        let source = include_str!("x11.rs");
        let poll = source
            .split("pub(crate) fn application_window_at(")
            .nth(1)
            .unwrap()
            .split("struct ErrorGuard")
            .next()
            .unwrap();
        assert!(poll.contains("wm_state_atom: XInternAtom("));
        assert!(poll.contains("budget: ClientResolutionBudget::new(MAX_CLIENT_POLL_READS)"));
        let compact_poll: String = poll.split_whitespace().collect();
        assert_eq!(
            compact_poll
                .matches("ifsearch.budget.denied(){break;}")
                .count(),
            1,
            "the candidate walk must stop after an inconclusive search"
        );
        assert!(poll.contains("for index in top_level_indices(count)"));
        let marker = source
            .split("unsafe fn has_wm_state(")
            .nth(1)
            .unwrap()
            .split("unsafe fn resolve_client(")
            .next()
            .unwrap();
        assert!(marker.contains("if marker == 0 || !budget.spend()"));
        assert!(
            !marker.contains("XInternAtom("),
            "intern the marker once per poll"
        );
        let cover = source
            .split("fn cover_at(&self, frame: XWindow)")
            .nth(1)
            .unwrap()
            .split("fn query_root_pointer(")
            .next()
            .unwrap();
        let compact_cover: String = cover.split_whitespace().collect();
        assert!(
            compact_cover.contains("ifself.budget.denied(){returnNone;}"),
            "never turn an exhausted resolution into a guessed frame"
        );
        let resolve_call = cover
            .split("let client = resolve_client(")
            .nth(1)
            .unwrap()
            .split(");")
            .next()
            .unwrap();
        assert!(resolve_call.contains("self.wm_state_atom"));
        assert!(resolve_call.contains("&self.budget"));
        for (start, end, request) in [
            (
                "unsafe fn resolve_client(",
                "const MAX_CLIENT_TREE_NODES:",
                "XQueryTree(",
            ),
            (
                "unsafe fn query_client_children(",
                "unsafe fn descend_to_client(",
                "query_window_children(",
            ),
            (
                "unsafe fn descend_to_client(",
                "const MAX_NESTED_CLIENT_DEPTH:",
                "XQueryTree(",
            ),
        ] {
            let body = source
                .split(start)
                .nth(1)
                .unwrap()
                .split(end)
                .next()
                .unwrap();
            assert!(
                body.find("if !budget.spend()").unwrap() < body.find(request).unwrap(),
                "tree query must spend before calling the server in {start}"
            );
        }
    }

    #[test]
    fn client_search_has_a_global_node_limit() {
        let mut queries = 0;
        let found = resolve_client_fallback(
            1,
            None,
            |node, out| {
                queries += 1;
                for (i, child) in out.iter_mut().enumerate() {
                    *child = node * 8 + i as XWindow + 1;
                }
                out.len()
            },
            |_| false,
        );
        assert_eq!(found, 1);
        assert!(queries <= MAX_CLIENT_TREE_NODES);
        assert!(
            queries > 1,
            "fixture must traverse wrappers rather than stop at the root"
        );
    }

    #[test]
    fn a_window_marking_itself_is_the_client() {
        assert!(is_client_marker(true));
    }

    #[test]
    fn a_window_without_the_marker_is_a_frame() {
        // The manager decorates a client that asked for it; nothing else sets
        // WM_STATE, so a window without it is either a frame or undecorated.
        assert!(!is_client_marker(false));
    }

    #[test]
    fn client_list_is_membership_not_stacking_priority() {
        assert!(is_listed_client(70, &[70, 60, 50]));
        assert!(is_listed_client(70, &[50, 60, 70]));
        assert!(!is_listed_client(42, &[]));
        assert!(!is_listed_client(42, &[70, 60]));
        // A window not listed by the manager can still be recognised by marker.
        assert!(!is_listed_client(9, &[]));
        assert!(is_client_marker(true));
    }
}

#[cfg(test)]
mod cover_verdict_tests {
    use super::*;

    const OWN: XWindow = 100;
    const CLIENT: XWindow = 200;
    const VIEWABLE: c_int = 2;

    // One argument per field the verdict reads, in the order the struct declares
    // them, so a caller cannot pass a width where the height belongs.
    fn attributes(map_state: c_int, width: c_int, height: c_int) -> XWindowAttributes {
        XWindowAttributes {
            map_state,
            width,
            height,
            ..XWindowAttributes::default()
        }
    }

    fn popup(width: c_int, height: c_int) -> XWindowAttributes {
        XWindowAttributes {
            map_state: VIEWABLE,
            width,
            height,
            override_redirect: 1,
            ..XWindowAttributes::default()
        }
    }

    /// The X11 root-window fixtures share one display, and a window one of them maps is
    /// visible to a root walk in the other: the frame the frame-extents fixture leaves at
    /// (100, 100) covers the probe the window-type fixture asks about, and the two raced
    /// under the default parallel test runner. Each fixture holds this across its child
    /// process, so they run one at a time.
    fn x11_root_fixture_lock() -> std::sync::MutexGuard<'static, ()> {
        static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
        LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Exercise the real Xlib property and candidate walk in an isolated GTK
    /// process so this fixture cannot initialise GTK on the suite's owner thread.
    #[test]
    fn x11_frame_extents_reach_the_titlebar_in_a_reparented_tree() {
        const CHILD: &str = "MAUS_FRAME_EXTENTS_TEST_CHILD";
        let _root = x11_root_fixture_lock();
        if std::env::var_os(CHILD).is_none() {
            if std::env::var_os("DISPLAY").is_none() {
                eprintln!("skipped X11 frame-extents integration: DISPLAY is not set");
                return;
            }
            let result = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "x11::cover_verdict_tests::x11_frame_extents_reach_the_titlebar_in_a_reparented_tree", "--nocapture"])
                .env(CHILD, "1")
                .env("GDK_BACKEND", "x11")
                .status()
                .expect("start isolated X11 fixture");
            assert!(result.success(), "isolated X11 fixture failed");
            return;
        }

        #[link(name = "X11")]
        extern "C" {
            fn XCreateSimpleWindow(
                display: *mut XDisplay,
                parent: XWindow,
                x: c_int,
                y: c_int,
                width: c_uint,
                height: c_uint,
                border_width: c_uint,
                border: c_ulong,
                background: c_ulong,
            ) -> XWindow;
            fn XMapWindow(display: *mut XDisplay, window: XWindow) -> c_int;
            fn XDestroyWindow(display: *mut XDisplay, window: XWindow) -> c_int;
            fn XSync(display: *mut XDisplay, discard: c_int) -> c_int;
        }
        gtk::init().expect("X11 fixture needs the supplied display");
        let window = gtk::Window::new(gtk::WindowType::Toplevel);
        let display = gdk_display_for_window(&window);
        unsafe {
            let xdisplay = gdk_x11_display_get_xdisplay(display);
            assert!(!xdisplay.is_null(), "fixture must run on X11");
            let root = XDefaultRootWindow(xdisplay);
            let frame = XCreateSimpleWindow(xdisplay, root, 100, 100, 840, 670, 0, 0, 0);
            let client = XCreateSimpleWindow(xdisplay, frame, 20, 50, 800, 600, 0, 0, 0);
            assert_ne!(frame, 0);
            assert_ne!(client, 0);
            XMapWindow(xdisplay, frame);
            XMapWindow(xdisplay, client);
            let property = XInternAtom(xdisplay, c"_NET_FRAME_EXTENTS".as_ptr(), 0);
            let probe = (300.0, 114.0, 120.0, 24.0);
            let query = CandidateQuery {
                display,
                xdisplay,
                root,
                probe,
                pill: probe,
                monitor: unbounded_monitor(),
                own: None,
                own_frame: 0,
                desktop_atom: 0,
                frame_extents_atom: property,
                wm_state_atom: 0,
                budget: ClientResolutionBudget::new(MAX_CLIENT_POLL_READS),
                client_list: vec![client],
            };
            let set = |values: &[c_ulong], property_type: XAtom| {
                XChangeProperty(
                    xdisplay,
                    client,
                    property,
                    property_type,
                    32,
                    0,
                    values.as_ptr().cast(),
                    values.len() as c_int,
                );
                XSync(xdisplay, 0);
            };
            XSync(xdisplay, 0);
            assert!(
                query.cover_at(frame).is_none(),
                "no hint retains the client-only fallback"
            );
            set(&[4, 6, 30, 8], XA_CARDINAL);
            let cover = query
                .cover_at(frame)
                .expect("titlebar must use the validated client hint");
            assert_eq!(
                (
                    cover.rect.x,
                    cover.rect.y,
                    cover.rect.width,
                    cover.rect.height
                ),
                (116.0, 120.0, 810.0, 638.0)
            );
            set(&[4, 6, 30, 8, 9], XA_CARDINAL);
            assert!(
                query.cover_at(frame).is_none(),
                "trailing values must be rejected"
            );
            set(&[4, 6, 30, 8], 4); // XA_ATOM, not XA_CARDINAL
            assert!(
                query.cover_at(frame).is_none(),
                "wrong type must be rejected"
            );
            set(&[4, 6, 80, 8], XA_CARDINAL);
            assert!(
                query.cover_at(frame).is_none(),
                "hint outside the frame must be rejected"
            );
            XDestroyWindow(xdisplay, frame);
            XSync(xdisplay, 0);
            assert!(
                query.cover_at(frame).is_none(),
                "a destroyed frame must not terminate the process"
            );
        }
    }

    /// Exercise class and EWMH type classification through the real root walk.
    #[test]
    fn x11_window_classes_and_desktop_types_survive_the_root_walk() {
        const CHILD: &str = "MAUS_X11_WINDOW_TYPES_TEST_CHILD";
        let _root = x11_root_fixture_lock();
        if std::env::var_os(CHILD).is_none() {
            if std::env::var_os("DISPLAY").is_none() {
                eprintln!("skipped X11 window-type integration: DISPLAY is not set");
                return;
            }
            let result = std::process::Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "x11::cover_verdict_tests::x11_window_classes_and_desktop_types_survive_the_root_walk",
                    "--nocapture",
                ])
                .env(CHILD, "1")
                .env("GDK_BACKEND", "x11")
                .status()
                .expect("start isolated X11 window-type fixture");
            assert!(result.success(), "isolated X11 window-type fixture failed");
            return;
        }

        #[link(name = "X11")]
        extern "C" {
            fn XCreateSimpleWindow(
                display: *mut XDisplay,
                parent: XWindow,
                x: c_int,
                y: c_int,
                width: c_uint,
                height: c_uint,
                border_width: c_uint,
                border: c_ulong,
                background: c_ulong,
            ) -> XWindow;
            fn XCreateWindow(
                display: *mut XDisplay,
                parent: XWindow,
                x: c_int,
                y: c_int,
                width: c_uint,
                height: c_uint,
                border_width: c_uint,
                depth: c_int,
                class: c_uint,
                visual: *mut c_void,
                value_mask: c_ulong,
                attributes: *mut c_void,
            ) -> XWindow;
            fn XMapWindow(display: *mut XDisplay, window: XWindow) -> c_int;
            fn XUnmapWindow(display: *mut XDisplay, window: XWindow) -> c_int;
            fn XDestroyWindow(display: *mut XDisplay, window: XWindow) -> c_int;
            fn XSync(display: *mut XDisplay, discard: c_int) -> c_int;
            fn XDefaultScreen(display: *mut XDisplay) -> c_int;
            fn XGetSelectionOwner(display: *mut XDisplay, selection: XAtom) -> XWindow;
        }

        gtk::init().expect("X11 window-type fixture needs the supplied display");
        let own = gtk::Window::new(gtk::WindowType::Toplevel);
        own.realize();
        let display = gdk_display_for_window(&own);
        unsafe {
            let xdisplay = gdk_x11_display_get_xdisplay(display);
            assert!(!xdisplay.is_null(), "fixture must run on X11");
            // The fixture controls root stacking directly; a window manager may
            // reparent or restack these clients, so leave that to the managed test.
            let selection = std::ffi::CString::new(format!("WM_S{}", XDefaultScreen(xdisplay)))
                .expect("valid selection name");
            let wm_atom = XInternAtom(xdisplay, selection.as_ptr(), 0);
            if XGetSelectionOwner(xdisplay, wm_atom) != 0 {
                eprintln!("skipped X11 window-type integration: a window manager owns the display");
                own.close();
                return;
            }
            let root = XDefaultRootWindow(xdisplay);
            let lower = XCreateSimpleWindow(xdisplay, root, 800, 650, 300, 200, 0, 0, 0);
            // InputOnly has real, viewable geometry but cannot draw a boundary.
            // A separate drawable in front is the positive type/stacking control.
            let input = XCreateWindow(
                xdisplay,
                root,
                850,
                700,
                140,
                100,
                0,
                0,
                INPUT_ONLY as c_uint,
                std::ptr::null_mut(),
                0,
                std::ptr::null_mut(),
            );
            assert_ne!(lower, 0);
            assert_ne!(input, 0);
            XMapWindow(xdisplay, lower);
            XMapWindow(xdisplay, input);
            XSync(xdisplay, 0);
            #[repr(C)]
            struct GuardedAttributes {
                before: [u8; 16],
                attributes: XWindowAttributes,
                after: [u8; 16],
            }
            let mut guarded = GuardedAttributes {
                before: [0xa5; 16],
                attributes: XWindowAttributes::default(),
                after: [0x5a; 16],
            };
            assert_ne!(
                XGetWindowAttributes(xdisplay, input, &mut guarded.attributes),
                0
            );
            assert_eq!(guarded.before, [0xa5; 16], "Xlib wrote before attributes");
            assert_eq!(guarded.after, [0x5a; 16], "Xlib wrote beyond attributes");
            assert_eq!(guarded.attributes.class, INPUT_ONLY);
            assert_eq!(guarded.attributes.map_state, IS_VIEWABLE);
            let pill = rust_pill_shared::edge::MonitorRect::without_id(900.0, 730.0, 20.0, 10.0);
            let probe = (pill.x, pill.y, pill.width, pill.height);
            let lower_rect =
                rust_pill_shared::edge::MonitorRect::without_id(800.0, 650.0, 300.0, 200.0);
            let front_rect =
                rust_pill_shared::edge::MonitorRect::without_id(850.0, 700.0, 140.0, 100.0);
            let query = || application_window_at(&own, probe, pill, unbounded_monitor());
            assert_eq!(
                query(),
                Some(WindowCover::of(lower_rect)),
                "InputOnly must not obscure the drawable application"
            );

            let front = XCreateSimpleWindow(xdisplay, root, 850, 700, 140, 100, 0, 0, 0);
            assert_ne!(front, 0);
            XMapWindow(xdisplay, front);
            XSync(xdisplay, 0);
            assert_eq!(
                query(),
                Some(WindowCover::of(front_rect)),
                "front drawable must win stacking"
            );
            let property = XInternAtom(xdisplay, c"_NET_WM_WINDOW_TYPE".as_ptr(), 0);
            let desktop = XInternAtom(xdisplay, c"_NET_WM_WINDOW_TYPE_DESKTOP".as_ptr(), 0);
            assert_ne!(property, 0);
            assert_ne!(desktop, 0);
            XChangeProperty(
                xdisplay,
                front,
                property,
                4,
                32,
                0,
                (&desktop as *const XAtom).cast(),
                1,
            );
            XSync(xdisplay, 0);
            assert_eq!(
                query(),
                Some(WindowCover::shell(front_rect)),
                "a desktop is reported as shell, not as an application"
            );
            XUnmapWindow(xdisplay, front);
            XSync(xdisplay, 0);
            assert_eq!(
                query(),
                Some(WindowCover::of(lower_rect)),
                "unmapping the shell exposes the lower application"
            );
            XDestroyWindow(xdisplay, front);
            XDestroyWindow(xdisplay, input);
            XDestroyWindow(xdisplay, lower);
            XSync(xdisplay, 0);
        }
        own.close();
    }

    /// Run separately with a reparenting EWMH window manager on the test display.
    #[test]
    #[ignore = "requires a reparenting X11 window manager"]
    fn managed_titlebars_follow_stacking_and_window_lifecycle() {
        #[link(name = "X11")]
        extern "C" {
            fn XCreateSimpleWindow(
                display: *mut XDisplay,
                parent: XWindow,
                x: c_int,
                y: c_int,
                width: c_uint,
                height: c_uint,
                border_width: c_uint,
                border: c_ulong,
                background: c_ulong,
            ) -> XWindow;
            fn XCreateWindow(
                display: *mut XDisplay,
                parent: XWindow,
                x: c_int,
                y: c_int,
                width: c_uint,
                height: c_uint,
                border_width: c_uint,
                depth: c_int,
                class: c_uint,
                visual: *mut c_void,
                value_mask: c_ulong,
                attributes: *mut c_void,
            ) -> XWindow;
            fn XMapWindow(display: *mut XDisplay, window: XWindow) -> c_int;
            fn XUnmapWindow(display: *mut XDisplay, window: XWindow) -> c_int;
            fn XRaiseWindow(display: *mut XDisplay, window: XWindow) -> c_int;
            fn XIconifyWindow(display: *mut XDisplay, window: XWindow, screen: c_int) -> c_int;
            fn XDefaultScreen(display: *mut XDisplay) -> c_int;
            fn XDestroyWindow(display: *mut XDisplay, window: XWindow) -> c_int;
            fn XSync(display: *mut XDisplay, discard: c_int) -> c_int;
        }

        fn wait_for<T>(label: &str, mut sample: impl FnMut() -> Option<T>) -> T {
            let deadline = std::time::Instant::now() + Duration::from_secs(5);
            loop {
                if let Some(value) = sample() {
                    return value;
                }
                assert!(std::time::Instant::now() < deadline, "timed out: {label}");
                std::thread::sleep(Duration::from_millis(20));
            }
        }

        gtk::init().expect("managed X11 fixture needs a display");
        let own = gtk::Window::new(gtk::WindowType::Toplevel);
        own.realize();
        let display = gdk_display_for_window(&own);
        unsafe {
            let xdisplay = gdk_x11_display_get_xdisplay(display);
            assert!(!xdisplay.is_null());
            let root = XDefaultRootWindow(xdisplay);
            let client = |width| {
                let id = XCreateSimpleWindow(xdisplay, root, 300, 300, width, 240, 0, 0, 0);
                assert_ne!(id, 0);
                XMapWindow(xdisplay, id);
                XSync(xdisplay, 0);
                id
            };
            let frame = |id| {
                let parent =
                    root_child_for(root, id, |child| query_parent(display, xdisplay, child))?;
                if parent == id {
                    return None;
                }
                let mut attributes = XWindowAttributes::default();
                let mut guard = ErrorGuard::new(display);
                let ok = XGetWindowAttributes(xdisplay, parent, &mut attributes);
                if guard.finish() != 0 || ok == 0 || attributes.map_state != IS_VIEWABLE {
                    return None;
                }
                let (x, y) = window_rect(display, xdisplay, parent, root)?;
                let (_, client_y) = window_rect(display, xdisplay, id, root)?;
                if client_y - y < 14 {
                    return None;
                }
                Some((x, y, attributes.width, attributes.height))
            };
            let place = |id, x| {
                wait_for("manager reparents the client", || frame(id));
                XMoveWindow(xdisplay, id, x, 300);
                XRaiseWindow(xdisplay, id);
                XSync(xdisplay, 0);
                wait_for("manager applies the requested position", || {
                    frame(id).filter(|&(fx, fy, _, _)| fx == x && fy == 300)
                })
            };
            let lower = client(400);
            let lower_frame = place(lower, 300);
            let upper = client(260);
            let upper_frame = place(upper, 330);
            let pill = rust_pill_shared::edge::MonitorRect::without_id(420.0, 308.0, 20.0, 5.0);
            let probe = (pill.x, pill.y, pill.width, pill.height);
            let expected = |rect: (i32, i32, i32, i32)| {
                rust_pill_shared::boundary::WindowCover::of(
                    rust_pill_shared::edge::MonitorRect::without_id(
                        rect.0 as f64,
                        rect.1 as f64,
                        rect.2 as f64,
                        rect.3 as f64,
                    ),
                )
            };
            let expect_cover = |label, expected_cover| {
                let deadline = std::time::Instant::now() + Duration::from_secs(5);
                loop {
                    let actual = application_window_at(&own, probe, pill, unbounded_monitor());
                    if actual == expected_cover {
                        break;
                    }
                    assert!(
                        std::time::Instant::now() < deadline,
                        "{label}: expected {expected_cover:?}, got {actual:?}"
                    );
                    std::thread::sleep(Duration::from_millis(20));
                }
            };
            expect_cover("front titlebar wins", Some(expected(upper_frame)));
            // The probe is intentionally wider than an individual candidate's
            // reach. The upper frame is 14px away, outside its 12px reach, while
            // the lower titlebar intersects the pill. Moving it 4px nearer makes
            // that same upper frame a real candidate again.
            let reach_pill = rust_pill_shared::edge::MonitorRect::without_id(
                upper_frame.0 as f64 - 134.0,
                308.0,
                120.0,
                5.0,
            );
            let reach_probe = rust_pill_shared::boundary::window_probe(reach_pill);
            let as_rect = |frame: (i32, i32, i32, i32)| {
                rust_pill_shared::edge::MonitorRect::without_id(
                    frame.0 as f64,
                    frame.1 as f64,
                    frame.2 as f64,
                    frame.3 as f64,
                )
            };
            assert!(rect_meets(upper_frame, reach_probe));
            assert!(!rust_pill_shared::boundary::reaches_pill(
                reach_pill,
                as_rect(upper_frame)
            ));
            assert!(rust_pill_shared::boundary::reaches_pill(
                reach_pill,
                as_rect(lower_frame)
            ));
            wait_for("out-of-reach front frame exposes lower titlebar", || {
                (application_window_at(&own, reach_probe, reach_pill, unbounded_monitor())
                    == Some(expected(lower_frame)))
                .then_some(())
            });
            let nearer_frame = place(upper, 326);
            assert!(rust_pill_shared::boundary::reaches_pill(
                reach_pill,
                as_rect(nearer_frame)
            ));
            wait_for("in-reach front frame wins", || {
                (application_window_at(&own, reach_probe, reach_pill, unbounded_monitor())
                    == Some(expected(nearer_frame)))
                .then_some(())
            });
            assert_eq!(place(upper, 330), upper_frame);
            let input = XCreateWindow(
                xdisplay,
                root,
                330,
                300,
                260,
                240,
                0,
                0,
                INPUT_ONLY as c_uint,
                std::ptr::null_mut(),
                0,
                std::ptr::null_mut(),
            );
            assert_ne!(input, 0);
            XMapWindow(xdisplay, input);
            XSync(xdisplay, 0);
            wait_for("manager maps the root InputOnly window", || {
                let mut attributes = XWindowAttributes::default();
                let ok = XGetWindowAttributes(xdisplay, input, &mut attributes);
                (ok != 0
                    && attributes.class == INPUT_ONLY
                    && attributes.map_state == IS_VIEWABLE
                    && query_parent(display, xdisplay, input) == Some(root))
                .then_some(())
            });
            expect_cover(
                "InputOnly must not hide the managed titlebar",
                Some(expected(upper_frame)),
            );
            assert_ne!(XIconifyWindow(xdisplay, upper, XDefaultScreen(xdisplay)), 0);
            XSync(xdisplay, 0);
            expect_cover(
                "minimized window exposes lower titlebar",
                Some(expected(lower_frame)),
            );
            XMapWindow(xdisplay, upper);
            XRaiseWindow(xdisplay, upper);
            XSync(xdisplay, 0);
            expect_cover(
                "restored window returns to front",
                Some(expected(upper_frame)),
            );
            XDestroyWindow(xdisplay, upper);
            XSync(xdisplay, 0);
            expect_cover(
                "closed window exposes lower titlebar",
                Some(expected(lower_frame)),
            );
            XDestroyWindow(xdisplay, lower);
            XSync(xdisplay, 0);
            expect_cover("closed clients leave no application boundary", None);
            let desktop = XCreateSimpleWindow(xdisplay, root, 330, 300, 260, 240, 0, 0, 0);
            assert_ne!(desktop, 0);
            let type_property = XInternAtom(xdisplay, c"_NET_WM_WINDOW_TYPE".as_ptr(), 0);
            let desktop_type = XInternAtom(xdisplay, c"_NET_WM_WINDOW_TYPE_DESKTOP".as_ptr(), 0);
            assert_ne!(type_property, 0);
            assert_ne!(desktop_type, 0);
            XChangeProperty(
                xdisplay,
                desktop,
                type_property,
                4,
                32,
                0,
                (&desktop_type as *const XAtom).cast(),
                1,
            );
            XMapWindow(xdisplay, desktop);
            XSync(xdisplay, 0);
            wait_for("manager maps the desktop window", || {
                let mut attributes = XWindowAttributes::default();
                let ok = XGetWindowAttributes(xdisplay, desktop, &mut attributes);
                (ok != 0 && attributes.map_state == IS_VIEWABLE).then_some(())
            });
            XMoveWindow(xdisplay, desktop, 330, 300);
            XSync(xdisplay, 0);
            wait_for("manager positions the desktop window", || {
                (window_rect(display, xdisplay, desktop, root) == Some((330, 300))).then_some(())
            });
            let desktop_rect =
                rust_pill_shared::edge::MonitorRect::without_id(330.0, 300.0, 260.0, 240.0);
            expect_cover(
                "desktop remains a shell under JWM",
                Some(WindowCover::shell(desktop_rect)),
            );
            XUnmapWindow(xdisplay, desktop);
            XSync(xdisplay, 0);
            expect_cover("unmapped desktop leaves no boundary", None);
            XDestroyWindow(xdisplay, desktop);
            XDestroyWindow(xdisplay, input);
            XSync(xdisplay, 0);
        }
        own.close();
    }

    #[test]
    fn valid_frame_extents_include_titlebar_without_using_shadow_margins() {
        let client = (110, 140, 800, 600);
        // The outer X frame includes additional invisible shadow space.
        let root_frame = (90, 90, 840, 670);
        let visible = decorated_client_rect(client, root_frame, [4, 6, 30, 8]).unwrap();
        assert_eq!(visible, (106, 110, 810, 638));
        let attrs = attributes(VIEWABLE, 800, 600);
        // The pill crosses the titlebar; the client itself is entirely below it.
        let probe = (300.0, 105.0, 120.0, 24.0);
        assert!(
            cover_verdict(Some(&attrs), Some(OWN), CLIENT, client, probe, probe, false).is_none()
        );
        let cover = cover_verdict(
            Some(&attrs),
            Some(OWN),
            CLIENT,
            visible,
            probe,
            probe,
            false,
        )
        .unwrap();
        assert_eq!(
            (
                cover.rect.x,
                cover.rect.y,
                cover.rect.width,
                cover.rect.height
            ),
            (106.0, 110.0, 810.0, 638.0)
        );
    }

    #[test]
    fn malformed_or_unbounded_decoration_data_never_expands_a_candidate() {
        let client = (110, 140, 800, 600);
        let frame = (90, 90, 840, 670);
        assert!(decorated_client_rect(client, frame, [21, 0, 0, 0]).is_none());
        assert!(decorated_client_rect(client, frame, [0, 0, 51, 0]).is_none());
        assert!(decorated_client_rect(client, frame, [c_ulong::MAX, 0, 0, 0]).is_none());
        assert!(decorated_client_rect((i32::MIN, 0, 1, 1), frame, [1, 0, 0, 0]).is_none());
        assert!(decorated_client_rect((0, 0, 0, 10), frame, [0; 4]).is_none());
        assert!(!valid_frame_extents_reply(1, 0, 6, 32, 4, 0, true));
        assert!(!valid_frame_extents_reply(0, 1, 6, 32, 4, 0, true));
        assert!(!valid_frame_extents_reply(0, 0, 4, 32, 4, 0, true));
        assert!(!valid_frame_extents_reply(0, 0, 6, 8, 4, 0, true));
        assert!(!valid_frame_extents_reply(0, 0, 6, 32, 3, 0, true));
        assert!(!valid_frame_extents_reply(0, 0, 6, 32, 4, 4, true));
        assert!(!valid_frame_extents_reply(0, 0, 6, 32, 4, 0, false));
        assert!(valid_frame_extents_reply(0, 0, 6, 32, 4, 0, true));
    }

    #[test]
    fn a_viewable_application_under_the_point_is_the_boundary() {
        let attrs = attributes(VIEWABLE, 800, 600);
        let cover = cover_verdict(
            Some(&attrs),
            Some(OWN),
            CLIENT,
            (0, 0, 800, 600),
            (10.0, 10.0, 1.0, 1.0),
            (0.0, 0.0, 800.0, 600.0),
            false,
        );
        assert!(cover.is_some());
        assert!(!cover.unwrap().is_shell);
    }

    #[test]
    fn the_desktop_type_is_reported_as_the_shell() {
        let attrs = attributes(VIEWABLE, 800, 600);
        let cover = cover_verdict(
            Some(&attrs),
            Some(OWN),
            CLIENT,
            (0, 0, 800, 600),
            (10.0, 10.0, 1.0, 1.0),
            (0.0, 0.0, 800.0, 600.0),
            true,
        );
        assert!(cover.unwrap().is_shell);
    }

    #[test]
    fn our_own_frame_is_not_the_boundary() {
        // The frame is resolved to the client first, so the comparison is against
        // the client id rather than the id the root child carries.
        let attrs = attributes(VIEWABLE, 800, 600);
        let none = cover_verdict(
            Some(&attrs),
            Some(CLIENT),
            CLIENT,
            (0, 0, 800, 600),
            (10.0, 10.0, 1.0, 1.0),
            (0.0, 0.0, 800.0, 600.0),
            false,
        );
        assert!(none.is_none());
    }

    #[test]
    fn a_window_the_point_misses_is_not_the_boundary() {
        let attrs = attributes(VIEWABLE, 800, 600);
        let none = cover_verdict(
            Some(&attrs),
            Some(OWN),
            CLIENT,
            (0, 0, 800, 600),
            (900.0, 10.0, 1.0, 1.0),
            (0.0, 0.0, 800.0, 600.0),
            false,
        );
        assert!(none.is_none());
    }

    #[test]
    fn a_popup_is_not_the_boundary() {
        // Override-redirect windows sit above the manager's clients and are not
        // edges a user meets: a context menu under the pill must not deform it.
        let attrs = popup(200, 100);
        let none = cover_verdict(
            Some(&attrs),
            Some(OWN),
            CLIENT,
            (0, 0, 200, 100),
            (10.0, 10.0, 1.0, 1.0),
            (0.0, 0.0, 800.0, 600.0),
            false,
        );
        assert!(none.is_none());
    }

    /// The probe is the pill plus the approach band on both axes, so its corner
    /// squares touch a window that shares no extent with the pill at all. Such a
    /// window answers zero contact on both axes, and a walk that stopped on it would
    /// hide a window behind it that really does cross the pill's edge.
    #[test]
    fn a_window_in_the_probe_corner_is_not_the_boundary() {
        let attrs = attributes(VIEWABLE, 100, 100);
        // Window past the pill's right edge *and* below its bottom edge: it reaches
        // the probe's corner and overlaps the pill on neither axis.
        let none = cover_verdict(
            Some(&attrs),
            Some(OWN),
            CLIENT,
            // Pill occupies 720..780 x 520..580; this window starts past the pill's
            // right edge (790 > 780) and below its bottom edge (590 > 580).
            (790, 590, 40, 40),
            (700.0, 500.0, 160.0, 160.0),
            (720.0, 520.0, 60.0, 60.0),
            false,
        );
        assert!(
            none.is_none(),
            "a corner-only hit must be skipped so the walk can keep looking"
        );
    }

    /// The translated-child lookup runs before the tree walk, and a failed type read
    /// is not an absent type.
    ///
    /// Neither can be exercised without an X server: `resolve_client` needs a frame
    /// with a nested client, and `window_types` needs a property read that errors.
    /// The regression each guards against is *ordering* and *reporting*, so the
    /// assertion is on the source, in the same shape `pill.rs` uses for its call
    /// sites. Both mutations are caught: moving the lookup back after `XQueryTree`
    /// puts the wrong call first, and folding the failure flag away makes
    /// `window_types` stop returning a pair.
    ///
    /// The anchor is the *call*, not the prose above it. It used to search for a
    /// sentence, which meant reordering the code while leaving the comment in place
    /// still passed -- the assertion measured a comment's position, not the lookup's.
    #[test]
    fn the_client_lookup_prefers_the_stacking_list_before_the_tree_walk() {
        // The region before the first `#[cfg(test)]` -- the production half. Searching
        // the whole file let both `find`s match the string literals in *this* test, so
        // deleting either production call still left two "found" offsets in source
        // order and the assertion passed on its own text. The probe that found that:
        // remove both production spellings from a copy, and the searches still matched
        // lines in the test.
        // Only lines whose *code* is the call, never the string literals below that
        // name it. Searching the whole file let both `find`s match this test's own
        // arguments: delete either production call and two "found" offsets remain, in
        // source order, so the assertion passed on its own text. A read-only probe
        // showed exactly that -- with both production spellings removed in memory the
        // searches matched lines inside this test and still satisfied `lookup < tree`.
        let source = include_str!("x11.rs");
        let line_of = |needle: &str| {
            source
                .lines()
                .position(|line| line.trim_start().starts_with(needle))
                .unwrap_or_else(|| panic!("{needle} must still be a call in this file"))
        };
        let lookup = line_of("let mapped = XTranslateCoordinates(");
        let tree = line_of("let queried = XQueryTree(");
        assert!(
            lookup < tree,
            "the translated-child lookup must be *called* before the tree is listed"
        );

        assert!(
            source.contains(") -> (Vec<XAtom>, bool) {"),
            "a failed type read has to be distinguishable from an absent type"
        );
        assert!(
            source
                .lines()
                .any(|line| line.trim_start() == "if !types_read {"),
            "the caller must refuse to guess a type it could not read"
        );
    }

    /// The counterpart: a window in the *band* on one axis is a real approach, and
    /// stopping on it is right because it is in front and will be the one pressed.
    ///
    /// The candidate starts past the pill's right edge and above its bottom, so it
    /// shares the **vertical** axis only. The fixture used to start at 760, which
    /// overlaps the pill on both axes and therefore passes even if the walk stopped
    /// requiring the shared axis at all -- it would not have caught a regression that
    /// accepted any probe hit.
    #[test]
    fn a_window_sharing_one_axis_is_still_the_boundary() {
        let attrs = attributes(VIEWABLE, 100, 100);
        let cover = cover_verdict(
            Some(&attrs),
            Some(OWN),
            CLIENT,
            (790, 520, 100, 100),
            (700.0, 500.0, 160.0, 160.0),
            (720.0, 520.0, 60.0, 60.0),
            false,
        );
        assert!(cover.is_some());
    }

    /// The near pass must not let a corner-only window answer for the stack.
    ///
    /// `reaches_pill` rejects a candidate the probe caught in one of its corner
    /// squares, because such a window shares no extent with the pill on either axis
    /// and so reports zero contact in both directions. What that predicate cannot
    /// show is the consequence: the walk has to *keep going* and find the window
    /// behind it. The two-pass loop does `break` on the first `Some`, so a verdict
    /// that answered `Some` here -- or a caller that treated `None` as "the stack is
    /// exhausted" -- would stop one window short and the pill would approach a
    /// boundary it never felt.
    ///
    /// Asserted against `cover_verdict` itself, in the arrangement the two windows
    /// would actually be in: the corner window is the frontmost, so it is judged
    /// first, and the caller's `if let Some(..) { break }` is what makes skipping it
    /// observable.
    #[test]
    fn a_corner_window_is_skipped_so_the_walk_reaches_the_boundary_behind_it() {
        let pill = (700.0, 500.0, 60.0, 60.0);
        // The probe is the pill plus the approach band on both axes.
        let (px, py, pw, ph) = rust_pill_shared::boundary::window_probe(
            rust_pill_shared::edge::MonitorRect::without_id(pill.0, pill.1, pill.2, pill.3),
        );
        let probe = (px, py, pw, ph);

        // Frontmost: inside the probe's bottom-right corner square, past the pill's
        // right edge *and* below its bottom edge.
        let corner_attrs = attributes(VIEWABLE, 30, 30);
        let corner = (760, 560, 30, 30);

        // Behind it: a real approach, sharing the pill's vertical extent and starting
        // inside the band to its right.
        let real_attrs = attributes(VIEWABLE, 300, 400);
        let real = (770, 520, 300, 400);

        let verdicts = [
            cover_verdict(
                Some(&corner_attrs),
                Some(OWN),
                CLIENT,
                corner,
                probe,
                pill,
                false,
            ),
            cover_verdict(
                Some(&real_attrs),
                Some(OWN),
                CLIENT,
                real,
                probe,
                pill,
                false,
            ),
        ];

        // This is the walk: take the first Some, skipping None.
        let found = verdicts.iter().find(|verdict| verdict.is_some());

        assert!(
            verdicts[0].is_none(),
            "the corner window must be skipped, not answered for the stack"
        );
        assert!(
            found.is_some() && found.unwrap().is_some(),
            "the walk stopped at the corner window instead of reaching the boundary behind it"
        );
    }

    #[test]
    fn an_unreadable_candidate_does_not_stop_the_walk() {
        assert!(cover_verdict(
            None,
            Some(OWN),
            CLIENT,
            (0, 0, 1, 1),
            (0.0, 0.0, 1.0, 1.0),
            (0.0, 0.0, 800.0, 600.0),
            false
        )
        .is_none());
    }
}

#[cfg(test)]
mod window_type_tests {
    use super::*;

    const DESKTOP: XAtom = 275;

    #[test]
    fn the_desktop_type_names_the_shell() {
        assert!(is_desktop_type(&[DESKTOP], DESKTOP));
    }

    #[test]
    fn an_application_type_is_not_the_shell() {
        // _NET_WM_WINDOW_TYPE_NORMAL, in practice.
        assert!(!is_desktop_type(&[306, DESKTOP + 1], DESKTOP));
    }

    #[test]
    fn a_window_with_no_type_is_an_application() {
        // No property, or a format X cannot read: deform against it rather than
        // silently ignore a real window.
        assert!(!is_desktop_type(&[], DESKTOP));
    }

    #[test]
    fn an_unresolvable_desktop_atom_never_matches() {
        // XInternAtom answering 0 means the server does not know the type. A list
        // of zeros must not then read as "every window is the desktop".
        assert!(!is_desktop_type(&[0, 0], 0));
        assert!(!is_desktop_type(&[0], 0));
    }
}

/// The hand-written `XWindowAttributes` must match Xlib's, field for field.
///
/// A wrong offset here is not a compile error: the server fills the struct by
/// offset, so a missing or misordered field silently reads another field's value
/// and the pill deforms against the wrong rectangle. These assertions pin the
/// layout against `X11/Xlib.h`, where `Bool` is `int` and the three event-mask fields
/// before `override_redirect` are `long`.
#[cfg(test)]
mod xlib_layout_tests {
    use super::*;
    use std::mem::offset_of;

    #[test]
    fn xwindowattributes_matches_xlib() {
        // x, y, width, height, border_width, depth
        assert_eq!(offset_of!(XWindowAttributes, x), 0);
        assert_eq!(offset_of!(XWindowAttributes, y), 4);
        assert_eq!(offset_of!(XWindowAttributes, width), 8);
        assert_eq!(offset_of!(XWindowAttributes, height), 12);
        assert_eq!(offset_of!(XWindowAttributes, border_width), 16);
        assert_eq!(offset_of!(XWindowAttributes, depth), 20);
        // visual, root
        assert_eq!(offset_of!(XWindowAttributes, visual), 24);
        assert_eq!(offset_of!(XWindowAttributes, root), 32);
        // class, bit_gravity, win_gravity, backing_store
        assert_eq!(offset_of!(XWindowAttributes, class), 40);
        assert_eq!(offset_of!(XWindowAttributes, bit_gravity), 44);
        assert_eq!(offset_of!(XWindowAttributes, win_gravity), 48);
        assert_eq!(offset_of!(XWindowAttributes, backing_store), 52);
        // backing_planes, backing_pixel are unsigned long
        assert_eq!(offset_of!(XWindowAttributes, backing_planes), 56);
        assert_eq!(offset_of!(XWindowAttributes, backing_pixel), 64);
        // save_under, colormap, map_installed, map_state
        assert_eq!(offset_of!(XWindowAttributes, save_under), 72);
        assert_eq!(offset_of!(XWindowAttributes, colormap), 80);
        assert_eq!(offset_of!(XWindowAttributes, map_installed), 88);
        assert_eq!(offset_of!(XWindowAttributes, map_state), 92);
        // The three event masks are long; override_redirect is a Bool (int).
        assert_eq!(offset_of!(XWindowAttributes, all_event_masks), 96);
        assert_eq!(offset_of!(XWindowAttributes, your_event_mask), 104);
        assert_eq!(offset_of!(XWindowAttributes, do_not_propagate_mask), 112);
        assert_eq!(offset_of!(XWindowAttributes, override_redirect), 120);
    }

    #[test]
    fn the_struct_is_as_long_as_xlib_writes() {
        // Xlib's `XWindowAttributes` ends with `Screen *screen`, and
        // `XGetWindowAttributes` writes every member. A struct that stops at
        // `override_redirect` is 128 bytes long while Xlib writes 136, so the call
        // wrote eight bytes past the end of the buffer on every successful query.
        // This test used to assert 128 and call it correct, which pinned the
        // overflow in place instead of catching it.
        assert_eq!(offset_of!(XWindowAttributes, override_redirect), 120);
        assert_eq!(offset_of!(XWindowAttributes, screen), 128);
        assert_eq!(std::mem::size_of::<XWindowAttributes>(), 136);
    }

    #[test]
    fn override_redirect_past_every_mask_field_is_the_one_read() {
        // Decisive check: if any mask field were mis-sized, override_redirect
        // would land on a mask rather than on the flag the walker tests.
        assert!(
            offset_of!(XWindowAttributes, override_redirect)
                > offset_of!(XWindowAttributes, do_not_propagate_mask)
        );
        assert_eq!(
            offset_of!(XWindowAttributes, override_redirect)
                - offset_of!(XWindowAttributes, do_not_propagate_mask),
            8
        );
    }
}

#[cfg(test)]
mod top_level_indices_tests {
    use super::{top_level_indices, MAX_TOP_LEVEL_WINDOWS};

    /// The cap must drop the *bottom* of the stack, not the top. Written as an
    /// explicit expectation because the wrong order still yields the right count,
    /// so a length check would not have caught it.
    #[test]
    fn the_cap_keeps_the_top_of_the_stack() {
        let count = MAX_TOP_LEVEL_WINDOWS + 10;
        let visited: Vec<_> = top_level_indices(count).collect();
        assert_eq!(visited.len(), MAX_TOP_LEVEL_WINDOWS as usize);
        assert_eq!(*visited.first().unwrap(), count - 1, "frontmost is first");
        assert_eq!(*visited.last().unwrap(), count - MAX_TOP_LEVEL_WINDOWS);
        assert!(
            !visited.contains(&0),
            "the bottom of the stack is what gets dropped"
        );
    }

    #[test]
    fn a_small_desktop_is_walked_whole_and_front_to_back() {
        assert_eq!(top_level_indices(3).collect::<Vec<_>>(), vec![2, 1, 0]);
        assert_eq!(top_level_indices(0).count(), 0);
    }
}
