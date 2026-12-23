pub(crate) use rust_pill_shared::indicator::DictationIndicator;
use std::cell::{Cell, RefCell};

use crate::constants::*;
pub(crate) use rust_pill_shared::fireworks::{Rocket, RocketPhase};
pub(crate) use rust_pill_shared::flame::FlameTongue;

use crate::ipc::{Phase, PillMessage, PillPermission, PillReview, PillStreaming, Visibility};

/// Everything a drop reported to the desktop has to agree on.
///
/// Captured at the settle, when the origin is the one the user released at, so
/// the origin, its work area and its display token all describe one instant. The
/// guarded retry and the shutdown writer both publish this record rather than
/// re-resolving any of it, because between the drop and either of those the
/// layout can change and a late resolution would name a display the pill was
/// never on.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct DropRecord {
    pub(crate) x: i32,
    pub(crate) y: i32,
    /// The window's size at the drop, so the reported rectangle is one
    /// instant's worth of geometry. A DPI change while the save is deferred
    /// resizes the live window, and pairing that size with this origin would
    /// describe a window the user never released.
    pub(crate) width: f64,
    pub(crate) height: f64,
    pub(crate) work_area: Option<rust_pill_shared::edge::MonitorRect>,
    pub(crate) display_id: Option<u64>,
}

#[derive(Debug, Clone)]
pub(crate) enum ClickAction {
    Pill,
    StyleForward,
    StyleBackward,
    AssistantClose,
    OpenInNew,
    KeyboardButton,
    CancelDictation,
    PauseDictation,
    ResumeDictation,
    PermissionAllow(String),
    PermissionDeny(String),
    PermissionAlwaysAllow(String),
    /// Review-before-insert decisions. The id identifies the reviewed
    /// transcript so a decision can never be applied to a newer one.
    ReviewInsert(String),
    ReviewCopy(String),
    ReviewEdit(String),
    ReviewCancel(String),
    SendButton,
    InputField,
    /// A banner button, carrying the token of the banner that painted it. Same
    /// reasoning as `ReviewInsert`: a click is resolved when it is dispatched, not
    /// when the button was drawn, and a banner can be replaced between the two.
    /// Without the token the handler reads whichever banner is current, so a click
    /// on the button still visible from banner A dismisses banner B and sends B's
    /// action -- or sends B's action for a banner B that was about to appear.
    FlashAction {
        token: String,
        generation: u64,
    },
    FlashReject {
        token: String,
        generation: u64,
    },
}

#[derive(Debug, Clone)]
pub(crate) struct ClickRegion {
    pub(crate) x: f64,
    pub(crate) y: f64,
    pub(crate) w: f64,
    pub(crate) h: f64,
    pub(crate) action: ClickAction,
}

impl ClickRegion {
    /// A rectangular region: every control the pill draws.
    pub(crate) fn rect(x: f64, y: f64, w: f64, h: f64, action: ClickAction) -> Self {
        Self { x, y, w, h, action }
    }

    /// The pre-existing rectangular interaction footprint.
    pub(crate) fn contains(&self, px: f64, py: f64) -> bool {
        px >= self.x && px <= self.x + self.w && py >= self.y && py <= self.y + self.h
    }
}

/// Native editor bounds, in the accepted bitmap's window-pixel coordinates.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct PresentedEditLayout {
    pub(crate) x: f64,
    pub(crate) y: f64,
    pub(crate) width: f64,
    pub(crate) height: f64,
    pub(crate) alpha: u8,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) enum WindowMode {
    #[default]
    Dictation,
    AssistantCompact,
    AssistantExpanded,
    AssistantTyping,
}

impl WindowMode {
    pub(crate) fn from_str(s: &str) -> Self {
        match s {
            "assistant_compact" => Self::AssistantCompact,
            "assistant_expanded" => Self::AssistantExpanded,
            "assistant_typing" => Self::AssistantTyping,
            _ => Self::Dictation,
        }
    }

    pub(crate) fn dimensions(&self) -> (i32, i32) {
        match self {
            Self::Dictation => (DICTATION_WINDOW_WIDTH, DICTATION_WINDOW_HEIGHT),
            Self::AssistantCompact => (WINDOW_W_COMPACT, WINDOW_H_COMPACT),
            Self::AssistantExpanded => (WINDOW_W_EXPANDED, WINDOW_H_EXPANDED),
            Self::AssistantTyping => (WINDOW_W_TYPING, WINDOW_H_TYPING),
        }
    }
}

