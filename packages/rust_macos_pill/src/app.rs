use std::cell::{Cell, RefCell};
use std::ffi::{c_char, c_void, CStr};
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::Receiver;

use cocoa::appkit::{
    NSApp, NSApplication, NSApplicationActivationPolicyAccessory, NSBackingStoreBuffered, NSWindow,
    NSWindowCollectionBehavior,
};
use cocoa::base::{id, nil, NO, YES};
use cocoa::foundation::{NSAutoreleasePool, NSPoint, NSRect, NSSize};
use objc::declare::ClassDecl;
use objc::runtime::{Class, Object, Sel, BOOL};
// Note: `Object` import kept for potential future use (currently only `&Object` is needed)

use crate::constants::*;
use crate::draw;
use crate::gfx::{self, Ctx};
use crate::input;
use crate::ipc::{self, InMessage, OutMessage, Phase, Rect, ResetStrategy, Visibility};
use crate::nsstring::with_ns_string;
use rust_pill_shared::clock::monotonic_now as drag_now;
use rust_pill_shared::drag::{DragBounds, DragController, DragFrame};
use rust_pill_shared::flash_banner::CelebrationHost;
use rust_pill_shared::flash_banner::FlashHost;
use rust_pill_shared::flash_banner::{OutcomeTone, ToastContent, OUTCOME_DEFAULT_DURATION_MS};
use rust_pill_shared::hover::{HoverFrame, HoverIntent};
use rust_pill_shared::restore::ParkedWindow;

// ── Safe wrappers around common Cocoa FFI patterns ─────────────────────
// Issue #4: These reduce the blast radius of unsafe blocks by encapsulating
// individual msg_send! calls behind safe (well-defined semantics) wrappers.

/// Returns the current global mouse position in screen coordinates (bottom-up).
unsafe fn mouse_location() -> NSPoint {
    msg_send![class!(NSEvent), mouseLocation]
}

/// Returns a window's frame in screen coordinates.
unsafe fn window_frame(window: id) -> NSRect {
    msg_send![window, frame]
}

/// Sets a window's origin (top-left anchor in bottom-up coordinates).
unsafe fn set_window_origin(window: id, origin: NSPoint) {
    let _: () = msg_send![window, setFrameOrigin:origin];
}

/// Converts a point from window coords (bottom-up, as `locationInWindow` reports) into
/// the flipped view's coords, where y is measured down from the window top.
unsafe fn convert_point_to_view(view: id, point: NSPoint) -> NSPoint {
    msg_send![view, convertPoint:point fromView:nil]
}

/// The grab offset a press latches, in the space the drag controller works in.
///
/// The view the press arrives in is flipped: its y grows downward from the top of
/// the window, while the controller subtracts this offset from a bottom-up screen
/// pointer and hands the result straight to `set_window_origin`. The two have to
/// agree, so the vertical component is taken from the window's own height and the
/// horizontal one is left alone -- x is not flipped.
///
/// A press 80 points above the bottom of a 600-point window therefore latches 80,
/// not 520. The wrong one made the first held frame ask for an origin 440 points
/// below where the window already sat, which reads as the pill diving away from
/// the hand the moment the drag arms.
///
/// Its own function because it is the whole of a units conversion, and the mistake
/// it fixes is invisible in the callers: both spaces are "window coordinates", and
/// only the direction of y differs.
fn drag_grab_for(view_y: f64, window_height: f64) -> f64 {
    window_height - view_y
}

/// Returns all screens.
unsafe fn screens() -> id {
    msg_send![class!(NSScreen), screens]
}

/// A display's UUID, which CoreFoundation owns until it is released.
type CFUUIDRef = *mut c_void;

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGDisplayCreateUUIDFromDisplayID(display: u32) -> CFUUIDRef;
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFUUIDCreateString(allocator: *const c_void, uuid: CFUUIDRef) -> id;
    fn CFRelease(value: *const c_void);
}

/// Returns the visible frame of a screen.
unsafe fn screen_visible_frame(screen: id) -> NSRect {
    msg_send![screen, visibleFrame]
}

/// The centre of the pill as it is drawn, in window-local top-down points.
///
/// The window is a canvas larger than the pill: the content is inset by
/// `content_offset` and the pill sits inside that, at a position the animation
/// moves. A point picked from the window alone is a point on the canvas, not on
/// the pill, and a canvas straddling two displays makes the two disagree.
fn pill_drop_point(state: &PillState, frame: NSRect) -> (f64, f64) {
    let (dw, dh) = (state.draw_width.get(), state.draw_height.get());
    if dw > 0.0 && dh > 0.0 {
        let (ox, oy) = state.content_offset();
        let (px, py, pw, ph) = draw::pill_position(state, dw, dh);
        (ox + px + pw / 2.0, oy + py + ph / 2.0)
    } else {
        // Nothing has been drawn yet, so the window centre is where the pill
        // will be painted.
        (frame.size.width / 2.0, frame.size.height / 2.0)
    }
}

/// The screen the pill's drop belongs to, or the window's own screen.
///
/// `[NSWindow screen]` answers the screen holding the largest part of the
/// window, and the pill's window is a canvas several times the size of the
/// visible pill. A canvas straddling two displays can therefore be attributed
/// to the one the pill is not on, and the saved record would name that
/// display's work area and token. The point resolved here is the centre of the
/// pill's painted rect, so the answer follows the pill across a display edge
/// rather than following the canvas.
unsafe fn screen_for_drop(window: id, state: &PillState) -> id {
    let screen = screen_for_frame(window_frame(window), state);
    if (screen as *mut std::ffi::c_void).is_null() {
        // The window's own screen is the last resort for a live window, which
        // is the one case that still has a window to ask.
        msg_send![window, screen]
    } else {
        screen
    }
}

/// The screen holding the pill's painted centre for `frame`.
///
/// Nil when no screen contains the point. The caller decides what that means: a
/// live window can fall back to `[NSWindow screen]`, and a retained drop stays
/// unresolved rather than inventing a panel.
unsafe fn screen_for_frame(frame: NSRect, state: &PillState) -> id {
    screen_for_frame_at(frame, pill_drop_point(state, frame))
}

/// The screen a frame belongs to, given the pill centre inside it.
///
/// Split out so a retained drop can reuse the centre it was captured with
/// instead of recomputing it from the panel and hover state that has moved on
/// since.
unsafe fn screen_for_frame_at(frame: NSRect, point: (f64, f64)) -> id {
    screen_at_point(NSPoint::new(
        frame.origin.x + point.0,
        frame.origin.y + frame.size.height - point.1,
    ))
}

/// The first screen whose frame contains `point`, or nil.
unsafe fn screen_at_point(point: NSPoint) -> id {
    let list = screens();
    let count: usize = msg_send![list, count];
    for index in 0..count {
        let candidate: id = msg_send![list, objectAtIndex: index];
        let bounds: NSRect = msg_send![candidate, frame];
        if point.x >= bounds.origin.x
            && point.x < bounds.origin.x + bounds.size.width
            && point.y >= bounds.origin.y
            && point.y < bounds.origin.y + bounds.size.height
        {
            return candidate;
        }
    }
    std::ptr::null_mut()
}

/// The stable token of a screen, or `None` when it cannot be named.
///
/// `NSScreen`'s device description carries an `NSScreenNumber`, which is a
/// `CGDirectDisplayID`. That id is only stable for the life of the display's
/// connection: it changes across reboots, when a panel is replugged, and when
/// the arrangement changes enough for the window server to renumber. Storing it
/// would make a saved position unrecognisable after a restart, which is the
/// exact case the record exists for.
///
/// `CGDisplayCreateUUIDFromDisplayID` gives the display's UUID, which macOS
/// keeps for the physical panel, so the same monitor is recognised across
/// reconnects and reboots. The UUID is released after it is read; only its
/// string form matters here, and that is immediately reduced to a token.
unsafe fn screen_display_id(screen: id) -> Option<u64> {
    let description: id = msg_send![screen, deviceDescription];
    if description.is_null() {
        return None;
    }
    let number: id = msg_send![description, objectForKey: ns_string("NSScreenNumber")];
    if number.is_null() {
        return None;
    }
    let display: u32 = msg_send![number, unsignedIntValue];
    let uuid = CGDisplayCreateUUIDFromDisplayID(display);
    if uuid.is_null() {
        return None;
    }
    let uuid_string: id = CFUUIDCreateString(std::ptr::null(), uuid);
    CFRelease(uuid as *const c_void);
    if uuid_string.is_null() {
        return None;
    }
    let utf8: *const c_char = msg_send![uuid_string, UTF8String];
    let name = if utf8.is_null() {
        None
    } else {
        std::ffi::CStr::from_ptr(utf8)
            .to_str()
            .ok()
            .map(str::to_string)
    };
    CFRelease(uuid_string as *const c_void);
    name.and_then(|name| rust_pill_shared::layout::display_identity(&name))
}

/// A static `NSString` for a literal key, which is how an `NSDictionary` lookup
/// has to be spelled when the key is not already an `id`.
unsafe fn ns_string(value: &str) -> id {
    let string: id = msg_send![class!(NSString), alloc];
    let string: id =
        msg_send![string, initWithBytes:value.as_ptr() length:value.len() encoding:4u64];
    let _: id = msg_send![string, autorelease];
    string
}

/// Converts an AppKit (bottom-left origin, y-up) rectangle into the top-left,
/// y-down coordinate space Tauri uses for window positions. `primary_top` is
/// the AppKit y of the primary screen's top edge, so windows on screens above
/// the primary correctly come out with negative y values.
fn to_top_down(rect: NSRect, primary_top: f64) -> Rect {
    Rect {
        x: rect.origin.x,
        y: primary_top - (rect.origin.y + rect.size.height),
        width: rect.size.width,
        height: rect.size.height,
    }
}

/// Flips a rectangle between AppKit's bottom-left space and the published
/// top-down one. The transform is its own inverse, so the same call converts in
/// either direction.
///
/// The retained work area is stored in AppKit space rather than the published
/// one. Top-down y is measured from the primary display's top edge, and that
/// edge moves when the primary is rearranged, so a retained top-down rect
/// silently changes meaning between the save and the next read. AppKit's origin
/// is absolute, so a retained rect keeps describing the same panel.
fn flip_primary_basis(
    rect: rust_pill_shared::edge::MonitorRect,
    primary_top: f64,
) -> rust_pill_shared::edge::MonitorRect {
    rust_pill_shared::edge::MonitorRect {
        x: rect.x,
        y: primary_top - (rect.y + rect.height),
        width: rect.width,
        height: rect.height,
        id: rect.id,
    }
}

/// Store a frame without depending on `NSRect` being `Debug` or `Clone`.
///
/// `PillState` derives both, and `NSRect` implements neither, so the recorded drop
/// crosses the state boundary as four numbers and is rebuilt on the way out.
fn frame_tuple(frame: NSRect) -> (f64, f64, f64, f64) {
    (
        frame.origin.x,
        frame.origin.y,
        frame.size.width,
        frame.size.height,
    )
}

fn frame_from_tuple(frame: (f64, f64, f64, f64)) -> NSRect {
    NSRect::new(
        NSPoint::new(frame.0, frame.1),
        NSSize::new(frame.2, frame.3),
    )
}

/// The Y coordinate top-down space is measured from, for this window.
///
/// Cocoa counts up from the bottom of the primary display, so flipping a rect
/// needs that display's top edge. Shared rather than written out at each call
/// site: two copies of this arithmetic are two chances to flip against a
/// different line, which looks exactly like a position being wrong.
unsafe fn primary_top_for(window: id) -> f64 {
    primary_top_or(window_frame(window))
}

/// The primary display's top edge, or `fallback`'s when no display is listed.
///
/// No displays leaves the caller's own frame standing in, so the pair stays
/// self-consistent instead of being measured against nothing.
unsafe fn primary_top_or(fallback: NSRect) -> f64 {
    let primary_screens = screens();
    let count: usize = msg_send![primary_screens, count];
    if count > 0 {
        let primary: id = msg_send![primary_screens, objectAtIndex: 0usize];
        let pf: NSRect = msg_send![primary, frame];
        pf.origin.y + pf.size.height
    } else {
        fallback.origin.y + fallback.size.height
    }
}

/// Reads the pill window's screen rect and the visible frame of the monitor it
/// lives on, already flipped into Tauri's top-down coordinate space, so the
/// desktop can anchor the composer next to the real pill.
unsafe fn pill_geometry(window: id, state: &PillState) -> (Rect, Option<Rect>) {
    let frame = window_frame(window);
    // The pill's own screen, not the one holding the largest part of the
    // canvas, for the reason `screen_for_drop` gives.
    let screen = screen_for_drop(window, state);

    // `NSScreen.screens` can be EMPTY -- briefly when every display disconnects, the lid
    // closes, or the display sleeps. `objectAtIndex:0` on an empty array raises
    // `NSRangeException`, which is an Objective-C exception: it cannot be caught from Rust and
    // takes the pill process down with it. `primary_top_for` guards that by falling back to
    // the window's own frame, and this runs from `tick_spatial_feedback` every frame, and from
    // `ResetPosition`, `RequestPosition` and `persist_drag_position`, so the window is wide.
    let primary_top = primary_top_for(window);

    let rect = to_top_down(frame, primary_top);
    // `screen_for_drop` is nil when the window is on no display, and the screen list
    // can be empty. There is no monitor to report then, so the monitor is `None` rather than a
    // window-sized rect standing in for one: the desktop stores the reported work area as the
    // place the pill was parked, so a fabricated one would overwrite the real record with a
    // rect that names no display. Windows and GTK already report `None` here.
    let monitor = if (screen as *mut std::ffi::c_void).is_null() {
        None
    } else {
        Some(to_top_down(screen_visible_frame(screen), primary_top))
    };
    (rect, monitor)
}

use crate::state::{DropRecord, PillState, WindowMode};

// ── CVDisplayLink & timing ───────────────────────────────────────

#[link(name = "CoreVideo", kind = "framework")]
extern "C" {
    fn CVDisplayLinkCreateWithActiveCGDisplays(link_out: *mut *mut c_void) -> i32;
    fn CVDisplayLinkSetOutputCallback(
        link: *mut c_void,
        callback: extern "C" fn(
            *mut c_void,
            *const c_void,
            *const c_void,
            u64,
            *mut u64,
            *mut c_void,
        ) -> i32,
        context: *mut c_void,
    ) -> i32;
    fn CVDisplayLinkStart(link: *mut c_void) -> i32;
}

extern "C" {
    fn dispatch_async_f(queue: *mut c_void, context: *mut c_void, work: extern "C" fn(*mut c_void));
    static _dispatch_main_q: u8;
}

// ── Thread-local shared state ─────────────────────────────────────

struct AppContext {
    state: Rc<PillState>,
    receiver: RefCell<Receiver<InMessage>>,
    window: id,
    view: id,
    entry: id,
    quit: Cell<bool>,
    last_tick_time: Cell<f64>,
    embedded: bool,
}

thread_local! {
    static APP_CTX: RefCell<Option<AppContext>> = const { RefCell::new(None) };
}

fn with_ctx<R>(f: impl FnOnce(&AppContext) -> R) -> Option<R> {
    APP_CTX.with(|cell| cell.borrow().as_ref().map(f))
}

// ── CVDisplayLink vsync callback ─────────────────────────────────

static NEEDS_TICK: AtomicBool = AtomicBool::new(false);

extern "C" fn display_link_callback(
    _link: *mut c_void,
    _now: *const c_void,
    _output_time: *const c_void,
    _flags_in: u64,
    _flags_out: *mut u64,
    _context: *mut c_void,
) -> i32 {
    if !NEEDS_TICK.swap(true, Ordering::Release) {
        unsafe {
            let main_q = &_dispatch_main_q as *const u8 as *mut c_void;
            dispatch_async_f(main_q, std::ptr::null_mut(), main_thread_tick);
        }
    }
    0
}

extern "C" fn main_thread_tick(_context: *mut c_void) {
    NEEDS_TICK.store(false, Ordering::Release);
    perform_tick();
}

// ── Custom NSView ─────────────────────────────────────────────────

fn register_pill_view_class() -> &'static Class {
    let superclass = Class::get("NSView").unwrap();
    let mut decl = ClassDecl::new("MausVoicePillView", superclass).unwrap();

    unsafe {
        decl.add_method(
            sel!(drawRect:),
            draw_rect as extern "C" fn(&Object, Sel, NSRect),
        );
        decl.add_method(
            sel!(isFlipped),
            is_flipped as extern "C" fn(&Object, Sel) -> BOOL,
        );
        decl.add_method(
            sel!(acceptsFirstResponder),
            accepts_first_responder as extern "C" fn(&Object, Sel) -> BOOL,
        );
        decl.add_method(
            sel!(acceptsFirstMouse:),
            accepts_first_mouse as extern "C" fn(&Object, Sel, id) -> BOOL,
        );
        decl.add_method(
            sel!(mouseDown:),
            mouse_down as extern "C" fn(&Object, Sel, id),
        );
        decl.add_method(
            sel!(mouseEntered:),
            mouse_entered as extern "C" fn(&Object, Sel, id),
        );
        decl.add_method(
            sel!(mouseMoved:),
            mouse_moved as extern "C" fn(&Object, Sel, id),
        );
        // AppKit delivers movement with the left button held separately from
        // ordinary hover motion. Both paths share the same cursor and arm policy.
        decl.add_method(
            sel!(mouseDragged:),
            mouse_moved as extern "C" fn(&Object, Sel, id),
        );
        decl.add_method(
            sel!(cursorUpdate:),
            cursor_update as extern "C" fn(&Object, Sel, id),
        );
        decl.add_method(
            sel!(mouseExited:),
            mouse_exited as extern "C" fn(&Object, Sel, id),
        );
        decl.add_method(sel!(mouseUp:), mouse_up as extern "C" fn(&Object, Sel, id));
        decl.add_method(
            sel!(scrollWheel:),
            scroll_wheel as extern "C" fn(&Object, Sel, id),
        );
        decl.add_method(
            sel!(updateTrackingAreas),
            update_tracking_areas as extern "C" fn(&Object, Sel),
        );
        decl.add_method(
            sel!(tick:),
            tick_callback as extern "C" fn(&Object, Sel, id),
        );
        decl.add_method(
            sel!(hitTest:),
            hit_test as extern "C" fn(&Object, Sel, NSPoint) -> id,
        );
        decl.add_method(
            sel!(textFieldAction:),
            text_field_action as extern "C" fn(&Object, Sel, id),
        );
        decl.add_method(
            sel!(controlTextDidChange:),
            control_text_did_change as extern "C" fn(&Object, Sel, id),
        );
        decl.add_method(
            sel!(control:textView:doCommandBySelector:),
            control_do_command as extern "C" fn(&Object, Sel, id, id, Sel) -> BOOL,
        );
        decl.add_method(
            sel!(cancelOperation:),
            cancel_operation as extern "C" fn(&Object, Sel, id),
        );
    }

    decl.register()
}

fn register_pill_window_class() -> &'static Class {
    let superclass = Class::get("NSPanel").unwrap();
    let mut decl = ClassDecl::new("MausVoicePillWindow", superclass).unwrap();

    unsafe {
        decl.add_method(
            sel!(canBecomeKeyWindow),
            can_become_key_window as extern "C" fn(&Object, Sel) -> BOOL,
        );
    }

    decl.register()
}

/// Registers the object that listens for a screen-parameter change.
///
/// macOS has no per-window notification for "the displays changed". It posts
/// `NSApplicationDidChangeScreenParametersNotification` on the default
/// notification centre, and a response is required: when a display sleeps,
/// disconnects, changes resolution or changes scale, AppKit relocates the
/// windows it thinks no longer fit, and nothing tells the window whether the
/// move was its or the user's. Without an observer the pill is left wherever
/// AppKit put it, and its next save stores that instead of the place the user
/// chose.
fn register_screen_observer_class() -> &'static Class {
    if let Some(known) = Class::get("MausVoiceScreenObserver") {
        return known;
    }
    let superclass = Class::get("NSObject").unwrap();
    let mut decl = ClassDecl::new("MausVoiceScreenObserver", superclass).unwrap();
    // SAFETY: the selector and the trampoline agree on the signature
    // `(self, _cmd, NSNotification *)`, which is what the notification centre
    // sends.
    unsafe {
        decl.add_method(
            sel!(screenParametersChanged:),
            screen_parameters_changed as extern "C" fn(&Object, Sel, id),
        );
    }
    decl.register()
}

/// `NSApplicationDidChangeScreenParametersNotification` handler.
///
/// Runs on the main thread, synchronously with the notification, which is the
/// only point at which the new display list is guaranteed to be readable.
extern "C" fn screen_parameters_changed(_this: &Object, _sel: Sel, _notification: id) {
    let _ = with_ctx(|ctx| unsafe {
        // A quit hides the embedded pill but leaves this context and its
        // observer alive, so AppKit can still post a display change after it.
        // Moving a hidden window would publish a position nobody chose.
        if ctx.quit.get() {
            return;
        }
        // The arrangement is read here, once, and handed to the reconciliation.
        // Enumerating again inside it would let the two calls disagree, and a
        // reconciliation that ran against an arrangement the poll did not record
        // would be treated as handled while the recorded one stays unexamined.
        let Some((areas, primary_top)) = display_areas() else {
            // No screens is not evidence that the pill's screen is gone: every
            // display disconnecting briefly looks like this. Leaving the window
            // alone is what keeps its position intact for when one comes back.
            return;
        };
        if reconcile_display_layout(ctx.window, &ctx.state, &areas, primary_top) {
            // The arrangement this callback handled is the baseline now. Left
            // unrecorded, a layout that returns to the polled one before the next
            // poll compares equal and is never looked at, so the placement this
            // callback chose for the other arrangement would survive.
            ctx.state.layout_poll.borrow_mut().seed(
                drag_now(),
                rust_pill_shared::layout::layout_signature(&areas),
            );
        }
    });
}

/// Start observing screen-parameter changes. The observer is never removed: the
/// pill owns it for the life of the process, and the notification centre holds it
/// weakly enough that a leaked registration cannot outlive the app.
unsafe fn observe_screen_parameters() {
    let observer_class = register_screen_observer_class();
    let observer: id = msg_send![observer_class, new];
    let center: id = msg_send![class!(NSNotificationCenter), defaultCenter];
    let name: id = ns_string("NSApplicationDidChangeScreenParametersNotification");
    let _: () = msg_send![center,
        addObserver:observer
        selector:sel!(screenParametersChanged:)
        name:name
        object:nil
    ];
}

// ── ObjC method implementations ──────────────────────────────────

extern "C" fn is_flipped(_this: &Object, _sel: Sel) -> BOOL {
    YES
}

extern "C" fn accepts_first_responder(_this: &Object, _sel: Sel) -> BOOL {
    YES
}

extern "C" fn can_become_key_window(_this: &Object, _sel: Sel) -> BOOL {
    let is_typing = with_ctx(|ctx| ctx.state.is_typing());
    if is_typing.unwrap_or(false) {
        YES
    } else {
        NO
    }
}

extern "C" fn accepts_first_mouse(_this: &Object, _sel: Sel, _event: id) -> BOOL {
    YES
}