#[derive(Debug, Clone, Default)]
pub(crate) struct PillState {
    pub(crate) visibility: Cell<Visibility>,

    pub(crate) window_mode: Cell<WindowMode>,
    pub(crate) draw_width: Cell<f64>,
    pub(crate) draw_height: Cell<f64>,
    pub(crate) draw_w_velocity: Cell<f64>,
    pub(crate) draw_h_velocity: Cell<f64>,
    /// How the fixed drawing canvas maps onto the current window surface. It is
    /// 1.0 until a per-monitor scale change resizes the surface. Hit testing uses
    /// the last successfully presented frame's scale instead, because a rejected
    /// upload leaves that frame's regions and pixels visible.
    pub(crate) content_scale: Cell<f64>,

    pub(crate) assistant_active: Cell<bool>,
    pub(crate) assistant_input_mode: RefCell<String>,
    pub(crate) assistant_compact: Cell<bool>,
    pub(crate) assistant_conversation_id: RefCell<Option<String>>,
    pub(crate) assistant_user_prompt: RefCell<Option<String>>,
    pub(crate) assistant_messages: RefCell<Vec<PillMessage>>,
    pub(crate) assistant_streaming: RefCell<Option<PillStreaming>>,
    pub(crate) assistant_permissions: RefCell<Vec<PillPermission>>,
    pub(crate) assistant_review: RefCell<Option<PillReview>>,

    pub(crate) panel_open_t: Cell<f64>,
    pub(crate) panel_open_velocity: Cell<f64>,
    pub(crate) kb_button_t: Cell<f64>,
    pub(crate) kb_button_velocity: Cell<f64>,
    pub(crate) shimmer_phase: Cell<f64>,

    pub(crate) scroll_offset: Cell<f64>,
    pub(crate) content_height: Cell<f64>,
    pub(crate) viewport_height: Cell<f64>,
    pub(crate) should_stick: Cell<bool>,

    pub(crate) click_regions: RefCell<Vec<ClickRegion>>,
    /// Where the frame being drawn records its hit regions.
    ///
    /// `draw_all` fills this and `draw_and_present` publishes it into
    /// `click_regions` only when the frame actually presented. A rejected or lost frame
    /// leaves the previous picture on the screen, so publishing during the draw would
    /// put hit regions over buttons the user cannot see -- and a click there would
    /// answer a control that was never drawn.
    pub(crate) click_regions_staging: RefCell<Vec<ClickRegion>>,
    /// The coordinate map is staged and presented with the corresponding regions.
    pub(crate) hit_mapping: RefCell<rust_pill_shared::surface::PresentedHitMapping>,
    /// Identity and editor geometry travel with the accepted bitmap, not live IPC.
    pub(crate) presented_owner: RefCell<rust_pill_shared::surface::PresentedOwner>,
    pub(crate) staged_edit_layout: Cell<Option<PresentedEditLayout>>,
    pub(crate) presented_edit_layout: Cell<Option<PresentedEditLayout>>,
    pub(crate) mouse_x: Cell<f64>,
    pub(crate) mouse_y: Cell<f64>,

    pub(crate) entry_text: RefCell<String>,

    // Recording <-> paused crossfade (0 = live waveform, 1 = paused bar)
    pub(crate) pause_t: Cell<f64>,
    pub(crate) pause_velocity: Cell<f64>,

    // Cancel button animation
    pub(crate) cancel_t: Cell<f64>,
    pub(crate) cancel_velocity: Cell<f64>,

    // Flash message / toast
    pub(crate) flash_message: RefCell<String>,
    pub(crate) flash_visible: Cell<bool>,
    pub(crate) flash_t: Cell<f64>,
    pub(crate) flash_velocity: Cell<f64>,
    pub(crate) flash_timer: Cell<f64>,
    pub(crate) flash_is_error: Cell<bool>,
    pub(crate) flash_action: RefCell<Option<String>>,
    pub(crate) flash_action_label: RefCell<Option<String>>,
    pub(crate) flash_reject_action: RefCell<Option<String>>,
    pub(crate) flash_reject_action_label: RefCell<Option<String>>,
    /// Identifies the toast that is currently presented.
    ///
    /// Two toasts can carry the same action token -- the desktop may send
    /// `surface_window` with no correlation ID at all -- so the token alone cannot tell
    /// a click on the toast on screen from a click on a region left over from the one it
    /// replaced. The region stores this value when it is laid out; `dismiss_flash`
    /// ignores a click whose generation no longer matches. It is bumped when a
    /// toast arrives and on the IPC clear path; other dismissals clear the token.
    /// The counter wraps after 2^64 bumps, so a region retained across that many
    /// changes could match again.
    pub(crate) flash_generation: Cell<u64>,

    pub(crate) fireworks_active: Cell<bool>,
    pub(crate) fireworks_elapsed: Cell<f64>,
    pub(crate) fireworks_next_launch: Cell<usize>,
    pub(crate) fireworks_rockets: RefCell<Vec<Rocket>>,

    // Flame
    pub(crate) flame_active: Cell<bool>,
    pub(crate) flame_elapsed: Cell<f64>,
    pub(crate) flame_tongues: RefCell<Vec<FlameTongue>>,

    // Flash blue border
    pub(crate) flash_blue_active: Cell<bool>,
    pub(crate) flash_blue_elapsed: Cell<f64>,

    // Broadcast transcript (live text above the pill)
    pub(crate) transcript_text: RefCell<String>,
    pub(crate) transcript_time_since_update: Cell<f64>,
    pub(crate) transcript_opacity: Cell<f64>,
    pub(crate) transcript_has_message: Cell<bool>,