extern "C" fn mouse_down(_this: &Object, _sel: Sel, event: id) {
    // Don't call super — prevents the window from stealing focus on click
    with_ctx(|ctx| {
        unsafe {
            let loc: NSPoint = msg_send![event, locationInWindow];
            let view_loc = convert_point_to_view(_this as *const _ as *mut _, loc);
            ctx.state.drag_cancelled.set(false);
            // Before the body test, so a press on a side control reaches the paint.
            ctx.state.button_held.set(true);
            // Every per-gesture latch is reset here, not just the ones this branch
            // sets. A body press whose `mouseUp:` never arrived leaves
            // `press_began_on_body` standing, and the next press on a control would
            // then run the body slop test against the old body origin and drop a
            // stationary click that ended far from it.
            ctx.state.press_began_on_body.set(false);
            // The armed-drag latch too, for the same reason: left standing from a drag
            // whose release never arrived, the next press on a control would read it as
            // a drag and refuse the click the user made.
            ctx.state.release_was_dragging.set(false);
            ctx.state.release_decided.set(false);
            ctx.state
                .press_arm
                .set(rust_pill_shared::PressArm::NotOnBody);
            // Start long-press tracking if clicking on the pill body
            if input::is_on_pill_at(&ctx.state, view_loc.x, view_loc.y) {
                if ctx.state.drag_motion.borrow_mut().interrupt_settle() {
                    persist_drag_position(&ctx.state, ctx.window);
                }
                ctx.state.pointer_down.set(true);
                ctx.state.long_press_active.set(true);
                ctx.state.long_press_elapsed.set(0.0);
                ctx.state.press_feedback.record_press();
                ctx.state.press_began_on_body.set(true);
                // Whether this press could have dragged when it began. The tick that
                // finds the pill undraggable reads it, so the click that stops a take
                // -- never a candidate for a drag -- is not refused as one.
                ctx.state
                    .press_arm
                    .set(rust_pill_shared::PressArm::for_press(
                        true,
                        drag_available(&ctx.state),
                    ));
                // Both ends of the slop are kept in screen space: this point below
                // is the event's own window coordinate, while `tick_long_press`
                // subtracts the window origin from the global pointer. Mixing the
                // two made the measurement depend on where the window sits -- a pill
                // away from the origin read as a hand that had already travelled,
                // and the drag armed on the first tick with the pointer still.
                //
                // A DPI or layout change can move the window between the press and
                // that tick. Keeping both ends in screen space means the window
                // moving is not the pointer moving, which is the distinction the
                // slop exists to make.
                let screen: NSPoint = msg_send![ctx.window, convertPointToScreen: loc];
                ctx.state.long_press_start_x.set(screen.x);
                ctx.state.long_press_start_y.set(screen.y);
                // The grab point for the drag this press may become, taken now
                // rather than when it arms. The movement route arms on the first
                // tick past the slop, by which time the pointer has already moved;
                // anchoring there threw that travel away and the pill lagged the
                // hand. Window coordinates, because the anchor is measured against
                // the window that is about to move.
                //
                // Flipped into the controller's space, which is the window's own:
                // the view this point came from is y-down, while the controller
                // subtracts the offset from a bottom-up screen pointer and hands
                // its answer straight to `set_window_origin`. Storing the view's y
                // made the offset the pill's height minus the press, so a press 80
                // points above a 600-point window's bottom stored 520 -- and the
                // first held frame then asked for an origin 440 points below where
                // the window already was. The x axis needs nothing: it is not
                // flipped. Windows and GTK measure their grab at arm time, in the
                // space their pointer is already in, which is why this is the only
                // backend that has to convert.
                //
                // The height comes from the frame rather than the view: the view
                // is flipped, so `isFlipped` is true and its own bounds are y-down.
                let flip_h = window_frame(ctx.window).size.height;
                ctx.state
                    .drag_grab
                    .set((view_loc.x, drag_grab_for(view_loc.y, flip_h)));
                // Through `set_drag_cursor` rather than a closed hand written
                // here, so the press, the entry and the interior motion all name
                // the cursor from one rule and cannot drift apart.
                set_drag_cursor(&ctx.state, view_loc.x, view_loc.y); // The guard is armed where the drag actually arms, in
                                                                     // `tick_long_press`. Arming it here would clear a previous drop's
                                                                     // hold on every click, including a click that never becomes a drag,
                                                                     // and that drop would then be written before its own hold expired.
            }
        }
    });
}

extern "C" fn draw_rect(this: &Object, _sel: Sel, _dirty: NSRect) {
    with_ctx(|ctx| unsafe {
        let ns_ctx: id = msg_send![class!(NSGraphicsContext), currentContext];
        let cg_ctx: gfx::CGContextRef = msg_send![ns_ctx, CGContext];
        let bounds: NSRect = msg_send![this, bounds];
        let gfx_ctx = Ctx::new(cg_ctx);
        ctx.state.presented_owner.borrow_mut().stage();
        draw::draw_all(&gfx_ctx, &ctx.state, bounds.size.width, bounds.size.height);
        input::capture_presented_hit_geometry(&ctx.state);
        // This is the draw callback, not a compositor presentation acknowledgement.
        ctx.state.presented_owner.borrow_mut().publish();
        // Record what reached the screen, so the boundary rig's gate can ask
        // "is this different from what was drawn?" rather than watching a spring
        // that legitimately stops moving on the frame the landed shape appears.
        ctx.state.boundary.borrow().mark_painted();
        // The stale flag is consumed by the draw that answers it, so a paint-only
        // change costs exactly one frame and the resting pill goes quiet again.
        ctx.state.stale.set(false);
        // Retire the reduced-motion selector jump here, beside the two records above,
        // and not at the `needs_redraw()` gate that queues the frame. The jump can be
        // the only reason that gate is asking -- `advance` writes the blend straight to
        // its target under reduced motion and zeroes the velocity, so nothing else
        // says the selector moved. Retiring it when the draw was merely requested
        // cleared the reason before the frame existed, so a draw that did not reach
        // the surface left the selector painted on its old side while its input target
        // had already moved. GTK records the same outcome in `record_draw_outcome`.
        ctx.state.selector_placement.borrow().note_drawn();
    });
}

/// Names the cursor as the pointer enters the tracking area.
///
/// This cannot be left empty. `cursorUpdate:` only reaches the window while the app
/// is active, and the panel is `NSWindowStyleMaskNonactivatingPanel`, so it is
/// normally inactive for the whole gesture. The always-active area still delivers
/// `mouseEntered:` -- and an entry is only reported once, so a pointer that does not
/// move leaves the arrow sitting on the drag handle until the first motion event,
/// which is the bug this handler closes. The event carries the position, so the entry
/// asks exactly the question `mouse_moved` does.
extern "C" fn mouse_entered(this: &Object, _sel: Sel, event: id) {
    with_ctx(|ctx| unsafe {
        let loc: NSPoint = msg_send![event, locationInWindow];
        let view_loc = convert_point_to_view((this as *const Object).cast_mut(), loc);
        set_drag_cursor(&ctx.state, view_loc.x, view_loc.y);
    });
}

/// Re-settle the pointer over a pill that no longer owns it.
///
/// `set_drag_cursor` only runs when the pointer moves or crosses the tracking area,
/// and a tracking area does not fire again while the pointer stays inside it. So a
/// gesture a reset or a clear cancelled left the closed hand on screen indefinitely if
/// the user did not move -- the cursor described a drag that had already ended. Asking
/// where the pointer is re-decides it without waiting for an event.
///
/// The app is not asked whether it is active: the panel is nonactivating, so it
/// normally is not, and `set_drag_cursor` documents the same exclusion.
unsafe fn settle_cursor(ctx: &AppContext) {
    let mouse: NSPoint = msg_send![class!(NSEvent), mouseLocation];
    let window_frame: NSRect = msg_send![ctx.window, frame];
    // `mouseLocation` is in screen space, and a window's content coordinates are
    // bottom-left origin too -- the same space `locationInWindow` reports, which every
    // other cursor handler passes straight to `convertPoint:fromView:nil`. So this is
    // a translation and nothing else: the flip belongs to the view (`isFlipped` is
    // YES, so the view's own y is down from the window top) and
    // `convertPoint:fromView:nil` performs it.
    //
    // Flipping here as well inverted the hand: the cursor was decided for a point the
    // same distance above the window's *top* as the pointer really was above its
    // bottom, so over a pill at either end of a tall window the arrow and the open
    // hand were swapped. Only the no-event path was affected; `mouseEntered:`,
    // `mouseMoved:` and the tracking-area update all use `locationInWindow`, which is
    // why moving the pointer corrected the cursor and hiding it did not.
    let in_window = NSPoint::new(
        mouse.x - window_frame.origin.x,
        mouse.y - window_frame.origin.y,
    );
    let view_loc = convert_point_to_view(ctx.view, in_window);
    set_drag_cursor(&ctx.state, view_loc.x, view_loc.y);
}

/// There is deliberately no `[NSApp isActive]` guard here, though it looks like
/// the tidy thing to add: the panel is
/// `NSWindowStyleMaskNonactivatingPanel`, whose whole point is to take input
/// without activating the app, so the app is normally *inactive* for the entire
/// gesture. A guard on it would suppress every cursor this function exists to
/// set.
unsafe fn set_drag_cursor(state: &PillState, x: f64, y: f64) {
    // The open hand is a promise that the body will move. Recording, a transcript
    // under review and the assistant panel all refuse the press -- it becomes a click
    // that stops or resumes the take -- so the body alone is not the question to ask.
    // Windows asks `drag_available` here and GTK asks the same rule; the two platforms
    // from before this change named the hand from the body and offered a drag the
    // gesture would not perform.
    let draggable = drag_available(state);
    let on_body = input::is_on_pill_at(state, x, y);
    let held_can_drag = rust_pill_shared::held_drag_cursor(
        state.dragging.get(),
        state.long_press_active.get(),
        state.press_arm.get(),
        drag_available(state),
    );
    // A side control outranks the body, and a held control keeps the pointing
    // hand: the press is a button press whether or not the drag can arm. GTK
    // applies the same order, and Windows reaches it through its drawn regions.
    let on_control = rust_pill_shared::interaction::control_under_pointer(
        &state.click_regions.borrow(),
        (x, y),
        state.content_offset(),
    )
    .is_some();
    let pointing_hand: id = msg_send![class!(NSCursor), pointingHandCursor];
    let cursor: id = if state.pointer_down.get() {
        if held_can_drag {
            msg_send![class!(NSCursor), closedHandCursor]
        } else if on_control {
            pointing_hand
        } else {
            msg_send![class!(NSCursor), arrowCursor]
        }
    } else if on_control {
        pointing_hand
    } else if on_body && draggable {
        msg_send![class!(NSCursor), openHandCursor]
    } else {
        msg_send![class!(NSCursor), arrowCursor]
    };
    let _: () = msg_send![cursor, set];
}

extern "C" fn cursor_update(this: &Object, _sel: Sel, event: id) {
    with_ctx(|ctx| unsafe {
        let loc: NSPoint = msg_send![event, locationInWindow];
        let view_loc = convert_point_to_view((this as *const Object).cast_mut(), loc);
        set_drag_cursor(&ctx.state, view_loc.x, view_loc.y);
    });
}

/// Names the cursor for interior motion.
///
/// `cursorUpdate:` is an entry notification, so it does not repeat while the
/// pointer stays inside a large tracking area: a pointer that arrives in the
/// transparent padding around the body and then moves onto the body would keep
/// the arrow. The event carries the position, so interior motion asks the same
/// question the entry path does.
extern "C" fn mouse_moved(this: &Object, _sel: Sel, event: id) {
    with_ctx(|ctx| unsafe {
        let loc: NSPoint = msg_send![event, locationInWindow];
        let view_loc = convert_point_to_view((this as *const Object).cast_mut(), loc);
        let screen: NSPoint = msg_send![ctx.window, convertPointToScreen: loc];
        set_drag_cursor(&ctx.state, view_loc.x, view_loc.y);
        arm_drag_if_moved(&ctx.state, ctx.window, (screen.x, screen.y));
        // A release can arrive before the next display tick. Retain every held
        // event's own screen position for the controller's release destination.
        if ctx.state.dragging.get() {
            ctx.state
                .drag_motion
                .borrow_mut()
                .push_sample(screen.x, screen.y, drag_now());
        }
    });
}

/// Turns a press that has travelled past the slop into a drag, immediately.
///
/// The frame tick does this too, but a press and release inside one tick never
/// reach it: `mouse_up` ends the gesture and only runs the click predicate, so a
/// flick that begins and ends between two frames neither moved the pill nor was
/// read as a drag. The release's own slop test then suppresses the click, and
/// the gesture does nothing at all. GTK has armed from its move handler since
/// its drag existed.
///
/// It asks exactly what the tick asks, in the same order: the press must still
/// be armed for a drag, and it must have moved. A press that was never offered a
/// drag cannot acquire one by moving.
fn arm_drag_if_moved(state: &PillState, window: id, mouse: (f64, f64)) {
    if !state.pointer_down.get() {
        return;
    }
    let moved = rust_pill_shared::moved_past_drag_slop(
        (
            state.long_press_start_x.get(),
            state.long_press_start_y.get(),
        ),
        mouse,
    );
    // A click-only body press cannot arm, but an observed out-and-back
    // excursion must still disqualify it even after the hold tick stopped.
    if rust_pill_shared::excursion_withdraws_click(
        state.pointer_down.get(),
        state.press_began_on_body.get(),
        state.press_arm.get(),
        moved,
    ) {
        state.drag_cancelled.set(true);
    }
    if !state.long_press_active.get()
        || !rust_pill_shared::may_still_arm_a_drag(state.press_arm.get())
        || !moved
    {
        return;
    }
    if !drag_available(state) {
        state.long_press_active.set(false);
        state.long_press_elapsed.set(0.0);
        state.drag_cancelled.set(true);
        return;
    }
    arm_drag(state, window);
}

extern "C" fn mouse_exited(_this: &Object, _sel: Sel, _event: id) {
    with_ctx(|ctx| {
        // Dragging the pill drags its window, so the pointer routinely crosses
        // the tracking area's edge mid-gesture. Honouring that exit would
        // collapse the pill under the user's own drag.
        if ctx.state.pointer_down.get() {
            return;
        }
        // The hand has to open as the pointer leaves. The motion area reports
        // entry and interior motion, and nothing reports an exit, so a pointer
        // that leaves an unpressed pill would keep the open hand over whatever
        // it moved onto until that target sets a cursor of its own.
        unsafe {
            let arrow: id = msg_send![class!(NSCursor), arrowCursor];
            let _: () = msg_send![arrow, set];
        }
        // Leaving the tracking area is decisive: exit now instead of waiting
        // out the grace, and reset the controller so it cannot disagree.
        let was_hovered = ctx.state.hover_intent.borrow_mut().reset();
        ctx.state.hovered.set(false);
        if was_hovered {
            ipc::send(&OutMessage::Hover { hovered: false });
        }
    });
}

extern "C" fn mouse_up(_this: &Object, _sel: Sel, event: id) {
    with_ctx(|ctx| {
        ctx.state.button_held.set(false);
        // Whether we were dragging. The backstop can end the gesture before this event
        // is dispatched, and then the live flag is already false -- a hold that armed a
        // drag and released without travelling would read as a stationary click and
        // start dictation. So when the gesture has already ended, read the latch
        // `end_drag` wrote at that moment; otherwise read `dragging` itself, because the
        // latch still describes the gesture before this one.
        let was_dragging = if ctx.state.release_decided.get() {
            ctx.state.release_was_dragging.get()
        } else {
            ctx.state.dragging.get()
        };
        // The press origin below is a *body* press origin: `mouse_down` records it
        // only inside the `is_on_pill_at` branch, which is the same branch that
        // sets `pointer_down`. A press on a control (Pause, the style selector)
        // never writes it, so it would still hold the previous body press or the
        // `(0, 0)` initial value. Read the flag before `end_drag` clears it.
        // Read from the latch, not from `pointer_down`: the release backstop polls the
        // pressed-button mask and ends the gesture through `end_drag`, which clears that
        // flag -- so a release dispatched after it would read as a control press and
        // skip the slop test entirely.
        let began_on_body = ctx.state.press_began_on_body.get();
        ctx.state.press_began_on_body.set(false);
        // Where the press ended, in the same screen space `mouse_down` stored its
        // start in, so the release can apply the same slop test the tick does. A
        // fast flick can begin and end between two ticks: the tick that arms the
        // drag never runs, `dragging` is still false, and the click would fire at
        // the end of a gesture the user made as a drag.
        let released_in_screen = unsafe {
            let loc: NSPoint = msg_send![event, locationInWindow];
            let screen: NSPoint = msg_send![ctx.window, convertPointToScreen: loc];
            (screen.x, screen.y)
        };
        // End the gesture and start the release settle (if still dragging)
        // through the shared teardown, so the mouseUp path and the frame-tick
        // missed-release backstop cannot drift apart.
        let now = drag_now();
        end_drag(&ctx.state, ctx.window, now);

        // Only fire the click when this release is one. The rule lives in the shared
        // crate so the three platforms cannot disagree about what a click is.
        let is_click = rust_pill_shared::release_is_a_click(
            was_dragging,
            ctx.state.drag_cancelled.get(),
            began_on_body,
            (
                ctx.state.long_press_start_x.get(),
                ctx.state.long_press_start_y.get(),
            ),
            released_in_screen,
        );
        if is_click {
            unsafe {
                let loc: NSPoint = msg_send![event, locationInWindow];
                let view_loc = convert_point_to_view((_this as *const Object).cast_mut(), loc);
                input::handle_click(&ctx.state, view_loc.x, view_loc.y, began_on_body);
            }
        }

        // The hand is open again unless the drag carried the pointer off the
        // body; the tracking area will not fire again while it stays inside.
        unsafe {
            let loc: NSPoint = msg_send![event, locationInWindow];
            let view_loc = convert_point_to_view((_this as *const Object).cast_mut(), loc);
            set_drag_cursor(&ctx.state, view_loc.x, view_loc.y);
        }

        // Hover was pinned for the duration of the gesture; now that the
        // pointer is free, settle it against the cursor's real position so a
        // drag ending away from the pill collapses instead of staying open.
        update_hover(ctx.view, ctx);
    });
}

extern "C" fn scroll_wheel(_this: &Object, _sel: Sel, event: id) {
    with_ctx(|ctx| unsafe {
        let precise: bool = msg_send![event, hasPreciseScrollingDeltas];
        let dy: f64 = if precise {
            msg_send![event, scrollingDeltaY]
        } else {
            let line_dy: f64 = msg_send![event, deltaY];
            line_dy * 30.0
        };
        input::handle_scroll(&ctx.state, dy);
    });
}

extern "C" fn update_tracking_areas(this: &Object, _sel: Sel) {
    unsafe {
        // Remove existing tracking areas
        let areas: id = msg_send![this, trackingAreas];
        let count: usize = msg_send![areas, count];
        for i in (0..count).rev() {
            let area: id = msg_send![areas, objectAtIndex:i];
            let _: () = msg_send![this, removeTrackingArea:area];
        }

        // Two areas, because one set of bits cannot ask for both. Both cover
        // the visible rect, so the rectangle argument is ignored.
        let bounds: NSRect = msg_send![this, bounds];

        // Motion and hover: NSTrackingMouseEnteredAndExited | NSTrackingMouseMoved
        // | NSTrackingActiveAlways | NSTrackingInVisibleRect. Always-active is
        // the point: 0x10 and 0x20 are the first-responder and key-window bits
        // and this panel refuses to become key, so an area built from those is
        // never active and delivers nothing at all.
        let moves: usize = 0x01 | 0x02 | 0x80 | 0x200;
        let area: id = msg_send![class!(NSTrackingArea), alloc];
        let area: id = msg_send![area, initWithRect:bounds options:moves owner:this userInfo:nil];
        let _: () = msg_send![this, addTrackingArea:area];
        // `alloc`/`init` handed us a reference and `addTrackingArea:` took its own, so
        // ours has to be given back or every call to this method leaks one area per
        // pair. AppKit calls this again whenever the visible rect changes, so the leak
        // is not a one-off: it accumulates for the life of the process.
        let _: () = msg_send![area, release];

        // Entry, for the cursor: NSTrackingCursorUpdate |
        // NSTrackingActiveInActiveApp | NSTrackingInVisibleRect. It cannot ride
        // on the area above, because NSTrackingArea.h says of
        // NSTrackingActiveAlways: "Not supported for NSTrackingCursorUpdate."
        // What this buys is the pointer resting still over the pill as the app
        // becomes active, which no motion event reports.
        let cursor: usize = 0x04 | 0x40 | 0x200;
        let area: id = msg_send![class!(NSTrackingArea), alloc];
        let area: id = msg_send![area, initWithRect:bounds options:cursor owner:this userInfo:nil];
        let _: () = msg_send![this, addTrackingArea:area];
        // Same balance as the motion area above.
        let _: () = msg_send![area, release];

        // Call super
        let superclass = Class::get("NSView").unwrap();
        let _: () = msg_send![super(this, superclass), updateTrackingAreas];
    }
}

extern "C" fn hit_test(this: &Object, _sel: Sel, point: NSPoint) -> id {
    let interactive = with_ctx(|ctx| unsafe {
        let local: NSPoint = msg_send![this, convertPoint:point fromView:nil];
        input::is_interactive_at(&ctx.state, local.x, local.y)
    });

    if interactive.unwrap_or(false) {
        unsafe {
            let superclass = Class::get("NSView").unwrap();
            msg_send![super(this, superclass), hitTest:point]
        }
    } else {
        nil
    }
}

/// Read what a text field currently holds. A field that hands back nothing at
/// all reads as an empty string, and bytes that are not valid UTF-8 are
/// replaced rather than dropping the whole entry.
///
/// # Safety
/// `field` must be a live `NSTextField`.
unsafe fn field_string(field: id) -> String {
    let ns_text: id = msg_send![field, stringValue];
    if ns_text.is_null() {
        return String::default();
    }
    let cstr: *const std::os::raw::c_char = msg_send![ns_text, UTF8String];
    if cstr.is_null() {
        return String::default();
    }
    std::ffi::CStr::from_ptr(cstr)
        .to_string_lossy()
        .into_owned()
}

extern "C" fn text_field_action(_this: &Object, _sel: Sel, sender: id) {
    with_ctx(|ctx| {
        if !ctx.state.presented_entry_is_current() {
            return;
        }
        unsafe {
            *ctx.state.entry_text.borrow_mut() = field_string(sender);
        }
        // Enter submits: an insert decision while a transcript is under review,
        // a message to the assistant otherwise.
        if input::submit_entry(&ctx.state) {
            set_entry_text("");
        }
    });
}

/// Mirror every keystroke into state, the way the GTK pill does on `changed`.
///
/// The field only fires its action once the edit is committed, so without this
/// the buttons on the review panel would answer with the text as it stood at
/// the last frame instead of the text on screen.
extern "C" fn control_text_did_change(_this: &Object, _sel: Sel, notification: id) {
    with_ctx(|ctx| unsafe {
        if !ctx.state.presented_entry_is_current() {
            return;
        }
        let control: id = msg_send![notification, object];
        *ctx.state.entry_text.borrow_mut() = field_string(control);
        // ...and the other direction: the mirror emptied without the field being told, so
        // it is still showing text that has already gone. Safe to read here because
        // `entry_text` mirrors every keystroke, so it is empty only when something emptied
        // it. The Windows pill reconciles the same way; GTK does it where the entry reloads.
        if input::entry_should_be_cleared(&ctx.state.entry_text.borrow(), &field_string(control)) {
            set_entry_text("");
        }
    });
}

/// Escape while a transcript is under review cancels it, the same as on the
/// Windows pill. The field editor holds the keyboard while the entry is being
/// edited, and it routes Escape here as `cancelOperation:`. Every other command
/// keeps its standard behaviour.
extern "C" fn control_do_command(
    _this: &Object,
    _sel: Sel,
    _control: id,
    _text_view: id,
    command: Sel,
) -> BOOL {
    if command != sel!(cancelOperation:) {
        return NO;
    }
    if cancel_pending_review() {
        YES
    } else {
        NO
    }
}

/// Escape when the panel, rather than its entry, holds the keyboard.
///
/// The chain deliberately stops here: an Escape with no review to answer must
/// not travel up to the panel, which would close the pill window.
extern "C" fn cancel_operation(_this: &Object, _sel: Sel, _sender: id) {
    cancel_pending_review();
}

/// Send a cancel decision for the transcript under review, if there is one.
/// Returns whether a review was cancelled.
fn cancel_pending_review() -> bool {
    with_ctx(|ctx| {
        if !ctx.state.presented_owner.borrow().is_current() {
            // Consume Escape for a pending replacement without answering it or
            // passing the key up to a window that could close underneath it.
            return ctx.state.pending_review_id().is_some();
        }
        match ctx.state.pending_review_id() {
            Some(review_id) => {
                input::send_review_decision(&review_id, "cancel", None);
                true
            }
            None => false,
        }
    })
    .unwrap_or(false)
}

/// Put `text` in the panel's text field. Used to load a transcript into the
/// entry for review and to empty the field once it has been answered.
pub(crate) fn set_entry_text(text: &str) {
    with_ctx(|ctx| unsafe {
        with_ns_string(text, |ns| {
            let _: () = msg_send![ctx.entry, setStringValue:ns];
        });
    });
}

/// NSTimer callback: triggers one animation/interaction tick.
extern "C" fn tick_callback(_this: &Object, _sel: Sel, _timer: id) {
    perform_tick();
}