    // Long-press balloon pop + drag
    pub(crate) long_press_active: Cell<bool>,
    pub(crate) long_press_elapsed: Cell<f64>,
    pub(crate) long_press_start_x: Cell<f64>,
    pub(crate) long_press_start_y: Cell<f64>,
    /// The window origin `long_press_start_*` is relative to, recorded at press
    /// time.
    ///
    /// The movement test compares the stored press point against a live cursor
    /// reading, so both sides have to be relative to the same origin. Reading the
    /// origin at comparison time instead let a window that moved between the press
    /// and the tick shift only one side, which made a still pointer look like
    /// travel and armed a drag the user never asked for.
    pub(crate) long_press_origin_x: Cell<f64>,
    pub(crate) long_press_origin_y: Cell<f64>,
    pub(crate) dragging: Cell<bool>,
    pub(crate) drag_cancelled: Cell<bool>,
    pub(crate) drag_cursor_x: Cell<f64>,
    pub(crate) drag_cursor_y: Cell<f64>,
    /// The point inside the window the press grabbed, in window coordinates, taken
    /// when the press arrives rather than when the drag arms.
    ///
    /// The movement route arms on the first tick past the drag slop, by which time
    /// the pointer has already travelled. Measuring the offset at that moment adds
    /// that travel to it, and the controller subtracts it on every held frame after
    /// -- so the pill trails the hand by exactly the distance it took to arm. The
    /// still-hand route happens to measure the same point twice, which is why the
    /// bug only shows on a press-and-drag. `NAN` means no press recorded one, and
    /// the arm falls back to measuring then.
    pub(crate) drag_grab: Cell<(f64, f64)>,
    /// The surface scale in effect when `drag_grab` was recorded.
    ///
    /// The grab names a point on the *canvas*, whose pixel size follows the display
    /// scale. A `WM_DPICHANGED` between the press and the arm leaves the stored offset
    /// describing a different number of canvas pixels, so arming has to know what scale
    /// it was measured at. `rebase_grab_for_scale` only touches a controller that is
    /// already dragging, which is not the case during the hold before the arm.
    /// `NAN` means no press recorded one.
    pub(crate) drag_grab_scale: Cell<f64>,
    /// Pressure measured from that request, refreshed every drag frame, because the
    /// applied rectangle sits on the resting line.
    pub(crate) drag_edge_contact: Cell<rust_pill_shared::boundary::EdgeContact>,
    /// Shared drag-motion controller: owns pointer samples, release velocity,
    /// and the release settle spring. The frame loop advances it while a drag
    /// is held or settling; see rust_pill_shared::drag.
    pub(crate) drag_motion: RefCell<rust_pill_shared::drag::DragController>,
    /// Last complete Win32 monitor snapshot for the active drag. A failed or
    /// partial enumeration must not look like a monitor hot-unplug to the seam
    /// tracker and clear its hysteresis latch.
    pub(crate) last_monitor_topology: RefCell<Option<Vec<rust_pill_shared::edge::MonitorRect>>>,
    /// Bounds parked topology reads and forces a fresh read after display events.
    pub(crate) parked_topology_poll: RefCell<rust_pill_shared::layout::ParkedTopologyPoll>,
    /// Scratch buffer the per-frame drag path enumerates the arrangement into.
    /// Owned here so a held drag allocates nothing while it runs.
    pub(crate) monitor_scratch: RefCell<Vec<rust_pill_shared::edge::MonitorRect>>,
    /// Neighbours of the pill's display, refilled in place each drag frame.
    pub(crate) drag_neighbors: RefCell<rust_pill_shared::edge::NeighborBuffer>,
    /// Hover-intent state machine: dwells before arming hover and lingers
    /// through a grace before exiting, so fast pass-throughs never flicker
    /// the pill. See rust_pill_shared::hover.
    pub(crate) hover_intent: RefCell<rust_pill_shared::hover::HoverIntent>,
    /// Selector-placement state machine: picks above or below from the live
    /// headroom and eases the blend between them. See
    /// rust_pill_shared::placement.
    pub(crate) selector_placement: RefCell<rust_pill_shared::placement::SelectorPlacement>,
    /// Crossing-deformation state machine: squeezes the paint briefly when
    /// the pill changes monitors. See rust_pill_shared::deform.
    pub(crate) crossing: RefCell<rust_pill_shared::deform::CrossingDeform>,
    /// How the application window under the pill shapes it this frame. Paint
    /// only, and at rest (`scale_x == scale_y == 1.0`) whenever the platform
    /// cannot name a window or the user asked for reduced motion.
    pub(crate) boundary: RefCell<rust_pill_shared::boundary::BoundaryRig>,
    /// The application-window half of the contact, refreshed on the poll.
    ///
    /// Kept beside the rig because the two halves of a contact have different
    /// clocks: the window query is a round trip through the window manager and
    /// stays throttled, while screen-edge pressure is recomputed on the active
    /// frame path. Windows also queries monitor geometry and parked topology there;
    /// caching this half avoids walking application windows more often.
    pub(crate) boundary_window: Cell<rust_pill_shared::boundary::WindowContact>,
    /// Which sides of the work area the last drag frame treated as real edges.
    ///
    /// A side another display continues past is an open seam: the resolver lets the
    /// pill cross, so pressure must not read it as a wall. Kept on the state because
    /// the parked measure runs after the drag frame that resolved it.
    pub(crate) parked_edge_mask: Cell<rust_pill_shared::edge::EdgeMask>,
    pub(crate) has_saved_position: Cell<bool>,
    /// Why this pill has no stored position and where a due placement goes.
    /// Defaults to a launch placement, because that is what a process with no
    /// record is.
    pub(crate) anchor: Cell<rust_pill_shared::layout::Anchor>,
    /// Whether a drag's final position is still waiting to be stored. Set when
    /// the frame loop wants to save but the input lock is held, so a destroy that
    /// arrives before the lock clears can still store it.
    pub(crate) pending_drag_position: Cell<bool>,
    /// The complete record of a drop while a guarded save is owed.
    ///
    /// `saved_x`/`saved_y` still describe the position from *before* the drop, so
    /// they cannot be asked where the pill was released. Keeping the released
    /// origin here lets the retry write the drop the user made rather than
    /// whatever it finds on the frame it finally runs.
    ///
    /// The work area and the display token are part of the record because the
    /// retry can run after the layout changed. Resolving them at retry time puts
    /// the released origin beside a display it was never on, and the next launch
    /// then finds an exact match for that display and clamps the origin instead of
    /// carrying the relative place over from the panel that went away.
    pub(crate) drop_record: Cell<Option<DropRecord>>,
    /// When a drop that the display-change hold refused may be written, or `None`
    /// when no save is owed. The drop is reported once, so a refused save has to
    /// be retried from here or the position is lost.
    pub(crate) drag_save_due: Cell<Option<f64>>,
    pub(crate) saved_x: Cell<i32>,
    pub(crate) saved_y: Cell<i32>,
    /// Stable token of the display the saved position belongs to, or `None` when
    /// the display could not be named. Published with the position so the stored
    /// record can name the display rather than only its rectangle.
    pub(crate) saved_display_id: Cell<Option<u64>>,
    /// A stored record the launch could not resolve because display enumeration
    /// failed. The cursor tick applies it once an enumeration succeeds, and a reset
    /// or a clear spends it first.
    pub(crate) pending_restore: Cell<Option<rust_pill_shared::restore::ParkedWindow>>,
    /// A surface size `resize` refused, kept so the frame loop retries it before the
    /// next presentation. Without the retry the window stays at the new size while
    /// the surface keeps the old one, and the next frame presents the old size and
    /// resizes the window back.
    /// The surface's recovery state: the pending size, the lost size and the scale.
    ///
    /// Kept as one value from the shared crate rather than as loose cells, because the
    /// invariants that matter are all "this request does not outlive the frame that
    /// satisfied it", and they cannot be stated one cell at a time. A successful
    /// rebuild retires target loss; an ordinary resize does not. Shared recovery tests
    /// cover both transitions.
    pub(crate) surface: std::cell::RefCell<rust_pill_shared::surface::SurfaceRecovery>,
    /// The work area the saved position was clamped into, kept so a pill whose
    /// panel is unplugged remaps from the geometry it was saved against rather
    /// than from the survivor it happens to be nearest to.
    pub(crate) saved_work_area: Cell<rust_pill_shared::edge::MonitorRect>,
    /// When the current drag started, and which layout was in effect. A layout
    /// change while a drag is held has to be remembered as interrupting it, so
    /// the settle that follows is not saved as the user's choice.
    pub(crate) drag_started_at: Cell<Option<f64>>,
    /// Holds position saves until the display layout has been steady, so a frame
    /// the system forced during a display change is never stored as the user's
    /// position. See rust_pill_shared::layout::SaveGuard.
    pub(crate) save_guard: RefCell<rust_pill_shared::layout::SaveGuard>,
    /// The last display-arrangement signature this pill reconciled against, and
    /// when. Used to notice a layout change even if the platform message is
    /// missed: a hidden window receives no `WM_DPICHANGED`, and a window that is
    /// briefly off-screen may receive no `WM_DISPLAYCHANGE` either.
    pub(crate) layout_poll: RefCell<rust_pill_shared::layout::LayoutPoll>,