/// Runs one frame of the pill loop: processes queued IPC messages, advances
/// the springs/animations, and repaints when the state changed.
fn perform_tick() {
    APP_CTX.with(|cell| {
        let borrow = cell.borrow();
        let Some(ctx) = borrow.as_ref() else { return };

        // Keep the real elapsed time for travel staleness; cap the separate
        // animation step so a stall cannot jump the springs.
        let now = drag_now();
        let prev = ctx.last_tick_time.get();
        ctx.last_tick_time.set(now);
        let elapsed = if prev == 0.0 { 1.0 / 60.0 } else { now - prev };
        let dt = rust_pill_shared::spring::animation_frame_dt(elapsed);

        // Process IPC messages
        let rx = ctx.receiver.borrow();
        while let Ok(msg) = rx.try_recv() {
            apply_message(ctx, msg, dt, now);
        }
        drop(rx);

        if ctx.quit.get() {
            quit_app(ctx);
            return;
        }

        finish_frame(ctx, dt, elapsed, now);
    });
}

/// Applies one queued IPC message.
///
/// A message whose arm carries its own branching lives in its own function, so
/// this match stays one arm per message and each decision is read on its own.
fn apply_message(ctx: &AppContext, msg: InMessage, dt: f64, now: f64) {
    ctx.state.redraw.dirty.set(true);
    match msg {
        InMessage::Phase { phase, seq } => {
            // A phase change owes a frame even when every spring is settled: `Loading`
            // to `Idle` zeroes the offsets in place, so the motion predicate answers
            // "nothing to draw" and the loading frame would stay up.
            if ctx
                .state
                .indicator
                .apply_phase(phase, seq, reduced_motion, || clear_flash(&ctx.state))
            {
                ctx.state.stale.set(true);
            }
        }
        InMessage::Levels { levels } => {
            *ctx.state.pending_levels.borrow_mut() = levels;
        }
        InMessage::StyleInfo { count, name } => {
            let count_changed = ctx.state.style_count.replace(count) != count;
            // The count controls selector visibility just as the name controls its
            // text. Either can change while every motion term is settled.
            let changed = count_changed || *ctx.state.style_name.borrow() != name;
            *ctx.state.style_name.borrow_mut() = name;
            if changed {
                ctx.state.stale.set(true);
            }
        }
        InMessage::Toast {
            message,
            toast_type,
            duration,
            action,
            action_label,
            reject_action,
            reject_action_label,
        } => {
            ctx.state.show_flash(ToastContent {
                message,
                is_error: toast_type.as_deref() == Some("error"),
                duration,
                action,
                action_label,
                reject_action,
                reject_action_label,
            });
            ctx.state
                .flash_generation
                .set(ctx.state.flash_generation.get().wrapping_add(1));
            ctx.state.stale.set(true);
        }
        InMessage::DismissToast => {
            clear_flash(&ctx.state);
        }
        InMessage::Fireworks { message } => {
            ctx.state.celebrate(
                &message,
                rust_pill_shared::fireworks::FIREWORKS_TOTAL_DURATION,
            );

            rust_pill_shared::fireworks::Fireworks {
                active: &ctx.state.fireworks_active,
                elapsed: &ctx.state.fireworks_elapsed,
                next_launch: &ctx.state.fireworks_next_launch,
                rockets: &ctx.state.fireworks_rockets,
            }
            .restart(reduced_motion());
        }
        InMessage::Flame { message } => {
            ctx.state
                .celebrate(&message, rust_pill_shared::flame::FLAME_TOTAL_DURATION);

            ctx.state.flame_active.set(true);
            ctx.state.flame_elapsed.set(0.0);
            ctx.state.flame_tongues.borrow_mut().clear();
        }
        InMessage::FlashBlue => {
            ctx.state.flash_blue_active.set(true);
            ctx.state.flash_blue_elapsed.set(0.0);
        }
        InMessage::BroadcastTranscript { text } => {
            *ctx.state.transcript_text.borrow_mut() = text;
            ctx.state.transcript_time_since_update.set(0.0);
            ctx.state.transcript_has_message.set(true);
        }
        InMessage::StageText { text } => {
            let stage = rust_pill_shared::active_stage_text(text.as_deref());
            *ctx.state.stage_text.borrow_mut() = stage.map(str::to_owned);
        }
        InMessage::Outcome {
            text,
            tone,
            duration_ms,
            seq,
        } => {
            ctx.state.show_outcome(
                &text,
                OutcomeTone::from_wire(tone.as_deref()),
                duration_ms.unwrap_or(OUTCOME_DEFAULT_DURATION_MS),
                seq,
            );
        }
        InMessage::Visibility { visibility } => {
            ctx.state.visibility.set(visibility);
        }
        InMessage::WindowSize { ref size } => {
            let mode = WindowMode::from_size(size);
            ctx.state.window_mode.set(mode);
        }
        InMessage::AssistantState { .. } => on_assistant_state(ctx, msg),
        InMessage::ResetPosition { .. } => on_reset_position(ctx, msg, dt, now),
        InMessage::ForgetPosition { .. } => on_forget_position(ctx, msg),
        InMessage::RequestPosition => on_request_position(ctx),
        InMessage::Locate => {
            rust_pill_shared::RingHost::begin_locate(&*ctx.state);
        }
        // Only the Win32 pill anchors to a screen edge; the desktop broadcasts
        // the preference, so accept it and ignore it here.
        InMessage::PillPlacement { .. } => {}
        InMessage::BoundaryDeformation { enabled } => {
            ctx.state.boundary.borrow_mut().set_enabled(enabled);
        }
        InMessage::LoadingIndicator { style } => {
            ctx.state.indicator.apply_loading_style(&style);
        }
        InMessage::Quit => {
            ctx.quit.set(true);
        }
    }
}

/// Applies an assistant snapshot, and reloads the entry when the review changed.
fn on_assistant_state(ctx: &AppContext, msg: InMessage) {
    let InMessage::AssistantState {
        active,
        input_mode,
        compact,
        conversation_id,
        user_prompt,
        messages,
        streaming,
        permissions,
        review,
    } = msg
    else {
        return;
    };
    let previous_owner = ctx.state.panel_identity();
    let next_review_id = review.as_ref().map(|r| r.id.clone());
    let next_owner = (
        active,
        input_mode.clone(),
        conversation_id.clone(),
        next_review_id,
    );
    if previous_owner != next_owner {
        // Disable the old editor before replacing its owner. Its callbacks cannot
        // copy old field contents into the incoming review, even on A→B→A changes.
        ctx.state.presented_owner.borrow_mut().changed();
        unsafe {
            let _: () = msg_send![ctx.entry, setHidden:YES];
            let _: () = msg_send![ctx.window, makeFirstResponder:nil];
            let _: () = msg_send![ctx.window, resignKeyWindow];
        }
        ctx.state.entry_generation.set(None);
    }
    // Assistant snapshots may change while all animation springs are settled.
    ctx.state.stale.set(true);
    let was_active = ctx.state.assistant_active.get();
    let previous_review_id = ctx
        .state
        .assistant_review
        .borrow()
        .as_ref()
        .map(|r| r.id.clone());
    let review_id = review.as_ref().map(|r| r.id.clone());
    let review_text = review.as_ref().map(|r| r.text.clone());
    *ctx.state.assistant_review.borrow_mut() = review.map(|review| *review);

    // The entry is the review surface: a new transcript loads
    // into it for editing, and answering the review empties it
    // again. An unchanged id leaves the user's edits alone.
    if review_id != previous_review_id {
        let text = review_text.unwrap_or_default();
        *ctx.state.entry_text.borrow_mut() = text;
    }
    ctx.state.assistant_active.set(active);
    *ctx.state.assistant_input_mode.borrow_mut() = input_mode;
    ctx.state.assistant_compact.set(compact);
    *ctx.state.assistant_conversation_id.borrow_mut() = conversation_id;
    *ctx.state.assistant_user_prompt.borrow_mut() = user_prompt;
    *ctx.state.assistant_messages.borrow_mut() = messages;
    *ctx.state.assistant_streaming.borrow_mut() = streaming;
    *ctx.state.assistant_permissions.borrow_mut() = permissions;

    if (active && !was_active) || (review_id.is_some() && review_id != previous_review_id) {
        ctx.state.should_stick.set(true);
        ctx.state.scroll_offset.set(0.0);
    }
}

/// Cancels the gesture and clears the stored placement, then answers the desktop.
fn on_reset_position(ctx: &AppContext, msg: InMessage, dt: f64, now: f64) {
    let InMessage::ResetPosition { strategy, ack } = msg else {
        return;
    };
    // Cancel ownership, not a normal release: no final sample
    // or old drop may re-arm/overwrite this reset.
    ctx.state.dragging.set(false);
    ctx.state.pointer_down.set(false);
    ctx.state.long_press_active.set(false);
    ctx.state.long_press_elapsed.set(0.0);
    ctx.state.drag_cancelled.set(true);
    // A restore still owed describes the position this reset just cleared, so it
    // must not land afterwards.
    ctx.state.pending_restore.borrow_mut().take();
    ctx.state.has_saved_position.set(false);
    ctx.state.saved_display_id.set(None);
    ctx.state
        .saved_work_area
        .set(rust_pill_shared::edge::MonitorRect::without_id(
            0.0, 0.0, 0.0, 0.0,
        ));
    // A save still owed from the cancelled gesture would publish the
    // pre-reset origin once the guard expires, recreating the row the
    // reset just dropped -- the same hazard the other two pills clear
    // here.
    ctx.state.drag_save_due.set(None);
    // The recorded drop belongs to the gesture being cancelled. Left
    // behind, the next drag's write would consume it and save a place
    // this gesture already moved away from.
    ctx.state.drop_frame.set(None);
    ctx.state.drag_motion.borrow_mut().reset();
    // A cancelled gesture has no drop to record, and a drag hold
    // left armed has no end time: every later placement and
    // reconciliation would be refused.
    ctx.state.save_guard.borrow_mut().drag_cancelled();
    ctx.state.selector_placement.borrow_mut().reset();
    ctx.state.crossing.borrow_mut().reset();
    // The window a boundary was measured against is gone with the placement, so
    // the shape it produced goes too rather than persisting across the move. The
    // cached window half and the drag's pressure sample go with it: the poll that
    // refills the first is throttled, and nothing refills the second once the
    // gesture is cancelled, so either left standing hands the new position a
    // contact measured somewhere else.
    ctx.state
        .boundary_window
        .set(rust_pill_shared::boundary::WindowContact::NONE);
    ctx.state
        .drag_edge_contact
        .set(rust_pill_shared::boundary::EdgeContact::NONE);
    ctx.state.boundary.borrow_mut().reset();
    ctx.state
        .anchor
        .set(rust_pill_shared::layout::Anchor::from_reset(
            strategy == ResetStrategy::Cursor,
        ));
    reposition_window(ctx.window, &ctx.state, dt, now);
    // Record this clear before the report goes out, so the answer
    // carries its id and the desktop retires exactly this
    // declaration, not a later clear's.
    rust_pill_shared::ipc::record_applied_clear(ack);
    // The closed hand belonged to the drag this reset just cancelled, and the pointer
    // is not moving, so nothing else will put it back.
    unsafe { settle_cursor(ctx) };
    let (rect, monitor) = unsafe { pill_geometry(ctx.window, &ctx.state) };
    ipc::send(&OutMessage::PositionChanged {
        report: rust_pill_shared::restore::PositionReport::new(false, Some(rect), monitor, None),
    });
}

/// Stops treating the live frame as the saved position, after a clear.
fn on_forget_position(ctx: &AppContext, msg: InMessage) {
    let InMessage::ForgetPosition { ack } = msg else {
        return;
    };
    // A drag still held, or a settle that has not finished, would
    // reach `persist_drag_position` on a later frame and publish a
    // saved position again -- recreating the row the clear just
    // deleted. Cancel the gesture first, the same as the other two
    // pills; a drag started after the clear still saves normally.
    ctx.state.dragging.set(false);
    ctx.state.pointer_down.set(false);
    ctx.state.long_press_active.set(false);
    ctx.state.drag_cancelled.set(true);
    ctx.state.drag_motion.borrow_mut().reset();
    // The edge pressure the cancelled drag was holding belongs to the gesture
    // being dropped. Nothing refills it once the gesture is over -- the sample is
    // only written while a drag frame runs -- so leaving it behind keeps denting
    // the pill against an edge the hand is no longer pressing.
    ctx.state
        .drag_edge_contact
        .set(rust_pill_shared::boundary::EdgeContact::NONE);
    ctx.state.save_guard.borrow_mut().drag_cancelled();
    // The clear removes the record, so a restore still owed has nothing left to
    // apply.
    ctx.state.pending_restore.borrow_mut().take();
    // Stop treating where the pill is sitting as the saved position.
    // Local data was just cleared, and the next `RequestPosition`
    // republishes this flag, so leaving it set would write the row back.
    ctx.state.has_saved_position.set(false);
    ctx.state.saved_display_id.set(None);
    ctx.state
        .saved_work_area
        .set(rust_pill_shared::edge::MonitorRect::without_id(
            0.0, 0.0, 0.0, 0.0,
        ));
    // A clear drops the record without moving the window, and it also
    // cancels any placement still owed: a pill the user has been
    // looking at must not follow the pointer because a database was
    // wiped.
    ctx.state.drag_save_due.set(None);
    // The recorded drop belongs to the gesture being cancelled. Left
    // behind, the next drag's write would consume it and save a place
    // this gesture already moved away from.
    ctx.state.drop_frame.set(None);
    ctx.state
        .anchor
        .set(rust_pill_shared::layout::Anchor::from_forget());
    // This clear answers with the report the reloaded window's
    // `RequestPosition` asks for, so the id is held for the reports
    // that follow.
    rust_pill_shared::ipc::record_applied_clear(ack);
    // The gesture is cancelled above without the pointer moving, and the tracking area
    // does not fire again while the pointer stays on the pill: without this the closed
    // hand outlives the drag it was showing.
    unsafe { settle_cursor(ctx) };
}

/// Reports the geometry, and marks it storable only when it describes a drop.
fn on_request_position(ctx: &AppContext) {
    let (rect, monitor) = unsafe { pill_geometry(ctx.window, &ctx.state) };
    // A gesture owns the window while it is dragged, and the
    // frame read here is the one the drag has reached, not a
    // place the user has dropped. Authorizing it would let the
    // desktop store a mid-gesture frame before the release. The
    // composer still gets the live geometry to place against.
    // A drop whose save is still owed is the record that has to
    // reach the store, and the stored origin beside it is the
    // pre-drop one, so nothing is storable while it is pending.
    let persist = ctx.state.has_saved_position.get()
        && ctx.state.drag_save_due.get().is_none()
        && !gesture_owns_window(&ctx.state, drag_now());
    ipc::send(&OutMessage::PositionChanged {
        report: rust_pill_shared::restore::PositionReport::new(
            persist,
            Some(rect),
            monitor,
            ctx.state.saved_display_id.get(),
        ),
    });
}

/// Ends the process, or hides the embedded window.
fn quit_app(ctx: &AppContext) {
    unsafe {
        if ctx.embedded {
            let _: () = msg_send![ctx.window, orderOut:nil];
        } else {
            let app: id = msg_send![class!(NSApplication), sharedApplication];
            let _: () = msg_send![app, terminate:nil];
        }
    }
}

/// Advances hover, animation, entry visibility and layout, then requests a redraw.
fn finish_frame(ctx: &AppContext, dt: f64, elapsed: f64, now: f64) {
    // A mouseUp can be missed (another app steals the event, the session
    // locks). Poll the real button state so a released button can never
    // leave hover pinned open — the same backstop the Windows pill uses.
    release_pointer_if_button_up(&ctx.state, ctx.window);

    // Compute hover from actual mouse position over pill area
    update_hover(ctx.view, ctx);

    tick(&ctx.state, ctx.window, dt);

    // The editor is a separate native view. Hide it until a draw belongs to its
    // current owner, then load that owner's mirror before accepting callbacks.
    let owner = ctx.state.presented_owner.borrow();
    let generation = owner.presented();
    let show_entry = ctx.state.is_typing() && owner.is_current();
    drop(owner);
    unsafe {
        let entry = ctx.entry;
        let entry_hidden: BOOL = msg_send![entry, isHidden];
        if show_entry && ctx.state.entry_generation.get() != generation {
            let text = ctx.state.entry_text.borrow().clone();
            with_ns_string(&text, |ns| {
                let _: () = msg_send![entry, setStringValue:ns];
            });
            ctx.state.entry_generation.set(generation);
        }
        if show_entry && entry_hidden != NO {
            let _: () = msg_send![entry, setHidden:NO];
            let _: () = msg_send![ctx.window, makeKeyWindow];
            let _: () = msg_send![ctx.window, makeFirstResponder:entry];
        } else if !show_entry && entry_hidden == NO {
            let _: () = msg_send![entry, setHidden:YES];
            let _: () = msg_send![ctx.window, resignKeyWindow];
        }
        // Paste and other system edits may not have reached the delegate yet.
        if ctx.state.presented_entry_is_current() {
            *ctx.state.entry_text.borrow_mut() = field_string(entry);
        }
    }

    // Visibility
    let should_show = rust_pill_shared::should_show_pill(
        ctx.state.visibility.get().into(),
        ctx.state.phase.get() != Phase::Idle,
        rust_pill_shared::answerable_surface_owns(
            ctx.state.owns_panel(),
            ctx.state.flash_visible.get(),
            ctx.state.flash_action.borrow().as_deref(),
            ctx.state.flash_reject_action.borrow().as_deref(),
        ),
        ctx.state.ring.locate_active(),
        ctx.state.flash_visible.get(),
    );
    unsafe {
        let was_visible: BOOL = msg_send![ctx.window, isVisible];
        if should_show {
            let _: () = msg_send![ctx.window, orderFront:nil];
        } else {
            let _: () = msg_send![ctx.window, orderOut:nil];
        }
        if should_show && was_visible == NO {
            ctx.state.redraw.dirty.set(true);
        }
    }

    // The notification is the primary signal, but macOS can drop it while the
    // app is not frontmost, and a screen that sleeps and wakes within one run
    // loop turn can produce no notification at all. A cheap signature of the
    // arrangement catches what the notification misses, only later.
    unsafe {
        poll_display_layout(ctx.window, &ctx.state, now);
    }

    // Reposition window: follow cursor when dragging, auto-center otherwise
    reposition_window(ctx.window, &ctx.state, dt, now);
    // Reset/rehome must finish before the detector seeds its next sample.
    tick_spatial_feedback(ctx.window, &ctx.state, dt, elapsed, now);

    // Request a redraw only when the frame can differ from the last painted
    // one. The frame tick still runs so springs and the pointer poll sample.
    if ctx.state.needs_redraw() {
        ctx.state.redraw.dirty.set(false);
        unsafe {
            let _: () = msg_send![ctx.view, setNeedsDisplay:YES];
        }
    }
}

// ── Hover detection ──────────────────────────────────────────────

/// Clears the pointer-down pin if the physical button is no longer held.
///
/// `mouseUp:` is not guaranteed to arrive — another process can steal the
/// event, or the session can lock mid-gesture. Without this backstop a lost
/// release would pin hover open until the next click.
/// Ends the gesture and tears down any active drag.
///
/// Starts release settling when a drag was in progress, then clears the gesture
/// flags. The settled frame persists the drop, including when the frame-tick
/// backstop catches a missed `mouseUp:`.
fn end_drag(state: &PillState, _window: id, now: f64) {
    // Eligibility may disappear after the last tick but before the backstop
    // or mouse-up. Refuse only an originally eligible, still-pending body press;
    // an originally click-only press must remain available to stop a take.
    if state.pointer_down.get()
        && !state.dragging.get()
        && rust_pill_shared::refuses_the_click(state.press_arm.get())
        && !drag_available(state)
    {
        state.drag_cancelled.set(true);
    }
    // Record the armed state before anything clears it. The release backstop runs on a
    // timer and can reach here before AppKit dispatches `mouseUp:`; a release that then
    // read `dragging` would see `false` for a hold the user made as a drag and click.
    state.release_was_dragging.set(state.dragging.get());
    state.release_decided.set(true);
    if state.dragging.get() {
        // The drop point persists when the release settle finishes (the frame
        // tick calls persist_drag_position on the settled frame), so the saved
        // position always matches where the pill landed.
        state.drag_motion.borrow_mut().end_drag(now);
    }
    state.dragging.set(false);
    state
        .drag_edge_contact
        .set(rust_pill_shared::boundary::EdgeContact::NONE);
    state.long_press_active.set(false);
    state.long_press_elapsed.set(0.0);
    state.pointer_down.set(false);
}

/// The monitor work area and display token for the window's current frame.
///
/// Read at the instant a drop lands and retained with the frame, so a
/// reconciliation that moves the window during the save hold cannot make the
/// retry pair the retained rectangle with a panel the drop was never on. The
/// shape mirrors [`pill_geometry`]: the monitor is `None` when the window is on
/// no screen, because a window-sized rect standing in for a work area would be
/// stored as the place the pill was parked.
unsafe fn drop_display_for(window: id, state: &PillState) -> (Option<Rect>, Option<u64>, f64) {
    let frame = window_frame(window);
    drop_display_for_frame_point(frame, pill_drop_point(state, frame), window)
}

/// The display a live window's frame and pill centre belong to.
unsafe fn drop_display_for_frame_point(
    frame: NSRect,
    point: (f64, f64),
    window: id,
) -> (Option<Rect>, Option<u64>, f64) {
    let screen = screen_for_frame_at(frame, point);
    // A live window can still name its own screen when no screen rect contains
    // the pill's centre. A retained drop has no window to ask.
    let screen = if (screen as *mut std::ffi::c_void).is_null() {
        msg_send![window, screen]
    } else {
        screen
    };
    display_record(screen, primary_top_or(frame))
}

/// The display a retained drop frame belongs to, resolved now.
///
/// Used when the drop was captured while no screen resolved: the frame still
/// says where the pill was dropped, so the display is looked up from it rather
/// than from a window that reconciliation may have moved.
unsafe fn drop_display_for_frame(
    frame: NSRect,
    point: (f64, f64),
) -> (Option<Rect>, Option<u64>, f64) {
    display_record(screen_for_frame_at(frame, point), primary_top_or(frame))
}

/// The work area and token of `screen`, in the published top-down space.
unsafe fn display_record(screen: id, primary_top: f64) -> (Option<Rect>, Option<u64>, f64) {
    if (screen as *mut std::ffi::c_void).is_null() {
        return (None, None, primary_top);
    }
    (
        Some(to_top_down(screen_visible_frame(screen), primary_top)),
        screen_display_id(screen),
        primary_top,
    )
}

/// Retains the settled position and tells the desktop, which stores it so the
/// next launch can restore it.
///
/// The live window origin (not the cursor) is what is kept, so the saved point
/// matches where the pill landed. The state copy stays in Cocoa's bottom-left
/// space for this process's own placement, while the record the desktop stores
/// is the published top-down rect, so save and restore use one space.
fn persist_drag_position(state: &PillState, window: id) {
    let now = drag_now();
    // The drop is recorded exactly here, once per gesture. Retries must not come
    // through this function: `drag_ended` is what starts the drag hold, so a retry
    // that called it would push the hold's start forward on every frame and the
    // hold would never expire.
    state.save_guard.borrow_mut().drag_ended(now);
    write_drag_position(state, window, now);
}

/// Write a drop the guard has allowed, without re-recording when it landed.
///
/// This is the retry path. It only asks whether the holds have passed; the drop
/// time it is measured against was set once, by the release.
fn write_drag_position(state: &PillState, window: id, now: f64) {
    // Read before the save is attempted: a successful save clears it.
    let due = state.save_guard.borrow().save_due_at(now);
    if !state.save_guard.borrow().allows_save(now) {
        // The layout changed under this drag, so the frame it ended on is one
        // AppKit chose. Storing it would replace the position the user actually
        // picked with the one macOS improvised, and afterwards the two are
        // indistinguishable.
        //
        // The drop is still the user's, and the controller reports `settled` only
        // once, so the deadline is what keeps it from being lost.
        //
        // The origin is recorded now, while it is still the drop. Waiting for the
        // retry would read whatever the window had been moved to by then, and the
        // drop this deadline exists to protect would be replaced by the idle
        // placement it was parked at.
        //
        // The whole frame, not just its origin: the drop is in Cocoa's bottom-left
        // space and the report has to be flipped the same way `pill_geometry` flips
        // it. Converting one field at a time is how a Y value in the wrong space
        // gets stored as if it were right.
        //
        // The display is retained beside the frame, read at the same instant. The
        // retry runs after a delay, and reconciliation can move the window onto
        // another panel in between; reading the live screen then would publish the
        // retained rectangle with that panel's work area and token, so a restart
        // would restore the drop against a monitor it was never on.
        //
        // Only the first refusal records. This function is retried every frame
        // for as long as the save is held, and display reconciliation is not held
        // with it: if a display change relocates the window during the hold, a
        // later refusal would overwrite the frame the user dropped with the frame
        // macOS improvised. The retained drop is consumed by the successful save
        // and cleared when a new gesture starts.
        if state.drop_frame.get().is_none() {
            let frame = unsafe { window_frame(window) };
            // The centre is captured with the frame, not recomputed on the
            // retry: the panel and hover state it depends on can change while
            // the save is held, and a different centre can resolve a different
            // display.
            let point = pill_drop_point(state, frame);
            let (monitor, display_id, primary_top) =
                unsafe { drop_display_for_frame_point(frame, point, window) };
            state.drop_frame.set(Some(DropRecord {
                frame: frame_tuple(frame),
                point,
                monitor,
                display_id,
                primary_top,
            }));
        }
        state.drag_save_due.set(due);
        return;
    }
    // The recorded drop wins over the live frame, for the same reason: a retry
    // runs after a delay, and the pill's own reconciliation can have moved the
    // window in between. Consumed so a later gesture cannot inherit a stale one.
    // Its retained display is what the record names: `pill_geometry` and
    // `msg_send![window, screen]` read the live window, which may no longer be
    // where the user dropped it.
    let (frame, monitor, display_id, primary_top) = match state.drop_frame.take() {
        Some(record) if record.monitor.is_none() => {
            // The drop was captured while no display resolved. The frame still
            // says where the pill was dropped, so the display is looked up from
            // it now that one may be back. The desktop ignores a report without
            // a monitor, so consuming an unresolved record here would clear the
            // deadline and lose the drop; it stays owed instead.
            let frame = frame_from_tuple(record.frame);
            let (monitor, display_id, primary_top) =
                unsafe { drop_display_for_frame(frame, record.point) };
            if monitor.is_none() {
                // The retained point is on no display: its panel went away and the
                // pill has been relocated onto a surviving one. Storing the
                // unreachable drop would restore the pill off-screen, so the frame
                // and display the window stands in now are what the record
                // describes, together.
                let (live_monitor, live_id, live_top) = unsafe { drop_display_for(window, state) };
                if live_monitor.is_none() {
                    // No display contains the window either, so there is no pair to
                    // report yet. The record stays owed and the retry stays armed,
                    // or a display coming back would never be told about this drop:
                    // `due` is `None` once the holds have passed.
                    state.drop_frame.set(Some(record));
                    state.drag_save_due.set(due.or(Some(now)));
                    return;
                }
                (
                    unsafe { window_frame(window) },
                    live_monitor,
                    live_id,
                    live_top,
                )
            } else {
                (frame, monitor, display_id, primary_top)
            }
        }
        Some(record) => (
            frame_from_tuple(record.frame),
            record.monitor,
            record.display_id,
            record.primary_top,
        ),
        None => unsafe {
            let (monitor, display_id, primary_top) = drop_display_for(window, state);
            (window_frame(window), monitor, display_id, primary_top)
        },
    };
    state.saved_x.set(frame.origin.x);
    state.saved_y.set(frame.origin.y);
    state.has_saved_position.set(true);
    // The pending drop has been recorded, so no retry is owed.
    state.drag_save_due.set(None);
    state.saved_display_id.set(display_id);
    // The same rect this report publishes as the monitor, flipped into AppKit
    // space so it keeps describing this panel when the primary display moves and
    // the top-down origin of every screen shifts with it.
    if let Some(area) = monitor {
        state.saved_work_area.set(flip_primary_basis(
            rust_pill_shared::edge::MonitorRect::without_id(
                area.x,
                area.y,
                area.width,
                area.height,
            ),
            primary_top,
        ));
    }
    // The report carries the drop too. `pill_geometry` reads the live window, so
    // using it here would store a rectangle from a different place than
    // `saved_x`/`saved_y` in the same call -- and the desktop keeps the rectangle.
    //
    // The retained frame is in Cocoa's bottom-left space and the desktop expects
    // top-down, so it goes through the same conversion `pill_geometry` applies
    // rather than having its Y value copied across. `saved_x`/`saved_y` stay in
    // Cocoa space, because that is what the idle tick parks the window with.
    //
    // Flipped against the retained `primary_top`, not a fresh read: the monitor
    // beside it was converted at capture time, and pairing that with a rect
    // flipped against a later line would publish two halves from two arrangements.
    let reported = to_top_down(frame, primary_top);
    ipc::send(&OutMessage::PositionChanged {
        report: rust_pill_shared::restore::PositionReport::new(
            true,
            Some(reported),
            monitor,
            display_id,
        ),
    });
}

/// True when macOS accessibility asks for reduced motion.
pub(crate) fn reduced_motion() -> bool {
    unsafe {
        let workspace: id = msg_send![class!(NSWorkspace), sharedWorkspace];
        let reduce: BOOL = msg_send![workspace, accessibilityDisplayShouldReduceMotion];
        reduce == YES
    }
}

/// Clears the pointer-down pin if the physical button is no longer held.
///
/// `mouseUp:` is not guaranteed to arrive — another process can steal the
/// event, or the session can lock mid-gesture. Without this backstop a lost
/// release would pin hover open until the next click.
fn release_pointer_if_button_up(state: &PillState, window: id) {
    // Bit 0 is the primary button; NSEvent reports the physical state, so this
    // is independent of any left/right swap.
    let buttons: u64 = unsafe { msg_send![class!(NSEvent), pressedMouseButtons] };
    // The shared rule answers the raw press latch, so a press on Pause or Cancel
    // -- which never sets `pointer_down` -- is torn down like any other.
    if !rust_pill_shared::interaction::take_missed_release(&state.button_held, buttons & 1 != 0) {
        return;
    }
    let now = drag_now();
    end_drag(state, window, now);
    // Nothing has named the cursor since the press, and the release that would
    // have done it never arrived, so ask the pointer where it is. Without this
    // the hand stays closed until the next mouse event, and a pointer resting
    // over the pill produces none.
    unsafe {
        let mouse_screen: NSPoint = msg_send![class!(NSEvent), mouseLocation];
        let mouse_win: NSPoint = msg_send![window, convertPointFromScreen:mouse_screen];
        let view: id = msg_send![window, contentView];
        let mouse_view: NSPoint = msg_send![view, convertPoint:mouse_win fromView:nil];
        set_drag_cursor(state, mouse_view.x, mouse_view.y);
    }
}

fn update_hover(view: id, ctx: &AppContext) {
    let (probed, mouse_x, mouse_y) = unsafe {
        let window: id = msg_send![view, window];
        let mouse_screen: NSPoint = msg_send![class!(NSEvent), mouseLocation];
        let mouse_win: NSPoint = msg_send![window, convertPointFromScreen:mouse_screen];
        let mouse_view: NSPoint = msg_send![view, convertPoint:mouse_win fromView:nil];
        (
            input::is_in_hover_zone(&ctx.state, mouse_view.x, mouse_view.y),
            mouse_view.x,
            mouse_view.y,
        )
    };

    // Hover intent: the pointer must dwell on the pill at low speed before
    // expansion and tooltips fire, and they linger through a short grace once
    // it leaves, so fast pass-throughs never flicker the pill. A held button
    // pins hover regardless of the hit test above.
    let output = ctx.state.hover_intent.borrow_mut().advance(&HoverFrame {
        probed,
        pointer_x: mouse_x,
        pointer_y: mouse_y,
        now: drag_now(),
        pointer_down: ctx.state.pointer_down.get(),
    });
    ctx.state.hovered.set(output.hovered);
    if output.entered || output.exited {
        ipc::send(&OutMessage::Hover {
            hovered: output.hovered,
        });
    }
}

// ── Animation tick ────────────────────────────────────────────────

fn clear_flash(state: &PillState) {
    rust_pill_shared::flash_banner::FlashHost::clear_flash(state);
    state
        .flash_generation
        .set(state.flash_generation.get().wrapping_add(1));
    state.stale.set(true);
}

fn ns_rect_to_monitor_rect(frame: NSRect) -> rust_pill_shared::edge::MonitorRect {
    rust_pill_shared::edge::MonitorRect::without_id(
        frame.origin.x,
        frame.origin.y,
        frame.size.width,
        frame.size.height,
    )
}

fn crossing_identity(
    frame: NSRect,
    primary_top: f64,
    cx_up: f64,
    cy_up: f64,
) -> (f64, f64, f64, f64, f64, f64) {
    let monitor = to_top_down(frame, primary_top);
    (
        monitor.x,
        monitor.y,
        monitor.width,
        monitor.height,
        cx_up,
        primary_top - cy_up,
    )
}

/// The painted pill's screen rectangle, in the window list's top-down space.
///
/// The view is flipped y-down inside a window whose origin is bottom-left y-up,
/// so the local y has to be measured from the window's *top* before the window's
/// own origin is added back. The result is then flipped about the primary
/// display's top edge, exactly as every other published rectangle is.
///
/// Pure and separate from the query so the flip can be tested: on a display above
/// the primary the flip is a translation as well as a reflection, and a rect that
/// skips it lands in the wrong band of whatever window it is compared against.
fn pill_screen_rect(
    frame: NSRect,
    content_offset: (f64, f64),
    pill: (f64, f64, f64, f64),
    primary_top: f64,
) -> Rect {
    let (cox, coy) = content_offset;
    let (px, py, pw, ph) = pill;
    to_top_down(
        NSRect::new(
            NSPoint::new(
                frame.origin.x + cox + px,
                frame.origin.y + frame.size.height - (coy + py + ph),
            ),
            NSSize::new(pw, ph),
        ),
        primary_top,
    )
}

/// How far the pill is pressed into an exposed display edge.
///
/// Shared shape with the GTK and Windows adapters: the drag clamp stops the pill
/// one resting gap inside an exposed edge and gives nothing to a hard flick, so
/// the pill never crosses one and the window measure cannot describe it. The
/// suppressed travel -- how much further than the resting line the pointer is
/// pulling -- is the pressure, in units of the gap.
fn edge_pressure_for(
    pill: rust_pill_shared::edge::MonitorRect,
    monitor: rust_pill_shared::edge::MonitorRect,
    edges: rust_pill_shared::edge::EdgeMask,
) -> rust_pill_shared::boundary::EdgeContact {
    // No reduced-motion branch here, on purpose. The preference removes the elastic
    // shape and keeps the indication: `BoundaryInfluence::calm` pins both scales at
    // 1.0 and still reports `lift` and `contact`, so the border lift and contact
    // ring survive it. Returning `NONE` here lost the screen-edge press entirely
    // under the preference while window edges still reported, which is the one
    // thing the two channels exist to avoid.
    //
    // Both axes from the shared crate: a pill pressed into the left edge behaves
    // like one pressed into the Dock, and the arithmetic cannot drift between the
    // three platforms. The centre and half-extent arithmetic that used to live here
    // is `screen_edge_pressure` now, shared with the Windows adapter.
    rust_pill_shared::boundary::masked_edge_pressure(pill, monitor, edges)
}

/// The screen containing a point, with that screen's frame and the primary
/// display's top edge.
///
/// Every screen query on this view asks the same two questions in the same order:
/// which display contains the point, and how far the primary display reaches up, so
/// that bottom-left y-up geometry can be flipped into the top-down space the rest of
/// this file works in. Answering them once keeps the crossing detector and the edge
/// pressure measuring against the same display -- they used to carry a copy of this
/// walk each, and a copy is how the two silently stop agreeing about which screen the
/// pill is on.
///
/// The caller applies its own projection: the crossing detector wants the full frame,
/// the edge pressure wants [`screen_visible_frame`].
unsafe fn screen_containing(cx_up: f64, cy_up: f64) -> Option<(id, NSRect, f64)> {
    let screens = screens();
    let count: usize = msg_send![screens, count];
    let primary: id = if count > 0 {
        msg_send![screens, objectAtIndex:0usize]
    } else {
        return None;
    };
    let pf: NSRect = msg_send![primary, frame];
    let primary_top = pf.origin.y + pf.size.height;
    for i in 0..count {
        let screen: id = msg_send![screens, objectAtIndex:i];
        let frame: NSRect = msg_send![screen, frame];
        if cx_up >= frame.origin.x
            && cx_up < frame.origin.x + frame.size.width
            && cy_up >= frame.origin.y
            && cy_up < frame.origin.y + frame.size.height
        {
            return Some((screen, frame, primary_top));
        }
    }
    None
}

/// The visible frame of the screen the pill's centre is on, in the published
/// top-down space, or `None` when no screen contains it.
///
/// The drag clamp holds the pill inside this rectangle, not inside `frame`: Dock and
/// menu-bar space is not somewhere the pill may rest. Measuring edge pressure against
/// the full `frame` therefore made the Dock side of a display silent, because the pill
/// can never get near `frame`'s edge there, and the press a user aims at the Dock read
/// as zero. The window half still uses the full frame, because a window reaching under
/// the menu bar is still a window the pill can meet.
unsafe fn worked_area_at(cx_up: f64, cy_up: f64) -> Option<Rect> {
    let (screen, _, primary_top) = screen_containing(cx_up, cy_up)?;
    Some(to_top_down(screen_visible_frame(screen), primary_top))
}

/// Full bounds of the screen containing the pill center, plus the center
/// itself, in top-down points. Drives the crossing detector; the transparent
/// canvas may straddle a boundary the pill itself has not crossed. Unknown
/// when no screen contains the center.
unsafe fn pill_center_monitor(window: id, state: &PillState) -> (f64, f64, f64, f64, f64, f64) {
    let unknown = (f64::NAN, f64::NAN, f64::NAN, f64::NAN, f64::NAN, f64::NAN);
    let frame = window_frame(window);
    let (px, py, pw, ph) =
        draw::pill_position(state, state.draw_width.get(), state.draw_height.get());
    let (cox, coy) = state.content_offset();
    // View is flipped y-down; the window origin is bottom-left y-up.
    let cx_up = frame.origin.x + cox + px + pw / 2.0;
    let cy_up = frame.origin.y + frame.size.height - (coy + py + ph / 2.0);
    // The full frame, not the visible one: crossing is about the display the pill
    // sits on, and a window reaching under the menu bar still crosses.
    match screen_containing(cx_up, cy_up) {
        Some((_, frame, primary_top)) => crossing_identity(frame, primary_top, cx_up, cy_up),
        None => unknown,
    }
}

// The CoreFoundation calls this query walks. `CFRelease` and the UUID helpers are
// declared beside the display-identity code above.
#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFArrayGetCount(array: id) -> isize;
    fn CFArrayGetValueAtIndex(array: id, index: isize) -> *const c_void;
    fn CFDictionaryGetValue(dictionary: id, key: *const c_void) -> *const c_void;
}

/// The window-list flags this query needs: on-screen windows only, ordered front
/// to back, with the desktop's own elements excluded.
///
/// The values are the ones `CGWindow.h` declares (`kCGWindowListOptionOnScreenOnly`
/// is `1 << 0`, `kCGWindowListExcludeDesktopElements` is `1 << 4`). They are
/// written out rather than bound because both are enumerators, not exported
/// symbols.
const WINDOW_LIST_ON_SCREEN: u32 = 1 << 0;
const WINDOW_LIST_EXCLUDE_DESKTOP: u32 = 1 << 4;
/// `kCGNullWindowID`, the `relativeToWindow` that asks for a whole-session list.
const NULL_WINDOW_ID: u32 = 0;
/// Window layer of ordinary application windows. Menu bars, status items, the
/// Dock and the window server's own overlays live in other layers, and none of
/// them are a window edge the user would recognise meeting the pill.
const NORMAL_WINDOW_LAYER: i32 = 0;

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGWindowListCopyWindowInfo(option: u32, relative_to_window: u32) -> id;
    fn CGRectMakeWithDictionaryRepresentation(dict: id, rect: *mut CGRect) -> bool;
    /// The dictionary keys, as the exported `CFStringRef` symbols. They have to
    /// be these constants: `CFDictionaryGetValue` compares the key by identity
    /// or content depending on the dictionary's callbacks, and a C string
    /// literal is not a `CFString` at all.
    ///
    /// `CFStringRef` is an opaque pointer, so these are declared `*const c_void`
    /// rather than `id`. Typed as `id` they needed an `as *const c_void` on
    /// every use, and that cast is exactly what a real type error hides behind:
    /// an `id` that was not a `CFString` would have compiled just as silently.
    static kCGWindowOwnerPID: *const c_void;
    static kCGWindowNumber: *const c_void;
    static kCGWindowLayer: *const c_void;
    static kCGWindowBounds: *const c_void;
    static kCGWindowOwnerName: *const c_void;
}

/// `CGRect` from `CoreGraphics`. Declared here rather than imported so the
/// layout the window list fills is spelled out: two `f64` points, which is what
/// `CGRectMakeWithDictionaryRepresentation` writes.
#[repr(C)]
#[derive(Clone, Copy)]
struct CGRect {
    origin: NSPoint,
    size: NSSize,
}

/// Whether a window's bounds meet the probe rectangle, both in top-down screen space.
///
/// Touching counts, the same rule the shared crate's `rect_meets` applies to the same
/// question: the probe is the pill plus the approach band, so a window whose edge is
/// exactly at the probe's edge is the boundary the pill is about to press.
///
/// Extracted so the walk can be tested as a predicate rather than only through a live
/// window list, and so this comparison is not a local copy inside the loop: a copy
/// would stay green if the loop's bounds changed.
fn probe_meets_bounds(probe: (f64, f64, f64, f64), bounds: CGRect) -> bool {
    let (px, py, pw, ph) = probe;
    if pw < 0.0 || ph < 0.0 {
        return false;
    }
    px <= bounds.origin.x + bounds.size.width
        && px + pw >= bounds.origin.x
        && py <= bounds.origin.y + bounds.size.height
        && py + ph >= bounds.origin.y
}

/// The frontmost ordinary application window meeting the probe, in the top-down screen
/// space the window list reports, or `None` when there is none.
///
/// The probe is already converted: the caller builds it from `pill_screen_rect`, which
/// adds the window frame and applies the primary-display flip. Do not add the frame
/// back in -- the host window is a transparent canvas several times the pill's size, so
/// a point taken from the frame alone would name a window the pill is not over.
///
/// The list is ordered front to back, so the first ordinary window meeting the probe
/// is the one on top. Windows in a non-zero layer, the pill's own window, and entries
/// whose bounds cannot be read are skipped. The exclusion is by window id rather than
/// by owner process: the pill runs inside the desktop process, so a pid test also threw
/// away the settings window, which is a surface a person can meet.
///
/// `probe` is the pill widened by the approach band, not the single point it used to
/// be -- see the caller. A point only ever returned a window the pill already sat
/// inside, and the shared approach response is defined for the gap in front of an
/// edge, so with a point probe that response could never start here.
///
/// The desktop is filtered twice: `WINDOW_LIST_EXCLUDE_DESKTOP` keeps the wallpaper
/// out at the API, and anything still shaped like it is reported as
/// [`WindowCover::shell`] so the shared crate can reject it by flag rather than by
/// extent -- a fullscreen video and a wallpaper are the same rectangle.
unsafe fn foreground_window_at(
    probe: (f64, f64, f64, f64),
    pill: rust_pill_shared::edge::MonitorRect,
    monitor: rust_pill_shared::edge::MonitorRect,
    own_window: i32,
) -> Option<rust_pill_shared::boundary::WindowCover> {
    let (probe_x, probe_y, probe_w, probe_h) = probe;
    if !probe_x.is_finite() || !probe_y.is_finite() || !probe_w.is_finite() || !probe_h.is_finite()
    {
        return None;
    }
    let list = unsafe {
        CGWindowListCopyWindowInfo(
            WINDOW_LIST_ON_SCREEN | WINDOW_LIST_EXCLUDE_DESKTOP,
            NULL_WINDOW_ID,
        )
    };
    if list.is_null() {
        return None;
    }
    // The probe arrives already in the window list's top-down screen space, so it is
    // used as-is. Adding the window frame back in here would offset it twice.

    let mut found = None;
    let count = unsafe { CFArrayGetCount(list) };
    for index in 0..count {
        let dict = unsafe { CFArrayGetValueAtIndex(list, index) } as id;
        if dict.is_null() {
            continue;
        }
        if !is_boundary_window(
            unsafe { window_layer(dict) },
            unsafe { window_owner(dict) },
            unsafe { window_number(dict) },
            own_window,
        ) {
            continue;
        }
        let Some(bounds) = (unsafe { window_bounds(dict) }) else {
            continue;
        };
        // Touching counts. The probe is the pill plus the approach band, so a
        // window whose edge is exactly at the probe's edge is the boundary the pill
        // is about to press; a strict comparison here would drop it, and with it the
        // frame the approach response is meant to start on. This is an overlap test,
        // not a containment one: a window that encloses the probe -- a maximised
        // window the pill sits inside -- is a boundary too.
        if !probe_meets_bounds(probe, bounds) {
            continue;
        }
        let rect = rust_pill_shared::edge::MonitorRect::without_id(
            bounds.origin.x,
            bounds.origin.y,
            bounds.size.width,
            bounds.size.height,
        );
        // Reaching the probe is not the same as being able to shape the pill: the probe
        // is the pill plus the approach band on both axes, so its corner squares are
        // outside the pill on both axes and a window sitting in one of them answers zero
        // contact on both. Stopping there would hide a window behind it that really does
        // cross the pill's edge -- see `reaches_pill`.
        if !rust_pill_shared::boundary::reaches_pill(pill, rect) {
            continue;
        }
        // A window wholly on a neighbouring monitor is not this pill's boundary, and
        // stopping on it hides the window behind it. Skip it before the search stops.
        if !rust_pill_shared::boundary::on_monitor(rect, monitor) {
            continue;
        }
        // Whether this is the desktop is asked of the owner process, not of the
        // extent: a fullscreen application covers the monitor exactly as the
        // wallpaper does and the two need opposite answers.
        found = Some(
            if is_desktop_owner_name(&unsafe { window_owner_name(dict) }) {
                rust_pill_shared::boundary::WindowCover::shell(rect)
            } else {
                rust_pill_shared::boundary::WindowCover::of(rect)
            },
        );
        break;
    }
    unsafe { CFRelease(list as *const c_void) };
    found
}

/// The number stored under an exported `CFStringRef` key, or a value that
/// matches no window. `CFNumber` is toll-free bridged to `NSNumber`, so
/// `intValue` reads it without a separate `CFNumberGetValue` call.
unsafe fn number_at(dict: id, key: *const c_void) -> Option<i32> {
    let value = unsafe { CFDictionaryGetValue(dict, key) } as id;
    if value.is_null() {
        return None;
    }
    Some(unsafe { msg_send![value, intValue] })
}

/// Whether a window-list entry is one the pill can meet a boundary at.
///
/// Split out of the walk so the rules are testable without a window server. Each
/// rejects a specific way the answer would be wrong: any layer but 0 (where menus,
/// the Dock, panels and the wallpaper live), a negative owner (an entry with no
/// `kCGWindowOwnerPID` cannot be attributed to an application), and the pill's own
/// process, which is otherwise always the topmost window under its own pointer.
///
/// Screen-sized windows are not rejected here. A maximised window legitimately spans
/// the monitor on one axis, and the desktop is rejected by owner name through
/// [`DESKTOP_OWNER_NAMES`] rather than by extent.
fn is_boundary_window(layer: i32, owner: i32, number: i32, own_window: i32) -> bool {
    // The pill's own window is excluded by number, not by owner process. The pill runs
    // inside the desktop process, so excluding its pid excluded every window mausVoice
    // owns -- including the settings window, which sits on the desktop like any other
    // application window and is a surface a person can genuinely push the pill against.
    // A window-id exclusion names the one window that must not meet itself.
    layer == NORMAL_WINDOW_LAYER && owner > 0 && number != own_window
}