    // Inflate animation — pill slightly expands when entering drag, contracts on release.
    pub(crate) inflate_t: Cell<f64>,
    pub(crate) inflate_velocity: Cell<f64>,
    pub(crate) drag_label_t: Cell<f64>,
    pub(crate) drag_label_velocity: Cell<f64>,

    // The long-press outline and the locate replay. Owned by the shared crate so
    // the field list and the tick exist once for all three platforms.
    pub(crate) ring: rust_pill_shared::RingState,
    /// The click's own press clock, kept beside the ring because the Win32 frame tick advances both and the two must not share a flag.
    pub(crate) press_feedback: rust_pill_shared::PressFeedback,
    /// One frame is owed after the press clock crosses below the readable
    /// threshold, so the surface paints the uncompressed state before the
    /// frame loop culls.
    pub(crate) press_paint_pending: Cell<bool>,
    /// Scratch buffer for the Direct2D ring painter's stroked path. The painter
    /// borrows it, so a fresh Vec is not allocated on every paint while the
    /// pill is held or loading.
    pub(crate) path_scratch: std::cell::RefCell<Vec<(f64, f64, f64)>>,

    // True from press until release, regardless of whether the long press or
    // drag survived. The move threshold cancels `long_press_active` before
    // `dragging` arms, so neither flag alone can answer "is the button still
    // down?" — which is what hover needs to stay pinned.
    pub(crate) pointer_down: Cell<bool>,
    /// Whether the press that is ending began on the pill body.
    ///
    /// `pointer_down` cannot answer this at release time. `tick_drag_release_fallback`
    /// polls `GetAsyncKeyState`, so it can see the button up after the release has been
    /// queued but before `WM_LBUTTONUP` is dispatched -- and it clears `pointer_down` on
    /// the way. The release then reads "not a body press", `release_is_a_click` skips the
    /// slop test for that case, and a body flick that crossed the slop runs the click at
    /// its endpoint.
    ///
    /// Latched at the press beside the press origin the slop test already reads, and
    /// cleared when the release consumes it.
    pub(crate) press_began_on_body: Cell<bool>,
    /// Whether the gesture `end_drag` just ended was armed as a drag.
    ///
    /// The release backstop polls the physical button from the frame tick, so it can
    /// reach `end_drag` after the button came up but before the queued
    /// `WM_LBUTTONUP` is dispatched. That message then reads `dragging` and finds it
    /// already false -- for a hold that armed a drag and came up without travelling
    /// -- and dispatches a body click at the end of a gesture the user made as a drag.
    /// `end_drag` latches the answer here before it clears anything, and the release
    /// reads the latch when one has been written.
    pub(crate) release_was_dragging: Cell<bool>,
    /// Whether that latch describes a gesture the release has not consumed yet.
    ///
    /// Both are cleared when the release consumes them and at the start of a press, so
    /// a latch left standing from a gesture whose release never arrived cannot make the
    /// next press on a control read as a drag.
    pub(crate) release_decided: Cell<bool>,
    /// The press and release points in **screen** space, for the slop test.
    ///
    /// The client positions both ends arrive in are relative to a window that moves:
    /// the layout re-homes the pill, a DPI change resizes it, the panel opens. A host
    /// that shifts 20 px under a still pointer makes two client points differ by 20, so
    /// a slop test on client coordinates answers "flick" for a press the user barely
    /// touched. `NAN` until a press records them.
    pub(crate) press_screen_x: Cell<f64>,
    pub(crate) press_screen_y: Cell<f64>,
    /// What the press could do about dragging when it began.
    ///
    /// Reading eligibility at release cannot answer it. The take may have started
    /// between the press and the release, so that read says "cannot drag" for a press
    /// that was offered a drag and could have taken it. Latched at the press, so the
    /// refusal paths cancel only presses that had something to refuse.
    pub(crate) press_arm: Cell<rust_pill_shared::PressArm>,

    // Scratch buffer for the evenly-resampled ring perimeter. Owned by the
    // state so the render path reuses one allocation across frames.
    pub(crate) ring_points: RefCell<Vec<(f64, f64, f64)>>,

    pub(crate) indicator: DictationIndicator<Phase>,
    // Dirty flag — when false, the rendered output is identical to the previous
    // frame so we can skip draw + UpdateLayeredWindow entirely.
    pub(crate) dirty: Cell<bool>,
}

impl PillState {
    /// Shared paint/input visibility during a selector side transition.
    pub(crate) fn tooltip_opacity(&self) -> f64 {
        rust_pill_shared::placement::tooltip_opacity(
            self.tooltip_t.get(),
            self.selector_placement.borrow().blend(),
        )
    }

    /// The transcript waiting for a review decision, if there is one.
    pub(crate) fn pending_review_id(&self) -> Option<String> {
        self.assistant_review
            .borrow()
            .as_ref()
            .map(|review| review.id.clone())
    }

    /// Whether the panel, rather than the bare pill, owns the window.
    ///
    /// The assistant owns it while it runs, and a transcript under review owns
    /// it too: the review draws its buttons in the panel area, so hit testing,
    /// hover and the clickable window region all have to cover the panel even
    /// when no assistant session is open.
    pub(crate) fn owns_panel(&self) -> bool {
        self.assistant_active.get() || self.assistant_review.borrow().is_some()
    }

    /// The window mode to lay the content out in.
    ///
    /// A transcript under review needs the panel and its entry whatever size
    /// the desktop last asked for. The review and the window size arrive as two
    /// independent messages, so the pill decides its own room rather than
    /// drawing a panel into a pill-sized box until the other message lands.
    pub(crate) fn effective_window_mode(&self) -> WindowMode {
        if self.assistant_review.borrow().is_some() {
            WindowMode::AssistantTyping
        } else {
            self.window_mode.get()
        }
    }