/// Window-owner names that belong to the desktop rather than to an application.
///
/// The desktop fills the monitor exactly as a fullscreen application does, so extent
/// cannot separate them; `kCGWindowOwnerName` can, because the wallpaper is drawn by a
/// system process rather than by the application in front, and a fullscreen video
/// belongs to the player. The desktop picture window is owned by `Dock`, not by
/// `Window Server`, so the Dock is listed. Listing it cannot reject a real application
/// window: the layer filter already requires layer 0, and the Dock's own bar and menus
/// sit above it. The name is also matched only as a second line of defence, because
/// `kCGWindowOwnerName` is the process name and can vary by locale.
///
/// `Finder` must not be listed, and once was. Finder owns every Finder window under
/// the same owner name, so listing it made every folder window read as the shell and
/// the pill never deformed against the application a person is most likely to have
/// open. The desktop is normally dropped at the API by
/// [`WINDOW_LIST_EXCLUDE_DESKTOP`]; this is the second line of defence, kept narrow
/// because a name that matches nothing here is treated as an application, and deforming
/// once against a wallpaper is the smaller error than refusing a real window.
const DESKTOP_OWNER_NAMES: [&str; 2] = ["Dock", "Window Server"];

/// Whether an owner name belongs to the desktop.
fn is_desktop_owner_name(name: &str) -> bool {
    DESKTOP_OWNER_NAMES
        .iter()
        .any(|desktop| name.trim().eq_ignore_ascii_case(desktop))
}

/// The window's owner name, or an empty string when the entry carries none.
unsafe fn window_owner_name(dict: id) -> String {
    let value = unsafe { CFDictionaryGetValue(dict, kCGWindowOwnerName) } as id;
    if value.is_null() {
        return String::default();
    }
    // CFString is toll-free bridged to NSString, whose UTF8String is null when the
    // string cannot be represented as UTF-8 -- in which case there is no name to
    // compare and "not the desktop" is the right answer.
    let utf8: *const c_char = unsafe { msg_send![value, UTF8String] };
    if utf8.is_null() {
        return String::default();
    }
    unsafe { CStr::from_ptr(utf8) }
        .to_string_lossy()
        .into_owned()
}

unsafe fn window_layer(dict: id) -> i32 {
    unsafe { number_at(dict, kCGWindowLayer) }.unwrap_or(-1)
}

unsafe fn window_owner(dict: id) -> i32 {
    unsafe { number_at(dict, kCGWindowOwnerPID) }.unwrap_or(-1)
}

/// The window's own server id, which names one window rather than a process.
///
/// `-1` when the entry carries none, which no real window id can be.
unsafe fn window_number(dict: id) -> i32 {
    unsafe { number_at(dict, kCGWindowNumber) }.unwrap_or(-1)
}

/// The window's bounds, or `None` when the entry carries none this call can
/// read. A sheet, a window being torn down and an entry from another user
/// session can arrive without usable bounds.
unsafe fn window_bounds(dict: id) -> Option<CGRect> {
    let value = unsafe { CFDictionaryGetValue(dict, kCGWindowBounds) } as id;
    if value.is_null() {
        return None;
    }
    let mut rect = CGRect {
        origin: NSPoint::new(0.0, 0.0),
        size: NSSize::new(0.0, 0.0),
    };
    if !unsafe { CGRectMakeWithDictionaryRepresentation(value, &mut rect) } {
        return None;
    }
    Some(rect)
}

fn tick_spatial_feedback(window: id, state: &PillState, dt: f64, elapsed: f64, now: f64) {
    // Monitor crossing from the pill center: deformation is paint-only, so
    // hit regions and saved positions never see it. A reduced-motion trigger
    // arms the border flash instead.
    let (mon_x, mon_y, mon_w, mon_h, pcx, pcy) = unsafe { pill_center_monitor(window, state) };
    let rm = reduced_motion();
    let out = state
        .crossing
        .borrow_mut()
        .advance(&rust_pill_shared::deform::CrossingFrame {
            monitor_x: mon_x,
            monitor_y: mon_y,
            monitor_width: mon_w,
            monitor_height: mon_h,
            pill_cx: pcx,
            pill_cy: pcy,
            now,
            dt,
            stiffness: SPRING_STIFFNESS,
            reduced_motion: rm,
        });
    if out.triggered && rm {
        state.flash_blue_active.set(true);
        state.flash_blue_elapsed.set(0.0);
    }

    // The application window the pill is over shapes it too, on the same
    // paint-only terms as the crossing above (issue #428). The monitor's full
    // bounds, not its visible frame: a window that reaches under the menu bar is
    // still the window the pill is meeting, and the visible frame would report
    // that window as off the monitor.
    //
    // The query is an IPC round-trip that walks every on-screen window, so it is
    // gated: only the measurement is polled, and the shape it produces still
    // springs at frame rate.
    // The pill's screen rect, every frame, before the poll gate. Travel is a per-frame
    // quantity and the gate is a half-second timer -- sampling travel inside it measured
    // a 0.5 s displacement against a 0.25 s staleness cap, so every sample was discarded
    // as a stall and the silhouette never leaned on this backend at all. GTK and Windows
    // sample outside the gate for the same reason.
    let travelled_from = unsafe {
        let frame = window_frame(window);
        let (px, py, pw, ph) =
            draw::pill_position(state, state.draw_width.get(), state.draw_height.get());
        let (cox, coy) = state.content_offset();
        let pill = pill_screen_rect(frame, (cox, coy), (px, py, pw, ph), primary_top_or(frame));
        // The *centre*, not the corner. Expanding the pill grows the body about its
        // centre, so the left edge moves by half the growth while the pill has not
        // travelled at all -- a corner sample read a 48 px to 120 px expansion as a 36 px
        // drag and leaned on a window that never moved. Windows sampled a corner for the
        // same reason until this was found; GTK has always handed `note_travel` its
        // centre (`cx, cy`).
        Some((pill.x + pill.width / 2.0, pill.y + pill.height / 2.0))
    };
    // The application-window walk keeps its interval gate. Screen-edge pressure
    // is composed separately on the active frame path so a short Dock press is not
    // lost between window polls. Obtaining screen geometry below has its own cost.
    let monitor = rust_pill_shared::edge::MonitorRect::without_id(mon_x, mon_y, mon_w, mon_h);
    // A drag counts as a reason to look now, not only a moving shape: a pill
    // travelling inside a window measures no contact, so no spring moves and the
    // parked interval would apply to a pill crossing a window at speed.
    if state
        .boundary
        .borrow()
        .is_due_while(now, state.dragging.get())
    {
        state.boundary.borrow().note_poll(now);
        // The origin this measurement belongs to, captured from the same rect the walk
        // measures. Filled in by the block below, which has to compute that rect anyway.
        let measured_at;
        let window_contact = unsafe {
            let frame = window_frame(window);
            // The painted pill, not the canvas, then flipped into the same
            // top-down space the window list and the monitor rect use. Reading it
            // bottom-up against a top-down window rect would match the wrong band
            // of the window, and on a display above the primary the flip is also
            // a translation, so the two spaces are not interchangeable.
            let (px, py, pw, ph) =
                draw::pill_position(state, state.draw_width.get(), state.draw_height.get());
            let (cox, coy) = state.content_offset();
            let pill = pill_screen_rect(frame, (cox, coy), (px, py, pw, ph), primary_top_or(frame));
            let pill_rect = rust_pill_shared::edge::MonitorRect::without_id(
                pill.x,
                pill.y,
                pill.width,
                pill.height,
            );
            // The probe is the pill widened by the approach band, not the centre
            // point it used to pass -- see `window_probe`. A point only ever
            // returns a window the pill already sits inside, and the shared
            // crate's approach response is defined for the gap in front of the
            // edge, so with a point probe that response could never start here.
            let probe = rust_pill_shared::boundary::window_probe(pill_rect);
            // The window half is measured under reduced motion too. `calm()` is what
            // the preference asks for and it is applied once, inside the rig: it keeps
            // the border lift and the contact ring and pins the scales at 1.0.
            // Answering `None` here instead discarded the measurement before the rig
            // could show it, so a user who asked for less motion got no indication at
            // all when the pill met a window -- the same bug the rig's own
            // reduced-motion branch was fixed for. This is also why the walk is not
            // skipped under the preference: it is the measurement being kept, and
            // `calm()` is what decides how much of it becomes geometry.
            // The pill's own window number, asked of AppKit once per walk.
            // `-[NSWindow windowNumber]` answers the same id `kCGWindowNumber` carries,
            // so the window the list reports for the pill is the one skipped -- and no
            // other window of this process is. Negative is AppKit's "not on screen",
            // which no list entry matches, so the exclusion simply does nothing then.
            // AppKit's `windowNumber` is an `NSInteger`; reading it as `i32` only worked
            // because the ids are small. Read the width it is declared with, then narrow
            // to the id type the list reports.
            let own_window: isize = msg_send![window, windowNumber];
            let own_window = own_window as i32;
            let contact = rust_pill_shared::boundary::window_contact(
                pill_rect,
                foreground_window_at(probe, pill_rect, monitor, own_window),
                monitor,
            );
            // The host window's origin, the same quantity the live origin below records.
            // The pill's own rectangle is not that: hover expansion grows it about a point
            // that moves, so a pill that has not moved was read as a re-home every time it
            // grew, and the contact was cleared. The window is fixed-size and only moves
            // when the system or a drag moves it, so its origin answers the question the
            // re-home check asks.
            measured_at = (frame.origin.x, frame.origin.y);
            contact
        };
        state.boundary_window.set(window_contact);
        state
            .boundary
            .borrow()
            .note_measured_origin(measured_at.0, measured_at.1);
    }
    // The origin every frame records, and the re-home test that reads it, come *after*
    // the poll gate rather than before it. The gate decides what this frame measures;
    // the re-home decides whether the last measurement still applies. Running the
    // re-home first would clear the cached half and then the same frame's walk would
    // fill it again from the new place -- the reset would be dead weight. Running it
    // after leaves the cache empty for one frame, and `invalidate()` has already made
    // the poll due, so the next frame refills it.
    //
    // A pill that has been re-homed refuses the old window's shape: the boundary
    // belonged to the place it used to be, and keeping it painted something the user is
    // no longer touching.
    //
    // The re-home this catches is the one nothing asks for -- a display removed under
    // the pill, so `reconcile_display_layout` sets a new window origin from the system's
    // callback, and an idle clamp. Both move the window without going through the drag,
    // which is why the drag is excluded: the pointer's request is applied as the pill's
    // origin before this runs, so a drag crosses the slop on every frame and the reset
    // would fire on every frame of it -- and `reset` invalidates the poll, so that would
    // mean a walk of the window stack per frame, for a contact the drag is already
    // animating.
    //
    // Without this the cached `boundary_window` survives the move: it is only refreshed
    // inside the gate, so its contact keeps deforming the pill, at the old place's depth
    // and side, for up to half a second after the pill has left. GTK re-homes on the
    // same rule at `tick_crossing_frame`.
    let host_origin = unsafe {
        let frame = window_frame(window);
        (frame.origin.x, frame.origin.y)
    };
    state
        .boundary
        .borrow()
        .note_origin(host_origin.0, host_origin.1);
    // Release settling also moves the pill deliberately after `dragging` clears.
    // Do not reset its contact or force a window walk on every settle frame.
    if !state.dragging.get()
        && !state.drag_motion.borrow().is_settling()
        && state.boundary.borrow().stale_since_poll()
    {
        state.boundary.borrow_mut().reset();
        state.boundary.borrow_mut().invalidate();
        state
            .boundary_window
            .set(rust_pill_shared::boundary::WindowContact::NONE);
    }
    // The screen-edge half, every frame. It is measured against the *visible* frame,
    // which is the rectangle the drag clamp actually holds the pill inside, so a press
    // aimed at the Dock or the menu bar reports at its real resting line. The window
    // half keeps the full frame, because a window that reaches under the menu bar is
    // still a window the pill can meet.
    let edge = unsafe {
        let frame = window_frame(window);
        let (px, py, pw, ph) =
            draw::pill_position(state, state.draw_width.get(), state.draw_height.get());
        let (cox, coy) = state.content_offset();
        let primary_top = primary_top_or(frame);
        let pill = pill_screen_rect(frame, (cox, coy), (px, py, pw, ph), primary_top);
        let point = (pill.x + pw / 2.0, pill.y + ph / 2.0);
        // `worked_area_at` looks the screen up in Cocoa's bottom-up space, while
        // `pill_screen_rect` answers in the top-down one every published rect
        // uses. Handing it the top-down y matched the wrong screen -- or, on a
        // display above the primary, a negative one that no screen contains, so
        // the lookup fell back and the menu-bar inset was dropped. Converting
        // once here keeps the two spaces from meeting.
        let cocoa_centre_y = frame.origin.y + frame.size.height - (coy + py + ph) + ph / 2.0;
        let pill_rect = rust_pill_shared::edge::MonitorRect::without_id(
            pill.x,
            pill.y,
            pill.width,
            pill.height,
        );
        let work = worked_area_at(point.0, cocoa_centre_y).map_or(monitor, |w| {
            rust_pill_shared::edge::MonitorRect::without_id(w.x, w.y, w.width, w.height)
        });
        // The drag frame's own measurement when a drag is live, because it is the only
        // version measured from the pointer's request rather than from the eased
        // origin. Outside a drag nothing is being pressed, so the applied rectangle is
        // the right -- and only -- answer.
        // A zero-pressure held sample is still a live sample. Only an absent
        // gesture falls back to the parked geometry.
        rust_pill_shared::boundary::select_edge_contact(
            state.dragging.get().then(|| state.drag_edge_contact.get()),
            || edge_pressure_for(pill_rect, work, state.parked_edge_mask.get()),
        )
    };
    state
        .boundary
        .borrow_mut()
        .set_target(rust_pill_shared::boundary::compose_contact(
            state.boundary_window.get(),
            edge,
        ));
    // How far the pill travelled this frame, with the frame's dt, so the silhouette can
    // lean into the move. Use actual elapsed time so a stalled sample is discarded,
    // while the springs below keep the bounded animation step.
    if let Some((tx, ty)) = travelled_from {
        state.boundary.borrow().note_travel(tx, ty, elapsed);
    }
    // The frame gate observes the rig's pending paint and animation state after
    // this step; the draw callback records the pose it actually rendered.
    state
        .boundary
        .borrow_mut()
        .advance(SPRING_STIFFNESS, dt, rm);

    // Selector side from the live headroom: the selector drops below the
    // pill exactly when the strip above no longer fits it. Draw and hit
    // testing read the blend back every frame, so both track the animation.
    let space_above = unsafe {
        let (rect, monitor) = pill_geometry(window, state);
        let (_, oy) = state.content_offset();
        let (_, pill_y, _, _) =
            draw::pill_position(state, state.draw_width.get(), state.draw_height.get());
        let local_top = oy + pill_y;
        // With no monitor to measure against there is no headroom to report, so
        // the local top stands in, exactly as GTK's `selector_headroom` does when
        // `pill_monitor` yields nothing.
        match monitor {
            Some(monitor) => (rect.y - monitor.y) / state.ui_scale + local_top,
            None => local_top,
        }
    };
    let changed = rust_pill_shared::placement::advance_selector_placement(
        &mut state.selector_placement.borrow_mut(),
        &rust_pill_shared::placement::PlacementFrame {
            space_above,
            tooltip_h: TOOLTIP_HEIGHT,
            stiffness: SPRING_STIFFNESS,
            dt,
            reduced_motion: reduced_motion(),
        },
    );
    if changed {
        state.redraw.dirty.set(true);
    }
}

fn tick(state: &PillState, window: id, dt: f64) {
    let phase = state.phase.get();
    let is_active = phase != Phase::Idle;
    let hovered = state.hovered.get();
    let frame_scale = dt * 60.0; // Scale factor relative to 60fps baseline

    // The meter's arithmetic is shared: it was byte-identical on all three
    // platforms, so a different smoothing constant would have been a different
    // instrument. One call, and the level it returns is what the rest of the
    // frame may use.
    rust_pill_shared::level::Meter {
        current: &state.current_level,
        target: &state.target_level,
        wave_phase: &state.wave_phase,
        pending_levels: &state.pending_levels,
    }
    .tick(
        phase == Phase::Recording,
        phase == Phase::Loading,
        frame_scale,
    );

    // Loading offset
    if phase == Phase::Loading {
        state.advance_loading_frame(LOADING_SPEED, dt, reduced_motion());
    }

    // Paused keeps the pill fully expanded (voice field stays open, not mini mode).
    let expand_target =
        if is_active || hovered || state.assistant_active.get() || phase == Phase::Paused {
            1.0
        } else {
            0.0
        };
    rust_pill_shared::spring::spring_01(
        &state.expand_t,
        &state.expand_velocity,
        expand_target,
        rust_pill_shared::PILL_EXPAND_STIFFNESS,
        dt,
    );

    // Tooltip animation (spring)
    // Hover-revealed in every phase except Paused, so the chevrons stay
    // clickable mid-take. A take that starts under a parked pointer fades
    // the tooltip until the pointer leaves the pill and comes back;
    // rust_pill_shared owns the rule, every port agrees.
    let tooltip_target = rust_pill_shared::style_tooltip_target(
        &state.style_tooltip_gate,
        state.assistant_active.get(),
        state.style_count.get(),
        matches!(phase, Phase::Paused),
        hovered,
        state.expand_t.get(),
    );
    rust_pill_shared::spring::spring_01(
        &state.tooltip_t,
        &state.tooltip_velocity,
        tooltip_target,
        SPRING_STIFFNESS,
        dt,
    );

    // Panel open/close (spring)
    // A pending review holds the panel open on its own: the transcript must
    // stay visible until the user answers it.
    let panel_target = if state.owns_panel() { 1.0 } else { 0.0 };
    rust_pill_shared::spring::spring_01(
        &state.panel_open_t,
        &state.panel_open_velocity,
        panel_target,
        SPRING_STIFFNESS,
        dt,
    );

    // Keyboard button (spring)
    let is_voice = *state.assistant_input_mode.borrow() == "voice";
    let kb_target = if state.assistant_active.get() && is_voice {
        1.0
    } else {
        0.0
    };
    rust_pill_shared::spring::spring_01(
        &state.kb_button_t,
        &state.kb_button_velocity,
        kb_target,
        SPRING_STIFFNESS,
        dt,
    );

    // Animate content dimensions toward target mode
    let mode = state.effective_window_mode();
    let (tw, th) = mode.dimensions();
    rust_pill_shared::spring::spring_px(
        &state.draw_width,
        &state.draw_w_velocity,
        tw as f64,
        SPRING_STIFFNESS,
        dt,
    );
    rust_pill_shared::spring::spring_px(
        &state.draw_height,
        &state.draw_h_velocity,
        th as f64,
        SPRING_STIFFNESS,
        dt,
    );

    // Shimmer phase
    state
        .shimmer_phase
        .set((state.shimmer_phase.get() + SHIMMER_SPEED * frame_scale) % 1.0);

    // Fireworks
    state.tick_celebration(dt);

    // Flame
    tick_flame(state, dt);

    // Flash blue border
    tick_flash_blue(state, dt);

    // Broadcast transcript
    tick_transcript(state, dt);

    // Long-press balloon pop + drag
    tick_long_press(state, window, dt);

    // Flash message timer
    rust_pill_shared::flash_banner::tick_banner_timer(state, dt);
    let flash_target = rust_pill_shared::flash_banner_target(
        state.flash_visible.get(),
        state.indicator.keeps_strip.get(),
        tooltip_target > 0.5,
    );
    rust_pill_shared::spring::spring_01(
        &state.flash_t,
        &state.flash_velocity,
        flash_target,
        SPRING_STIFFNESS,
        dt,
    );

    // The AppKit frame steps the shared pause/cancel/scroll, drag-label, inflate and ring springs exactly once through `tick_hold_and_ring`; a second copy here would advance them at twice dt.
    tick_hold_and_ring(state, dt);
}

/// The flame, swaying on its own schedule.
///
/// The tongue sizes, their sway and the burn-out are shared; only the seeding is
/// the platform's, and the two that hashed their tongues use the shared hash.
fn tick_flame(state: &PillState, dt: f64) {
    rust_pill_shared::flame::Flame {
        active: &state.flame_active,
        elapsed: &state.flame_elapsed,
        tongues: &state.flame_tongues,
    }
    .tick(
        dt,
        !reduced_motion(),
        rust_pill_shared::flame::hashed_tongue,
    );
}

fn tick_flash_blue(state: &PillState, dt: f64) {
    if !state.flash_blue_active.get() {
        return;
    }
    let elapsed = state.flash_blue_elapsed.get() + dt;
    if elapsed >= FLASH_BLUE_DURATION {
        state.flash_blue_active.set(false);
        state.flash_blue_elapsed.set(0.0);
        // The frame that ends the flash has to be drawn, and this tick is also
        // what removes the last reason `needs_redraw()` had to be true. Marking
        // the surface stale is what asks for that one frame; without it the
        // link is gated shut and the blue tint stays until something else
        // repaints. Cleared by the draw, not here.
        state.stale.set(true);
    } else {
        state.flash_blue_elapsed.set(elapsed);
    }
}

fn tick_transcript(state: &PillState, dt: f64) {
    if !state.transcript_has_message.get() && state.transcript_opacity.get() < 0.001 {
        return;
    }
    let since = state.transcript_time_since_update.get() + dt;
    state.transcript_time_since_update.set(since);

    let target = if state.transcript_has_message.get() && since < TRANSCRIPT_FADE_DELAY {
        1.0
    } else {
        0.0
    };

    let speed = if target > 0.5 {
        TRANSCRIPT_RISE_SPEED
    } else {
        TRANSCRIPT_FADE_SPEED
    };
    let opacity = state.transcript_opacity.get();
    let blend = 1.0 - (-speed * dt).exp();
    let next = opacity + (target - opacity) * blend;
    state.transcript_opacity.set(next);

    if target == 0.0 && next < 0.002 {
        state.transcript_opacity.set(0.0);
        state.transcript_has_message.set(false);
        state.transcript_text.borrow_mut().clear();
    }
}

/// Whether a press on the body may become a drag right now.
///
/// Only from the idle body: a take that is running, a transcript under review and an
/// assistant session all own the surface. Stated once so the press latch and the tick
/// that refuses a hold cannot disagree about the same instant.
fn drag_available(state: &PillState) -> bool {
    state.phase.get() == Phase::Idle && !state.owns_panel()
}

fn tick_long_press(state: &PillState, window: id, dt: f64) {
    use rust_pill_shared::HeldPressStep;

    if !state.long_press_active.get() {
        return;
    }
    let moved = unsafe {
        let mouse = mouse_location();
        rust_pill_shared::moved_past_drag_slop(
            (
                state.long_press_start_x.get(),
                state.long_press_start_y.get(),
            ),
            (mouse.x, mouse.y),
        )
    };
    match rust_pill_shared::held_press_step(
        true,
        drag_available(state),
        state.press_arm.get(),
        state.long_press_elapsed.get(),
        dt,
        moved,
    ) {
        HeldPressStep::Idle => {}
        HeldPressStep::Wait { elapsed } => state.long_press_elapsed.set(elapsed),
        HeldPressStep::Arm => arm_drag(state, window),
        HeldPressStep::Refuse { refuse_click } => {
            state.long_press_active.set(false);
            state.long_press_elapsed.set(0.0);
            if refuse_click {
                state.drag_cancelled.set(true);
            }
        }
    }
}

/// Turn the held press into a drag.
///
/// Both ways in come through here: the still hand that completes the hold, and
/// the pushing hand that crosses the drag slop. One function means the two
/// cannot disagree about what arming a drag does.
fn arm_drag(state: &PillState, window: id) {
    // The first frame may not find a placement; never reuse the previous gesture's press.
    state
        .drag_edge_contact
        .set(rust_pill_shared::boundary::EdgeContact::NONE);
    state.long_press_active.set(false);
    state.long_press_elapsed.set(0.0);
    // Enter drag mode directly (skip balloon pop for snappy interaction).
    state.dragging.set(true);
    // Re-read the application window on the next frame. The query is polled on an
    // interval, so without this the first frames of a drag are shaped by a
    // measurement up to half a second old -- the pill arrives at a window edge either
    // already pressed into it or still visibly round, at exactly the moment the user
    // is watching it move. GTK has always done this; these two never did.
    state.boundary.borrow_mut().invalidate();
    state.drag_cancelled.set(false);
    // A drag is in flight from here, so a display change from now on makes the
    // drop suspect. This also discards the previous gesture's deadline, which
    // belongs to a drop this drag supersedes.
    state.save_guard.borrow_mut().drag_started();
    // A save still owed from the previous gesture belongs to a drop the user
    // has already made. Left armed, the frame loop's retry would fire during
    // this drag and store the window while it is moving -- a position nobody
    // chose. This gesture will produce its own drop.
    state.drag_save_due.set(None);
    // A drop still recorded belongs to the gesture that just ended. Left behind,
    // it would be written in place of the next one.
    state.drop_frame.set(None);
    // Confirm the arm with the expanding halo, on the exact frame it fires.
    state.ring.arm();

    // Anchor the drag to the point the user grabbed so the pill tracks the
    // cursor 1:1 instead of jumping to centre itself under the pointer.
    unsafe {
        let mouse = mouse_location();
        let origin = window_frame(window).origin;
        // The grab point is the one the press recorded, not the pointer now.
        // Arming by movement happens a tick after the hand passed the slop, so
        // measuring from the current position silently discarded that travel --
        // the first drag frame then asked for the window origin it already had and
        // the pill did not follow those first points. Falls back to the pointer
        // only if a press somehow reached here without recording one.
        let (gx, gy) = state.drag_grab.get();
        let (gx, gy) = if gx.is_finite() && gy.is_finite() {
            (gx, gy)
        } else {
            (mouse.x - origin.x, mouse.y - origin.y)
        };
        // Arm the shared controller with the grab point, and seed it
        // with the arm sample so a quick release still has velocity data.
        let now = drag_now();
        state
            .drag_motion
            .borrow_mut()
            .begin_drag(gx, gy, origin.x, origin.y, now);
        state
            .drag_motion
            .borrow_mut()
            .push_sample(mouse.x, mouse.y, now);
    }
}

/// Advances the drag affordances, the long-press ring and the hold tail for
/// one frame. The policy lives in `rust_pill_shared` so the three platform
/// renderers cannot drift apart.
fn tick_hold_and_ring(state: &PillState, dt: f64) {
    rust_pill_shared::RingHost::tick_hold_and_ring(state, dt);
}

// ── Window positioning ────────────────────────────────────────────

/// The per-frame facts an anchor decision reads, gathered once.
///
/// `reposition_window` used to inline the anchor choice as a four-armed
/// `if`-chain, which Sonar read as 34 cognitive complexity against a limit of 30.
/// The chain was not the problem — the placement rules are genuinely conditional —
/// so the arms move here, named, rather than being flattened into a lookup.
struct AnchorContext {
    dragging: bool,
    follows_pointer: bool,
    reset_placement: bool,
    anchor: rust_pill_shared::layout::Anchor,
    mouse: (f64, f64),
    win_origin: (f64, f64),
}

/// Where this frame's placement is anchored, in Cocoa global points.
///
/// Order matters and is the same order the documentation in `reposition_window`
/// gives: a held or settling drag owns the window, then a reset the user asked
/// for, then the saved position, then where the window already sits.
fn choose_anchor(
    state: &PillState,
    context: &AnchorContext,
    footprint_center: impl Fn(f64, f64) -> (f64, f64),
) -> (f64, f64) {
    if context.follows_pointer {
        return state
            .drag_motion
            .borrow()
            .monitor_anchor(context.mouse, context.dragging);
    }
    // A cleared pill never reaches here: the caller returns before placement, so
    // this branch only serves a reset that named the pointer.
    if context.reset_placement && context.anchor.follows_pointer() {
        return context.mouse;
    }
    if state.has_saved_position.get() {
        return footprint_center(state.saved_x.get(), state.saved_y.get());
    }
    footprint_center(context.win_origin.0, context.win_origin.1)
}

/// Resolve one screen into the visible frame, drag region and edge mask.
///
/// Both the matched-screen path and the disappeared-display fallback call this,
/// so the fallback cannot answer a different question from the fast path — which
/// is what it did while the two blocks were written out separately.
fn resolve_placement(
    state: &PillState,
    screen: id,
    frame: NSRect,
    displays: &[rust_pill_shared::edge::MonitorRect],
    seam_point: (f64, f64),
    dragging: bool,
) -> (
    NSRect,
    rust_pill_shared::edge::MonitorRect,
    rust_pill_shared::edge::EdgeMask,
) {
    unsafe {
        let visible = screen_visible_frame(screen);
        let full = ns_rect_to_monitor_rect(frame);
        let work_area = ns_rect_to_monitor_rect(visible);
        let region = if dragging {
            state
                .drag_motion
                .borrow_mut()
                .resolve_drag_region(full, work_area, displays, seam_point)
        } else {
            rust_pill_shared::edge::drag_region(full, work_area, displays, seam_point)
        };
        (visible, region.bounds, region.edge_mask)
    }
}

/// The drag bounds for this frame.
///
/// In dictation mode the OS window is a fixed transparent canvas, so the clamp
/// has to apply to the visible pill footprint rather than to the canvas.
fn clamp_bounds(
    state: &PillState,
    clamp_frame: rust_pill_shared::edge::MonitorRect,
    footprint: (f64, f64, f64, f64),
    win: (f64, f64),
) -> DragBounds {
    let (fx, fy, pw, ph) = footprint;
    let (win_w, win_h) = win;
    let (min_x, min_y, max_x, max_y) = if state.effective_window_mode() == WindowMode::Dictation
        && !state.assistant_active.get()
    {
        (
            clamp_frame.x - fx,
            clamp_frame.y - win_h + fy + ph,
            clamp_frame.right() - fx - pw,
            clamp_frame.bottom() - win_h + fy,
        )
    } else {
        (
            clamp_frame.x,
            clamp_frame.y,
            clamp_frame.right() - win_w,
            clamp_frame.bottom() - win_h,
        )
    };
    DragBounds {
        min_x,
        min_y,
        max_x,
        max_y,
    }
}

/// Applies a stored record the startup pass could not resolve.
///
/// The record is only unresolvable when no display was connected during setup,
/// which happens while every display is asleep or a lid is closed. Leaving it
/// unapplied would park the pill at the default corner for the whole session,
/// because the record is read once, at launch.
fn try_restore_pending(state: &PillState, window: id) {
    let Some(parked) = *state.pending_restore.borrow() else {
        return;
    };
    unsafe {
        // Still nothing to resolve against, so the record stays owed.
        let Some((areas, primary_top)) = display_areas() else {
            return;
        };
        let frame = window_frame(window);
        let window_size = (frame.size.width, frame.size.height);
        let live_footprint = rust_pill_shared::restore::centered_bottom_footprint(
            window_size,
            (MIN_PILL_WIDTH, MIN_PILL_HEIGHT),
            COLLAPSED_BOTTOM_INSET + rust_pill_shared::placement::below_slot_extra(TOOLTIP_HEIGHT),
        );
        let placement = rust_pill_shared::restore::restore(
            parked,
            &areas,
            window_size,
            |work, window, _role| {
                let (offset, size) = rust_pill_shared::restore::scaled_footprint(
                    live_footprint,
                    window_size,
                    window,
                );
                rust_pill_shared::restore::footprint_bounds(work, offset, size)
            },
        );
        // Spent either way: a record with no place on the displays connected now
        // is the platform's to place, the same answer the startup pass gives.
        state.pending_restore.borrow_mut().take();
        let rust_pill_shared::restore::Placement::Restore {
            x,
            y,
            display_id,
            work_area,
        } = placement
        else {
            return;
        };
        let origin_y = primary_top - (y + window_size.1);
        state.has_saved_position.set(true);
        state.saved_x.set(x);
        state.saved_y.set(origin_y);
        state
            .saved_work_area
            .set(flip_primary_basis(work_area, primary_top));
        state.saved_display_id.set(display_id);
        set_window_origin(window, NSPoint::new(x, origin_y));
        publish_current_position(state, window, &areas, primary_top);
    }
}

fn reposition_window(window: id, state: &PillState, dt: f64, now: f64) {
    unsafe {
        try_restore_pending(state, window);
        let mouse_loc = mouse_location();
        let screens = screens();
        let count: usize = msg_send![screens, count];

        let win_frame = window_frame(window);
        let win_w = win_frame.size.width;
        let win_h = win_frame.size.height;

        let dragging = state.dragging.get();
        let settling = state.drag_motion.borrow().is_settling();
        // One question, answered in one place: is this pill due a placement, and
        // does that placement follow the pointer? The shared model owns both
        // halves so the three pills cannot answer differently.
        let anchor = if state.has_saved_position.get() {
            rust_pill_shared::layout::Anchor::Saved
        } else {
            state.anchor.get()
        };
        // A reset is a placement the user asked for, so it is due even though the
        // pill has already been placed once in this process. Only an initial launch
        // is one-shot; the anchor's variant is what makes a reset follow the
        // pointer, and demoting it is what stops the pill being chased.
        // A launch placement happens once per process; a reset is due every time it
        // is asked for. `first_placement_done` is only that one-shot latch.
        let first_placement = anchor == rust_pill_shared::layout::Anchor::LaunchAtCursor
            && !state.first_placement_done.get();
        let reset_placement = matches!(
            anchor,
            rust_pill_shared::layout::Anchor::ResetAtCursor
                | rust_pill_shared::layout::Anchor::ResetAtCurrent
        );
        let (px, py, pw, ph) =
            draw::pill_position(state, state.draw_width.get(), state.draw_height.get());
        let (cox, coy) = state.content_offset();
        let fx = cox + px;
        let fy = coy + py;
        // View is flipped y-down; screen origin is bottom-left (y-up).
        let footprint_center = |origin_x: f64, origin_y: f64| {
            (origin_x + fx + pw / 2.0, origin_y + win_h - fy - ph / 2.0)
        };
        // Three placements, in priority order, and they are not the same thing:
        //
        //   * a held or settling drag owns the window and follows the pointer;
        //   * a first placement happens once per process and follows the pointer;
        //   * a reset the user asked for is due a placement even though one has
        //     already happened, and follows the pointer only when it asked to.
        //
        // Only the first two are one-shot. A reset must not be, or the pill the
        // user just asked to re-home stays exactly where it was, and a first
        // placement must be, or it chases the pointer forever.
        let follows_pointer = dragging || settling || first_placement;
        // A first placement is consumed only once a placement will actually happen,
        // beside the reset below and for the same reason. `screens()` can return
        // nothing -- a lid closing, every display asleep -- and this returns without
        // placing anything. Spending the one-shot here would turn a launch placement
        // that never happened into one that can never happen: when the displays come
        // back the pill would stay where it is instead of following the cursor.
        let context = AnchorContext {
            dragging,
            follows_pointer,
            reset_placement,
            anchor,
            mouse: (mouse_loc.x, mouse_loc.y),
            win_origin: (win_frame.origin.x, win_frame.origin.y),
        };
        let (anchor_x, anchor_y) = choose_anchor(state, &context, footprint_center);

        // Resolve monitor bounds in Cocoa's global point space. A connected
        // neighbor opens only its shared edge; the visible frame remains the
        // clamp on exposed edges to keep the Dock and menu bar clear.
        //
        // The display list is refilled in place rather than rebuilt: this runs on
        // every frame of a held drag, where a fresh `Vec` per frame is a heap
        // allocation per frame. A display is never its own seam neighbour, so
        // pushing all of them, the pill's own screen included, resolves the same
        // seams as filtering it out first.
        let mut neighbors = state.drag_neighbors.borrow_mut();
        neighbors.clear();
        for i in 0..count {
            let screen: id = msg_send![screens, objectAtIndex:i];
            let frame: NSRect = msg_send![screen, frame];
            neighbors.push(ns_rect_to_monitor_rect(frame));
        }
        let seam_point = footprint_center(win_frame.origin.x, win_frame.origin.y);
        let mut chosen = None;
        for i in 0..count {
            let screen: id = msg_send![screens, objectAtIndex:i];
            let frame: NSRect = msg_send![screen, frame];
            if anchor_x >= frame.origin.x
                && anchor_x < frame.origin.x + frame.size.width
                && anchor_y >= frame.origin.y
                && anchor_y < frame.origin.y + frame.size.height
            {
                chosen = Some((screen, frame));
                break;
            }
        }

        // If a display disappears mid-drag, retain the primary screen's safe
        // visible frame rather than freezing at stale coordinates. The same
        // resolution serves both, so the fallback cannot drift from it.
        let target = chosen.or_else(|| {
            (count > 0).then(|| {
                let primary: id = msg_send![screens, objectAtIndex:0usize];
                let frame: NSRect = msg_send![primary, frame];
                (primary, frame)
            })
        });
        let Some((screen, frame)) = target else {
            return;
        };
        // A cursor-reset is spent by being carried out, on the same rule as the
        // launch placement above but without touching its one-shot latch: left as
        // `ResetAtCursor`, every later tick reads "follow the pointer" again and
        // the pill hops to whichever display the cursor crosses onto.
        //
        // Spent here, after a target exists and not before. `screens()` can return
        // nothing -- a lid closing, every display asleep -- and this returns without
        // placing anything above. Spending it there would turn a reset that never
        // happened into one that can never happen: when the displays come back the
        // pill would stay on the old one, having quietly spent the request.
        if reset_placement {
            state.anchor.set(state.anchor.get().after_placement());
        }
        // The launch placement is the same one-shot, spent only now that a target
        // exists. Demoting the anchor is what stops later ticks chasing the pointer.
        if follows_pointer && first_placement {
            state.first_placement_done.set(true);
            state
                .anchor
                .set(rust_pill_shared::layout::Anchor::ResetAtCurrent);
        }
        // One line on purpose: `scripts/ci/pr28-contracts.test.mjs` reads this
        // call to prove the cursor reset is spent before the placement lands.
        let displays = neighbors.as_slice();
        let (visible, drag_region, edge_mask) =
            resolve_placement(state, screen, frame, displays, seam_point, dragging);

        // Keep the work-area clamp on exposed sides, but use the full display
        // edge on shared seams so the grab point can cross without resistance.
        let clamp_frame = if dragging {
            drag_region
        } else {
            rust_pill_shared::edge::MonitorRect {
                x: visible.origin.x,
                y: visible.origin.y,
                width: visible.size.width,
                height: visible.size.height,
                id: None,
            }
        };
        // The OS window is a fixed transparent canvas; clamp the visible pill
        // footprint in dictation mode so transparent canvas margins do not
        // box the pill away from the actual screen edge.
        let mut bounds = clamp_bounds(state, clamp_frame, (fx, fy, pw, ph), (win_w, win_h));
        if dragging {
            bounds.apply_shared_seam_bounds(
                drag_region,
                (fx + pw / 2.0, win_h - fy - ph / 2.0),
                edge_mask,
            );
        }

        let edge_work_mask = if dragging {
            edge_mask
        } else {
            rust_pill_shared::edge::EdgeMask::ALL
        };
        // The parked composer uses top-down rectangles, while the resolver's
        // mask is in Cocoa's y-up coordinates. Preserve the topology even when
        // parking uses fully closed clamp bounds: a shared seam is not a wall.
        state.parked_edge_mask.set(edge_mask.flipped_y());
        bounds.collapse_inverted(edge_work_mask, (win_frame.origin.x, win_frame.origin.y));

        if dragging || settling {
            drive_drag_frame(
                window,
                state,
                DragTick {
                    pointer: (mouse_loc.x, mouse_loc.y),
                    now,
                    dt,
                    bounds,
                    visible,
                    edges: edge_work_mask,
                    pressure: drag_pressure_geometry(clamp_frame, win_h, (fx, fy), (pw, ph)),
                    dragging,
                    settling,
                },
            );
            return;
        }

        // A drop the display change held back is written as soon as both holds
        // have passed: the controller reports `settled` once, so nothing else
        // would come back for it.
        //
        // Checked before the idle placement, not after: while a save is owed the
        // window is still standing where the user dropped it, and parking it first
        // would move it off that spot before the retry could read it.
        if state.drag_save_due.get().is_some() {
            write_drag_position(state, window, drag_now());
            return;
        }

        park_window(window, state, anchor, visible, bounds, win_h);
    }
}

/// One frame of a held or settling drag.
struct DragTick {
    pointer: (f64, f64),
    now: f64,
    dt: f64,
    bounds: rust_pill_shared::drag::DragBounds,
    visible: NSRect,
    edges: rust_pill_shared::edge::EdgeMask,
    pressure: DragPressureGeometry,
    dragging: bool,
    settling: bool,
}

/// Inputs for screen-edge pressure in Cocoa's unshifted, bottom-up space.
struct DragPressureGeometry {
    work: rust_pill_shared::edge::MonitorRect,
    offset: (f64, f64),
    footprint: (f64, f64),
}

fn drag_pressure_geometry(
    work: rust_pill_shared::edge::MonitorRect,
    window_height: f64,
    view_origin: (f64, f64),
    footprint: (f64, f64),
) -> DragPressureGeometry {
    DragPressureGeometry {
        work,
        offset: (view_origin.0, window_height - view_origin.1 - footprint.1),
        footprint,
    }
}

impl DragPressureGeometry {
    fn contact(
        &self,
        requested: (f64, f64),
        edges: rust_pill_shared::edge::EdgeMask,
    ) -> rust_pill_shared::boundary::EdgeContact {
        rust_pill_shared::boundary::requested_edge_pressure_masked(
            requested,
            self.offset,
            (self.footprint.0 / 2.0, self.footprint.1 / 2.0),
            self.work,
            edges,
        )
        .in_bottom_up_y()
    }
}

/// Advance the shared drag controller and move the window to where it lands.
///
/// Drag motion is direct 1:1 tracking while held and a velocity-aware settle after
/// release. Both apply every frame with no deadband, so the window never trails the
/// cursor; the parked path keeps its 1 px deadband against jitter.
fn drive_drag_frame(window: id, state: &PillState, tick: DragTick) {
    let output = state.drag_motion.borrow_mut().advance(&DragFrame {
        pointer_x: tick.pointer.0,
        pointer_y: tick.pointer.1,
        now: tick.now,
        dt: tick.dt,
        bounds: tick.bounds,
        edge_work: Some(rust_pill_shared::edge::EdgeWork {
            width: tick.visible.size.width,
            height: tick.visible.size.height,
            edges: tick.edges,
        }),
        held: tick.dragging,
        reduced_motion: reduced_motion(),
    });
    // The pointer's request, before the clamp and the ease had their say. Screen-edge
    // pressure is the travel the boundary refused, and the applied origin cannot
    // report it: the position-dependent map resists part of the requested travel,
    // so an applied-window measurement understates the press. Measured here, where
    // the work area and the request are in the same space.
    state.drag_requested.set(output.requested);
    // Masked by the same edges the clamp obeys, so a press the drag is allowed to
    // carry across a shared monitor seam is not reported as travel the edge
    // refused. Without the mask the request could report pressure inside a resting
    // gap, and the pill dented against a seam that is not a wall. Windows and GTK
    // already ask the masked form; this was the one platform still asking the
    // unmasked one while its applied-position fallback below used the mask.
    // Mirrored into the composer's y-up convention last: Cocoa's minimum y is the
    // floor, the arithmetic reads it as the top, so an unmapped contact named the
    // ceiling for a press into the floor and dented the wrong end of the pill.
    state
        .drag_edge_contact
        .set(tick.pressure.contact(output.requested, tick.edges));
    unsafe { set_window_origin(window, NSPoint::new(output.x, output.y)) };
    if tick.settling && output.settled {
        persist_drag_position(state, window);
    }
}

/// Hold the window at the parked origin for this frame.
///
/// The saved origin comes from the last drag and is clamped into the visible
/// frame of the screen that position belongs to; with nothing saved, the pill
/// centres at the bottom of its own screen. Both are the *idle* placement, which
/// is the one case that has no cursor to follow.
fn park_window(
    window: id,
    state: &PillState,
    anchor: rust_pill_shared::layout::Anchor,
    visible: NSRect,
    bounds: rust_pill_shared::drag::DragBounds,
    win_h: f64,
) {
    if !anchor.places() {
        // No stored position and nothing asked for a placement: the flag was
        // cleared deliberately, by `ForgetPosition` after a local-data clear.
        // That command's contract is that the pill stays where it is, so falling
        // through to the default anchor would move a visible pill as a side
        // effect of wiping the database.
        return;
    }
    let (target_x, target_y) = if state.has_saved_position.get() {
        let tx = state.saved_x.get().clamp(bounds.min_x, bounds.max_x);
        let ty = state.saved_y.get().clamp(bounds.min_y, bounds.max_y);
        (tx, ty)
    } else {
        let win_w = unsafe { window_frame(window) }.size.width;
        let tx = visible.origin.x + (visible.size.width - win_w) / 2.0;
        (tx, default_content_origin_y(visible.origin.y, win_h))
    };

    let current_origin = unsafe { window_frame(window).origin };
    if (current_origin.x - target_x).abs() > 1.0 || (current_origin.y - target_y).abs() > 1.0 {
        unsafe { set_window_origin(window, NSPoint::new(target_x, target_y)) };
    }
    // The clamp holds the live window and nothing else. Writing it back would
    // make a bound that only exists while the assistant panel is open permanent:
    // the panel narrows the left bound to the work-area edge, and the inset origin
    // it produces still fits the bare pill's bounds afterwards, so the pill would
    // stay inset once the panel closed. Keeping the record where the user put it
    // lets the clamp relax back to the edge, and the clamp itself is recomputed
    // from that record every frame, so it does not drift either.
}

fn default_content_origin_y(work_bottom: f64, window_height: f64) -> f64 {
    let below_content = (window_height - WINDOW_H_TYPING as f64).max(0.0);
    work_bottom + MARGIN_BOTTOM as f64 - below_content
}

// The native entry shares the fixed content coordinates used by draw_all and
// hit testing. Extra window space is reserved only for the below selector.
fn typing_entry_frame() -> NSRect {
    let panel_x = (WINDOW_W_TYPING as f64 - PANEL_EXPANDED_WIDTH) / 2.0;
    let top_pad = 12.0;
    NSRect::new(
        NSPoint::new(
            panel_x + PANEL_CONTENT_SIDE_INSET,
            WINDOW_H_TYPING as f64 - PANEL_BOTTOM_MARGIN - PANEL_INPUT_HEIGHT + top_pad,
        ),
        NSSize::new(
            PANEL_EXPANDED_WIDTH - PANEL_CONTENT_SIDE_INSET * 2.0 - 36.0,
            PANEL_INPUT_HEIGHT - top_pad,
        ),
    )
}

// ── Display changes ──────────────────────────────────────────────

/// Every connected screen's visible frame in top-down points, each with its
/// stable token, plus the primary display's top edge.
///
/// Returns `None` with no screens, which happens briefly when every display
/// disconnects or the lid closes. A caller must read that as "nothing to
/// act on", not as "the pill's display was unplugged".
unsafe fn display_areas() -> Option<(Vec<rust_pill_shared::edge::MonitorRect>, f64)> {
    let screen_list = screens();
    if screen_list.is_null() {
        return None;
    }
    let count: usize = msg_send![screen_list, count];
    if count == 0 {
        return None;
    }
    let primary: id = msg_send![screen_list, objectAtIndex: 0usize];
    let primary_frame: NSRect = msg_send![primary, frame];
    let primary_top = primary_frame.origin.y + primary_frame.size.height;

    let mut areas = Vec::with_capacity(count);
    for index in 0..count {
        let screen: id = msg_send![screen_list, objectAtIndex: index];
        let area = to_top_down(screen_visible_frame(screen), primary_top);
        areas.push(rust_pill_shared::edge::MonitorRect {
            x: area.x,
            y: area.y,
            width: area.width,
            height: area.height,
            id: screen_display_id(screen),
        });
    }
    Some((areas, primary_top))
}