    /// Whether the panel shows its text entry.
    ///
    /// Assistant type mode owns the entry, and so does a transcript under
    /// review: the entry is where the transcript is edited before it is
    /// inserted, so the review reuses the assistant surface instead of opening
    /// a window of its own.
    pub(crate) fn is_typing(&self) -> bool {
        (self.assistant_active.get() && *self.assistant_input_mode.borrow() == "type")
            || self.assistant_review.borrow().is_some()
    }

    /// The semantic panel owner and mode for invalidating old visible controls.
    pub(crate) fn panel_identity(&self) -> (bool, String, Option<String>, Option<String>) {
        (
            self.assistant_active.get(),
            self.assistant_input_mode.borrow().clone(),
            self.assistant_conversation_id.borrow().clone(),
            self.pending_review_id(),
        )
    }

    pub(crate) fn presented_entry_is_current(&self) -> bool {
        self.is_typing()
            && self.presented_edit_layout.get().is_some()
            && self.presented_owner.borrow().is_current()
    }

    /// Pointer mapping belonging to the last presented hit regions.
    pub(crate) fn hit_pointer_to_canvas(&self, x: f64, y: f64) -> (f64, f64) {
        self.hit_mapping.borrow().presented().canvas_point(x, y)
    }

    /// The scale of the presented hit mapping. A press is measured in this scale,
    /// which can differ from `content_scale` after a resize whose upload was refused.
    pub(crate) fn hit_scale(&self) -> f64 {
        self.hit_mapping.borrow().presented().scale()
    }

    pub(crate) fn hit_content_offset(&self) -> (f64, f64) {
        self.hit_mapping.borrow().presented().offset()
    }

    /// Maps current canvas geometry to window pixels for a child window.
    ///
    /// A real child window sits in screen coordinates, so anything placed from
    /// canvas math has to be mapped or it lands at the wrong spot once a scale
    /// change has shrunk the surface.
    pub(crate) fn canvas_to_window(&self, x: f64, y: f64) -> (f64, f64) {
        let scale = self.content_scale.get();
        if scale > 0.0 && scale != 1.0 {
            (x * scale, y * scale)
        } else {
            (x, y)
        }
    }

    pub(crate) fn content_offset(&self) -> (f64, f64) {
        let dw = self.draw_width.get();
        let dh = self.draw_height.get();
        (
            (WINDOW_W_TYPING as f64 - dw) / 2.0,
            WINDOW_H_TYPING as f64 - dh,
        )
    }

    pub(crate) fn needs_redraw(&self) -> bool {
        // The click's press clock decays on its own schedule with no spring
        // velocity to report here, so without this check the restore after
        // release would freeze at the last painted frame. The threshold is
        // below anything the eye can read: 1e-5 of scale, reached well before
        // the curve's tail would otherwise keep an idle pill repainting. The
        // frame that crosses the threshold draws once more so the last
        // painted state is the uncompressed one. This check runs first so
        // every frame painted while the dip is still readable arms that final
        // paint, even when an earlier condition below ends on the crossing
        // tick and would otherwise return before the clock was seen.
        if self.press_feedback.dip(0.0) > 1e-5 {
            self.press_paint_pending.set(true);
            return true;
        }
        if self.press_paint_pending.replace(false) {
            return true;
        }

        // The terms every backend answers the same way live in the shared predicate,
        // so the rule is stated once. This crate supplies the springs it ticks.
        rust_pill_shared::visible_motion_is_running(self)
    }
}

rust_pill_shared::impl_ring_host!(
    PillState,
    SPRING_STIFFNESS,
    /// The surface only repaints when something reports motion, so the frame
    /// that clears the ring has to be dirtied by hand or the last painted
    /// state lingers as a ghost.
    fn ring_cleared(&self) {
        self.dirty.set(true);
    },
    fn reduced_motion(&self) -> bool {
        crate::pill::reduced_motion()
    }
);

// Native paint and input code read the same indicator that receives phase IPC.
impl std::ops::Deref for PillState {
    type Target = DictationIndicator<Phase>;

    fn deref(&self) -> &Self::Target {
        &self.indicator
    }
}

rust_pill_shared::impl_flash_host!(crate::state::PillState);
rust_pill_shared::impl_celebration_host!(crate::state::PillState);

rust_pill_shared::impl_visible_motion!(
    PillState,
    Phase::Idle,
    [expand_velocity, tooltip_velocity],
    [dirty]
);