/// The pill's visible footprint inside the window at the current animation frame.
///
/// Reconciling against the collapsed footprint while the pill is expanded lets a
/// shrunken work area pass the visibility test that the drawn pill fails, so the
/// pill stays partly off-screen. Startup is the exception and keeps the collapsed
/// footprint, because nothing has been drawn yet.
fn current_footprint(state: &PillState, window_w: f64, window_h: f64) -> ((f64, f64), (f64, f64)) {
    // The renderer lays the pill out on the drawing canvas and shifts it into the
    // window by `content_offset`. The window carries extra rows for the selector,
    // so measuring against the window size would place the footprint where the
    // pill is not drawn: reconciliation would then call a visible pill off-screen
    // and publish a shifted position.
    let (draw_w, draw_h) = (state.draw_width.get(), state.draw_height.get());
    let (canvas_w, canvas_h) = if draw_w > 0.0 && draw_h > 0.0 {
        (draw_w, draw_h)
    } else {
        (window_w, window_h)
    };
    let (pill_x, pill_y, pill_w, pill_h) = draw::pill_position(state, canvas_w, canvas_h);
    let usable = pill_w.is_finite()
        && pill_h.is_finite()
        && pill_w > 0.0
        && pill_h > 0.0
        && pill_w <= canvas_w
        && pill_h <= canvas_h;
    if !usable {
        // A frame that has not drawn yet has no footprint to measure. The
        // collapsed one is the only answer that keeps reconciliation running
        // during startup.
        return rust_pill_shared::restore::centered_bottom_footprint(
            (window_w, window_h),
            (MIN_PILL_WIDTH, MIN_PILL_HEIGHT),
            COLLAPSED_BOTTOM_INSET + rust_pill_shared::placement::below_slot_extra(TOOLTIP_HEIGHT),
        );
    }
    let (offset_x, offset_y) = state.content_offset();
    ((offset_x + pill_x, offset_y + pill_y), (pill_w, pill_h))
}

/// Whether a gesture still owns the window, so its frame is not a saved position.
///
/// A drag in flight has no completed drop, and the settle window right after one
/// belongs to that drop. Publishing a relocation inside either replaces the last
/// position the user actually chose with a frame the system forced.
///
/// The settle is read from the motion, not only from the save guard. `end_drag`
/// clears `dragging` before the settle finishes, and the guard's hold only arms
/// when the layout changed *during* the drag, so a display change that arrives
/// after release but before the settle completes was unowned: reconciliation
/// could adopt and publish the in-progress frame. Windows and GTK already read
/// the settle here.
fn gesture_owns_window(state: &PillState, now: f64) -> bool {
    state.dragging.get()
        || state.drag_motion.borrow().is_settling()
        || state.save_guard.borrow().drag_hold_active(now)
}

/// Reconcile the pill's window against the displays connected right now.
///
/// macOS moves and re-clamps windows itself when a display sleeps, disconnects
/// or changes resolution, and it does not tell the window whether the move was
/// its or the user's. So the same three steps run here as on the other
/// platforms: hold saves until the layout settles, resolve the position against
/// the new layout, and adopt whatever the resolution decides so the next launch
/// restores the place the user can actually see.
unsafe fn reconcile_display_layout(
    window: id,
    state: &PillState,
    areas: &[rust_pill_shared::edge::MonitorRect],
    primary_top: f64,
) -> bool {
    let now = drag_now();
    state.save_guard.borrow_mut().layout_changed(now);
    if state.dragging.get() {
        // A drag held across the change cannot be saved when it ends: the frame
        // it would record is the one macOS put the window in.
        state
            .save_guard
            .borrow_mut()
            .layout_changed_during_drag(now);
    }
    let frame = window_frame(window);
    let (window_w, window_h) = (frame.size.width, frame.size.height);
    if window_w <= 0.0 || window_h <= 0.0 {
        // Not sized yet, so there is no footprint to reconcile.
        return false;
    }
    let top_down = to_top_down(frame, primary_top);
    // The window's own screen decides which display this record is about, and its
    // token is what makes that decision survive a replug. The remembered token is
    // the fallback for the moment the window is on no screen at all.
    let current_screen: id = msg_send![window, screen];
    let current_id = if current_screen.is_null() {
        state.saved_display_id.get()
    } else {
        screen_display_id(current_screen).or(state.saved_display_id.get())
    };
    // The display the pill is on: named when possible, else the one containing the
    // footprint centre, else the nearest. The shared helper owns all three so no
    // platform can pick a different fallback.
    //
    // The footprint is the one drawn right now, not the collapsed one. Startup
    // uses the collapsed footprint because the pill has not expanded yet, but a
    // work area that shrinks while the pill is expanded can still fit the
    // collapsed footprint, and reconciling on it returns `Keep` while the visible
    // pill crosses the edge. That matters after a local-data clear, when idle
    // parking deliberately stops correcting the position.
    let (footprint_offset, footprint_size) = current_footprint(state, window_w, window_h);
    let Some(parked) = rust_pill_shared::layout::describe_parked(
        areas,
        (top_down.x, top_down.y),
        (window_w, window_h),
        (
            top_down.x + footprint_offset.0 + footprint_size.0 / 2.0,
            top_down.y + footprint_offset.1 + footprint_size.1 / 2.0,
        ),
        current_id,
        // Rebased into this sample's top-down frame: the retained rect is stored in
        // AppKit space, so it has to be flipped with the same `primary_top` the
        // live areas above used, or a primary that moved compares two bases.
        Some(flip_primary_basis(state.saved_work_area.get(), primary_top)),
    ) else {
        return false;
    };

    let relocation = rust_pill_shared::layout::reconcile(
        parked,
        areas,
        (window_w, window_h),
        |_work, window| current_footprint(state, window.0, window.1),
        |work, window| {
            // The same footprint clamp `reposition_window` applies when idle, so
            // a reconciled origin is a fixed point of the idle tick. The restore
            // also asks about the saved record's window size, whose offsets differ
            // by the size ratio, so the live footprint is carried to whichever size
            // it is asking about.
            let (offset, size) = rust_pill_shared::restore::scaled_footprint(
                (footprint_offset, footprint_size),
                (window_w, window_h),
                window,
            );
            rust_pill_shared::restore::footprint_bounds(work, offset, size)
        },
    );

    match relocation {
        rust_pill_shared::layout::Relocation::Keep => {
            // AppKit may have moved a still-visible window itself. Keeping the old
            // stored origin would have the next idle tick snap it back there,
            // undoing a placement the user can see. This is the system's move, not
            // a drag, so it is adopted without going through the save guard -- and
            // only when there is a position to keep.
            if state.has_saved_position.get() && !gesture_owns_window(state, now) {
                let frame = window_frame(window);
                let live = to_top_down(frame, primary_top);
                // The area and the token are both resolved from the visible pill.
                // Neither the window's screen nor the record's own area can stand
                // in for it: the window's screen follows the transparent canvas,
                // which a drag save can leave mostly on the panel the pill is not
                // on, and `parked.display` prefers the record's token when that
                // panel is still connected. Either one can name a panel whose work
                // area did not change while the pill's own panel did.
                let centre = (
                    live.x + footprint_offset.0 + footprint_size.0 / 2.0,
                    live.y + footprint_offset.1 + footprint_size.1 / 2.0,
                );
                let live_area =
                    rust_pill_shared::layout::work_area_of(areas, centre).unwrap_or(parked.display);
                let display = rust_pill_shared::layout::display_id_of(areas, centre);
                // The retained area is refreshed even when the origin did not
                // move. A display whose work area changed under a stationary
                // window leaves the record measuring the old rectangle, and the
                // next disconnect computes the carry-over fraction against it.
                let retained = flip_primary_basis(live_area, primary_top);
                let origin_moved =
                    frame.origin.x != state.saved_x.get() || frame.origin.y != state.saved_y.get();
                // A work area that shrank or grew under a stationary window is a
                // record change on its own. The desktop stores this report as the
                // saved position, so leaving it unpublished would have a restart
                // remap against the rectangle the display no longer has.
                let area_changed = state.saved_work_area.get() != retained
                    || state.saved_display_id.get() != display;
                if area_changed {
                    state.saved_work_area.set(retained);
                    // The origin may not have moved, but the display it names can
                    // still have changed under it: a layout change that hands a
                    // stationary window to the neighbour keeps the frame and moves
                    // the panel.
                    state.saved_display_id.set(display);
                }
                if origin_moved {
                    state.saved_x.set(frame.origin.x);
                    state.saved_y.set(frame.origin.y);
                    // The origin moved, so the display it names may have changed
                    // with it: the system can place a window on the neighbour when
                    // a DPI change resizes it. Keeping the old token would publish
                    // the new geometry under the display the pill just left, and the
                    // next launch would restore it against the wrong panel.
                    state.saved_display_id.set(display);
                }
                if origin_moved || area_changed {
                    // The desktop holds the record, and it still names the origin
                    // and area from before the layout moved. Adopting the change in
                    // this process only would leave a restart restoring the pill to
                    // the old place, so it is published here rather than waiting for
                    // a report that may never come.
                    //
                    // The area is resolved from the visible pill, the same lookup
                    // that names its display, so the published rectangle and token
                    // describe one panel.
                    unsafe { publish_current_position(state, window, areas, primary_top) };
                }
            }
        }
        rust_pill_shared::layout::Relocation::Stranded => {
            // Nowhere to move it to. Leaving it keeps the stored position.
        }
        rust_pill_shared::layout::Relocation::Move { x, y } => {
            // Back into Cocoa's bottom-left space exactly once, at the point of
            // use.
            let origin = NSPoint::new(x, primary_top - (y + window_h));
            set_window_origin(window, origin);
            // A forget or a reset leaves the pill deliberately unsaved: the move
            // still has to happen, but it must not write the row back.
            // A stored position has to exist to be kept: a relocation is not a
            // save, and after a reset or a clear there is nothing to record.
            //
            // Nor is a mid-gesture frame a saved position. The move itself is
            // still applied, because a pill left off-screen is worse than one
            // that moves under the pointer, but the origin it lands on is the
            // frame the system forced, not a drop the user made. Publishing it
            // would replace the last completed drop before release, and the
            // completed drop writes through the guarded writer below.
            if !state.has_saved_position.get() || gesture_owns_window(state, now) {
                // Handled: the move was applied, and there is no record to keep.
                return true;
            }
            state.saved_x.set(origin.x);
            state.saved_y.set(origin.y);
            state.has_saved_position.set(true);
            // The destination display is resolved from where the visible pill
            // landed, and the area is taken from that same lookup: the window's
            // own screen follows the transparent canvas, which can keep most of
            // itself on the display the pill just left, and pairing that area with
            // this token would store two panels in one record.
            let centre = (
                x + footprint_offset.0 + footprint_size.0 / 2.0,
                y + footprint_offset.1 + footprint_size.1 / 2.0,
            );
            let destination = rust_pill_shared::layout::work_area_of(areas, centre);
            state
                .saved_display_id
                .set(destination.and_then(|area| area.id));
            if let Some(area) = destination {
                state
                    .saved_work_area
                    .set(flip_primary_basis(area, primary_top));
            }
            persist_reconciled_position(state, window, primary_top, destination);
        }
    }
    true
}

/// Reconcile if the display arrangement changed and no notification said so.
///
/// Coarse on purpose: the signature only has to notice that something about the
/// arrangement is different, and the reconciliation decides what to do.
/// Enumerating screens every frame would be wasteful, so this looks a few times
/// a second, far faster than a display changes and far slower than a frame.
unsafe fn poll_display_layout(window: id, state: &PillState, now: f64) {
    // Check the interval before enumerating. `display_areas` builds a UUID string
    // per screen, and this runs every frame; taking the arrangement only to have
    // `observe` discard it inside the interval is wasted work on the render thread.
    if !state.layout_poll.borrow().is_due(now) {
        return;
    }
    let Some((areas, primary_top)) = display_areas() else {
        return;
    };
    let previous = state.layout_poll.borrow().signature();
    let outcome = state
        .layout_poll
        .borrow_mut()
        .observe(now, rust_pill_shared::layout::layout_signature(&areas));
    // The same snapshot the signature was taken from, so the reconciliation
    // handles exactly the arrangement the poll committed.
    if outcome == rust_pill_shared::layout::PollOutcome::Changed
        && !unsafe { reconcile_display_layout(window, state, &areas, primary_top) }
    {
        // Reconciling against this snapshot was impossible, so the change is not
        // handled. Left committed, the next poll would compare equal and the pill
        // would never be looked at again.
        state.layout_poll.borrow_mut().defer(previous);
    }
}

/// Record the arrangement the pill was placed against, before the first poll.
///
/// A fresh poll treats its first observation as the baseline and reconciles
/// nothing, so a screen removed between the placement and that first sample would
/// be absorbed into the baseline instead of reconciled, leaving the pill parked
/// over empty desktop. Seeding at launch makes the first poll compare against the
/// arrangement the pill was actually placed on, so a removal in that window reads
/// as a change. The seed itself is not acted on, which is the whole point: acting
/// on it would treat the launch as a display change and move a restored pill.
unsafe fn seed_layout_baseline(state: &PillState) {
    let Some((areas, _)) = display_areas() else {
        return;
    };
    state.layout_poll.borrow_mut().seed(
        drag_now(),
        rust_pill_shared::layout::layout_signature(&areas),
    );
}

/// The work area a published position reports, as the platform rectangle the
/// wire format carries.
fn report_area(area: rust_pill_shared::edge::MonitorRect) -> Rect {
    Rect {
        x: area.x,
        y: area.y,
        width: area.width,
        height: area.height,
    }
}

/// Tell the desktop where the pill ended up after a display change made the pill
/// move itself.
///
/// This is not a drag save, so it does not go through the save guard: the pill
/// chose this position, and it is the only place the pill can be. Storing it is
/// what stops the next launch restoring an origin that no longer has a screen
/// under it.
///
/// `destination` is resolved from the visible pill rather than from the window,
/// because the window is a transparent canvas that can keep most of itself on the
/// display the pill just left. Both the stored area and the published one come
/// from it, so the record never pairs one panel's token with another's geometry.
unsafe fn persist_reconciled_position(
    state: &PillState,
    window: id,
    primary_top: f64,
    destination: Option<rust_pill_shared::edge::MonitorRect>,
) {
    // Flipped with the caller's `primary_top`, the same value that flipped the
    // work area above, so one report cannot pair a window rectangle and a work
    // area read against different primary display tops.
    let rect = to_top_down(window_frame(window), primary_top);
    if let Some(area) = destination {
        state
            .saved_work_area
            .set(flip_primary_basis(area, primary_top));
    }
    ipc::send(&OutMessage::PositionChanged {
        report: rust_pill_shared::restore::PositionReport::new(
            true,
            Some(rect),
            destination.map(report_area),
            state.saved_display_id.get(),
        ),
    });
}

/// Publish the position the window holds now, with the area and token of the
/// display the visible pill sits on.
///
/// Used when a layout change altered the record without moving the window: a work
/// area that shrank, or a stationary window handed to the neighbouring display.
/// The desktop keeps the last report as the saved position, so a change left
/// unpublished is remapped against on the next launch.
unsafe fn publish_current_position(
    state: &PillState,
    window: id,
    areas: &[rust_pill_shared::edge::MonitorRect],
    primary_top: f64,
) {
    let frame = window_frame(window);
    let rect = to_top_down(frame, primary_top);
    let (offset, size) = current_footprint(state, frame.size.width, frame.size.height);
    let centre = (
        rect.x + offset.0 + size.0 / 2.0,
        rect.y + offset.1 + size.1 / 2.0,
    );
    let area = rust_pill_shared::layout::work_area_of(areas, centre);
    if let Some(area) = area {
        state
            .saved_work_area
            .set(flip_primary_basis(area, primary_top));
    }
    state.saved_display_id.set(area.and_then(|area| area.id));
    ipc::send(&OutMessage::PositionChanged {
        report: rust_pill_shared::restore::PositionReport::new(
            true,
            Some(rect),
            area.map(report_area),
            state.saved_display_id.get(),
        ),
    });
}

// ── Shared setup (used by both standalone and embedded modes) ─────

unsafe fn setup(
    receiver: Receiver<InMessage>,
    embedded: bool,
    saved_position: Option<ParkedWindow>,
) {
    let view_class = register_pill_view_class();
    let window_class = register_pill_window_class();

    let ui_scale = 1.0; // macOS handles Retina scaling automatically

    let window_w = WINDOW_W_TYPING as f64;
    // The window keeps room for the below selector slot under the pill, so a
    // side flip animates inside space that is already there. Content math
    // stays on the typing constants, so the pill never moves for it.
    let window_h =
        WINDOW_H_TYPING as f64 + rust_pill_shared::placement::below_slot_extra(TOOLTIP_HEIGHT);

    // Create window (NSPanel with non-activating mask so clicks don't steal focus)
    let rect = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(window_w, window_h));
    let non_activating_mask: u64 = 1 << 7; // NSWindowStyleMaskNonactivatingPanel
    let window: id = msg_send![window_class, alloc];
    let window: id = msg_send![window,
        initWithContentRect:rect
        styleMask:non_activating_mask
        backing:NSBackingStoreBuffered
        defer:NO
    ];

    // The tracking area's mouse-moved option does not by itself opt the
    // window into delivering mouseMoved: events while the pointer moves inside.
    let _: () = msg_send![window, setAcceptsMouseMovedEvents:YES];
    let _: () = msg_send![window, setBecomesKeyOnlyIfNeeded:YES];
    window.setLevel_(1000); // NSScreenSaverWindowLevel
    window.setOpaque_(NO);
    let clear_color: id = msg_send![class!(NSColor), clearColor];
    window.setBackgroundColor_(clear_color);
    window.setHasShadow_(NO);
    window.setCollectionBehavior_(
        NSWindowCollectionBehavior::NSWindowCollectionBehaviorCanJoinAllSpaces
            | NSWindowCollectionBehavior::NSWindowCollectionBehaviorFullScreenAuxiliary
            | NSWindowCollectionBehavior::NSWindowCollectionBehaviorStationary
            | NSWindowCollectionBehavior::NSWindowCollectionBehaviorIgnoresCycle,
    );

    // Create custom view (layer-backed for GPU-accelerated compositing)
    let view: id = msg_send![view_class, alloc];
    let view: id = msg_send![view, initWithFrame:rect];
    let _: () = msg_send![view, setWantsLayer:YES];
    window.setContentView_(view);
    // AppKit installs tracking areas by calling this on the view once it has a
    // window, and every cursor the pill sets comes from one of them. Asking now
    // means the areas exist from the first frame instead of from whenever the
    // first layout pass happens to arrive. The method removes what it finds
    // before adding, so the later calls AppKit makes do not stack.
    let _: () = msg_send![view, updateTrackingAreas];

    // From this point the pill reacts to displays appearing, disappearing,
    // moving and rescaling instead of being stranded by them.
    observe_screen_parameters();

    // Create text field for typing mode
    let entry_frame = typing_entry_frame();
    let entry: id = msg_send![class!(NSTextField), alloc];
    let entry: id = msg_send![entry, initWithFrame:entry_frame];
    let _: () = msg_send![entry, setBordered:NO];
    let _: () = msg_send![entry, setDrawsBackground:NO];
    let _: () = msg_send![entry, setFocusRingType:1u64]; // NSFocusRingTypeNone

    let white: id = msg_send![class!(NSColor),
        colorWithSRGBRed:1.0_f64
        green:1.0_f64
        blue:1.0_f64
        alpha:0.92_f64
    ];
    let _: () = msg_send![entry, setTextColor:white];

    let font: id = crate::font::satoshi_font(14.0, false);
    let _: () = msg_send![entry, setFont:font];

    with_ns_string("Type a message...", |placeholder| {
        let _: () = msg_send![entry, setPlaceholderString:placeholder];
    });

    let _: () = msg_send![entry, setTarget:view];
    let _: () = msg_send![entry, setAction:sel!(textFieldAction:)];
    // The view is also the field's editing delegate: it mirrors each keystroke
    // into state and turns Escape into a cancel decision while a transcript is
    // under review.
    let _: () = msg_send![entry, setDelegate:view];
    let _: () = msg_send![entry, setHidden:YES];
    let _: () = msg_send![view, addSubview:entry];

    // Initialize state
    // Resolve the stored position against the displays connected now, before
    // the state exists. A saved origin only means something on the display it
    // was captured on, so an unplugged, resized or moved display is dealt with
    // here instead of dragging the window to a coordinate with no screen under
    // it.
    //
    // The record is stored in the top-down space the pill publishes, so this
    // works in that space and converts the answer back to Cocoa's bottom-left
    // origin once, at the end.
    // The destination token travels with the frame: when the saved display is
    // gone the frame is remapped onto one that remains, and the state must name
    // the display it actually landed on.
    let mut restored_display_id: Option<u64> = None;
    // Filled in by the placement below, from the work area it actually chose.
    // Copying `saved_position.display` here would retain the geometry of the panel
    // that went away, which is the panel this restore exists to move off.
    let mut restored_work_area: Option<rust_pill_shared::edge::MonitorRect> = None;
    // Set when the record could not be resolved because no display was connected
    // yet. The frame tick retries it; dropping it here would leave the pill at the
    // default corner for the rest of the session, because nothing else re-reads the
    // record.
    let mut restore_pending = false;
    let restored = saved_position.and_then(|parked| {
        let screen_list = screens();
        let count: usize = unsafe { msg_send![screen_list, count] };
        if count == 0 {
            restore_pending = true;
            return None;
        }
        let primary: id = unsafe { msg_send![screen_list, objectAtIndex: 0usize] };
        let primary_frame: NSRect = unsafe { msg_send![primary, frame] };
        let primary_top = primary_frame.origin.y + primary_frame.size.height;

        // The visible area is what the record stores and what the pill publishes,
        // so it is the same rect used here to recognise the saved display.
        let mut display_rects = Vec::with_capacity(count);
        for index in 0..count {
            let (area, id) = unsafe {
                let screen: id = msg_send![screen_list, objectAtIndex: index];
                (
                    to_top_down(screen_visible_frame(screen), primary_top),
                    screen_display_id(screen),
                )
            };
            display_rects.push(rust_pill_shared::edge::MonitorRect {
                x: area.x,
                y: area.y,
                width: area.width,
                height: area.height,
                id,
            });
        }

        // At rest the pill is collapsed, so `expand_t` is 0 and the draw size is
        // the collapsed size.
        let resting_pill_w = MIN_PILL_WIDTH;
        let resting_pill_h = MIN_PILL_HEIGHT;
        // The pill's visible footprint, not the OS window. The window is a large
        // transparent canvas with the pill drawn inside it, so clamping the canvas
        // pulls a pill parked at an edge inward by hundreds of pixels, and the idle
        // tick in `reposition_window` then puts it back: the restore looks like it
        // was ignored.
        //
        // The pill starts collapsed, so its resting arrangement is the shared one:
        // centred, sitting `COLLAPSED_BOTTOM_INSET` above the window's bottom edge.
        // The restore also asks for the saved record's window size, whose offsets
        // differ, so the footprint is carried to whichever size it is asking about
        // rather than reusing this one.
        let live_footprint = rust_pill_shared::restore::centered_bottom_footprint(
            (window_w, window_h),
            (resting_pill_w, resting_pill_h),
            COLLAPSED_BOTTOM_INSET + rust_pill_shared::placement::below_slot_extra(TOOLTIP_HEIGHT),
        );
        let placement = rust_pill_shared::restore::restore(
            parked,
            &display_rects,
            (window_w, window_h),
            |work, window, _role| {
                let (offset, size) = rust_pill_shared::restore::scaled_footprint(
                    live_footprint,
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
            } => {
                restored_display_id = display_id;
                // The destination area comes back with the origin, so both are
                // retained from one sample. Re-deriving it here meant building a
                // point out of the restored origin, which is in top-down space,
                // and comparing it against `display_rects` in the same space, so
                // it only agreed while the primary display's top happened to be
                // unchanged. A primary that moved converted the origin against
                // the old top and named the wrong panel.
                // `work_area` arrives in the published top-down space. The cell
                // holds Cocoa space, so the restore has to convert before
                // retaining it: every later reader flips this cell again, and an
                // already top-down rect flipped a second time measures the pill
                // against a rectangle the display never had.
                restored_work_area = Some(flip_primary_basis(work_area, primary_top));
                Some(NSRect::new(
                    NSPoint::new(x, primary_top - (y + window_h)),
                    NSSize::new(window_w, window_h),
                ))
            }
            rust_pill_shared::restore::Placement::PlatformDefault => {
                // The platform chooses the placement, so the record's display is
                // not where this pill is. Leaving `restored_display_id` unset here
                // used to fall through to the *record's* token below, which named
                // the display that just went away -- the very case that produced
                // this default. Without a position there is nothing to name, and
                // matching on geometry is what a nameless record does.
                restored_display_id = None;
                None
            }
        }
    });

    let state = Rc::new(PillState {
        indicator: crate::state::DictationIndicator::default(),
        ring: rust_pill_shared::RingState::new(),
        press_feedback: rust_pill_shared::PressFeedback::new(),
        visibility: Cell::new(Visibility::WhileActive),
        ui_scale,
        window_mode: Cell::new(WindowMode::Dictation),
        draw_width: Cell::new(DICTATION_WINDOW_WIDTH as f64),
        draw_height: Cell::new(DICTATION_WINDOW_HEIGHT as f64),
        draw_w_velocity: Cell::new(0.0),
        draw_h_velocity: Cell::new(0.0),
        assistant_active: Cell::new(false),
        assistant_input_mode: RefCell::new("voice".to_string()),
        assistant_compact: Cell::new(true),
        assistant_conversation_id: RefCell::new(None),
        assistant_user_prompt: RefCell::new(None),
        assistant_messages: RefCell::new(Vec::new()),
        assistant_streaming: RefCell::new(None),
        assistant_permissions: RefCell::new(Vec::new()),
        assistant_review: RefCell::new(None),
        panel_open_t: Cell::new(0.0),
        panel_open_velocity: Cell::new(0.0),
        kb_button_t: Cell::new(0.0),
        kb_button_velocity: Cell::new(0.0),
        shimmer_phase: Cell::new(0.0),
        scroll_offset: Cell::new(0.0),
        content_height: Cell::new(0.0),
        viewport_height: Cell::new(0.0),
        should_stick: Cell::new(true),
        click_regions: RefCell::new(Vec::new()),
        presented_hit_geometry: Cell::new(None),
        presented_owner: RefCell::new(Default::default()),
        entry_generation: Cell::new(None),
        entry_text: RefCell::new(String::new()),
        pause_t: Cell::new(0.0),
        pause_velocity: Cell::new(0.0),
        cancel_t: Cell::new(0.0),
        cancel_velocity: Cell::new(0.0),
        flash_message: RefCell::new(String::new()),
        flash_visible: Cell::new(false),
        flash_generation: Cell::new(0),
        flash_t: Cell::new(0.0),
        flash_velocity: Cell::new(0.0),
        flash_timer: Cell::new(0.0),
        flash_is_error: Cell::new(false),
        flash_action: RefCell::new(None),
        flash_action_label: RefCell::new(None),
        flash_reject_action: RefCell::new(None),
        flash_reject_action_label: RefCell::new(None),
        fireworks_active: Cell::new(false),
        fireworks_elapsed: Cell::new(0.0),
        fireworks_next_launch: Cell::new(0),
        fireworks_rockets: RefCell::new(Vec::new()),
        flame_active: Cell::new(false),
        flame_elapsed: Cell::new(0.0),
        flame_tongues: RefCell::new(Vec::new()),
        flash_blue_active: Cell::new(false),
        flash_blue_elapsed: Cell::new(0.0),
        stale: Cell::new(false),
        transcript_text: RefCell::new(String::new()),
        transcript_time_since_update: Cell::new(0.0),
        transcript_opacity: Cell::new(0.0),
        transcript_has_message: Cell::new(false),
        long_press_active: Cell::new(false),
        long_press_elapsed: Cell::new(0.0),
        long_press_start_x: Cell::new(0.0),
        long_press_start_y: Cell::new(0.0),
        drag_grab: Cell::new((f64::NAN, f64::NAN)),
        dragging: Cell::new(false),
        drag_cancelled: Cell::new(false),
        drag_requested: Cell::new((f64::NAN, f64::NAN)),
        drag_edge_contact: Cell::new(rust_pill_shared::boundary::EdgeContact::NONE),
        drag_motion: RefCell::new(DragController::new()),
        drag_neighbors: RefCell::new(rust_pill_shared::edge::NeighborBuffer::default()),
        hover_intent: RefCell::new(HoverIntent::new()),
        crossing: RefCell::new(rust_pill_shared::deform::CrossingDeform::new()),
        boundary: RefCell::new(rust_pill_shared::boundary::BoundaryRig::new()),
        boundary_window: Cell::new(rust_pill_shared::boundary::WindowContact::NONE),
        parked_edge_mask: Cell::new(rust_pill_shared::edge::EdgeMask::ALL),
        selector_placement: RefCell::new(rust_pill_shared::placement::SelectorPlacement::new()),
        has_saved_position: Cell::new(restored.is_some()),
        saved_x: Cell::new(restored.map_or(0.0, |window| window.origin.x)),
        saved_y: Cell::new(restored.map_or(0.0, |window| window.origin.y)),
        // Only a restored record may name a display, and only the display that
        // restore actually chose. `restored_display_id` is that answer -- `None`
        // when the destination could not be named, because the record's display is
        // the one that went away. Falling back to the record's token here would
        // pair the destination's geometry with the dead display's name, which is
        // the pairing this restore exists to correct; the X11 path was fixed the
        // same way. A nameless destination matches by geometry instead.
        //
        // With no placement at all there is nothing to name either: the record's
        // token describes a display this process never went to.
        saved_display_id: Cell::new(restored.and(restored_display_id)),
        pending_restore: RefCell::new(if restore_pending {
            saved_position
        } else {
            None
        }),
        // Held in Cocoa space, so it keeps describing the same panel even when the
        // primary display moves and the top-down origin of every screen shifts.
        saved_work_area: Cell::new(restored_work_area.unwrap_or_else(|| {
            rust_pill_shared::edge::MonitorRect::without_id(0.0, 0.0, 0.0, 0.0)
        })),
        drag_save_due: Cell::new(None),
        drop_frame: Cell::new(None),
        save_guard: RefCell::new(rust_pill_shared::layout::SaveGuard::new()),
        layout_poll: RefCell::new(rust_pill_shared::layout::LayoutPoll::new()),
        first_placement_done: Cell::new(false),
        anchor: Cell::new(rust_pill_shared::layout::Anchor::LaunchAtCursor),
        inflate_t: Cell::new(0.0),
        inflate_velocity: Cell::new(0.0),
        drag_label_t: Cell::new(0.0),
        drag_label_velocity: Cell::new(0.0),
        pointer_down: Cell::new(false),
        button_held: Cell::new(false),
        press_began_on_body: Cell::new(false),
        release_was_dragging: Cell::new(false),
        release_decided: Cell::new(false),
        press_arm: Cell::new(rust_pill_shared::PressArm::NotOnBody),
        ring_points: RefCell::new(Vec::new()),
    });

    // Store in thread-local
    APP_CTX.with(|cell| {
        *cell.borrow_mut() = Some(AppContext {
            state,
            receiver: RefCell::new(receiver),
            window,
            view,
            entry,
            quit: Cell::new(false),
            last_tick_time: Cell::new(0.0),
            embedded,
        });
    });

    // Set up CVDisplayLink for vsync-aligned rendering (falls back to NSTimer)
    let mut display_link: *mut c_void = std::ptr::null_mut();
    if CVDisplayLinkCreateWithActiveCGDisplays(&mut display_link) == 0 {
        CVDisplayLinkSetOutputCallback(display_link, display_link_callback, std::ptr::null_mut());
        CVDisplayLinkStart(display_link);
    } else {
        let _: id = msg_send![class!(NSTimer),
            scheduledTimerWithTimeInterval:0.016_f64
            target:view
            selector:sel!(tick:)
            userInfo:nil
            repeats:YES
        ];
    }

    // A restored position is applied to the window here, before the first
    // frame, so the pill appears where the user left it rather than moving
    // there once the run loop starts.
    if let Some(frame) = restored {
        set_window_origin(window, frame.origin);
    }

    // Position and show (orderFront only — don't steal focus from other apps)
    with_ctx(|ctx| {
        reposition_window(window, &ctx.state, 1.0 / 60.0, drag_now());
        // Record the arrangement the window was just placed against, before the
        // first poll. A fresh poll treats its first observation as the baseline and
        // reconciles nothing, so a screen removed between this placement and that
        // first sample would be absorbed into the baseline instead of reconciled,
        // leaving the pill parked over empty desktop. The seed is not acted on:
        // acting on it would treat the launch as a display change and move a
        // restored pill.
        seed_layout_baseline(&ctx.state);
    });
    let _: () = msg_send![window, orderFront:nil];

    ipc::send(&OutMessage::Ready);
}

// ── Standalone binary entry point ────────────────────────────────

#[allow(dead_code)]
pub fn run(receiver: Receiver<InMessage>, saved_position: Option<ParkedWindow>) {
    unsafe {
        let _pool = NSAutoreleasePool::new(nil);
        let app = NSApp();
        app.setActivationPolicy_(NSApplicationActivationPolicyAccessory);

        setup(receiver, false, saved_position);

        app.run();
    }
}

// ── Embedded library entry point ─────────────────────────────────
// Hooks into the host app's existing NSApplication run loop.

#[allow(dead_code)]
pub(crate) fn run_embedded(receiver: Receiver<InMessage>, saved_position: Option<ParkedWindow>) {
    unsafe {
        setup(receiver, true, saved_position);
    }
}

#[cfg(test)]
mod missed_release_tests {
    use super::*;

    /// The backstop's state rule, driven through the crate that uses it.
    ///
    /// A press on Pause or Cancel sets `button_held` and never `pointer_down`,
    /// because `mouse_down` writes that only inside its body branch. The rule is
    /// asked with both flags armed differently to prove which one it reads.
    #[test]
    fn a_control_press_whose_release_was_lost_is_taken_by_the_latch() {
        let button_held = Cell::new(true);
        let pointer_down = Cell::new(false);
        assert!(
            !pointer_down.get(),
            "fixture must model a control press, not a body press"
        );
        assert!(rust_pill_shared::interaction::take_missed_release(
            &button_held,
            false
        ));
        assert!(!button_held.get(), "the latch must be clear after the call");
        assert!(
            !pointer_down.get(),
            "the body flag is not the rule's business"
        );
    }

    /// A live drag is not a missed release, so the latch survives while the
    /// button is still down.
    #[test]
    fn a_button_still_down_keeps_its_latch() {
        let button_held = Cell::new(true);
        assert!(!rust_pill_shared::interaction::take_missed_release(
            &button_held,
            true
        ));
        assert!(button_held.get());
    }

    /// The call site passes the raw latch. This is the assertion a `PillState`
    /// fixture cannot make on a runner without a window server, and it is the
    /// exact regression that made two of the three backstops useless for a
    /// control press.
    #[test]
    fn the_backstop_reads_the_raw_latch_not_the_body_flag() {
        let source = include_str!("app.rs");
        let raw = format!("take_missed_release(&state.{},", "button_held");
        let body_flag = format!("take_missed_release(&state.{},", "pointer_down");
        assert!(
            source.contains(&raw),
            "the backstop must pass the raw latch"
        );
        assert!(
            !source.contains(&body_flag),
            "a body flag here leaves a control press painted as held"
        );
    }
}

#[cfg(test)]
mod typing_geometry_tests {
    use super::*;

    /// A probe that only touches a window still selects it, and one clear of the
    /// window does not.
    ///
    /// This calls `probe_meets_bounds`, the predicate the window walk uses, rather
    /// than a local copy: a copy stayed green when the walk's bounds changed,
    /// because it was asserting on itself.
    ///
    /// The touching case is the whole point of the rectangle. The probe is the pill
    /// plus the approach band, so a window whose edge is exactly at the probe's edge
    /// is the boundary the pill is about to press; a strict comparison would drop
    /// it, and with it the frame the approach response is meant to start on.
    #[test]
    fn a_touching_probe_meets_a_window_and_a_clear_one_does_not() {
        let window = CGRect {
            origin: NSPoint::new(100.0, 100.0),
            size: NSSize::new(200.0, 200.0),
        };
        // Overlapping.
        assert!(probe_meets_bounds((150.0, 150.0, 20.0, 20.0), window));
        // The probe's right edge exactly on the window's left edge.
        assert!(probe_meets_bounds((80.0, 150.0, 20.0, 20.0), window));
        // The far corner, touching on both axes.
        assert!(probe_meets_bounds((300.0, 300.0, 10.0, 10.0), window));
        // Clear on each side by one point.
        assert!(!probe_meets_bounds((79.0, 150.0, 20.0, 20.0), window));
        assert!(!probe_meets_bounds((301.0, 150.0, 20.0, 20.0), window));
        assert!(!probe_meets_bounds((150.0, 79.0, 20.0, 20.0), window));
        assert!(!probe_meets_bounds((150.0, 301.0, 20.0, 20.0), window));
        // A probe that encloses the window is a boundary too, which a containment
        // test would have rejected -- the pill can sit inside a maximised window.
        assert!(probe_meets_bounds((0.0, 0.0, 400.0, 400.0), window));
        // An inverted probe describes nothing and meets nothing.
        assert!(!probe_meets_bounds((150.0, 150.0, -5.0, 20.0), window));
    }

    /// The edge-pressure request is built in Cocoa's space and mirrored on y.
    ///
    /// The two constants this pins are the ones the report found wrong: the work area
    /// is Cocoa's own (its minimum y is the floor), and the offset turns a window
    /// origin into the pill's bottom edge with `win_h - fy - ph`, where `fy` is already
    /// `content_offset.1 + pill_position.1` measured down from the window's top.
    ///
    /// The oracle is physical rather than a copy of the arithmetic: place the window
    /// where the clamp allows it at the floor, and the pill's bottom edge must land on
    /// the floor's resting line, not a window height above it.
    #[test]
    fn the_edge_pressure_request_is_measured_in_cocoa_space() {
        let (win_w, win_h) = (600.0, 600.0);
        let (fx, fy, pw, ph) = (240.0, 540.0, 120.0, 40.0);
        // Cocoa's work area: 1920x1080 with a 40-point menu bar, so y runs 0..1040.
        let work = rust_pill_shared::edge::MonitorRect::without_id(0.0, 0.0, 1920.0, 1040.0);
        // What `clamp_bounds` allows at the floor, in the same space.
        let floor_min_y = work.y - win_h + fy + ph;
        let offset_y = win_h - fy - ph;

        // The pill's bottom edge, from the window origin the controller reports.
        let pill_bottom = floor_min_y + offset_y;
        assert!(
            (pill_bottom - work.y).abs() < 1e-9,
            "the clamp's floor must put the pill's bottom on the work area's floor: {pill_bottom}"
        );

        // And the same request, mirrored, names the floor rather than the ceiling.
        //
        // The resting request is *one gap inside* the clamp's floor, not the floor
        // itself. At the floor the pill's centre sits `EDGE_REST_GAP / 2` from the
        // work area's edge, so the depth is already `1.0` -- the clamp stops the
        // window a gap short of where the measurement would put it, which is what
        // makes a press read as travel the boundary refused. Both assertions here
        // used to expect `PRESS_BOTTOM`, so the "must not press" case never tested
        // anything: whatever the first one did, the second asserted the same thing.
        let gap = rust_pill_shared::edge::EDGE_REST_GAP;
        let at_rest = floor_min_y + gap;
        let pressure = drag_pressure_geometry(work, win_h, (fx, fy), (pw, ph));
        let resting = pressure.contact((500.0, at_rest), rust_pill_shared::edge::EdgeMask::ALL);
        assert_eq!(
            resting.axes().1,
            (0.0, 0),
            "a pill resting one gap inside the floor must not press it: {resting:?}"
        );
        let pressed = (500.0, floor_min_y);
        let contact = pressure.contact(pressed, rust_pill_shared::edge::EdgeMask::ALL);
        assert_eq!(
            contact.axes().1 .1,
            rust_pill_shared::boundary::PRESS_BOTTOM,
            "and a pill pushed onto the floor must press its bottom end: {contact:?}"
        );
        let mut open_floor = rust_pill_shared::edge::EdgeMask::ALL;
        open_floor.top = false; // Cocoa's minimum y is the floor.
        assert_eq!(pressure.contact(pressed, open_floor).axes().1, (0.0, 0));
        let _ = win_w;
    }

    #[test]
    fn only_layer_zero_application_windows_are_boundaries() {
        const PILL: i32 = 77;
        // Ordinary application window.
        assert!(is_boundary_window(0, 900, 4242, PILL));
        // Menu bar (`NSMainMenuWindowLevel`), the Dock, a floating panel, the
        // wallpaper -- all real windows, none of them an edge to meet.
        for layer in [-1, 1, 20, 25, -2147483623] {
            assert!(!is_boundary_window(layer, 900, 4242, PILL), "layer {layer}");
        }
    }

    /// The press latch has to be in the space the controller subtracts in.
    ///
    /// Both halves are called "window coordinates", and only the direction of y
    /// differs -- which is why this cannot be caught by reading either side. A
    /// press 80 points above the bottom of a 600-point window latches 80; latching
    /// the view's own 520 makes the first held frame ask for an origin 440 points
    /// below where the window already sits.
    #[test]
    fn a_press_latches_its_offset_bottom_up() {
        assert_eq!(drag_grab_for(520.0, 600.0), 80.0);
        // The extremes, where an off-by-one in a flip is easiest to see.
        assert_eq!(drag_grab_for(600.0, 600.0), 0.0, "the bottom edge is 0");
        assert_eq!(
            drag_grab_for(0.0, 600.0),
            600.0,
            "the top edge is the height"
        );
        // And x is untouched by any of this, so a press in the middle latches the
        // middle rather than being pushed to one end by a stray flip.
        assert_eq!(drag_grab_for(300.0, 600.0), 300.0);
    }

    #[test]
    fn a_pill_window_and_an_unattributable_entry_are_not_boundaries() {
        const OWN: i32 = 4242;
        const PILL: i32 = 77;
        const SETTINGS: i32 = 78;
        // The pill's own window: measuring it would make the pill meet itself.
        assert!(!is_boundary_window(0, OWN, PILL, PILL));
        // `window_owner` answers -1 when the entry carries no owner pid; an entry
        // that cannot be attributed to an application is not one to deform against.
        assert!(!is_boundary_window(0, -1, PILL, PILL));
        assert!(!is_boundary_window(0, 0, PILL, PILL));
        // But another window from this same process is an ordinary window. The pill
        // runs inside the desktop process, so excluding its pid also threw away the
        // settings window -- a surface a person can push the pill against, and one that
        // stopped responding the moment the pill window was excluded by process.
        assert!(is_boundary_window(0, OWN, SETTINGS, PILL));
    }

    #[test]
    fn the_pill_screen_rect_agrees_with_the_crossing_probe() {
        // The crossing detector derives its centre independently
        // (`pill_center_monitor`). Both describe the same painted pill in the same
        // top-down space, so a disagreement here means the boundary query is
        // measuring the wrong rectangle before it ever asks about a window.
        let frame = NSRect::new(NSPoint::new(-1920.0, 100.0), NSSize::new(460.0, 640.0));
        let primary_top = 1080.0;
        let content_offset = (0.0, 96.0);
        let pill = (48.0, 24.0, 360.0, 96.0);
        let rect = pill_screen_rect(frame, content_offset, pill, primary_top);

        let cx_up = frame.origin.x + content_offset.0 + pill.0 + pill.2 / 2.0;
        let cy_up = frame.origin.y + frame.size.height - (content_offset.1 + pill.1 + pill.3 / 2.0);
        let (_, _, _, _, probe_x, probe_y) = crossing_identity(frame, primary_top, cx_up, cy_up);
        assert!((rect.x + rect.width / 2.0 - probe_x).abs() < 1e-9);
        assert!((rect.y + rect.height / 2.0 - probe_y).abs() < 1e-9);
    }

    #[test]
    fn a_fullscreen_application_is_not_the_desktop() {
        // The regression: an extent rule cannot tell a fullscreen video from the
        // wallpaper, and deleting the deformation on every fullscreen app is the
        // worst false negative this feature can have.
        for name in ["IINA", "QuickTime Player", "Google Chrome", "steam_osx", ""] {
            assert!(
                !is_desktop_owner_name(name),
                "{name} must read as an application"
            );
        }
    }

    #[test]
    fn the_desktop_is_identified_by_owner() {
        assert!(is_desktop_owner_name("Window Server"));
        // Spacing and case in the owner name are not worth a broken feature.
        assert!(is_desktop_owner_name("window server"));
        assert!(is_desktop_owner_name("  Window Server  "));
    }

    /// The desktop picture window is owned by Dock; the Dock's own bar is layer 20 and
    /// is excluded by the layer rule, not by the name.
    #[test]
    fn the_desktop_picture_is_owned_by_dock() {
        assert!(is_desktop_owner_name("Dock"));
        assert!(is_boundary_window(NORMAL_WINDOW_LAYER, 42, 7, -1));
        assert!(!is_boundary_window(20, 42, 7, -1));
    }

    /// Finder owns ordinary windows, so naming it as the shell silently disabled
    /// the deformation for every Finder window -- the one application a person is
    /// most likely to have under the pill.
    #[test]
    fn finder_windows_are_boundaries_not_the_desktop() {
        assert!(
            !is_desktop_owner_name("Finder"),
            "a Finder window is an application window and must deform"
        );
    }

    #[test]
    fn an_unreadable_owner_name_is_not_the_desktop() {
        // A window whose name cannot be read, or cannot be represented as UTF-8,
        // is treated as an application: deforming once against the desktop is a
        // smaller error than refusing to deform against a real window.
        assert!(!is_desktop_owner_name(""));
    }

    #[test]
    fn the_pill_screen_rect_is_correct_on_a_display_above_the_primary() {
        // The case I got wrong first time and never tested: above the primary the
        // flip is a translation as well as a reflection, so a sign error moves the
        // rectangle by a whole screen height. Frame origin y = +1080 is a display
        // stacked above a 1080-tall primary.
        let above = NSRect::new(NSPoint::new(0.0, 1080.0), NSSize::new(460.0, 640.0));
        let primary_top = 1080.0;
        let rect = pill_screen_rect(above, (0.0, 0.0), (0.0, 0.0, 10.0, 10.0), primary_top);
        // A display above the primary has a negative top-down y.
        assert!(
            rect.y < 0.0,
            "a display above the primary must produce a negative y, got {}",
            rect.y
        );
        // And it agrees with the crossing probe, which is the independent statement
        // of the same geometry.
        let cx_up = above.origin.x + 5.0;
        let cy_up = above.origin.y + above.size.height - 5.0;
        let (_, _, _, _, probe_x, probe_y) = crossing_identity(above, primary_top, cx_up, cy_up);
        assert!((rect.x + 5.0 - probe_x).abs() < 1e-9);
        assert!((rect.y + 5.0 - probe_y).abs() < 1e-9);
    }

    #[test]
    fn the_pill_screen_rect_measures_y_from_the_window_top() {
        // The view is flipped y-down: a larger local y is *lower* on screen, so it
        // must produce a larger top-down y. Getting this backwards matches the
        // mirror-image band of the window, which only shows up near either edge.
        let frame = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(460.0, 640.0));
        let high = pill_screen_rect(frame, (0.0, 0.0), (0.0, 0.0, 10.0, 10.0), 1080.0);
        let low = pill_screen_rect(frame, (0.0, 0.0), (0.0, 600.0, 10.0, 10.0), 1080.0);
        assert!(
            low.y > high.y,
            "a larger local y must paint lower on screen"
        );
        // The top edge of the window maps to the window's own top in screen space.
        assert!((high.y - to_top_down(frame, 1080.0).y).abs() < 1e-9);
    }

    #[test]
    fn crossing_identity_uses_full_screen_bounds_and_preserves_horizontal_coordinates() {
        let screen = NSRect::new(NSPoint::new(-1920.0, 100.0), NSSize::new(1920.0, 1080.0));
        assert_eq!(
            crossing_identity(screen, 1080.0, -500.0, 600.0),
            (-1920.0, -100.0, 1920.0, 1080.0, -500.0, 480.0)
        );
    }

    #[test]
    fn below_selector_slot_does_not_lift_the_content_canvas() {
        let content_h = WINDOW_H_TYPING as f64;
        let extra = rust_pill_shared::placement::below_slot_extra(TOOLTIP_HEIGHT);
        for bottom in [0.0, -1080.0, 70.0] {
            let old_top = default_content_origin_y(bottom, content_h) + content_h;
            let new_top = default_content_origin_y(bottom, content_h + extra) + content_h + extra;
            assert!((old_top - new_top).abs() < 1e-6);
        }
    }

    #[test]
    fn native_entry_stays_inside_the_painted_input_row() {
        let frame = typing_entry_frame();
        let panel_bottom = WINDOW_H_TYPING as f64 - PANEL_BOTTOM_MARGIN;
        let input_top = panel_bottom - PANEL_INPUT_HEIGHT;
        assert!(frame.origin.y >= input_top);
        assert!(frame.size.height > 0.0);
        assert_eq!(frame.origin.y + frame.size.height, panel_bottom);
    }
}
