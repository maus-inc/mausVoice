//! Geometry helpers shared by the per-platform pill renderers
//! (rust_gtk_pill, rust_macos_pill, rust_windows_pill).
//!
//! The long-press progress ring draws a partial outline around a rounded
//! rectangle. Keeping the perimeter math in one crate guarantees every
//! platform traces the *same* path for the same input rectangle, so the
//! ring lines up pixel-for-pixel across Linux, macOS and Windows.

pub mod boundary;
pub mod clock;
pub mod contour;
pub mod controls;
pub mod deform;
pub mod drag;
pub mod edge;
pub mod fireworks;
pub mod flame;
pub mod flash_banner;
pub mod glass;
pub mod hover;
pub mod indicator;
pub mod interaction;
pub mod ipc;
pub mod layout;
pub mod level;
pub mod loading_arc;
pub mod messages;
pub mod metrics;
pub mod panel;
pub mod paused;
pub mod placement;
pub mod redraw;
pub mod restore;
pub mod review_actions;
pub mod review_key;
pub mod spring;
pub mod stage_label;
pub mod surface;
pub mod text_fit;
pub mod wave;
pub mod window;

pub use redraw::{frame_needs_paint, needs_redraw, RedrawLatch, RedrawSignals};

use std::cell::{Cell, RefCell};
use std::f64::consts::FRAC_PI_2;

use messages::Phase;

/// Build the perimeter of an axis-aligned rounded rectangle as an ordered
/// list of `(x, y)` points. The path traces clockwise starting from the
/// left end of the top edge, goes through four quarter-circle corners,
/// and closes back at the start point.
///
/// `arc_steps` controls how many line segments each corner arc is split
/// into; it is chosen automatically from `radius` when callers pass
/// [`RoundedRectArcSteps::Auto`], mirroring the heuristic the three pills
/// previously duplicated locally.
pub fn rounded_rectangle_perimeter(
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    radius: f64,
    arc_steps: RoundedRectArcSteps,
) -> Vec<(f64, f64)> {
    let (radius, steps) = rounded_perimeter_parameters(w, h, radius, arc_steps);
    let mut path = Vec::with_capacity(steps * 4 + 5);
    visit_rounded_perimeter(x, y, w, h, radius, steps, |point| path.push(point));
    path
}

fn rounded_perimeter_parameters(
    w: f64,
    h: f64,
    radius: f64,
    arc_steps: RoundedRectArcSteps,
) -> (f64, usize) {
    let radius = radius.max(0.0).min(w.min(h) * 0.5);
    let steps = match arc_steps {
        RoundedRectArcSteps::Auto => ((radius * 0.75).ceil() as usize).clamp(6, 24),
        RoundedRectArcSteps::Exact(n) => n.max(1),
    };
    (radius, steps)
}

fn visit_rounded_perimeter(
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    radius: f64,
    steps: usize,
    mut visit: impl FnMut((f64, f64)),
) {
    fn corner(
        cx: f64,
        cy: f64,
        from: f64,
        radius: f64,
        steps: usize,
        visit: &mut impl FnMut((f64, f64)),
    ) {
        for i in 1..=steps {
            let angle = from + (i as f64 / steps as f64) * FRAC_PI_2;
            visit((cx + angle.cos() * radius, cy + angle.sin() * radius));
        }
    }
    visit((x + radius, y));
    visit((x + w - radius, y));
    corner(
        x + w - radius,
        y + radius,
        -FRAC_PI_2,
        radius,
        steps,
        &mut visit,
    );
    visit((x + w, y + h - radius));
    corner(
        x + w - radius,
        y + h - radius,
        0.0,
        radius,
        steps,
        &mut visit,
    );
    visit((x + radius, y + h));
    corner(
        x + radius,
        y + h - radius,
        FRAC_PI_2,
        radius,
        steps,
        &mut visit,
    );
    visit((x, y + radius));
    corner(
        x + radius,
        y + radius,
        std::f64::consts::PI,
        radius,
        steps,
        &mut visit,
    );
}

/// Cumulative linear distances along a polygon produced by
/// [`rounded_rectangle_perimeter`], starting at `0.0` for the first vertex.
///
/// Returns `(distances, total_len)` where `distances[i]` is the distance
/// from the first vertex to the `i`-th vertex travelling along the path,
/// and `total_len` is the total perimeter length.
pub fn path_distances(path: &[(f64, f64)]) -> (Vec<f64>, f64) {
    let mut distances = Vec::with_capacity(path.len());
    let total = write_path_distances(path, &mut distances);
    (distances, total)
}

fn write_path_distances(path: &[(f64, f64)], distances: &mut Vec<f64>) -> f64 {
    distances.clear();
    distances.reserve(path.len());
    distances.push(0.0);
    for i in 1..path.len() {
        let dx = path[i].0 - path[i - 1].0;
        let dy = path[i].1 - path[i - 1].1;
        distances.push(distances[i - 1] + (dx * dx + dy * dy).sqrt());
    }
    distances.last().copied().unwrap_or(0.0)
}

/// Whether a pill-body click may emit interaction feedback and dispatch its
/// action. Loading owns the current operation, so another body click must be
/// inert: no haptic/audio event and no second action. A click on an unavailable
/// action is also inert. Both conditions stay identical on every platform
/// because the decision lives in this shared crate.
pub const fn can_emit_interaction_feedback(action_available: bool, is_loading: bool) -> bool {
    action_available && !is_loading
}

/// The user's preference for when the pill is on screen.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PillVisibility {
    Hidden,
    WhileActive,
    Persistent,
}

/// Unconfirmed microphone shutdown and its scoped cancel affordance must be
/// visible even when the user's ordinary pill visibility preference is hidden.
pub fn is_recording_stop_safety_notice(
    visible: bool,
    microphone_safety: bool,
    action: Option<&str>,
) -> bool {
    visible
        && (microphone_safety
            || action
                .and_then(|value| value.strip_prefix("cancel_recording_stop#"))
                .is_some_and(|owner| !owner.is_empty()))
}

/// Whether a visible flash banner needs the native pill surface to stay mapped.
///
/// Actionable banners own a narrow part of the surface (their button), not the
/// assistant panel. Keeping this separate from `owns_panel` leaves the panel
/// canvas click-through while still letting Hidden and WhileActive visibility
/// preferences honor a button the user has to answer. An ordinary
/// non-actionable flash does not own the surface.
pub fn flash_banner_owns_surface(
    visible: bool,
    action: Option<&str>,
    reject_action: Option<&str>,
) -> bool {
    visible
        && (action.is_some_and(|token| !token.is_empty())
            || reject_action.is_some_and(|token| !token.is_empty()))
}

/// Whether the pill must remain mapped for either its panel or an actionable flash.
pub fn answerable_surface_owns(
    panel_owns_surface: bool,
    flash_visible: bool,
    action: Option<&str>,
    reject_action: Option<&str>,
) -> bool {
    panel_owns_surface || flash_banner_owns_surface(flash_visible, action, reject_action)
}

/// Keep urgent notices within the pill window's horizontal reserve. Ordinary
/// banners retain their existing layout; callers opt in only for safety notices.
pub fn safety_notice_fit_scale(width: f64, available_width: f64) -> f64 {
    if width.is_finite() && width > 0.0 && available_width.is_finite() {
        (available_width.max(0.0) / width).min(1.0)
    } else {
        1.0
    }
}

/// Keep an urgent banner above the native text-entry control in typing mode.
pub fn safety_notice_top(
    default_top: f64,
    typing: bool,
    input_top: f64,
    gap: f64,
    height: f64,
) -> f64 {
    if typing {
        default_top.min(input_top - gap - height)
    } else {
        default_top
    }
}

/// Shared pill visibility policy, used by every platform pill.
///
/// | preference    | idle    | recording | pill owns the surface |
/// |---------------|---------|-----------|-----------------------|
/// | `Hidden`      | hidden  | hidden    | visible               |
/// | `WhileActive` | hidden  | visible   | visible               |
/// | `Persistent`  | visible | visible   | visible               |
///
/// `owns_surface` covers assistant mode, a transcript waiting for review, and
/// an actionable flash banner. Each puts something on the pill the user can
/// answer, so it overrides the preference. An actionable flash owns only its
/// button hit region; it does not expand the assistant panel's input canvas.
///
/// `banner_visible` is any banner the pill is drawing, answerable or not. Under
/// `WhileActive` it keeps the surface mapped, because the readout a dictation
/// ends on arrives after the phase returns to idle: a terminal outcome stays up
/// for up to five seconds, and without this the pill went away underneath it
/// and the person saw nothing. Under `Hidden` it does not, because that
/// preference withholds the pill from messages its owner chose not to see.
///
/// `indication_active` is the locate replay. It overrides every preference for
/// the length of the animation, then the pill returns to the preference state
/// without writing it. That is the only way a hidden pill can answer a
/// request to show where it is.
pub const fn should_show_pill(
    preference: PillVisibility,
    is_active: bool,
    owns_surface: bool,
    indication_active: bool,
    banner_visible: bool,
) -> bool {
    if indication_active {
        return true;
    }
    match preference {
        PillVisibility::Hidden => owns_surface,
        PillVisibility::WhileActive => is_active || owns_surface || banner_visible,
        PillVisibility::Persistent => true,
    }
}

/// Whether the pill is on screen only because a locate indication is running.
///
/// A locate replays the outline without the user asking to interact, so a pill
/// that would otherwise be hidden must stay click-through while it is the sole
/// reason the window is mapped. Otherwise a click aimed at the app underneath
/// lands on the pill and starts dictation.
pub const fn locate_is_the_only_reason_shown(
    preference: PillVisibility,
    is_active: bool,
    owns_surface: bool,
    indication_active: bool,
) -> bool {
    indication_active && !should_show_pill(preference, is_active, owns_surface, false, false)
}

/// Maximum character budget for the review card transcript preview.
/// Longer transcripts are safely truncated for rendering while keeping
/// the complete text intact for insertion and copying.
pub const MAX_REVIEW_PREVIEW_CHARS: usize = 3000;
pub const MAX_REVIEW_PREVIEW_LINES: usize = 60;

/// How far back the word-boundary trim may reach for whitespace.
///
/// Trimming exists so the preview does not end mid-word. It must not become a
/// second way to lose the budget: `rfind` over the whole window found the last
/// whitespace anywhere in it, so a transcript with one space near the top (a
/// long URL, a hash, CJK text) trimmed thousands of characters away and
/// rendered an almost-empty card. A word longer than this is not worth
/// truncating the preview for.
const REVIEW_PREVIEW_TRIM_WINDOW: usize = 64;

/// Byte offset where the character-budget scan stops, or `None` when the whole
/// text fits inside the budget.
///
/// `char_indices().nth` returns the position of the first character *past* the
/// budget, so `None` is the same `chars().count() <= limit` comparison the
/// budget documents without walking the rest of a transcript that can be
/// thousands of times longer than the preview. `chars().count()` did walk all
/// of it, which made every rendered frame cost time proportional to the full
/// text; this returns the offset the scan reached, which is a property of the
/// budget and not of the input's length, so a test can assert the bound without
/// timing a sub-microsecond call.
fn review_preview_scan_end(full_text: &str) -> Option<usize> {
    full_text
        .char_indices()
        .nth(MAX_REVIEW_PREVIEW_CHARS)
        .map(|(byte_index, _)| byte_index)
}

/// Prepare a bounded slice of review text for rendering.
/// Ensures that huge inputs (e.g. long audio imports or transcripts)
/// do not cause unbounded text layout, wrapping, or allocation overhead on every frame.
pub fn bound_review_preview_text(full_text: &str) -> (String, bool) {
    // The budget is documented in characters, so it is measured in characters:
    // `str::len` is bytes, and 3000 bytes of Japanese is about 1000
    // characters.
    let Some(end) = review_preview_scan_end(full_text) else {
        return (full_text.to_string(), false);
    };

    // Trim back to a word boundary, but only within a short window: a
    // transcript can be one long unbroken run, and giving up the whole budget
    // to find whitespace defeats the point of having one.
    let cut_pos = full_text[..end]
        .char_indices()
        .rev()
        .take(REVIEW_PREVIEW_TRIM_WINDOW)
        .find(|(_, ch)| ch.is_whitespace())
        .map_or(end, |(byte_index, _)| byte_index);

    let mut preview = full_text[..cut_pos].to_string();
    preview.push_str("\n… [Full transcript preserved for insert]");
    (preview, true)
}

/// Shrink `text` until `fits` accepts it, marking the cut with an ellipsis.
///
/// The cut moves by whole characters. The call site this replaced subtracted a
/// fixed byte count from `len()` and called `truncate`, which panics when the
/// index lands inside a multibyte character, so a prompt in any non-ASCII
/// script could take down the render loop. Prefixes are monotone in width, so
/// the longest accepted one is found by binary search over the boundaries the
/// string already reports rather than by re-measuring every prefix.
pub fn ellipsize_to_fit(text: &str, mut fits: impl FnMut(&str) -> bool) -> String {
    if fits(text) {
        return text.to_string();
    }
    let boundaries: Vec<usize> = text.char_indices().map(|(index, _)| index).collect();
    let candidate = |count: usize| {
        let mut out = text[..boundaries.get(count).copied().unwrap_or(text.len())].to_string();
        out.push('…');
        out
    };
    let mut low = 0usize;
    let mut high = boundaries.len();
    let mut best: Option<usize> = None;
    while low <= high && high > 0 {
        let mid = (low + high) / 2;
        if fits(&candidate(mid)) {
            best = Some(mid);
            low = mid + 1;
        } else if mid == 0 {
            break;
        } else {
            high = mid - 1;
        }
    }
    match best {
        Some(count) => candidate(count),
        None => "…".to_string(),
    }
}

/// Clip the vertical span of a click target to the band of the panel that is
/// actually on screen.
///
/// Returns the visible top and height, or `None` when the target sits entirely
/// outside the band. Scrolling moves buttons under the panel edge, and the part
/// that slid out is painted over by the surrounding chrome, so it must stop
/// taking clicks. Keeping or dropping the whole target by its centre point is
/// not enough: a target that is half out would either lose its visible half or
/// keep an invisible one, and the user would hit a button they cannot see.
pub fn clip_span_to_band(y: f64, h: f64, band_y: f64, band_h: f64) -> Option<(f64, f64)> {
    let top = y.max(band_y);
    let bottom = (y + h).min(band_y + band_h);
    let height = bottom - top;
    if height > 0.0 {
        Some((top, height))
    } else {
        None
    }
}

/// The rectangle a click target has to cover when the draw code painted it
/// inside a scale transform about `(center_x, center_y)`.
///
/// Pointer coordinates and the input shape are both in unscaled window space,
/// so a target registered with the rectangle's own coordinates covers a
/// different part of the window than the pixels drawn there. The toast banner
/// is scaled about its centre from half size up to full, and for the whole
/// animation that leaves a button's registered rectangle offset from the button
/// the user can see: a click on the visible half misses. Scaling the rectangle
/// about the same centre, with the same factor the transform used, is what puts
/// the target and the paint back in step.
///
/// A `scale` of 1 leaves the rectangle where it was, so this is safe for a
/// caller that is unsure whether the transform was degenerate.
pub fn scaled_click_rect(
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    center_x: f64,
    center_y: f64,
    scale: f64,
) -> (f64, f64, f64, f64) {
    (
        center_x + (x - center_x) * scale,
        center_y + (y - center_y) * scale,
        w * scale,
        h * scale,
    )
}

/// How many line segments to use for each corner arc.
#[derive(Debug, Clone, Copy)]
pub enum RoundedRectArcSteps {
    /// Pick a step count from the radius (higher radius -> smoother arcs),
    /// clamped to 6..=24.
    Auto,
    /// Use exactly `n` segments per corner.
    Exact(usize),
}

/// Corner radius cap of the resting pill, before drag inflation.
pub const EXPANDED_RADIUS: f64 = 16.0;

/// How much the pill inflates when the long-press completes and drag begins,
/// expressed as a scale factor applied to BOTH axes about the pill's centre.
pub const DRAG_INFLATE_SCALE: f64 = 0.18;
/// Spring stiffness for the inflate/deflate animation.
pub const DRAG_INFLATE_STIFFNESS: f64 = 280.0;
/// Spring stiffness for the pill expand/collapse (idle <-> active).
///
/// 320 is critically damped with ~220 ms settle (4/sqrt(320) ≈ 0.22 s),
/// inside the 100–150 ms to first paint budget (NN/g [1]) and the
/// <300 ms microinteraction ceiling. The behavioural pin is
/// `hover::realistic_pass_at_900_px_s_still_counts_as_intent` (900 px/s
/// arms, 1500 px/s does not) — not an external blog. The previous
/// 200 (≈283 ms) felt sluggish on rapid passes; 320 keeps the same
/// ease-out shape (critically damped, no overshoot) but arrives ~25 %
/// faster, so the dwell reduction and wider hit zone are not wasted
/// waiting for the spring. Label and inflate already use 280, so 320
/// is a deliberate step snappier for the primary affordance.
///
/// [1]: https://www.nngroup.com/articles/timing-exposing-content/
pub const PILL_EXPAND_STIFFNESS: f64 = 320.0;

// ── Idle/drag label crossfade (shared by all pill renderers) ──────────────
/// Base alpha multiplier for the idle label (before expand_t and drag_t).
pub const LABEL_BASE_ALPHA: f64 = 0.55;
/// Vertical slide offset for the crossfade in pixels.
pub const LABEL_SLIDE_OFFSET: f64 = 2.0;
/// Alpha below which a label is not drawn.
///
/// This ends one label when the other has taken over; it is not the
/// sub-perceptual "avoid pointless draws" threshold it used to be. The two
/// alphas are complementary — they sum to `LABEL_BASE_ALPHA * expand_t` — so a
/// cutoff near zero is not a cleanup, it is the width of the crossfade. At
/// `0.01` both labels cleared the bar for `drag_t` in roughly (0.018, 0.982):
/// 96% of the transition, about 14 frames at 60 Hz, with `label_slide_y`
/// parting them by `LABEL_SLIDE_OFFSET` (2px) on 12px glyphs. Two different
/// strings superimposed 2px apart is a smudge, not a crossfade, and it is
/// drawn while the pill tracks the cursor.
///
/// So the cutoff sits just under half the peak. Just under rather than exactly
/// half, because all three renderers gate with `alpha > LABEL_ALPHA_CUTOFF`: at
/// exactly half both arms equal the cutoff at `drag_t == 0.5` and the pill
/// blinks with no label for one frame. At 45% of peak the overlap is ~19ms of
/// the spring's ~350ms travel — about one frame at 60 Hz, at ~47% of peak
/// alpha, so no frame ever draws nothing.
///
/// Raising it cannot suppress a label the geometry would have drawn: all three
/// renderers only call the label painter above `expand_t > 0.5`, and at
/// `drag_t == 0` the idle alpha is already `0.55 * 0.5 = 0.275` there.
pub const LABEL_ALPHA_CUTOFF: f64 = LABEL_BASE_ALPHA * 0.45;

/// Idle label text shown when not dragging.
pub const LABEL_IDLE_TEXT: &str = "Click to dictate";
/// Label text shown when dragging (or held for drag).
pub const LABEL_DRAG_TEXT: &str = "Drag To Move";

/// Independent stiffness for the label crossfade spring (tunable separately
/// from DRAG_INFLATE_STIFFNESS so label feel can evolve independently).
pub const LABEL_SPRING_STIFFNESS: f64 = 280.0;

/// Crossfade alphas for the idle / drag pair given drag progress and expand.
pub fn label_crossfade_alpha(drag_t: f64, expand_t: f64) -> (f64, f64) {
    let drag_t = drag_t.clamp(0.0, 1.0);
    let expand_t = expand_t.clamp(0.0, 1.0);
    (
        LABEL_BASE_ALPHA * expand_t * (1.0 - drag_t),
        LABEL_BASE_ALPHA * expand_t * drag_t,
    )
}

/// Vertical slide Y positions for the two labels, given a base Y and drag_t.
pub fn label_slide_y(base_y: f64, drag_t: f64) -> (f64, f64) {
    let drag_t = drag_t.clamp(0.0, 1.0);
    (
        base_y - LABEL_SLIDE_OFFSET * drag_t,
        base_y + LABEL_SLIDE_OFFSET * (1.0 - drag_t),
    )
}

// -- Loading bar + stage text (shared by all pill renderers) --------------

/// Height of the loading bar track and indicator in pixels.
pub const LOADING_BAR_HEIGHT: f64 = 2.0;
/// Horizontal inset of the loading track at each end, as a fraction of pill height.
pub const LOADING_TRACK_PAD_FRAC: f64 = 0.1;
/// Width of the moving loading indicator, as a fraction of the track width.
pub const LOADING_BAR_WIDTH_FRAC: f64 = 0.4;
/// Track opacity when no stage text is shown (`stage_text` is `None` or blank).
pub const LOADING_TRACK_ALPHA: f64 = 0.15;
/// Moving indicator opacity when no stage text is shown.
pub const LOADING_INDICATOR_ALPHA: f64 = 0.7;
/// Dimmed track opacity when stage text is rendered in front of the loading bar.
pub const LOADING_DIMMED_TRACK_ALPHA: f64 = 0.08;
/// Dimmed moving indicator opacity when stage text is rendered in front of the loading bar.
///
/// Sits well below the foreground stage label (`0.9`) and below the static
/// paused indicator (`0.45`, which has no text above it) so the sweeping bar
/// reads as background motion without competing with 12px glyph strokes along
/// the pill's vertical centerline.
pub const LOADING_DIMMED_INDICATOR_ALPHA: f64 = 0.22;
/// Foreground stage text opacity during the loading phase.
pub const LOADING_STAGE_TEXT_ALPHA: f64 = 0.9;
/// Horizontal inset from each capsule end reserved when eliding stage text.
pub const LOADING_STAGE_TEXT_INSET: f64 = 8.0;

/// Clamps a progress/expansion value to `0.0..=1.0`, mapping non-finite inputs
/// (`NaN`, `±Infinity`) to `0.0` because `f64::clamp` propagates `NaN`.
fn unit_progress(value: f64) -> f64 {
    if value.is_finite() {
        value.clamp(0.0, 1.0)
    } else {
        0.0
    }
}

/// Normalizes an optional stage label, treating empty or whitespace-only
/// strings as absent so a blank IPC payload never dims the loading bar with
/// nothing painted in front of it.
pub fn active_stage_text(raw: Option<&str>) -> Option<&str> {
    raw.map(str::trim).filter(|s| !s.is_empty())
}

/// Track and moving-indicator opacities for the loading bar.
///
/// When stage text is present, both layers drop to their dimmed values so the
/// bar animates subtly behind the text; when absent, both stay at full loading
/// brightness. `expand_t` is clamped to `0.0..=1.0` (and `0.0` if non-finite)
/// so spring overshoot or invalid inputs never produce out-of-range alpha values.
pub fn loading_bar_alphas(expand_t: f64, has_stage_text: bool) -> (f64, f64) {
    let expand_t = unit_progress(expand_t);
    let (track, indicator) = if has_stage_text {
        (LOADING_DIMMED_TRACK_ALPHA, LOADING_DIMMED_INDICATOR_ALPHA)
    } else {
        (LOADING_TRACK_ALPHA, LOADING_INDICATOR_ALPHA)
    };
    (track * expand_t, indicator * expand_t)
}

/// Foreground opacity for the centered stage label in `Phase::Loading`.
pub fn loading_stage_text_alpha(expand_t: f64) -> f64 {
    LOADING_STAGE_TEXT_ALPHA * unit_progress(expand_t)
}

/// Whether a phase transition should clear the pill's `stage_text`.
///
/// `sendPillStageText("Finalizing audio")` is dispatched from `stopRecording`
/// while the pill is still in `Phase::Recording` or `Phase::Paused`, right
/// before `captureStopRecordingInfo()` dispatches `Phase::Loading`. Clearing
/// `stage_text` on every non-`Loading` phase message would wipe that pre-loading
/// label if an in-flight `Recording` or `Paused` phase message landed in between.
/// Instead, `stage_text` is cleared whenever entering `Phase::Idle` or leaving
/// `Phase::Loading` for another phase.
#[inline]
pub fn should_clear_stage_text_on_phase(
    prev_is_loading: bool,
    next_is_idle: bool,
    next_is_loading: bool,
) -> bool {
    next_is_idle || (prev_is_loading && !next_is_loading)
}

/// Advances the `0.0..1.0` loading bar sweep offset for one frame, or freezes
/// it at `0.5` (centered on the track) when OS reduced motion is active.
#[inline]
pub fn advance_loading_offset(current: f64, speed: f64, dt: f64, reduced_motion: bool) -> f64 {
    if reduced_motion {
        return 0.5;
    }
    let base = unit_progress(current);
    let step = if speed.is_finite() && speed > 0.0 && dt.is_finite() && dt > 0.0 {
        speed * (dt * 60.0).clamp(0.25, 3.0)
    } else {
        0.0
    };
    (base + step).rem_euclid(1.0)
}

/// Horizontal pixel budget for eliding the centered `stage_text` label.
///
/// Uses `pill_w.max(expanded_pill_w)` minus both capsule-end insets so the
/// elided string stays invariant while `pill_w` springs open toward
/// `expanded_pill_w` (avoiding per-frame ellipsis jitter) while still eliding
/// localized strings that exceed the expanded capsule's inner width.
#[inline]
pub fn loading_stage_text_budget(pill_w: f64, expanded_pill_w: f64) -> f64 {
    let target_w = match (pill_w.is_finite(), expanded_pill_w.is_finite()) {
        (true, true) => pill_w.max(expanded_pill_w),
        (true, false) => pill_w,
        (false, true) => expanded_pill_w,
        (false, false) => 0.0,
    };
    (target_w - 2.0 * LOADING_STAGE_TEXT_INSET).max(0.0)
}

/// Horizontal padding between the rendered stage-text bounds and the flat
/// core of the contrast scrim behind it.
pub const LOADING_STAGE_SCRIM_PAD_X: f64 = 8.0;
/// Vertical padding between the rendered stage-text bounds and the flat core
/// of the contrast scrim behind it.
pub const LOADING_STAGE_SCRIM_PAD_Y: f64 = 4.0;
/// Horizontal distance over which the scrim fades from its core opacity to
/// fully transparent, so it never reads as a rectangular badge.
pub const LOADING_STAGE_SCRIM_FEATHER_X: f64 = 10.0;
/// Vertical distance over which the scrim fades to fully transparent.
pub const LOADING_STAGE_SCRIM_FEATHER_Y: f64 = 7.0;
/// Peak black opacity of the scrim at its core. Strong enough to darken the
/// dimmed loading indicator (`0.22` white) passing behind white text, weak
/// enough to blend into the already-dark pill background.
pub const LOADING_STAGE_SCRIM_ALPHA: f64 = 0.38;

/// Feathered contrast zone behind the loading stage text.
///
/// The zone is an ellipse centred on the rendered text: flat at
/// [`LOADING_STAGE_SCRIM_ALPHA`] out to `flat_fraction` of its radii, then
/// fading to transparent at the outer edge. Renderers paint it with their
/// native radial-gradient primitive after the loading bar and before the
/// text, so the moving indicator is darkened locally while the text stays
/// crisp above it. All geometry is clamped inside the pill.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LoadingStageScrim {
    /// Centre of the scrim ellipse (the rendered text centre, clamped to the pill).
    pub center_x: f64,
    pub center_y: f64,
    /// Outer radii of the ellipse (core plus feather), never beyond the pill.
    pub radius_x: f64,
    pub radius_y: f64,
    /// Normalised radial distance at which the fade to transparent begins.
    pub flat_fraction: f64,
    /// Peak opacity after `expand_t` scaling.
    pub alpha: f64,
}

impl LoadingStageScrim {
    /// Gradient stops `(offset, alpha)` shared by every renderer: flat at
    /// peak opacity, then transparent at the outer edge.
    pub fn stops(&self) -> [(f64, f64); 3] {
        [
            (0.0, self.alpha),
            (self.flat_fraction, self.alpha),
            (1.0, 0.0),
        ]
    }
}

/// Computes the contrast scrim for one frame from the *actual rendered*
/// stage-text bounds (after elision), in pill coordinates.
///
/// `text_x`/`text_y` are the top-left of the rendered text ink and
/// `text_w`/`text_h` its measured size. Returns `None` for non-finite or
/// degenerate geometry, an invisible expansion, or empty text, so no
/// backend ever receives `NaN` coordinates or paints a stray blob.
#[allow(clippy::too_many_arguments)]
pub fn loading_stage_scrim(
    rx: f64,
    ry: f64,
    pill_w: f64,
    pill_h: f64,
    text_x: f64,
    text_y: f64,
    text_w: f64,
    text_h: f64,
    expand_t: f64,
) -> Option<LoadingStageScrim> {
    if ![rx, ry, pill_w, pill_h, text_x, text_y, text_w, text_h]
        .iter()
        .all(|v| v.is_finite())
        || pill_w <= 0.0
        || pill_h <= 0.0
        || text_w <= 0.0
        || text_h <= 0.0
    {
        return None;
    }
    let alpha = LOADING_STAGE_SCRIM_ALPHA * unit_progress(expand_t);
    if alpha <= 0.0 {
        return None;
    }
    // Core follows the rendered bounds; outer adds the feather. Both are
    // clamped to the pill so a long (elided) label cannot bleed past it.
    let core_w = (text_w + 2.0 * LOADING_STAGE_SCRIM_PAD_X).min(pill_w);
    let core_h = (text_h + 2.0 * LOADING_STAGE_SCRIM_PAD_Y).min(pill_h);
    let outer_w = (core_w + 2.0 * LOADING_STAGE_SCRIM_FEATHER_X).min(pill_w);
    let outer_h = (core_h + 2.0 * LOADING_STAGE_SCRIM_FEATHER_Y).min(pill_h);
    if outer_w <= 0.0 || outer_h <= 0.0 {
        return None;
    }
    let center_x = (text_x + text_w / 2.0).clamp(rx, rx + pill_w);
    let center_y = (text_y + text_h / 2.0).clamp(ry, ry + pill_h);
    // Flat region must cover the whole rendered label, so its stop is the
    // normalised radial distance of a text corner (the farthest point of
    // the rect in unit-ellipse space), clamped so a fade always remains.
    let radius_x = outer_w / 2.0;
    let radius_y = outer_h / 2.0;
    let flat_fraction = ((text_w / 2.0 / radius_x).powi(2) + (text_h / 2.0 / radius_y).powi(2))
        .sqrt()
        .clamp(0.0, 0.9);
    Some(LoadingStageScrim {
        center_x,
        center_y,
        radius_x,
        radius_y,
        flat_fraction,
        alpha,
    })
}

/// Scrim for stage text centred in the pill: derives the text's top-left
/// from its measured size, then defers to [`loading_stage_scrim`]. A macro
/// so each renderer passes its own native measurement expression.
#[macro_export]
macro_rules! loading_scrim_for_centered_text {
    ($rx:expr, $ry:expr, $w:expr, $h:expr, $tw:expr, $th:expr, $expand:expr) => {
        $crate::loading_stage_scrim(
            $rx,
            $ry,
            $w,
            $h,
            $rx + ($w - $tw) / 2.0,
            $ry + ($h - $th) / 2.0,
            $tw,
            $th,
            $expand,
        )
    };
}

/// Geometry and opacities for one frame of the pill loading bar.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LoadingBarLayout {
    /// Height of the track and indicator in pixels (`2.0`).
    pub bar_h: f64,
    /// Top edge of the bar, vertically centered in the pill.
    pub bar_y: f64,
    /// Vertical center line (`bar_y + bar_h / 2.0`), used by stroke-based backends.
    pub center_y: f64,
    /// Left edge of the track inside the pill (`rx + pill_h * 0.1`).
    pub track_x: f64,
    /// Full width of the track (`(pill_w - pad * 2.0).max(0.0)`).
    pub track_w: f64,
    /// Clipped `(left, right)` span of the moving indicator when visible (`right > left`).
    pub indicator_span: Option<(f64, f64)>,
    /// Track opacity after `expand_t` and stage-text dimming.
    pub track_alpha: f64,
    /// Moving indicator opacity after `expand_t` and stage-text dimming.
    pub indicator_alpha: f64,
}

/// Computes the loading bar geometry and layer opacities for a given frame.
///
/// All three native pill renderers call this helper before painting `stage_text`
/// so the bar is always laid out identically and painted behind the text.
/// Non-finite or non-positive pill dimensions return a zero-width layout with
/// `indicator_span: None` so no backend receives `NaN` coordinates.
pub fn loading_bar_layout(
    rx: f64,
    ry: f64,
    pill_w: f64,
    pill_h: f64,
    loading_offset: f64,
    expand_t: f64,
    has_stage_text: bool,
) -> LoadingBarLayout {
    let bar_h = LOADING_BAR_HEIGHT;
    if !rx.is_finite()
        || !ry.is_finite()
        || !pill_w.is_finite()
        || !pill_h.is_finite()
        || pill_w <= 0.0
        || pill_h <= 0.0
    {
        return LoadingBarLayout {
            bar_h,
            bar_y: 0.0,
            center_y: bar_h / 2.0,
            track_x: 0.0,
            track_w: 0.0,
            indicator_span: None,
            track_alpha: 0.0,
            indicator_alpha: 0.0,
        };
    }

    let bar_y = ry + (pill_h - bar_h) / 2.0;
    let center_y = bar_y + bar_h / 2.0;
    let pad = pill_h * LOADING_TRACK_PAD_FRAC;
    let track_x = rx + pad;
    let track_w = (pill_w - pad * 2.0).max(0.0);

    let indicator_w = track_w * LOADING_BAR_WIDTH_FRAC;
    let offset = unit_progress(loading_offset);
    let ind_x = track_x + (track_w + indicator_w) * offset - indicator_w;
    let draw_left = ind_x.max(track_x);
    let draw_right = (ind_x + indicator_w).min(track_x + track_w);
    let indicator_span = if track_w > 0.0 && draw_right > draw_left {
        Some((draw_left, draw_right))
    } else {
        None
    };

    let (track_alpha, indicator_alpha) = loading_bar_alphas(expand_t, has_stage_text);

    LoadingBarLayout {
        bar_h,
        bar_y,
        center_y,
        track_x,
        track_w,
        indicator_span,
        track_alpha,
        indicator_alpha,
    }
}

/// Shared font-registration failure log.
///
/// Strategy: draw-time critical paths (macOS NSFont, Windows DirectWrite
/// text format) must not fall back silently — they log via this helper and
/// then panic. Setup paths (GTK fontconfig, Windows collection refresh)
/// log here without panicking, because failure at install is visible at draw
/// and must be loud, but does not need to abort the process immediately.
pub fn log_font_error(msg: &str) {
    eprintln!("[mausVoice-font] {msg}");
}

// ── Long-press ring: one continuous driver ────────────────────────────────
//
// The ring is a "comet" that sweeps the pill perimeter while the gesture is
// held. Everything below is driven by a SINGLE progress value `p` in 0..=1 —
// there is no separate "filling" and "armed" renderer to switch between, which
// is what previously made completion look like a cut.
//
// Brightness at a point = `ring_envelope(..)` * `ring_glimmer(..)`:
//   * envelope  — comet falloff behind the head, which relaxes to a flat 1.0
//                 as the hold completes (see `ring_seal`).
//   * glimmer   — a travelling sine that keeps the outline alive. It replaces
//                 the old binary dash pattern, whose hard on/off edges read as
//                 busy. Backends have no gradient-along-path primitive (Cairo
//                 and Direct2D both lack one), so the gradient is produced by
//                 shading evenly-resampled segments.

/// Instant progress credited the moment the ramp starts, so a press reads as
/// registered within one frame rather than after the hold delay.
pub const RING_LEAD_IN: f64 = 0.04;

/// Comet tail length at the start of the ramp, as a fraction of the perimeter.
pub const RING_TAIL_START: f64 = 0.34;
/// Tail length once fully relaxed, as a fraction of the perimeter. Greater
/// than 1.0 so the trail wraps past the head instead of ending abruptly.
pub const RING_TAIL_FULL: f64 = 1.35;
/// Progress by which the tail has finished growing to `RING_TAIL_FULL`.
pub const RING_TAIL_RELAX_BY: f64 = 0.62;
/// Dimmest the trail is allowed to get behind the head.
pub const RING_TRAIL_FLOOR: f64 = 0.14;

/// Progress at which the envelope starts crossfading to a uniform outline.
///
/// On a closed path, distance `0` and distance `total_len` are the SAME point.
/// A comet envelope is therefore discontinuous there — bright just behind the
/// head, dim at the tail end — leaving a visible lump at the seam that a
/// longer tail cannot remove. Sealing crossfades the whole envelope to 1.0 so
/// both sides of the seam match exactly at completion.
pub const RING_SEAL_FROM: f64 = 0.72;

/// Full glimmer cycles around the perimeter.
///
/// MUST stay a whole number: a fractional count would not meet itself at the
/// seam, reintroducing the discontinuity that `ring_seal` exists to remove.
pub const RING_GLIMMER_CYCLES: f64 = 3.0;
/// Depth of the glimmer modulation (0 = flat outline, 1 = full dark-to-bright).
pub const RING_GLIMMER_DEPTH: f64 = 0.42;
/// How fast the glimmer travels, as a multiplier on the waveform phase.
pub const RING_GLIMMER_SPEED: f64 = 1.8;

/// Stroke width of the ring at rest.
pub const RING_CORE_WIDTH: f64 = 1.5;
/// Extra stroke width added at the comet head.
pub const RING_WIDTH_SWELL: f64 = 0.7;
/// Brightness multiplier once the gesture is armed and dragging.
pub const RING_ARM_LIFT: f64 = 0.32;

/// Target spacing between resampled perimeter points, in pixels.
pub const RING_SEGMENT_PX: f64 = 2.2;

/// Radius of the soft comet head.
pub const RING_HEAD_RADIUS: f64 = 13.0;
/// Peak alpha of the comet head.
pub const RING_HEAD_ALPHA: f64 = 0.30;
/// Progress at which the head starts dissolving.
pub const RING_HEAD_FADE_FROM: f64 = 0.55;
/// How much the head expands while it dissolves.
pub const RING_HEAD_BLOOM: f64 = 0.45;
/// Concentric steps used to approximate the head's radial falloff.
pub const RING_HEAD_STEPS: usize = 4;

// ── Low-alpha draw cutoffs ────────────────────────────────────────────────
//
// Every ring layer skips draws it cannot make visible. The thresholds live
// here, next to each other, so they are tuned as a set instead of drifting
// apart as literals sprinkled through three renderers.

/// Peak alpha below which a head-disc stack is not painted at all.
///
/// Roughly one 8-bit alpha step (1/255 ≈ 0.0039): below it the concentric
/// discs would only contribute sub-perceptual ghosts. Applied by
/// [`RingLayers`] to both the silver head and its dark underlay.
pub const RING_HEAD_FADE_CUTOFF: f64 = 0.004;
/// Alpha below which one comet segment is skipped.
///
/// Higher than [`RING_HEAD_FADE_CUTOFF`] on purpose: the comet is hundreds of
/// individually-stroked segments per frame, so its threshold buys real time,
/// whereas a head stack is at most [`RING_HEAD_STEPS`] discs. Still about
/// three 8-bit alpha steps — the dimmest tail segments it drops are already
/// indistinguishable from the backdrop.
pub const RING_SEGMENT_ALPHA_CUTOFF: f64 = 0.012;
/// Exponent of the concentric-disc alpha falloff: `falloff = (1 - (k-1)/steps)^exp`,
/// so the outermost disc is dimmest and the innermost is full brightness.
pub const RING_HEAD_FALLOFF_EXP: f64 = 2.2;
/// Alpha scale applied to every head disc. The discs are drawn at half the
/// layer alpha so the stack of overlapping discs sums to roughly the layer's
/// intended brightness instead of overshooting it.
pub const RING_HEAD_DISC_ALPHA_SCALE: f64 = 0.5;

/// Duration of the arm-confirmation pulse.
pub const RING_PULSE_DURATION: f64 = 0.5;
/// How far the arm pulse expands beyond the ring, in pixels.
pub const RING_PULSE_SPREAD: f64 = 10.0;
/// Peak alpha of the arm pulse.
pub const RING_PULSE_ALPHA: f64 = 0.34;
/// Delay of the second, trailing pulse ring as a fraction of the duration.
pub const RING_PULSE_ECHO_DELAY: f64 = 0.18;

/// Time for the ring to reach full opacity after the hold delay.
pub const RING_ALPHA_RISE: f64 = 0.1;
/// Outward drift applied to the ring as it fades after release, in pixels.
pub const RING_RELEASE_DRIFT: f64 = 1.5;

/// Progress at which the pill starts inflating, before the gesture arms.
pub const INFLATE_PRE_AT: f64 = 0.45;
/// How much of the full inflate is reached before arming.
pub const INFLATE_PRE_AMOUNT: f64 = 0.6;
/// Peak scale reduction of the press anticipation dip.
pub const PRESS_DIP: f64 = 0.03;
/// Time constant of the press anticipation dip's decay.
pub const PRESS_DIP_DECAY: f64 = 0.07;

/// Smootherstep (Perlin's second-order smoothstep). Zero first AND second
/// derivative at both ends, so values driven by it start and stop without a
/// visible kink.
pub fn smootherstep(t: f64) -> f64 {
    let t = t.clamp(0.0, 1.0);
    t * t * t * (t * (t * 6.0 - 15.0) + 10.0)
}

/// Cubic ease-out — fast departure, gentle settle.
pub fn ease_out_cubic(t: f64) -> f64 {
    let t = t.clamp(0.0, 1.0);
    1.0 - (1.0 - t).powi(3)
}

/// Exponential ease-out, for opacity rises that must feel instant.
pub fn ease_out_expo(t: f64) -> f64 {
    let t = t.clamp(0.0, 1.0);
    if t >= 1.0 {
        1.0
    } else {
        1.0 - (-9.0 * t).exp2()
    }
}

pub fn lerp(a: f64, b: f64, t: f64) -> f64 {
    a + (b - a) * t
}

/// Normalised progress of the ramp portion of the hold, ignoring shaping.
///
/// Returns 0 until `hold_delay` so a quick click never paints a partial ring,
/// and 1 at `duration`, when the gesture arms.
pub fn hold_progress_raw(elapsed: f64, hold_delay: f64, duration: f64) -> f64 {
    let span = duration - hold_delay;
    if span <= 0.0 {
        return if elapsed >= duration { 1.0 } else { 0.0 };
    }
    ((elapsed - hold_delay) / span).clamp(0.0, 1.0)
}

/// Eased hold progress: an instant lead-in so the press registers immediately,
/// then smootherstep so the ring decelerates into completion instead of
/// arriving at full speed.
pub fn hold_progress(elapsed: f64, hold_delay: f64, duration: f64) -> f64 {
    let raw = hold_progress_raw(elapsed, hold_delay, duration);
    if raw <= 0.0 {
        return 0.0;
    }
    RING_LEAD_IN + (1.0 - RING_LEAD_IN) * smootherstep(raw)
}

/// How far the envelope has crossfaded toward a uniform outline. 0 while the
/// comet still reads as a comet, 1 at completion.
pub fn ring_seal(progress: f64) -> f64 {
    smootherstep((progress - RING_SEAL_FROM) / (1.0 - RING_SEAL_FROM).max(1e-3))
}

/// Comet tail length in pixels for the given progress.
pub fn ring_tail_len(progress: f64, total_len: f64) -> f64 {
    let relax = smootherstep(progress / RING_TAIL_RELAX_BY);
    lerp(
        total_len * RING_TAIL_START,
        total_len * RING_TAIL_FULL,
        relax,
    )
}

/// Brightness envelope at `dist` along the perimeter.
///
/// `head_len` is `total_len * progress`. Behind the head the envelope falls off
/// toward `RING_TRAIL_FLOOR`; as `progress` approaches 1 the whole curve
/// crossfades to a flat 1.0 so the seam disappears.
pub fn ring_envelope(dist: f64, head_len: f64, progress: f64, total_len: f64) -> f64 {
    let tail = ring_tail_len(progress, total_len).max(1e-6);
    let floor = lerp(0.0, RING_TRAIL_FLOOR, (progress * 3.0).clamp(0.0, 1.0));
    let u = ((head_len - dist) / tail).clamp(0.0, 1.0);
    let comet = (1.0 - u).powf(1.7).max(floor);
    lerp(comet, 1.0, ring_seal(progress))
}

/// Travelling glimmer multiplier at `dist`, in `0..=1`.
///
/// `wave_phase` is the pill's internal waveform phase, so the outline shimmers
/// in sync with the sine waves inside it.
pub fn ring_glimmer(dist: f64, total_len: f64, wave_phase: f64, progress: f64) -> f64 {
    let cycle = dist / total_len.max(1.0) * std::f64::consts::TAU * RING_GLIMMER_CYCLES;
    let wave = 0.5 + 0.5 * (cycle - wave_phase * RING_GLIMMER_SPEED).sin();
    let depth = RING_GLIMMER_DEPTH * lerp(0.55, 1.0, ring_seal(progress));
    1.0 - depth + depth * wave
}

/// How far the comet head has dissolved, in `0..=1`.
///
/// Driven by `RING_HEAD_FADE_FROM`, but never lags the seal: once the ring has
/// closed into a uniform outline the head must already be gone, or it would
/// sit as a bright lump on the seam.
fn ring_head_dissolve(progress: f64) -> f64 {
    ring_seal(progress).max(smootherstep(
        (progress - RING_HEAD_FADE_FROM) / (1.0 - RING_HEAD_FADE_FROM).max(1e-3),
    ))
}

/// Alpha of the comet head. Reaches 0 before completion so nothing bright is
/// left parked at the seam.
pub fn ring_head_fade(progress: f64, arm_t: f64) -> f64 {
    (1.0 - ring_head_dissolve(progress))
        * (1.0 - arm_t.clamp(0.0, 1.0))
        * (progress * 6.0).clamp(0.0, 1.0)
}

/// Radius of the comet head, which blooms outward as it dissolves so the head
/// spreads into the ring rather than simply vanishing.
pub fn ring_head_radius(progress: f64) -> f64 {
    RING_HEAD_RADIUS * (1.0 + RING_HEAD_BLOOM * ring_head_dissolve(progress))
}

/// Radius fraction and alpha falloff of one concentric head disc.
///
/// Discs are numbered `1..=steps` from the inside out (`k = steps` is the
/// outermost). Returns `(radius_frac, falloff)`: `radius_frac` grows with `k`
/// so discs stack outward from the head centre, while `falloff` shrinks with
/// `k` so brightness falls off toward the rim.
pub fn ring_head_disc(k: usize, steps: usize) -> (f64, f64) {
    let steps = steps.max(1);
    let k = k.clamp(1, steps);
    let radius_frac = k as f64 / steps as f64;
    let falloff = (1.0 - (k - 1) as f64 / steps as f64).powf(RING_HEAD_FALLOFF_EXP);
    (radius_frac, falloff)
}

// ── Long-press ring shadow ────────────────────────────────────
/// Soft dark halo behind the silver ring so it stays readable on light
/// backdrops. The renderers have no blur primitive on the render path, so the
/// halo is approximated with layered strokes over the ring path: each entry
/// is a `(stroke width, alpha)` pass. Widths grow while alphas shrink, so the
/// passes sum to a falloff that is darkest exactly under the ring and gone
/// within a few pixels; the combined alpha is kept low enough that dark
/// backdrops are unaffected.
pub const RING_SHADOW_LAYERS: &[(f64, f64)] =
    &[(2.0, 0.07), (4.0, 0.05), (6.0, 0.035), (8.0, 0.02)];

/// Per-disc alpha of the dark underlay beneath the comet head. It mirrors the
/// head's concentric-disc shading so the soft silver blob also separates from
/// a light backdrop.
pub const RING_SHADOW_HEAD_ALPHA: f64 = 0.06;

/// Guard against dividing by a zero path length when normalising `head_len`
/// against `total_len` in [`ring_head_index`]. A degenerate perimeter would
/// otherwise produce `NaN` and poison the index; the value is tiny relative to
/// any real pixel distance, so it can never shift the selected point.
pub const RING_PATH_LEN_EPSILON: f64 = 1e-9;

/// Index of the resampled perimeter point nearest `head_len`.
///
/// Shared by the comet-head disc and the shadow arc so the two can never
/// drift apart; the renderers previously repeated this placement inline.
/// Returns `0` for degenerate input (`point_count < 2`); callers must treat
/// that as "no perimeter to place a head on".
pub fn ring_head_index(head_len: f64, total_len: f64, point_count: usize) -> usize {
    if point_count < 2 {
        return 0;
    }
    // Degenerate perimeter: there is no meaningful position along the ring,
    // so clamp to the first interior point instead of letting
    // head_len / total_len explode (the epsilon guard alone would produce a
    // huge fraction and clamp to the last point, which is the opposite end).
    if total_len <= RING_PATH_LEN_EPSILON {
        return 1;
    }
    let frac = head_len / total_len;
    ((frac * (point_count - 1) as f64).round() as usize).clamp(1, point_count - 1)
}

/// One concentric disc of the comet head, or of the dark underlay beneath it.
///
/// Positions and alphas are final: a renderer fills a circle per disc and adds
/// nothing of its own but the colour.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RingHeadDisc {
    pub cx: f64,
    pub cy: f64,
    pub radius: f64,
    pub alpha: f64,
}

/// Top-left corner and size of the pill window content, in the platform's
/// own drawing space.
#[derive(Debug, Clone, Copy)]
pub struct PillRect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl PillRect {
    pub fn new(x: f64, y: f64, w: f64, h: f64) -> Self {
        Self { x, y, w, h }
    }
}

/// Everything a renderer needs to paint one frame of the long-press ring,
/// resolved from the ring state before any platform drawing call.
///
/// The three renderers used to compute this identically and then diverge only
/// in the drawing primitives, so the computation lives here and the crates
/// keep just the stroking. `None` from [`RingPaint::resolve`] means the ring
/// is fully faded and nothing should be painted this frame.
#[derive(Debug, Clone)]
pub struct RingPaint {
    /// Master opacity for the outline layers.
    pub alpha: f64,
    /// True while the arm-confirmation halo is still expanding.
    pub pulsing: f64,
    /// Sweep progress, 0..=1.
    pub progress: f64,
    /// The outline rectangle, already inset and drifted outward.
    pub ox: f64,
    pub oy: f64,
    pub ow: f64,
    pub oh: f64,
    /// Corner radius of the outline rectangle.
    pub r: f64,
    /// The traced perimeter and its cumulative arc lengths.
    pub path: Vec<(f64, f64)>,
    pub distances: Vec<f64>,
    pub total_len: f64,
    /// How far along the perimeter the comet has travelled.
    pub head_len: f64,
    /// Phase driving the travelling glimmer.
    pub wave_phase: f64,
    /// Arm ramp, 0..=1.
    pub arm_t: f64,
}

/// Per-frame inputs the ring geometry needs from a platform's pill state.
#[derive(Debug, Clone, Copy)]
pub struct RingPaintInput<'a> {
    /// Ring opacity and locate state, read through the host's `RingHost`.
    pub ring: &'a RingState,
    /// True when the outline must keep its geometry while it fades. A locate
    /// replay under reduced motion still fades out, but nothing may move.
    pub static_outline: bool,
    pub dragging: bool,
    pub long_press_active: bool,
    pub long_press_elapsed: f64,
    pub inflate: f64,
    pub wave_phase: f64,
    /// Top-left corner and size of the pill itself.
    pub pill_x: f64,
    pub pill_y: f64,
    pub pill_w: f64,
    pub pill_h: f64,
    /// Corner radius of the pill, before the outline inset is added.
    pub pill_radius: f64,
    pub hold_delay: f64,
    pub hold_duration: f64,
    /// Optional already-transformed body for a non-affine ring frame.
    pub body: Option<&'a boundary::BodyPlan>,
}

/// Body silhouette and the geometry needed to reproduce the ring's start and
/// distance from it. Borrowed for a single frame, never stored in ring state.
struct RingAttachment<'a> {
    outline: &'a contour::Contour,
    angle: f64,
    outset: f64,
}

impl<'a> RingAttachment<'a> {
    fn new(body: &'a boundary::BodyPlan, outset: f64) -> Option<Self> {
        let angle = (-body.height / 2.0).atan2(body.radius - body.width / 2.0);
        if !outset.is_finite()
            || outset < 0.0
            || !angle.is_finite()
            || body.outline.points().len() < 3
        {
            return None;
        }
        Some(Self {
            outline: &body.outline,
            angle,
            outset,
        })
    }
}

impl RingPaint {
    /// Resolve one frame, or `None` when the ring is invisible and not pulsing.
    pub fn resolve(input: &RingPaintInput<'_>) -> Option<Self> {
        let alpha = input.ring.alpha();
        let pulsing = if pulse_is_running(input.ring.arm_pulse()) {
            pulse_progress(input.ring.arm_pulse())
        } else {
            0.0
        };
        if alpha <= 0.0 && pulsing <= 0.0 {
            return None;
        }

        let progress = if input.dragging {
            1.0
        } else if input.long_press_active {
            hold_progress(
                input.long_press_elapsed,
                input.hold_delay,
                input.hold_duration,
            )
        } else {
            input.ring.release_progress()
        };

        let drift = if input.dragging || input.long_press_active || input.static_outline {
            0.0
        } else {
            ring_release_drift(input.ring.release_elapsed())
        };
        let inset = 2.0 + drift;
        let ox = input.pill_x - inset;
        let oy = input.pill_y - inset;
        let ow = input.pill_w + inset * 2.0;
        let oh = input.pill_h + inset * 2.0;
        let r = (input.pill_radius + inset).min(oh / 2.0);

        let RingBuffers {
            mut path,
            mut distances,
        } = std::mem::take(&mut *input.ring.paint_buffers.borrow_mut());
        let attachment = input.body.and_then(|body| RingAttachment::new(body, inset));
        if let Some(attached) = attachment {
            attached
                .outline
                .write_outset_path(attached.outset, attached.angle, &mut path);
        } else {
            path.clear();
            let (radius, steps) =
                rounded_perimeter_parameters(ow, oh, r, RoundedRectArcSteps::Auto);
            path.reserve(steps * 4 + 5);
            visit_rounded_perimeter(ox, oy, ow, oh, radius, steps, |point| path.push(point));
        }
        let total_len = write_path_distances(&path, &mut distances);
        let head_len = total_len * progress.clamp(0.0, 1.0);

        Some(Self {
            alpha,
            pulsing,
            progress,
            ox,
            oy,
            ow,
            oh,
            r,
            path,
            distances,
            total_len,
            head_len,
            // A static outline must not shimmer: the glimmer term reads this
            // phase, so pinning it keeps every frame's segment alpha identical
            // while the outline holds still and fades.
            wave_phase: if input.static_outline {
                0.0
            } else {
                input.wave_phase
            },
            arm_t: input.ring.arm_t(),
        })
    }

    /// One halo ring of the arm pulse: its perimeter, stroke width and alpha.
    ///
    /// `delay` selects the leading halo (`0.0`) or the trailing echo
    /// ([`RING_PULSE_ECHO_DELAY`]); the echo is half strength.
    pub fn pulse_halo(&self, delay: f64) -> Option<RingHalo> {
        self.pulse_halo_attached(delay, None)
    }

    fn pulse_parameters(&self, delay: f64) -> Option<(f64, f64, f64)> {
        let tt = ((self.pulsing - delay) / (1.0 - delay)).clamp(0.0, 1.0);
        if tt <= 0.0 {
            return None;
        }
        let eased = ease_out_cubic(tt);
        let echo = if delay > 0.0 { 0.5 } else { 1.0 };
        Some((
            RING_PULSE_SPREAD * eased,
            2.2 + (0.5 - 2.2) * eased,
            RING_PULSE_ALPHA * (1.0 - eased).powf(1.8) * echo,
        ))
    }

    fn visit_halo_path(
        &self,
        spread: f64,
        attachment: Option<&RingAttachment<'_>>,
        visit: impl FnMut((f64, f64)),
    ) {
        if let Some(attached) = attachment {
            attached
                .outline
                .visit_outset_path(attached.outset + spread, attached.angle, visit);
        } else {
            let (x, y) = (self.ox - spread, self.oy - spread);
            let (w, h) = (self.ow + spread * 2.0, self.oh + spread * 2.0);
            let (radius, steps) =
                rounded_perimeter_parameters(w, h, self.r + spread, RoundedRectArcSteps::Auto);
            visit_rounded_perimeter(x, y, w, h, radius, steps, visit);
        }
    }

    fn pulse_halo_attached(
        &self,
        delay: f64,
        attachment: Option<&RingAttachment<'_>>,
    ) -> Option<RingHalo> {
        let (spread, width, alpha) = self.pulse_parameters(delay)?;
        let capacity = if attachment.is_some() {
            contour::CONTOUR_SAMPLES + 2
        } else {
            let (_, steps) = rounded_perimeter_parameters(
                self.ow + spread * 2.0,
                self.oh + spread * 2.0,
                self.r + spread,
                RoundedRectArcSteps::Auto,
            );
            steps * 4 + 5
        };
        let mut path = Vec::with_capacity(capacity);
        self.visit_halo_path(spread, attachment, |point| path.push(point));
        Some(RingHalo { path, width, alpha })
    }
}

/// The drawing primitives the shared ring painter needs from a backend.
///
/// The ring's layer order, the per-segment comet shading and the pulse halos
/// used to be reimplemented per platform and drifted; the loop now lives in
/// [`paint_ring`] and each backend only supplies these primitives.
pub trait RingPainter {
    /// Use round line caps for every stroke that follows, so the arc and the
    /// track end the same way on every platform.
    fn set_round_caps(&mut self);
    /// Start a stroked path in `rgba` at `width`.
    fn begin_stroke(&mut self, rgba: [f64; 4], width: f64);
    fn move_to(&mut self, x: f64, y: f64);
    fn line_to(&mut self, x: f64, y: f64);
    fn stroke(&mut self);
    /// Fill a circle in `rgba`.
    fn fill_circle(&mut self, cx: f64, cy: f64, radius: f64, rgba: [f64; 4]);
    /// Paint many segments that each carry their own colour and width.
    ///
    /// Takes an iterator so the shared painter never has to materialise the
    /// shaded segments in a buffer of its own.
    fn shaded_segments<I: Iterator<Item = RingSegment>>(&mut self, segments: I);
}

/// One per-segment comet piece, already shaded by the shared envelope.
#[derive(Debug, Clone, Copy)]
pub struct RingSegment {
    pub x1: f64,
    pub y1: f64,
    pub x2: f64,
    pub y2: f64,
    pub rgba: [f64; 4],
    pub width: f64,
}

/// Paints one resolved ring frame through a backend's primitives.
///
/// `points` is the caller's reusable resample buffer, filled here. `outline`
/// is the ring colour; the shadow and underlay layers are always black.
pub fn paint_ring<P: RingPainter>(
    painter: &mut P,
    plan: &RingPaint,
    points: &mut Vec<(f64, f64, f64)>,
    outline: (f64, f64, f64),
) {
    paint_ring_attached(painter, plan, points, outline, None);
}

fn paint_ring_attached<P: RingPainter>(
    painter: &mut P,
    plan: &RingPaint,
    points: &mut Vec<(f64, f64, f64)>,
    outline: (f64, f64, f64),
    attachment: Option<&RingAttachment<'_>>,
) {
    if plan.alpha > 0.0 {
        paint_outline(painter, &plan.path, outline, 0.085 * plan.alpha, 1.0);
    }

    if plan.alpha > 0.0 && plan.head_len > 0.0 {
        paint_comet(painter, plan, points, outline);
    }

    if plan.pulsing > 0.0 {
        for delay in [0.0, RING_PULSE_ECHO_DELAY] {
            if let Some((spread, width, alpha)) = plan.pulse_parameters(delay) {
                let mut started = false;
                plan.visit_halo_path(spread, attachment, |(x, y)| {
                    if !started {
                        painter.begin_stroke([outline.0, outline.1, outline.2, alpha], width);
                        painter.move_to(x, y);
                        started = true;
                    } else {
                        painter.line_to(x, y);
                    }
                });
                if started {
                    painter.stroke();
                }
            }
        }
    }
}

/// Strokes a whole path once in `rgba` at `width`.
fn paint_outline<P: RingPainter>(
    painter: &mut P,
    path: &[(f64, f64)],
    outline: (f64, f64, f64),
    alpha: f64,
    width: f64,
) {
    let Some(first) = path.first() else {
        return;
    };
    painter.begin_stroke([outline.0, outline.1, outline.2, alpha], width);
    painter.move_to(first.0, first.1);
    for p in &path[1..] {
        painter.line_to(p.0, p.1);
    }
    painter.stroke();
}

/// Paints the travelling comet: shadow halos, dark underlay discs, the shaded
/// core segments, and the silver head.
fn paint_comet<P: RingPainter>(
    painter: &mut P,
    plan: &RingPaint,
    points: &mut Vec<(f64, f64, f64)>,
    outline: (f64, f64, f64),
) {
    resample_perimeter(
        &plan.path,
        &plan.distances,
        plan.total_len,
        RING_SEGMENT_PX,
        points,
    );
    let Some(layers) = RingLayers::new(
        points,
        plan.head_len,
        plan.total_len,
        plan.progress,
        plan.arm_t,
        plan.alpha,
    ) else {
        return;
    };

    for (width, layer_alpha) in layers.shadow_passes() {
        painter.begin_stroke([0.0, 0.0, 0.0, layer_alpha], width);
        painter.move_to(points[0].0, points[0].1);
        for p in &points[1..=layers.head_index] {
            painter.line_to(p.0, p.1);
        }
        painter.stroke();
    }

    for disc in layers.underlay_discs() {
        painter.fill_circle(disc.cx, disc.cy, disc.radius, [0.0, 0.0, 0.0, disc.alpha]);
    }

    painter.shaded_segments(comet_segments(points, plan, outline));

    for disc in layers.head_discs() {
        painter.fill_circle(
            disc.cx,
            disc.cy,
            disc.radius,
            [outline.0, outline.1, outline.2, disc.alpha],
        );
    }
}

/// Shades each resampled point up to the comet head, dropping segments too
/// faint to see.
fn comet_segments<'a>(
    points: &'a [(f64, f64, f64)],
    plan: &'a RingPaint,
    outline: (f64, f64, f64),
) -> impl Iterator<Item = RingSegment> + 'a {
    let lift = 1.0 + RING_ARM_LIFT * plan.arm_t;
    points
        .windows(2)
        .take_while(move |w| w[1].2 <= plan.head_len)
        .filter_map(move |w| {
            let (x1, y1, _) = w[0];
            let (x2, y2, d) = w[1];
            let env = ring_envelope(d, plan.head_len, plan.progress, plan.total_len);
            let glim = ring_glimmer(d, plan.total_len, plan.wave_phase, plan.progress);
            let a = (env * glim * lift).clamp(0.0, 1.0) * plan.alpha;
            (a >= RING_SEGMENT_ALPHA_CUTOFF).then_some(RingSegment {
                x1,
                y1,
                x2,
                y2,
                rgba: [outline.0, outline.1, outline.2, a],
                width: RING_CORE_WIDTH + RING_WIDTH_SWELL * env * (1.0 - 0.35 * plan.arm_t),
            })
        })
}

/// Resolve and paint one frame of the ring in a single call.
///
/// This is the whole per-frame entry point a platform renderer needs: it
/// resolves the geometry from the host's own state, then hands it to
/// [`paint_ring`]. The pill corner radius and hold ramp come from the shared
/// pill geometry, so a renderer only passes the rectangle and its buffers.
/// Returns `false` when the ring is invisible this frame.
pub fn paint_ring_frame<P: RingPainter, H: RingHost + ?Sized>(
    painter: &mut P,
    host: &H,
    pill: PillRect,
    outline: (f64, f64, f64),
) -> bool {
    let inflate = host.inflate();
    let radius = pill_radius(pill.w, pill.h, inflate);
    let Some(plan) = host.ring_paint(
        pill,
        radius,
        LONG_PRESS_HOLD_DELAY,
        LONG_PRESS_DURATION,
        None,
    ) else {
        return false;
    };
    let mut points = host.ring_points().borrow_mut();
    paint_ring(painter, &plan, &mut points, outline);
    host.ring().recycle_paint_buffers(plan);
    true
}

/// Paint a ring around the already-transformed body contour, including its
/// travelling head and both pulse halos. Use the ordinary [`paint_ring_frame`]
/// for rest/box-only frames to preserve the existing resting appearance.
pub fn paint_ring_frame_on_body<P: RingPainter, H: RingHost + ?Sized>(
    painter: &mut P,
    host: &H,
    pill: PillRect,
    body: &boundary::BodyPlan,
    outline: (f64, f64, f64),
) -> bool {
    let radius = pill_radius(pill.w, pill.h, host.inflate());
    let Some(plan) = host.ring_paint(
        pill,
        radius,
        LONG_PRESS_HOLD_DELAY,
        LONG_PRESS_DURATION,
        Some(body),
    ) else {
        return false;
    };
    let attachment = RingAttachment::new(body, pill.x - plan.ox);
    let mut points = host.ring_points().borrow_mut();
    paint_ring_attached(painter, &plan, &mut points, outline, attachment.as_ref());
    host.ring().recycle_paint_buffers(plan);
    true
}

/// Corner radius of the pill for a given inflate factor.
pub fn pill_radius(pill_w: f64, pill_h: f64, inflate: f64) -> f64 {
    let cap = EXPANDED_RADIUS * (1.0 + inflate * DRAG_INFLATE_SCALE);
    (pill_w.min(pill_h) * 0.5).min(cap)
}

/// Implements [`RingPainter`] for a cairo-style context wrapper.
///
/// GTK and macOS both drive a context with the same `move_to`/`line_to`/
/// `arc`/`fill`/`stroke` surface, so the adapter is written once here and
/// instantiated per backend. The wrapper must expose the context as field
/// `0`; Cairo's `Result`-returning `stroke`/`fill` are discarded uniformly.
#[macro_export]
macro_rules! impl_cairo_ring_painter {
    ($ty:ty, $tau:expr, |$cr:ident| $cap:expr) => {
        impl $crate::RingPainter for $ty {
            fn set_round_caps(&mut self) {
                let $cr = &self.0;
                $cap;
            }

            fn begin_stroke(&mut self, rgba: [f64; 4], width: f64) {
                self.0.set_line_width(width);
                self.0.set_source_rgba(rgba[0], rgba[1], rgba[2], rgba[3]);
                self.0.new_sub_path();
            }

            fn move_to(&mut self, x: f64, y: f64) {
                self.0.move_to(x, y);
            }

            fn line_to(&mut self, x: f64, y: f64) {
                self.0.line_to(x, y);
            }

            fn stroke(&mut self) {
                let _ = self.0.stroke();
            }

            fn fill_circle(&mut self, cx: f64, cy: f64, radius: f64, rgba: [f64; 4]) {
                self.0.set_source_rgba(rgba[0], rgba[1], rgba[2], rgba[3]);
                self.0.new_sub_path();
                self.0.arc(cx, cy, radius, 0.0, $tau);
                let _ = self.0.fill();
            }

            fn shaded_segments<I: Iterator<Item = $crate::RingSegment>>(&mut self, segments: I) {
                for s in segments {
                    self.0.set_line_width(s.width);
                    self.0
                        .set_source_rgba(s.rgba[0], s.rgba[1], s.rgba[2], s.rgba[3]);
                    self.0.move_to(s.x1, s.y1);
                    self.0.line_to(s.x2, s.y2);
                    let _ = self.0.stroke();
                }
            }
        }
    };
}

/// One expanding halo of the arm-confirmation pulse.
#[derive(Debug, Clone)]
pub struct RingHalo {
    pub path: Vec<(f64, f64)>,
    pub width: f64,
    pub alpha: f64,
}

/// The shadow and head layers of one ring frame, resolved once from the
/// resampled perimeter.
///
/// The three renderers differ only in which primitives they call — Core
/// Graphics strokes, Cairo strokes, Direct2D geometries. Everything *before*
/// the primitive (where the head sits, how many shadow passes to make, each
/// disc's radius and alpha, and which layers are too faint to bother with) is
/// identical, so it lives here: a platform can no longer drift by forgetting a
/// pass, ordering the discs the other way, or applying `ring_alpha` twice.
///
/// The comet body is deliberately NOT part of this: its per-segment shading is
/// already driven by [`ring_envelope`] / [`ring_glimmer`], and it needs a
/// different primitive per backend (batched lines on Windows, immediate
/// strokes elsewhere).
#[derive(Debug, Clone, Copy)]
pub struct RingLayers {
    /// Index of the comet head in the resampled buffer. The shadow arc is
    /// `points[..=head_index]`, i.e. the perimeter the comet has covered.
    pub head_index: usize,
    /// Head centre, taken from the resampled point at `head_index`.
    pub head_x: f64,
    pub head_y: f64,
    /// Head radius for this frame, already bloomed by [`ring_head_radius`].
    pub head_radius: f64,
    /// Peak alpha of the dark underlay discs, before per-disc falloff.
    pub underlay_peak_alpha: f64,
    /// Peak alpha of the silver head discs, before per-disc falloff.
    pub head_peak_alpha: f64,
    /// Master ring alpha, already folded into the peaks above and into
    /// [`RingLayers::shadow_passes`].
    ring_alpha: f64,
}

impl RingLayers {
    /// Resolve the layers for one frame, or `None` when there is nothing to
    /// paint: a degenerate buffer (`points.len() < 2`), a fully faded ring, or
    /// a comet that has not started travelling yet.
    ///
    /// `points` are the `(x, y, dist)` triples from [`resample_perimeter`].
    pub fn new(
        points: &[(f64, f64, f64)],
        head_len: f64,
        total_len: f64,
        progress: f64,
        arm_t: f64,
        ring_alpha: f64,
    ) -> Option<Self> {
        if points.len() < 2 || ring_alpha <= 0.0 || head_len <= 0.0 {
            return None;
        }
        let head_index = ring_head_index(head_len, total_len, points.len());
        let (head_x, head_y, _) = points[head_index];
        let head_fade = ring_head_fade(progress, arm_t);
        Some(Self {
            head_index,
            head_x,
            head_y,
            head_radius: ring_head_radius(progress),
            underlay_peak_alpha: RING_SHADOW_HEAD_ALPHA * head_fade * ring_alpha,
            head_peak_alpha: RING_HEAD_ALPHA * head_fade * ring_alpha,
            ring_alpha,
        })
    }

    /// `(stroke width, alpha)` for each halo pass over `points[..=head_index]`,
    /// with the master ring alpha already applied. Narrowest and darkest pass
    /// first; since every pass paints the same black, source-over compositing
    /// is order-independent here — what matters is that a renderer makes all
    /// of them.
    pub fn shadow_passes(&self) -> impl Iterator<Item = (f64, f64)> {
        let ring_alpha = self.ring_alpha;
        RING_SHADOW_LAYERS
            .iter()
            .map(move |&(width, layer_alpha)| (width, layer_alpha * ring_alpha))
    }

    /// Dark discs painted under the head, so the soft silver blob separates
    /// from a light backdrop. Empty when the head is too faint to matter.
    pub fn underlay_discs(&self) -> impl Iterator<Item = RingHeadDisc> {
        self.discs(self.underlay_peak_alpha)
    }

    /// The silver head itself, as concentric discs approximating a radial
    /// falloff. Empty when the head has dissolved.
    pub fn head_discs(&self) -> impl Iterator<Item = RingHeadDisc> {
        self.discs(self.head_peak_alpha)
    }

    /// Discs for one stack, outermost first so the brighter inner discs are
    /// painted over the dimmer outer ones.
    fn discs(&self, peak_alpha: f64) -> impl Iterator<Item = RingHeadDisc> {
        // An empty range is how "too faint to draw" is expressed, so the
        // decision stays here instead of being re-derived by every renderer.
        let steps = if peak_alpha > RING_HEAD_FADE_CUTOFF {
            RING_HEAD_STEPS
        } else {
            0
        };
        let (cx, cy, head_radius) = (self.head_x, self.head_y, self.head_radius);
        (1..=steps).rev().map(move |k| {
            let (radius_frac, falloff) = ring_head_disc(k, steps);
            RingHeadDisc {
                cx,
                cy,
                radius: head_radius * radius_frac,
                alpha: peak_alpha * falloff * RING_HEAD_DISC_ALPHA_SCALE,
            }
        })
    }
}

/// Whether this frame's gesture may show the drag affordance.
///
/// Physical press alone never opens it: the hold must first pass
/// [`LONG_PRESS_HOLD_DELAY`], the same threshold the outline waits behind, so
/// an ordinary click cannot start the drag-label crossfade that used to flash
/// "Drag To Move" on every press and reverse on release. Arming the drag
/// ([`LONG_PRESS_DURATION`]) still sets `dragging`, which opens it outright.
#[must_use]
pub const fn drag_affordance_active(
    dragging: bool,
    long_press_active: bool,
    long_press_elapsed: f64,
) -> bool {
    dragging || (long_press_active && long_press_elapsed > LONG_PRESS_HOLD_DELAY)
}

/// Inflate target for the current gesture state.
///
/// Inflation begins partway through the hold (`INFLATE_PRE_AT`) so the pill is
/// already growing while the ring fills; arming then continues that motion
/// instead of starting a new one.
pub fn inflate_target(progress: f64, held: bool, dragging: bool) -> f64 {
    if dragging {
        return 1.0;
    }
    if !held {
        return 0.0;
    }
    let t = smootherstep((progress - INFLATE_PRE_AT) / (1.0 - INFLATE_PRE_AT).max(1e-3));
    t * INFLATE_PRE_AMOUNT
}

/// Scale reduction for the press anticipation dip. Decays quickly and is
/// suppressed once the pill starts inflating.
pub fn press_dip(press_elapsed: f64, inflate: f64) -> f64 {
    if press_elapsed < 0.0 {
        return 0.0;
    }
    let decay = (-press_elapsed / PRESS_DIP_DECAY).exp();
    PRESS_DIP * decay * (1.0 - (inflate * 2.0).clamp(0.0, 1.0))
}

/// The compression an ordinary click paints, and the restore after it.
///
/// This answers the physical pointer, not the long press. The gesture flags
/// flip off when a movement cancels the hold and reset when the button comes
/// up, so driving the dip from [`RingGesture::long_press_active`] popped the
/// pill back to full size in the middle of a press and snapped the scale on
/// release instead of easing it. `PressFeedback` keeps one clock: it restarts
/// on the frame the pointer goes down, keeps the [`press_dip`] curve while the
/// button is held (a cancelled hold leaves it alone), and keeps decaying after
/// release, so the restore is the tail of the curve the press began on.
///
/// One field per platform state, owned here like [`RingState`], ticked once a
/// frame from [`RingHost::tick_hold_and_ring`].
#[derive(Debug, Clone)]
pub struct PressFeedback {
    /// Seconds since the current press began; infinite while at rest, so a
    /// pill that has never been pressed reads as fully released.
    elapsed: Cell<f64>,
    /// The pointer state of the previous frame, which is what makes the
    /// restart an edge and not a level.
    pointer_was_down: Cell<bool>,
    /// A press the pointer handlers saw between frames, so the next tick
    /// restarts even when the pointer never reads as up at a boundary.
    pressed_between_frames: Cell<bool>,
}

impl PressFeedback {
    /// The clock at rest: no press has happened, nothing is compressed.
    #[must_use]
    pub fn new() -> Self {
        Self {
            elapsed: Cell::new(f64::INFINITY),
            pointer_was_down: Cell::new(false),
            pressed_between_frames: Cell::new(false),
        }
    }

    /// Latch a press the handlers observed between frame ticks.
    ///
    /// The tick only samples the pointer's level at frame boundaries, so a
    /// release and a second press inside one frame would otherwise leave
    /// `pointer_down` true across the boundary and skip the restart the
    /// second press earned.
    pub fn record_press(&self) {
        self.pressed_between_frames.set(true);
    }

    /// Advance the press clock by one frame.
    ///
    /// The restart is edge-triggered on the pointer so a press that begins
    /// between frames still opens at the top of the curve, the handlers'
    /// [`PressFeedback::record_press`] latch covers a release and re-press
    /// that both land inside one frame, and the decay runs on every frame
    /// after that -- pressed or released -- because a restore that stops at
    /// the release frame is the snap this state exists to avoid.
    pub fn tick(&self, pointer_down: bool, delta_seconds: f64) {
        if (pointer_down && !self.pointer_was_down.get()) || self.pressed_between_frames.get() {
            self.elapsed.set(0.0);
        }
        self.pressed_between_frames.set(false);
        self.pointer_was_down.set(pointer_down);
        if delta_seconds > 0.0 {
            self.elapsed.set(self.elapsed.get() + delta_seconds);
        }
    }

    /// How far the body is compressed this frame, `0.0` at rest.
    ///
    /// `inflate` suppresses the dip exactly as before: an inflated pill is
    /// already answering the drag, and the two movements must not stack.
    #[must_use]
    pub fn dip(&self, inflate: f64) -> f64 {
        press_dip(self.elapsed.get(), inflate)
    }
}

impl Default for PressFeedback {
    fn default() -> Self {
        Self::new()
    }
}

/// Once the press/drag ends, the long-press outline lingers only this long.
/// While the gesture is held the outline is pinned at full alpha — it must
/// never fade while the pill is still pressed and inflated.
pub const LONG_PRESS_RING_FADE: f64 = 0.5;

/// Master ring alpha.
///
/// Rises with an exponential ease so the outline appears to arrive instantly,
/// and leaves on an accelerating curve — exits should be quicker than entrances.
/// `hold_elapsed` is time since the press began; `release_elapsed` is time
/// since it ended.
pub fn ring_alpha(held: bool, hold_elapsed: f64, release_elapsed: f64, hold_delay: f64) -> f64 {
    if held {
        return ease_out_expo((hold_elapsed - hold_delay) / RING_ALPHA_RISE);
    }
    let t = (release_elapsed / LONG_PRESS_RING_FADE).clamp(0.0, 1.0);
    if t >= 1.0 {
        0.0
    } else {
        1.0 - t * t
    }
}

/// Outward drift of the ring while it fades after release, in pixels.
pub fn ring_release_drift(release_elapsed: f64) -> f64 {
    RING_RELEASE_DRIFT * ease_out_cubic(release_elapsed / LONG_PRESS_RING_FADE)
}

/// Whether the outline must hold its geometry while it fades.
///
/// Only a locate replay under reduced motion qualifies. The replay is
/// decorative, so the fade stays and the expansion does not. A pointer release
/// keeps its drift, because that movement is the affordance the person just
/// made.
pub const fn ring_outline_is_static(locate_active: bool, reduced_motion: bool) -> bool {
    locate_active && reduced_motion
}

/// The pill must be at least this expanded before the style tooltip appears,
/// so the tooltip never floats above a still-collapsing pill.
pub const STYLE_TOOLTIP_EXPAND_T: f64 = 0.3;

/// Visibility rule for the dictation style tooltip, the style selector that
/// floats above the pill.
///
/// The tooltip is hover-revealed: the pointer on the pill shows it (so the
/// chevrons stay clickable mid-take) and the pointer leaving fades it out.
/// Paused keeps it hidden even on hover, leaving the pause/resume controls
/// free of it.
///
/// Hover alone cannot decide take-start: a take that begins under a parked
/// pointer would keep the tooltip open for the whole take. That timing lives
/// in [`StyleTooltipGate`], which forces the fade when a take starts and
/// re-arms hover-reveal once the pointer has actually left the pill.
pub fn style_tooltip_visible(
    assistant_active: bool,
    style_count: u32,
    paused: bool,
    hovered: bool,
    expand_t: f64,
) -> bool {
    !assistant_active && style_count > 1 && !paused && hovered && expand_t > STYLE_TOOLTIP_EXPAND_T
}

/// Spring target (0.0 or 1.0) for the style tooltip, combining the pure
/// visibility rule with the take-start gate.
pub fn style_tooltip_target(
    gate: &StyleTooltipGate,
    assistant_active: bool,
    style_count: u32,
    paused: bool,
    hovered: bool,
    expand_t: f64,
) -> f64 {
    // The gate must be evaluated first: is_suppressed() is what releases the
    // latch on pointer-leave, so hiding it behind the pure rule's
    // short-circuit would leave the latch set whenever the tooltip is
    // ineligible for any other reason (single style, assistant panel,
    // collapsed pill) and the tooltip would stay hidden on the next hover
    // entry in the same take.
    if !gate.is_suppressed(hovered)
        && style_tooltip_visible(assistant_active, style_count, paused, hovered, expand_t)
    {
        1.0
    } else {
        0.0
    }
}

/// A scoped dismissal must not clear a toast that replaced its action token.
pub fn toast_dismiss_matches(
    expected_action: Option<&str>,
    current_action: Option<&str>,
    expected_safety_owner: Option<&str>,
    current_safety_owner: Option<&str>,
) -> bool {
    expected_action.is_none_or(|expected| current_action == Some(expected))
        && expected_safety_owner.is_none_or(|expected| current_safety_owner == Some(expected))
}

/// Spring target (0.0 or 1.0) for the flash banner (the native pill toast,
/// e.g. the retranscribing banner).
///
/// The banner and the style tooltip share the strip above the pill, so one
/// must yield. A plain informational banner yields to a revealed tooltip:
/// hovering the pill swaps the banner for the style selector without cancelling
/// the banner, which returns once the pointer leaves and it has not expired.
/// A banner that keeps the strip holds it instead. A toast with an action
/// button (for example the cancel-dictation confirm) keeps it because it is an
/// interactive prompt, and a terminal outcome keeps it because it is the only
/// report of whether the take was kept and must not expire unseen behind a
/// hover.
pub fn flash_banner_target(flash_visible: bool, keeps_strip: bool, tooltip_revealed: bool) -> f64 {
    if flash_visible && (keeps_strip || !tooltip_revealed) {
        1.0
    } else {
        0.0
    }
}

/// The banner state every pill advances each frame: the dismiss timer that
/// clears it, and the spring that fades it in and out.
pub struct FlashTick<'a> {
    pub visible: &'a Cell<bool>,
    pub timer: &'a Cell<f64>,
    pub t: &'a Cell<f64>,
    pub velocity: &'a Cell<f64>,
    pub action: &'a RefCell<Option<String>>,
    pub action_label: &'a RefCell<Option<String>>,
    pub reject_action: &'a RefCell<Option<String>>,
    pub reject_action_label: &'a RefCell<Option<String>>,
    pub tooltip_revealed: bool,
    pub stiffness: f64,
}

/// Advances the banner timer and its fade spring for one frame.
pub fn tick_flash(flash: &FlashTick<'_>, delta_seconds: f64) {
    if flash.visible.get() {
        let remaining = flash.timer.get() - delta_seconds;
        if remaining <= 0.0 {
            flash.visible.set(false);
            flash.timer.set(0.0);
            *flash.action.borrow_mut() = None;
            *flash.action_label.borrow_mut() = None;
            *flash.reject_action.borrow_mut() = None;
            *flash.reject_action_label.borrow_mut() = None;
        } else {
            flash.timer.set(remaining);
        }
    }
    let target = flash_banner_target(
        flash.visible.get(),
        flash.action.borrow().is_some() || flash.reject_action.borrow().is_some(),
        flash.tooltip_revealed,
    );
    spring::spring_01(
        flash.t,
        flash.velocity,
        target,
        flash.stiffness,
        delta_seconds,
    );
}

/// Whether a toast's buttons should take clicks at the given banner opacity.
///
/// A toast may carry an accept button, a reject button, or both. Each is drawn
/// from its own label, so a toast with only a reject button still paints a
/// button and registers a click region for it; hit testing that looks at the
/// accept action alone leaves that button drawn but dead. Both flags matter, so
/// the decision is shared rather than re-derived per platform and drifting
/// again.
///
/// The banner is held inert until it has mostly faded in, so a click cannot
/// fire an action for a button the user has not seen yet. A toast with no
/// buttons at all is not clickable: there is nothing to hit, and claiming
/// input would swallow clicks meant for the pill behind it.
pub const fn flash_banner_is_clickable(has_action: bool, has_reject: bool, banner_t: f64) -> bool {
    (has_action || has_reject) && banner_t >= 0.5
}

/// Latch that forces the style tooltip to fade the moment a take starts,
/// even under a pointer that never leaves the pill.
///
/// The latch holds from take-start until the pointer actually leaves the
/// pill or the take ends, so the tooltip comes back on the next hover entry
/// and the chevrons stay reachable mid-take.
#[derive(Debug, Clone, Default)]
pub struct StyleTooltipGate {
    suppressed: Cell<bool>,
}

impl StyleTooltipGate {
    /// Phase-handler hook. Recording latches the fade (a resume from Paused
    /// re-latches: the tooltip must not pop back in on resume under a parked
    /// pointer); every other phase (Idle, Loading, Paused) releases it. Paused
    /// still hides the tooltip through [`style_tooltip_visible`] either way.
    pub fn set_take_running(&self, running: bool) {
        self.suppressed.set(running);
    }

    /// Tick hook: reports whether the tooltip stays hidden. The pointer
    /// leaving the pill releases the latch, so the next hover entry
    /// reveals the tooltip again.
    pub fn is_suppressed(&self, hovered: bool) -> bool {
        if !hovered {
            self.suppressed.set(false);
        }
        self.suppressed.get()
    }
}

/// Normalised progress of the arm-confirmation pulse, in `0..=1`.
///
/// `arm_pulse` is seconds since arming, or negative when no pulse is running;
/// a retired pulse reports 1.0 so renderers treat it as finished.
pub fn pulse_progress(arm_pulse: f64) -> f64 {
    if !pulse_is_running(arm_pulse) {
        return 1.0;
    }
    (arm_pulse / RING_PULSE_DURATION).clamp(0.0, 1.0)
}

/// Resamples a perimeter polyline into evenly-spaced points, appending
/// `(x, y, distance_along_path)` triples to `out`.
///
/// Per-segment shading needs uniform arc length: on the raw path the corner
/// arcs carry most of the vertices while a long straight edge is a single
/// segment, so a gradient evaluated per segment would band badly. Writing into
/// a caller-owned buffer keeps this allocation-free on the render path.
pub fn resample_perimeter(
    path: &[(f64, f64)],
    distances: &[f64],
    total_len: f64,
    step_px: f64,
    out: &mut Vec<(f64, f64, f64)>,
) {
    out.clear();
    if path.len() < 2 || total_len <= 0.0 {
        return;
    }

    let count = ((total_len / step_px.max(0.1)).round() as usize).max(24);
    let mut seg = 1usize;
    for i in 0..=count {
        let target = (i as f64 / count as f64) * total_len;
        while seg < distances.len() - 1 && distances[seg] < target {
            seg += 1;
        }
        let d0 = distances[seg - 1];
        let d1 = distances[seg];
        let k = if d1 > d0 {
            (target - d0) / (d1 - d0)
        } else {
            0.0
        };
        let (x0, y0) = path[seg - 1];
        let (x1, y1) = path[seg];
        out.push((x0 + (x1 - x0) * k, y0 + (y1 - y0) * k, target));
    }
}

/// One frame of ring bookkeeping, shared by all three platform renderers so
/// their timing cannot drift apart.
///
/// Inputs are the raw gesture facts; outputs are the animated values the
/// renderer reads. `held` means the ring should be lit — the long press is past
/// its delay, or a drag is underway.
#[derive(Debug, Clone, Copy)]
pub struct RingTick {
    pub held: bool,
    pub dragging: bool,
    pub progress: f64,
    pub delta_seconds: f64,
}

/// Mutable ring animation values advanced by [`advance_ring`].
///
/// [`Default`] is hand-written: two fields use non-zero sentinels, so a derived
/// all-zeroes default would mean "a pulse is running" and "the button was
/// released this instant", painting a phantom ring on the very first frame.
#[derive(Debug, Clone, Copy)]
pub struct RingAnim {
    pub alpha: f64,
    /// The alpha the outline had reached when the gesture was still held, so a
    /// release fades from that level instead of snapping up to a full ring.
    pub release_alpha: f64,
    pub release_progress: f64,
    pub press_elapsed: f64,
    pub release_elapsed: f64,
    pub arm_t: f64,
    /// Seconds since arming; negative when no pulse is running.
    pub arm_pulse: f64,
}

impl RingAnim {
    /// Copies every field onto a sink. The three pill crates store the ring as
    /// individual `Cell`s, so each implements [`RingSink`] once and this becomes
    /// the only place that knows the field list. A new ring field then reaches
    /// all three crates instead of three hand-written blocks.
    pub fn apply_to(self, sink: &impl RingSink) {
        sink.set_alpha(self.alpha);
        sink.set_release_alpha(self.release_alpha);
        sink.set_release_progress(self.release_progress);
        sink.set_press_elapsed(self.press_elapsed);
        sink.set_release_elapsed(self.release_elapsed);
        sink.set_arm_t(self.arm_t);
        sink.set_arm_pulse(self.arm_pulse);
    }
}

/// Write side of a ring frame, implemented by each pill crate's state struct.
pub trait RingSink {
    fn set_alpha(&self, value: f64);
    fn set_release_alpha(&self, value: f64);
    fn set_release_progress(&self, value: f64);
    fn set_press_elapsed(&self, value: f64);
    fn set_release_elapsed(&self, value: f64);
    fn set_arm_t(&self, value: f64);
    fn set_arm_pulse(&self, value: f64);
}

/// Total hold time after which a still hand arms the drag. Tuned to the
/// 350-600ms band so the gesture feels deliberate without making the user wait.
///
/// It is not a gate in front of the drag: a press that moves is a drag already
/// at [`DRAG_SLOP`], and the hold is the forgiving way in for a hand that lands
/// and stays put before pulling.
pub const LONG_PRESS_DURATION: f64 = 0.45;

/// Grace period before any long-press affordance is drawn. A normal click is
/// far shorter than this, so quick taps never flash the progress outline.
pub const LONG_PRESS_HOLD_DELAY: f64 = 0.12;

/// Distance a press may travel before it is a drag rather than a click.
///
/// Eight pixels is the slop GTK itself uses to tell its own drags from clicks,
/// and it is far more than a hand holding a mouse button still. Past it the
/// gesture is a drag on every platform, armed there and then instead of waiting
/// for [`LONG_PRESS_DURATION`]: pressing the pill and pushing it is the everyday
/// way to move it, and a hand that is still travelling at 200ms has not made a
/// mistake.
pub const DRAG_SLOP: f64 = 8.0;

/// Whether a press that started at `start` and is now at `now` has travelled far
/// enough to be a drag. Both points are in the same space, which each platform
/// picks (window coordinates), so only the distance matters here.
pub fn moved_past_drag_slop(start: (f64, f64), now: (f64, f64)) -> bool {
    let dx = now.0 - start.0;
    let dy = now.1 - start.1;
    dx * dx + dy * dy > DRAG_SLOP * DRAG_SLOP
}

/// Whether a release should run the click action for the press that ended here.
///
/// Two separate things can withdraw a click, and they are not the same test:
///
/// * the gesture armed as a drag, in which case the release is the end of a drag
///   and not a click at all; and
/// * a press that began on the pill body travelled past [`DRAG_SLOP`] but was
///   released before the frame tick that would have armed it. A fast flick can
///   begin and end between two ticks, so the tick never runs and the gesture is
///   still unarmed at release time -- but the user dragged, and firing the click
///   would run the action at the end of a gesture they do not think of as a
///   click.
///
/// Every platform had the first check and only the first, so all three could
/// fire a click at the end of a fast drag. Testing the distance as well makes
/// the release agree with the press that produced it, whichever tick it landed
/// between.
///
/// The distance test only applies when the press began on the body, which the
/// caller reports as `began_on_body`. The press origin the adapters keep is the
/// body press origin: it is written in the same branch that sets `pointer_down`,
/// and those platforms record it only for presses that started on the body. A
/// control such as Pause or the style selector is pressed outside the body and
/// never records one, so its origin still holds the previous body press or the
/// `(0, 0)` initial value. Measuring a control release from that point would
/// compare it against an unrelated press and could withdraw a click on a control
/// that never moved. A control press cannot arm a drag at all, so it has nothing
/// to withhold and the distance test is not asked of it.
///
/// `start` and `now` are the same pair [`moved_past_drag_slop`] takes, in the
/// caller's own fixed space. If a body endpoint is unknown or non-finite, the
/// distance cannot authorize a click; control presses do not need body coordinates.
pub fn release_is_a_click(
    armed_as_drag: bool,
    cancelled: bool,
    began_on_body: bool,
    start: (f64, f64),
    now: (f64, f64),
) -> bool {
    let unknown_body_point = began_on_body
        && !(start.0.is_finite() && start.1.is_finite() && now.0.is_finite() && now.1.is_finite());
    !(armed_as_drag
        || cancelled
        || unknown_body_point
        || began_on_body && moved_past_drag_slop(start, now))
}

/// What a press may do about dragging: move the pill, or only click.
///
/// Three states rather than a bool, because the release has to tell "this press
/// could have been a drag and was refused" from "this press was never a drag at
/// all". Only the first is a gesture to cancel.
///
/// A press that opens while the pill cannot be dragged -- the take is running, the
/// pill is paused, a panel owns the surface -- is *click-only*. That click is how
/// the user stops a recording or resumes a paused one, and it has to keep working:
/// a slow press spans several frame ticks, and the tick used to read "cannot drag"
/// as "cancel the gesture", so the same click stopped the take when it was quick and
/// did nothing when it was slow. Nothing was refused, because nothing was offered.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PressArm {
    /// The press began on the body while a drag was available.
    Eligible,
    /// The press began on the body, but no drag was on offer then.
    ClickOnly,
    /// The press was not on the body, so only a control can answer it.
    NotOnBody,
}

/// Whether a held press may still turn into a drag.
///
/// Answers the same way as [`refuses_the_click`] for every arm: only `Eligible` may
/// still become a drag, and `NotOnBody` cannot, for the same reason it is never refused
/// there. [`held_press_step`] is the one place that asks this question for a frame or a
/// motion event, so the three platform ticks cannot answer it differently. Asking "is a
/// drag available *now*" instead is a different question: a press that opened during a
/// take is `ClickOnly`, and if the take ends under the still hand the phase is Idle by
/// the next tick, so "available now" says yes and the hold arms a drag over a press that
/// was always going to be a click.
pub fn may_still_arm_a_drag(arm: PressArm) -> bool {
    arm == PressArm::Eligible
}

/// Whether a held press should advertise a drag with a closed-hand cursor.
/// An active drag owns the pointer; an unarmed press can promise a drag only
/// while its original offer and current ability to arm both remain valid.
pub fn held_drag_cursor(dragging: bool, pending: bool, arm: PressArm, available: bool) -> bool {
    dragging || (pending && may_still_arm_a_drag(arm) && available)
}

/// Whether a press that the tick can no longer drag is a gesture to cancel.
///
/// The tick that finds the pill undraggable used to cancel unconditionally, which
/// suppressed a click that was never a drag -- the ordinary press that stops a take.
/// The answer depends on what the press was offered, not on what the pill can do now.
pub fn refuses_the_click(arm: PressArm) -> bool {
    arm == PressArm::Eligible
}

impl Default for PressArm {
    /// The arm that cancels nothing. A state struct that derives `Default` starts
    /// here, and every press overwrites it before any release can read it.
    fn default() -> Self {
        Self::NotOnBody
    }
}

impl PressArm {
    /// What a press starting with this drag availability is.
    pub fn for_press(on_body: bool, dragging_available: bool) -> Self {
        match (on_body, dragging_available) {
            (false, _) => Self::NotOnBody,
            (true, true) => Self::Eligible,
            (true, false) => Self::ClickOnly,
        }
    }
}

/// What one frame of a held press decided, before any platform touches its state.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum HeldPressStep {
    /// No press is held, so the frame has nothing to do.
    Idle,
    /// The hold continues; `elapsed` replaces the platform's accumulated value.
    Wait { elapsed: f64 },
    /// The press becomes a drag. The caller arms its own drag.
    Arm,
    /// The press can no longer become a drag. The caller ends the hold, and
    /// `refuse_click` says whether the release must also suppress the click.
    Refuse { refuse_click: bool },
}

/// Whether a pointer excursion during a body press withdraws its click.
///
/// A press that was never offered a drag is a click, but a hand that travels
/// while holding it is asking for something the pill cannot give. The click is
/// withdrawn so the gesture does not fire on release, and it stays withdrawn if
/// the pointer returns to where it started.
pub fn excursion_withdraws_click(
    pointer_down: bool,
    began_on_body: bool,
    arm: PressArm,
    moved: bool,
) -> bool {
    pointer_down && began_on_body && arm == PressArm::ClickOnly && moved
}

/// One frame of the long-press-to-drag decision, shared by the three pills.
///
/// The inputs are what each platform can measure (whether the press is held,
/// whether a drag is on offer right now, what the press was offered when it
/// began, the accumulated hold and this frame's delta, and whether the pointer
/// has crossed the drag slop). The output is the decision, so the platforms
/// cannot answer the same gesture differently. Each caller still owns its own
/// movement measurement and its own affordance for a refused press.
///
/// A press is armed by either route: crossing the slop, which is the everyday
/// press-and-push, or completing the hold. A press that was never offered a
/// drag (`ClickOnly`) never arms by either route, because that press is the
/// click that stops or resumes a take.
pub fn held_press_step(
    active: bool,
    draggable: bool,
    arm: PressArm,
    elapsed: f64,
    dt: f64,
    moved: bool,
) -> HeldPressStep {
    if !active {
        return HeldPressStep::Idle;
    }
    if !draggable {
        return HeldPressStep::Refuse {
            refuse_click: refuses_the_click(arm),
        };
    }
    if !may_still_arm_a_drag(arm) {
        return HeldPressStep::Wait { elapsed };
    }
    let elapsed = elapsed + dt;
    if moved || elapsed >= LONG_PRESS_DURATION {
        HeldPressStep::Arm
    } else {
        HeldPressStep::Wait { elapsed }
    }
}

/// How far the long-press outline has filled, from 0 to 1.
///
/// The ramp only starts once [`LONG_PRESS_HOLD_DELAY`] has elapsed, so a quick
/// click never renders a partially filled outline, and it reaches 1.0 exactly
/// when the gesture arms at [`LONG_PRESS_DURATION`]. Each platform crate
/// carried its own copy of this wrapper before the pills shared one.
pub fn long_press_progress(elapsed: f64) -> f64 {
    hold_progress(elapsed, LONG_PRESS_HOLD_DELAY, LONG_PRESS_DURATION)
}

/// Silver-white with a very slight cool tint, so the ring reads as a neutral
/// grab affordance and stays distinct from the blue commit flash.
pub const LONG_PRESS_OUTLINE_COLOR: (f64, f64, f64) = (0.92, 0.95, 1.0);

/// The pointer and long-press flags the ring driver reads, passed in by each
/// crate so the shared driver never reaches into platform state.
#[derive(Debug, Clone, Copy, Default)]
pub struct RingGesture {
    pub pointer_down: bool,
    pub long_press_active: bool,
    pub long_press_elapsed: f64,
    pub dragging: bool,
    /// The platform's reduced-motion preference. A locate replay is a
    /// decorative sweep, so under reduced motion it shows a static outline
    /// instead of animating, matching how the long-press trigger arms a still
    /// border flash rather than deforming.
    pub reduced_motion: bool,
}

/// What a [`RingState::tick`] frame did that the platform may need to act on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RingFrame {
    /// The ring finished fading or its pulse just ended. A platform that only
    /// repaints on demand must invalidate once more, or the last painted frame
    /// lingers as a ghost.
    pub cleared: bool,
}

#[derive(Debug, Clone, Default)]
struct RingBuffers {
    path: Vec<(f64, f64)>,
    distances: Vec<f64>,
}

/// The long-press ring and the locate replay, as one shared record.
///
/// Each pill crate used to hold these eight `Cell`s itself and drive them from
/// its own copy of the tick, so the field list, the cancel rule and the locate
/// lifecycle existed three times. Owning them here means a new ring field or a
/// change to the replay reaches every platform at once.
#[derive(Debug, Clone)]
pub struct RingState {
    alpha: Cell<f64>,
    release_alpha: Cell<f64>,
    release_progress: Cell<f64>,
    press_elapsed: Cell<f64>,
    release_elapsed: Cell<f64>,
    arm_t: Cell<f64>,
    arm_pulse: Cell<f64>,
    locate_active: Cell<bool>,
    locate_elapsed: Cell<f64>,
    /// The replay was invoked from the keyboard, so it holds a complete outline
    /// instead of sweeping. `DESIGN.md` says keyboard-invoked actions never
    /// animate, and a locate is the one indication whose whole content is the
    /// outline, so it still shows, just without motion.
    locate_still: Cell<bool>,
    paint_buffers: RefCell<RingBuffers>,
}

impl Default for RingState {
    fn default() -> Self {
        let seed = RingAnim::default();
        Self {
            alpha: Cell::new(seed.alpha),
            release_alpha: Cell::new(seed.release_alpha),
            release_progress: Cell::new(seed.release_progress),
            press_elapsed: Cell::new(seed.press_elapsed),
            release_elapsed: Cell::new(seed.release_elapsed),
            arm_t: Cell::new(seed.arm_t),
            arm_pulse: Cell::new(seed.arm_pulse),
            locate_active: Cell::new(false),
            locate_elapsed: Cell::new(0.0),
            locate_still: Cell::new(false),
            paint_buffers: RefCell::new(RingBuffers::default()),
        }
    }
}

impl RingState {
    pub fn new() -> Self {
        Self::default()
    }

    fn recycle_paint_buffers(&self, plan: RingPaint) {
        let RingPaint {
            mut path,
            mut distances,
            ..
        } = plan;
        path.clear();
        distances.clear();
        // Custom hosts can return arbitrary plans. Do not retain an unbounded
        // allocation on the pill state when the native path has a fixed limit.
        const MAX_CACHED_POINTS: usize = (contour::CONTOUR_SAMPLES + 2) * 2;
        let mut buffers = self.paint_buffers.borrow_mut();
        if path.capacity() <= MAX_CACHED_POINTS && path.capacity() > buffers.path.capacity() {
            buffers.path = path;
        }
        if distances.capacity() <= MAX_CACHED_POINTS
            && distances.capacity() > buffers.distances.capacity()
        {
            buffers.distances = distances;
        }
    }

    pub fn alpha(&self) -> f64 {
        self.alpha.get()
    }

    pub fn release_progress(&self) -> f64 {
        self.release_progress.get()
    }

    pub fn release_elapsed(&self) -> f64 {
        self.release_elapsed.get()
    }

    pub fn arm_t(&self) -> f64 {
        self.arm_t.get()
    }

    pub fn arm_pulse(&self) -> f64 {
        self.arm_pulse.get()
    }

    /// True while a locate replay is in flight, so the pill stays on screen.
    pub fn locate_active(&self) -> bool {
        self.locate_active.get()
    }

    /// True while the in-flight replay holds a still outline.
    pub fn locate_still(&self) -> bool {
        self.locate_still.get()
    }

    /// Starts the arm-confirmation pulse from outside the tick.
    pub fn arm(&self) {
        self.arm_pulse.set(pulse_armed());
    }

    /// Drops every ring field back to its idle frame without touching the
    /// locate timer.
    fn reset_ring(&self) {
        RingAnim::default().apply_to(self);
    }

    /// Holds the outline complete and still, so only its opacity moves.
    ///
    /// The elapsed time starts at the end of the fill and the fade timer is
    /// restarted, because `reset_ring` seeds it at its end, which paints
    /// nothing. `locate_active` still expires, so the saved visibility resumes.
    fn hold_static_outline(&self) {
        self.locate_elapsed.set(LOCATE_FILL_SECONDS);
        self.release_progress.set(1.0);
        self.release_elapsed.set(0.0);
        self.alpha.set(1.0);
        self.release_alpha.set(1.0);
    }

    /// Begins a locate replay from a clean ring. A second trigger restarts the
    /// sweep instead of inheriting the previous fade, and a live pointer
    /// gesture wins so the replay never wipes an in-progress press.
    pub fn start_locate(&self, gesture: RingGesture) {
        self.start_locate_with(gesture, false);
    }

    /// Begins a locate replay that holds a complete outline and never sweeps.
    ///
    /// The keyboard trigger reaches this. `apps/desktop/DESIGN.md` states that
    /// keyboard-invoked actions never animate, and a locate is an explicit
    /// request whose whole content is the outline, so the outline appears
    /// complete, holds at full opacity, and clears when its window ends. The
    /// pointer long-press keeps its sweep and its fade.
    pub fn start_locate_still(&self, gesture: RingGesture) {
        self.start_locate_with(gesture, true);
    }

    fn start_locate_with(&self, gesture: RingGesture, still: bool) {
        if locate_yields_to_pointer(
            gesture.pointer_down,
            gesture.long_press_active,
            gesture.dragging,
        ) {
            return;
        }
        self.locate_active.set(true);
        self.locate_still.set(still);
        // Reduced motion skips the sweep entirely: the outline is drawn
        // complete and only the fade runs. A keyboard trigger does the same,
        // because a still outline is what the design rule requires there.
        self.locate_elapsed.set(0.0);
        self.reset_ring();
        if still || gesture.reduced_motion {
            self.hold_static_outline();
        }
    }

    /// Advances the locate replay and the ring by one frame.
    pub fn tick(&self, gesture: RingGesture, delta_seconds: f64) -> RingFrame {
        let previous_alpha = self.alpha.get();
        let was_pulsing = pulse_is_running(self.arm_pulse.get());

        // Only a replay the pointer interrupts may clear the ring. Resetting on
        // every pointer-down frame would also zero `press_elapsed` and `arm_t`
        // for an ordinary hold or drag, freezing the ring ramp and the arm.
        let was_locating = self.locate_active.get();
        let still_replay = self.locate_still.get();
        // A preference change mid-replay has to stop the sweep now, not on the
        // next trigger: snap to the same complete outline a replay started
        // under reduced motion shows, before this frame advances the fill.
        if self.locate_active.get()
            && gesture.reduced_motion
            && locate_held(self.locate_elapsed.get())
        {
            self.hold_static_outline();
        }
        let cancelled = locate_yields_to_pointer(
            gesture.pointer_down,
            gesture.long_press_active,
            gesture.dragging,
        );
        let previous_locate_elapsed = self.locate_elapsed.get();
        let step = advance_locate(
            self.locate_active.get(),
            previous_locate_elapsed,
            delta_seconds,
            cancelled,
        );
        if step.arm_pulse {
            self.arm_pulse.set(pulse_armed());
        }
        self.locate_active.set(step.active);
        self.locate_elapsed.set(step.elapsed);
        if !step.active {
            self.locate_still.set(false);
        }
        if cancelled && was_locating {
            self.reset_ring();
        }

        let locating = step.active;
        // A still replay holds its complete outline for the whole window. It
        // has no sweep to finish, so waiting for `locate_held` to end would
        // fade the outline from the first frame the person looks at it.
        let held = (locating && (locate_held(step.elapsed) || still_replay))
            || gesture.dragging
            || (gesture.long_press_active && gesture.long_press_elapsed > LONG_PRESS_HOLD_DELAY);

        // A frame that crosses the fill boundary completes the sweep before the
        // fade starts. `advance_ring` only stores progress while held, so
        // without this the outline would fade from the last held frame's
        // partial sweep, and the fade and pulse would consume the whole frame
        // instead of only the time left after the sweep ended.
        let crossing =
            locating && locate_held(previous_locate_elapsed) && !locate_held(step.elapsed);

        let mut anim = RingAnim {
            alpha: self.alpha.get(),
            release_alpha: self.release_alpha.get(),
            release_progress: if crossing {
                1.0
            } else {
                self.release_progress.get()
            },
            press_elapsed: self.press_elapsed.get(),
            release_elapsed: self.release_elapsed.get(),
            arm_t: self.arm_t.get(),
            arm_pulse: self.arm_pulse.get(),
        };

        advance_ring(
            &mut anim,
            RingTick {
                held,
                dragging: gesture.dragging,
                progress: if locating {
                    locate_progress(step.elapsed)
                } else {
                    hold_progress(
                        gesture.long_press_elapsed,
                        LONG_PRESS_HOLD_DELAY,
                        LONG_PRESS_DURATION,
                    )
                },
                delta_seconds: if crossing {
                    (step.elapsed - LOCATE_FILL_SECONDS).max(0.0)
                } else {
                    delta_seconds
                },
            },
            if locating { 0.0 } else { LONG_PRESS_HOLD_DELAY },
        );

        // A still replay holds at full opacity from its first frame. The rise
        // ramp exists for a press that has to travel to full, and a keyboard
        // trigger has nothing to wait for. It ends with a cut, not a fade,
        // because DESIGN.md keeps keyboard-invoked actions still.
        if still_replay && locating {
            anim.alpha = 1.0;
        }
        if still_replay && was_locating && !locating {
            anim.alpha = 0.0;
            anim.release_alpha = 0.0;
            anim.release_progress = 0.0;
            anim.release_elapsed = 0.0;
        }

        anim.apply_to(self);

        RingFrame {
            cleared: (previous_alpha > 0.0 && anim.alpha == 0.0)
                || (was_pulsing && !pulse_is_running(anim.arm_pulse)),
        }
    }
}

impl RingSink for RingState {
    fn set_alpha(&self, value: f64) {
        self.alpha.set(value);
    }
    fn set_release_alpha(&self, value: f64) {
        self.release_alpha.set(value);
    }
    fn set_release_progress(&self, value: f64) {
        self.release_progress.set(value);
    }
    fn set_press_elapsed(&self, value: f64) {
        self.press_elapsed.set(value);
    }
    fn set_release_elapsed(&self, value: f64) {
        self.release_elapsed.set(value);
    }
    fn set_arm_t(&self, value: f64) {
        self.arm_t.set(value);
    }
    fn set_arm_pulse(&self, value: f64) {
        self.arm_pulse.set(value);
    }
}

/// The per-frame drag affordances every pill animates: the inflate that grows
/// the pill while a hold arms, the drag label that fades in with it, and the
/// ring tick that owns the long-press and locate replay.
///
/// The three ports animated these in three separate `tick` bodies that had
/// drifted apart only in comment text, so the sequence lives here once.
pub struct DragTick<'a> {
    pub inflate_t: &'a Cell<f64>,
    pub inflate_velocity: &'a Cell<f64>,
    pub drag_label_t: &'a Cell<f64>,
    pub drag_label_velocity: &'a Cell<f64>,
    pub long_press_active: bool,
    pub long_press_elapsed: f64,
    pub dragging: bool,
}

/// The pause/cancel affordances and the transcript auto-scroll that follow the
/// drag tick. Identical in all three ports, so it lives here once.
pub struct HoldTail<'a> {
    pub phase: Phase,
    pub hovered: bool,
    pub assistant_active: bool,
    pub assistant_compact: bool,
    pub pause_t: &'a Cell<f64>,
    pub pause_velocity: &'a Cell<f64>,
    pub cancel_t: &'a Cell<f64>,
    pub cancel_velocity: &'a Cell<f64>,
    pub scroll_offset: &'a Cell<f64>,
    pub content_height: f64,
    pub viewport_height: f64,
    pub should_stick: bool,
    pub stiffness: f64,
}

/// Advances the pause crossfade, the cancel/pause controls and the transcript
/// auto-scroll for one frame.
pub fn tick_hold_tail(tail: &HoldTail<'_>, delta_seconds: f64) {
    let pause = if tail.phase == Phase::Paused {
        1.0
    } else {
        0.0
    };
    spring::spring_01(
        tail.pause_t,
        tail.pause_velocity,
        pause,
        tail.stiffness,
        delta_seconds,
    );

    let show_controls = !tail.assistant_active
        && match tail.phase {
            // Hover-revealed while recording, pinned open while paused.
            Phase::Recording => tail.hovered,
            Phase::Paused => true,
            // Post-recording processing: neither control can act on the take.
            Phase::Idle | Phase::Loading => false,
        };
    spring::spring_01(
        tail.cancel_t,
        tail.cancel_velocity,
        if show_controls { 1.0 } else { 0.0 },
        tail.stiffness * 2.0,
        delta_seconds,
    );

    if tail.should_stick && tail.assistant_active && !tail.assistant_compact {
        tail.scroll_offset
            .set((tail.content_height - tail.viewport_height).max(0.0));
    }
}

/// Advances the drag affordances for one frame.
pub fn tick_drag(tick: &DragTick<'_>, delta_seconds: f64) {
    // The target ramps up partway through the hold, not at the arm moment, so
    // the pill is already growing while the ring fills.
    let inflate = inflate_target(
        hold_progress(
            tick.long_press_elapsed,
            LONG_PRESS_HOLD_DELAY,
            LONG_PRESS_DURATION,
        ),
        tick.long_press_active,
        tick.dragging,
    );
    spring::spring_01(
        tick.inflate_t,
        tick.inflate_velocity,
        inflate,
        DRAG_INFLATE_STIFFNESS,
        delta_seconds,
    );

    let label = if drag_affordance_active(
        tick.dragging,
        tick.long_press_active,
        tick.long_press_elapsed,
    ) {
        1.0
    } else {
        0.0
    };
    spring::spring_01(
        tick.drag_label_t,
        tick.drag_label_velocity,
        label,
        LABEL_SPRING_STIFFNESS,
        delta_seconds,
    );
}

/// A pill state that owns a [`RingState`] and can describe the pointer gesture
/// around it.
///
/// Each crate's state has the ring in a different shape (extra `Cell`s, a
/// `dirty` flag, a `RefCell`-wrapped controller), so the tick cannot be a free
/// function over one struct. The trait carries the two-line bodies that would
/// otherwise be copied into every crate, and each platform supplies only the
/// accessors it already has.
pub trait RingHost {
    fn ring(&self) -> &RingState;
    fn ring_gesture(&self) -> RingGesture;

    /// The click press feedback this platform's state owns.
    ///
    /// It is ticked here, next to the gesture it must not be confused with,
    /// so all three pills advance it on the same frame.
    fn press_feedback(&self) -> &PressFeedback;

    /// The platform's reduced-motion preference, read when a locate replay
    /// starts so the shared controller can skip the decorative sweep.
    fn reduced_motion(&self) -> bool;

    /// Advances the ring and the locate replay for one frame.
    fn tick_ring(&self, delta_seconds: f64) -> RingFrame {
        let frame = self.ring().tick(self.ring_gesture(), delta_seconds);
        if frame.cleared {
            self.ring_cleared();
        }
        frame
    }

    /// Called on the frame that clears the ring.
    ///
    /// Hosts that repaint continuously have nothing to do. A host that only
    /// repaints on demand must dirty its surface here: once the ring and its
    /// pulse stop moving it reports no further motion, so without this the
    /// last painted state lingers as a ghost.
    fn ring_cleared(&self) {}

    /// Begins a locate replay from a clean ring.
    ///
    /// The modifier double-tap is the only caller, so this is the keyboard
    /// trigger and it holds a still outline.
    fn begin_locate(&self) {
        self.ring().start_locate_still(self.ring_gesture());
    }

    /// Advances the drag affordances and the ring for one frame.
    fn tick_hold_and_ring(&self, delta_seconds: f64) {
        // The press clock reads the physical pointer, so it advances even
        // when every gesture flag says nothing is happening.
        self.press_feedback()
            .tick(self.ring_gesture().pointer_down, delta_seconds);
        tick_drag(&self.drag_tick(), delta_seconds);
        self.tick_ring(delta_seconds);
        tick_hold_tail(&self.hold_tail(), delta_seconds);
    }

    /// The drag affordance state this host animates each frame.
    fn drag_tick(&self) -> DragTick<'_>;

    /// The pause/cancel and scroll state this host animates each frame.
    fn hold_tail(&self) -> HoldTail<'_>;

    /// Advances the banner timer and its fade spring for one frame.
    fn tick_flash(&self, tooltip_revealed: bool, delta_seconds: f64) {
        tick_flash(&self.flash_tick(tooltip_revealed), delta_seconds);
    }

    /// The banner state this host animates each frame.
    fn flash_tick(&self, tooltip_revealed: bool) -> FlashTick<'_>;

    /// Current drag-inflate amount, which scales the pill's corner radius.
    fn inflate(&self) -> f64;

    /// Reusable buffer the ring painter fills each frame.
    fn ring_points(&self) -> &std::cell::RefCell<Vec<(f64, f64, f64)>>;

    /// Resolves one frame of ring geometry from this pill's state.
    ///
    /// The per-platform `impl_ring_host!` provides the field access; the
    /// renderers only pass the pill rectangle and hold-ramp constants.
    fn ring_paint(
        &self,
        pill: PillRect,
        pill_radius: f64,
        hold_delay: f64,
        hold_duration: f64,
        body: Option<&boundary::BodyPlan>,
    ) -> Option<RingPaint>;
}

/// Implements [`RingHost`] for a pill state whose gesture fields carry the
/// same names in every crate.
///
/// The three `PillState` structs are platform-specific, but the four fields the
/// ring needs are not, so the impl is generated instead of copied.
#[macro_export]
macro_rules! impl_ring_host {
    ($ty:ty, $stiffness:expr $(, $extra:item)*) => {
        impl $crate::RingHost for $ty {
            $($extra)*

            fn ring(&self) -> &$crate::RingState {
                &self.ring
            }

            fn press_feedback(&self) -> &$crate::PressFeedback {
                &self.press_feedback
            }

            fn ring_gesture(&self) -> $crate::RingGesture {
                $crate::RingGesture {
                    pointer_down: self.pointer_down.get(),
                    long_press_active: self.long_press_active.get(),
                    long_press_elapsed: self.long_press_elapsed.get(),
                    dragging: self.dragging.get(),
                    reduced_motion: $crate::RingHost::reduced_motion(self),
                }
            }

            fn inflate(&self) -> f64 {
                self.inflate_t.get()
            }

            fn drag_tick(&self) -> $crate::DragTick<'_> {
                $crate::DragTick {
                    inflate_t: &self.inflate_t,
                    inflate_velocity: &self.inflate_velocity,
                    drag_label_t: &self.drag_label_t,
                    drag_label_velocity: &self.drag_label_velocity,
                    long_press_active: self.long_press_active.get(),
                    long_press_elapsed: self.long_press_elapsed.get(),
                    dragging: self.dragging.get(),
                }
            }

            fn hold_tail(&self) -> $crate::HoldTail<'_> {
                $crate::HoldTail {
                    phase: self.phase.get(),
                    hovered: self.hovered.get(),
                    assistant_active: self.assistant_active.get(),
                    assistant_compact: self.assistant_compact.get(),
                    pause_t: &self.pause_t,
                    pause_velocity: &self.pause_velocity,
                    cancel_t: &self.cancel_t,
                    cancel_velocity: &self.cancel_velocity,
                    scroll_offset: &self.scroll_offset,
                    content_height: self.content_height.get(),
                    viewport_height: self.viewport_height.get(),
                    should_stick: self.should_stick.get(),
                    stiffness: $stiffness,
                }
            }

            fn flash_tick(&self, tooltip_revealed: bool) -> $crate::FlashTick<'_> {
                $crate::FlashTick {
                    visible: &self.flash_visible,
                    timer: &self.flash_timer,
                    t: &self.flash_t,
                    velocity: &self.flash_velocity,
                    action: &self.flash_action,
                    action_label: &self.flash_action_label,
                    reject_action: &self.flash_reject_action,
                    reject_action_label: &self.flash_reject_action_label,
                    tooltip_revealed,
                    stiffness: $stiffness,
                }
            }

            fn ring_points(&self) -> &std::cell::RefCell<Vec<(f64, f64, f64)>> {
                &self.ring_points
            }

            /// Resolve the ring paint plan from this pill's own state, so each
            /// platform's renderer only supplies the pill rectangle it already
            /// computed and the hold-ramp constants.
            fn ring_paint(
                &self,
                pill: $crate::PillRect,
                pill_radius: f64,
                hold_delay: f64,
                hold_duration: f64,
                body: Option<&$crate::boundary::BodyPlan>,
            ) -> Option<$crate::RingPaint> {
                $crate::RingPaint::resolve(&$crate::RingPaintInput {
                    ring: &self.ring,
                    static_outline: $crate::ring_outline_is_static(
                        self.ring.locate_active(),
                        $crate::RingHost::reduced_motion(self) || self.ring.locate_still(),
                    ),
                    dragging: self.dragging.get(),
                    long_press_active: self.long_press_active.get(),
                    long_press_elapsed: self.long_press_elapsed.get(),
                    inflate: self.inflate_t.get(),
                    wave_phase: self.wave_phase.get(),
                    pill_x: pill.x,
                    pill_y: pill.y,
                    pill_w: pill.w,
                    pill_h: pill.h,
                    pill_radius,
                    hold_delay,
                    hold_duration,
                    body,
                })
            }
        }
    };
}

impl Default for RingAnim {
    fn default() -> Self {
        Self {
            alpha: 0.0,
            // Zero, not one: a pill that has never held an outline has no
            // release level to fade from, so an ordinary click paints nothing.
            release_alpha: 0.0,
            release_progress: 0.0,
            press_elapsed: 0.0,
            // Seed the release timer past the end of the fade so a freshly
            // built pill starts fully faded out instead of mid-release.
            release_elapsed: LONG_PRESS_RING_FADE,
            arm_t: 0.0,
            // Negative means "no pulse in flight"; 0.0 would mean one just
            // started.
            arm_pulse: PULSE_IDLE,
        }
    }
}

/// Time for `arm_t` to ramp in once armed.
pub const ARM_RAMP_IN: f64 = 0.22;
/// Time for `arm_t` to ramp back out after the drag ends.
pub const ARM_RAMP_OUT: f64 = 0.18;

/// Sentinel for `arm_pulse` meaning "no confirmation pulse in flight".
///
/// Negative rather than zero because 0.0 is a real value: the frame the pulse
/// starts. Use [`pulse_armed`] and [`pulse_is_running`] rather than bare
/// comparisons, so the sentinel is named at every site.
pub const PULSE_IDLE: f64 = -1.0;

/// Starts the arm-confirmation pulse; assign the result to `arm_pulse`.
///
/// Free functions rather than `RingAnim` methods because the gesture layer
/// arms the pulse from a `Cell<f64>` several frames before any `RingAnim` is
/// materialised, so a method would be unreachable from the real call site.
pub fn pulse_armed() -> f64 {
    0.0
}

/// True while a confirmation pulse is running, given a raw `arm_pulse`.
pub fn pulse_is_running(arm_pulse: f64) -> bool {
    arm_pulse >= 0.0
}

/// The part of a repaint gate the three backends answered identically.
///
/// Each crate used to spell this out in its own `needs_frame`/`needs_redraw`: four
/// separate guards for the ring, the flame, the banner and the transcript, then one
/// array of spring velocities scanned for a non-zero. Twenty-five lines of that were
/// byte-identical between GTK and macOS, and the Windows copy differed only in whether
/// it listed one spring, so the rule was stated three times and could drift three ways.
///
/// The host methods are the terms whose *predicates* already match. Springs a crate has
/// and another does not stay out of this trait, so a backend still lists its own in
/// `extra_velocity`. That is an honest split: the shared predicate answers everything
/// the three agree on, and the trait cannot name a field one backend does not have.
pub trait VisibleMotion {
    fn phase_busy(&self) -> bool;
    fn assistant_busy(&self) -> bool;
    fn gesture_busy(&self) -> bool;
    /// `ring.alpha()`, non-zero while the press or locate outline is up.
    fn ring_alpha(&self) -> f64;
    /// `ring.arm_t()`, the arm-confirmation halo.
    fn ring_arm_t(&self) -> f64;
    fn arm_pulse(&self) -> f64;
    fn flame_active(&self) -> bool;
    fn fireworks_active(&self) -> bool;
    fn flash_visible(&self) -> bool;
    fn flash_blue_active(&self) -> bool;
    fn transcript_opacity(&self) -> f64;
    fn transcript_has_message(&self) -> bool;
    /// The selector's blend, which is its own spring.
    fn blend_velocity(&self) -> f64;

    /// Whether a reduced-motion blend jump moved the selector since it was last drawn.
    ///
    /// Defaulted rather than required so a host that does not place a selector -- or a
    /// test double that does not care -- compiles unchanged, and answers the safe way.
    fn selector_jumped(&self) -> bool {
        false
    }
    /// A display seam still easing, or a boundary shape that differs from the one on
    /// screen or is still settling.
    fn shape_moving(&self) -> bool;
    /// Velocities of the springs this backend's tick advances and no other backend has.
    fn extra_velocity(&self) -> f64 {
        0.0
    }

    /// A backend's own sticky "this surface is stale" flags.
    ///
    /// Spring motion answers "is something moving"; it cannot answer "did something stop
    /// moving", and the frame that clears the last of a gesture is exactly that case. The
    /// shared ring reports the moment it stops pulsing through `ring_cleared`, and a
    /// surface that only repaints on motion has to be marked stale by hand there or the
    /// last painted state lingers as a ghost. Each backend lists its flags in
    /// `impl_visible_motion!`: GTK and macOS `stale`, Windows `dirty`. The default is
    /// `false` for a host that has none.
    fn extra_motion(&self) -> bool {
        false
    }

    /// Whether the press clock is still easing the compression back.
    ///
    /// The press dip decays on its own schedule with no spring velocity to report, so
    /// without this term the restore after a click would freeze at the last painted
    /// frame. The threshold is 1e-5 of scale, below anything the eye reads; the frame
    /// that stops above it is the last one repainted, so the restore ends within that
    /// margin of rest. Defaulted to `false` for hosts with no press clock.
    fn press_clock_running(&self) -> bool {
        false
    }
}

/// Emit a backend's [`VisibleMotion`] implementation from its spring list.
///
/// The accessors below name fields every `PillState` has, with the same types and the
/// same meaning; only the list of springs a tick advances differs, and that is passed in
/// rather than written out. `$idle` is likewise supplied by the caller because `Phase`
/// lives in each renderer's own `ipc` module -- a hard-coded path here would resolve
/// against this crate, which is exactly what clippy's `crate_in_macro_def` catches.
/// Hand-writing the impl instead would mean fifteen one-line bodies repeated per
/// backend, which is the duplication this change exists to remove.
#[macro_export]
macro_rules! impl_visible_motion {
    // `$subtype` is the springs only some backends advance; `$common` is the ones all
    // three do, so they are listed once here instead of three times at the call sites.
    ($ty:ty, $idle:expr, [$($subtype:ident),* $(,)?], [$($stale:ident),* $(,)?]) => {
        impl $crate::VisibleMotion for $ty {
            fn press_clock_running(&self) -> bool {
                self.press_feedback.dip(0.0) > 1e-5
            }

            fn phase_busy(&self) -> bool {
                // The phase comparison is passed in: `Phase` lives in each renderer's
                // own `ipc` module, so a path written here would resolve against this
                // crate instead of the caller's -- which clippy's `crate_in_macro_def`
                // exists to catch.
                self.phase.get() != $idle
            }

            fn assistant_busy(&self) -> bool {
                self.assistant_active.get() || self.assistant_review.borrow().is_some()
            }

            fn gesture_busy(&self) -> bool {
                self.dragging.get()
                    || self.long_press_active.get()
                    || self.ring.locate_active()
            }

            fn ring_alpha(&self) -> f64 {
                self.ring.alpha()
            }

            fn ring_arm_t(&self) -> f64 {
                self.ring.arm_t()
            }

            fn arm_pulse(&self) -> f64 {
                self.ring.arm_pulse()
            }

            fn flame_active(&self) -> bool {
                self.flame_active.get()
            }

            fn fireworks_active(&self) -> bool {
                self.fireworks_active.get()
            }

            fn flash_visible(&self) -> bool {
                self.flash_visible.get()
            }

            fn flash_blue_active(&self) -> bool {
                self.flash_blue_active.get()
            }

            fn transcript_opacity(&self) -> f64 {
                self.transcript_opacity.get()
            }

            fn transcript_has_message(&self) -> bool {
                self.transcript_has_message.get()
            }

            fn blend_velocity(&self) -> f64 {
                self.selector_placement.borrow().blend_velocity()
            }

            fn selector_jumped(&self) -> bool {
                // Reduced motion writes the blend without a spring, so the velocity above
                // is zero and this is the only evidence the selector moved.
                self.selector_placement.borrow().jumped()
            }

            fn extra_motion(&self) -> bool {
                // Sticky flags, not springs: a backend lists only the ones it has, and a
                // backend with none compiles the empty disjunction down to `false`.
                false $(|| self.$stale.get())*
            }

            fn shape_moving(&self) -> bool {
                // The two shape sources: a display seam and a window boundary.
                self.crossing.borrow().animating() || self.boundary.borrow().needs_frame()
            }

            fn extra_velocity(&self) -> f64 {
                // The springs this tick advances, summed so the caller asks one
                // question. Any one still moving is a frame; these are finite, so the
                // sum of absolute values is zero exactly when every term is.
                [
                    $(self.$subtype.get(),)*
                    self.panel_open_velocity.get(),
                    self.kb_button_velocity.get(),
                    self.pause_velocity.get(),
                    self.cancel_velocity.get(),
                    self.flash_velocity.get(),
                    self.inflate_velocity.get(),
                    self.draw_w_velocity.get(),
                    self.draw_h_velocity.get(),
                    self.drag_label_velocity.get(),
                ]
                .iter()
                .fold(0.0, |sum, velocity| sum + velocity.abs())
            }
        }
    };
}

/// Whether any of the shared, always-visible motion is still running.
///
/// Deliberately permissive: a term missed here shows a stale frame, which is worse than
/// one wasted frame, so anything that moves the canvas belongs in the list. What it must
/// *not* be is unconditional -- issue #428 rules out a pill that repaints at rest.
pub fn visible_motion_is_running<H: VisibleMotion + ?Sized>(host: &H) -> bool {
    host.press_clock_running()
        || host.extra_motion()
        || host.selector_jumped()
        || host.phase_busy()
        || host.assistant_busy()
        || host.gesture_busy()
        || host.ring_alpha() > 0.0
        || host.ring_arm_t() > 0.0
        || pulse_is_running(host.arm_pulse())
        || host.flame_active()
        || host.fireworks_active()
        || host.flash_visible()
        || host.flash_blue_active()
        || host.transcript_opacity() > 0.001
        || host.transcript_has_message()
        || host.blend_velocity() != 0.0
        || host.shape_moving()
        || host.extra_velocity() != 0.0
}

/// Time the locate outline takes to sweep the pill once. It is longer than the
/// long-press fill because it starts without the press delay, and a deliberate
/// double-tap is already a confirmed request.
pub const LOCATE_FILL_SECONDS: f64 = 0.45;

/// Whether a locate indication started `elapsed` seconds ago is still running.
///
/// The window covers the sweep plus the longer of the release fade and the
/// confirmation pulse, so the shared visibility policy keeps a hidden pill on
/// screen until every layer has finished.
pub fn locate_active(elapsed: f64) -> bool {
    let tail = if RING_PULSE_DURATION > LONG_PRESS_RING_FADE {
        RING_PULSE_DURATION
    } else {
        LONG_PRESS_RING_FADE
    };
    (0.0..LOCATE_FILL_SECONDS + tail).contains(&elapsed)
}

/// Whether the locate ring is still sweeping rather than fading out.
pub fn locate_held(elapsed: f64) -> bool {
    elapsed < LOCATE_FILL_SECONDS
}

/// Fill progress for the locate indication, using the long-press ramp with no
/// press delay. The renderer receives the same value shape a real hold sends.
pub fn locate_progress(elapsed: f64) -> f64 {
    hold_progress(elapsed, 0.0, LOCATE_FILL_SECONDS)
}

/// Whether a live pointer gesture owns the ring, so a locate replay must yield.
///
/// The three pill crates keep these as their own flags, so they pass them in
/// rather than re-deriving the priority. A press, a hold in progress and a drag
/// all outrank a replay, which keeps a locate from wiping a gesture the person
/// is already making.
pub const fn locate_yields_to_pointer(
    pointer_down: bool,
    long_press_active: bool,
    dragging: bool,
) -> bool {
    pointer_down || long_press_active || dragging
}

/// One frame of the locate replay, resolved from the current state.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LocateStep {
    pub active: bool,
    pub elapsed: f64,
    /// True on the frame the sweep completes and the confirmation pulse starts.
    pub arm_pulse: bool,
}

/// Advances the locate replay. A pointer gesture cancels it before any ring
/// state is written, so the three pill crates share one rule for the cancel,
/// the fill crossing and the end of the window.
pub fn advance_locate(
    active: bool,
    elapsed: f64,
    delta_seconds: f64,
    cancelled: bool,
) -> LocateStep {
    if !active || cancelled {
        return LocateStep {
            active: false,
            elapsed: 0.0,
            arm_pulse: false,
        };
    }

    let next = elapsed + delta_seconds.max(0.0);
    let arm_pulse = elapsed < LOCATE_FILL_SECONDS && next >= LOCATE_FILL_SECONDS;
    if !locate_active(next) {
        return LocateStep {
            active: false,
            elapsed: 0.0,
            arm_pulse,
        };
    }

    LocateStep {
        active: true,
        elapsed: next,
        arm_pulse,
    }
}

/// Advances one frame of ring animation.
///
/// Call once per tick, before drawing. Starting a pulse is the caller's job
/// (assign [`pulse_armed()`] to `arm_pulse`) because only the gesture layer
/// knows the exact frame the long press completed.
pub fn advance_ring(anim: &mut RingAnim, tick: RingTick, hold_delay: f64) {
    let dt = tick.delta_seconds.max(0.0);

    if tick.held {
        anim.press_elapsed += dt;
        anim.release_elapsed = 0.0;
        // Remember how far the ramp filled so a release mid-ramp fades from
        // the level actually reached rather than snapping to a full ring.
        anim.release_progress = if tick.dragging { 1.0 } else { tick.progress };
    } else {
        anim.release_elapsed += dt;
        anim.press_elapsed = 0.0;
    }

    if tick.held {
        let risen = ring_alpha(
            true,
            anim.press_elapsed + hold_delay,
            anim.release_elapsed,
            hold_delay,
        );
        anim.release_alpha = risen;
        anim.alpha = risen;
    } else {
        // Fade from the level the outline actually reached: `release_progress`
        // remembers how far the arc filled and this remembers its opacity, so a
        // release can never snap a barely-risen outline up to a full ring. A
        // press that never held has a zero release alpha and paints nothing.
        let fade = ring_alpha(
            false,
            anim.press_elapsed + hold_delay,
            anim.release_elapsed,
            hold_delay,
        );
        anim.alpha = anim.release_alpha * fade;
        if fade <= 0.0 {
            anim.release_alpha = 0.0;
        }
    }

    anim.arm_t = if tick.dragging {
        (anim.arm_t + dt / ARM_RAMP_IN).min(1.0)
    } else {
        (anim.arm_t - dt / ARM_RAMP_OUT).max(0.0)
    };

    if pulse_is_running(anim.arm_pulse) {
        anim.arm_pulse += dt;
        if anim.arm_pulse > RING_PULSE_DURATION {
            anim.arm_pulse = PULSE_IDLE;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Flips one term of a [`MotionHost`], so each case below is one line.
    type MotionSetter = fn(&mut MotionHost);

    /// A host whose every motion term is switched independently, so a gate that reads
    /// one of them can be told apart from a gate that reads another.
    #[derive(Default)]
    struct MotionHost {
        phase_busy: bool,
        ring_alpha: f64,
        transcript_opacity: f64,
        extra_velocity: f64,
        extra_motion: bool,
        selector_jumped: bool,
        press_clock: bool,
    }

    impl VisibleMotion for MotionHost {
        fn phase_busy(&self) -> bool {
            self.phase_busy
        }

        fn assistant_busy(&self) -> bool {
            false
        }

        fn gesture_busy(&self) -> bool {
            false
        }

        fn ring_alpha(&self) -> f64 {
            self.ring_alpha
        }

        fn ring_arm_t(&self) -> f64 {
            0.0
        }

        fn arm_pulse(&self) -> f64 {
            PULSE_IDLE
        }

        fn flame_active(&self) -> bool {
            false
        }

        fn fireworks_active(&self) -> bool {
            false
        }

        fn flash_visible(&self) -> bool {
            false
        }

        fn flash_blue_active(&self) -> bool {
            false
        }

        fn transcript_opacity(&self) -> f64 {
            self.transcript_opacity
        }

        fn transcript_has_message(&self) -> bool {
            false
        }

        fn blend_velocity(&self) -> f64 {
            0.0
        }

        fn selector_jumped(&self) -> bool {
            self.selector_jumped
        }

        fn shape_moving(&self) -> bool {
            false
        }

        fn extra_velocity(&self) -> f64 {
            self.extra_velocity
        }

        fn extra_motion(&self) -> bool {
            self.extra_motion
        }

        fn press_clock_running(&self) -> bool {
            self.press_clock
        }
    }

    #[test]
    fn a_still_pill_with_nothing_pending_asks_for_no_frame() {
        // The premise of the whole repaint gate (issue #428): a pill at rest must not
        // repaint. If this ever returns true, every term below is meaningless.
        assert!(!visible_motion_is_running(&MotionHost::default()));
    }

    #[test]
    fn each_shared_term_on_its_own_asks_for_a_frame() {
        let cases: [(&str, MotionSetter); 4] = [
            ("phase", |h| h.phase_busy = true),
            ("ring", |h| h.ring_alpha = 0.01),
            ("transcript", |h| h.transcript_opacity = 0.5),
            ("spring", |h| h.extra_velocity = -0.25),
        ];
        for (name, set) in cases {
            let mut host = MotionHost::default();
            set(&mut host);
            assert!(
                visible_motion_is_running(&host),
                "{name} alone should have asked for a frame"
            );
        }
    }

    /// A selector that jumped under reduced motion is the only term asking for a frame,
    /// and it must stop asking once that frame has been drawn.
    ///
    /// This is the gate side of `placement`'s jump term. The term is sticky by design --
    /// it compares the blend with what was last drawn -- so a backend that never retires
    /// it reports motion on every tick forever: the pill repaints at frame rate with a
    /// settled selector and nothing moving, which issue #428 rules out by name. Each
    /// backend retires it once the frame reaches the surface, not when the frame is
    /// requested, so a failed paint keeps asking.
    #[test]
    fn a_selector_jump_asks_for_one_frame_and_then_stops() {
        let mut host = MotionHost {
            selector_jumped: true,
            ..MotionHost::default()
        };
        assert!(
            visible_motion_is_running(&host),
            "a reduced-motion jump is the only evidence the selector moved"
        );
        // What `note_drawn` does once the frame has been requested.
        host.selector_jumped = false;
        assert!(
            !visible_motion_is_running(&host),
            "a retired jump must let the gate close again"
        );
    }

    #[test]
    fn a_backend_stale_flag_asks_for_a_frame_with_every_spring_still() {
        // Windows' `dirty` (like GTK's and macOS's `stale`) is not motion: it is set by the frame
        // that clears the last of a gesture, and by IPC. A gate that drops it leaves
        // that frame unpainted, so this fails a gate that only scans velocities --
        // which is exactly the regression the shared predicate was extracted through.
        let mut host = MotionHost {
            extra_motion: true,
            ..MotionHost::default()
        };
        assert!(visible_motion_is_running(&host));
        host.extra_motion = false;
        assert!(!visible_motion_is_running(&host));
    }

    #[test]
    fn a_press_clock_still_easing_asks_for_a_frame_with_every_spring_still() {
        // The press dip decays with no spring velocity, so a gate that reads only the
        // springs stops repainting mid-restore and freezes the compressed pill. The
        // frame that stops the clock is the last one painted; this fails a predicate
        // that drops the term.
        let mut host = MotionHost {
            press_clock: true,
            ..MotionHost::default()
        };
        assert!(visible_motion_is_running(&host));
        host.press_clock = false;
        assert!(!visible_motion_is_running(&host));
    }

    #[test]
    fn default_and_new_start_the_shared_controllers_idle() {
        for controller in [drag::DragController::default(), drag::DragController::new()] {
            assert_eq!(controller.phase(), drag::DragPhase::Idle);
            assert!(!controller.is_settling());
        }
        for hover in [hover::HoverIntent::default(), hover::HoverIntent::new()] {
            assert!(!hover.hovered());
        }
        for placement in [
            placement::SelectorPlacement::default(),
            placement::SelectorPlacement::new(),
        ] {
            assert_eq!(placement.side(), placement::SelectorSide::Above);
            assert_eq!(placement.blend(), 0.0);
            assert_eq!(placement.blend_velocity(), 0.0);
        }
        for deform in [
            deform::CrossingDeform::default(),
            deform::CrossingDeform::new(),
        ] {
            assert!(!deform.animating());
        }
    }

    #[test]
    fn perimeter_closes_back_to_start() {
        let pts =
            rounded_rectangle_perimeter(10.0, 20.0, 120.0, 32.0, 16.0, RoundedRectArcSteps::Auto);
        assert!(pts.len() > 8);
        let first = pts[0];
        let last = *pts.last().unwrap();
        // The final arc segment lands at the start point (within floating error).
        assert!((last.0 - first.0).abs() < 1e-6);
        assert!((last.1 - first.1).abs() < 1e-6);
    }

    #[test]
    fn zero_radius_produces_a_rectangle() {
        let pts =
            rounded_rectangle_perimeter(0.0, 0.0, 100.0, 50.0, 0.0, RoundedRectArcSteps::Exact(1));
        // With r=0 the "arcs" collapse to the corners: 4 edge endpoints +
        // 4 one-step corners + the closing start point = 9.
        assert_eq!(pts.len(), 9);
        let (_, total) = path_distances(&pts);
        assert!((total - 300.0).abs() < 1e-6);
    }

    #[test]
    fn auto_steps_follow_radius() {
        let small =
            rounded_rectangle_perimeter(0.0, 0.0, 100.0, 32.0, 8.0, RoundedRectArcSteps::Auto);
        let big =
            rounded_rectangle_perimeter(0.0, 0.0, 400.0, 200.0, 100.0, RoundedRectArcSteps::Auto);
        // Bigger radius -> more steps; the minimum is 6.
        assert!(big.len() > small.len());
        assert!(small.len() >= 6 * 4 + 5);
    }

    #[test]
    fn perimeter_total_length_matches_rectangle() {
        // A plain rectangle (r = 0) has a known perimeter 2*(w + h). The
        // collapsed corner arcs degenerate to the edge endpoints (so the path
        // legitimately repeats a vertex there), which is why we assert only the
        // total length rather than uniqueness of every point.
        let w = 120.0;
        let h = 32.0;
        let pts = rounded_rectangle_perimeter(0.0, 0.0, w, h, 0.0, RoundedRectArcSteps::Exact(1));
        let (_, total) = path_distances(&pts);
        assert!((total - 2.0 * (w + h)).abs() < 1e-6);
    }

    #[test]
    fn ring_alpha_is_pinned_while_held() {
        // Any point past the rise window while held is full opacity; the ring
        // must never fade underneath an active press.
        assert!(ring_alpha(true, 0.12 + RING_ALPHA_RISE, 0.0, 0.12) > 0.99);
        assert!(ring_alpha(true, 5.0, 0.0, 0.12) > 0.99);
    }

    #[test]
    fn ring_alpha_fades_monotonically_after_release() {
        let mut prev = ring_alpha(false, 0.0, 0.0, 0.12);
        assert!((prev - 1.0).abs() < 1e-9);
        for i in 1..=25 {
            let next = ring_alpha(false, 0.0, LONG_PRESS_RING_FADE * i as f64 / 25.0, 0.12);
            assert!(next < prev, "alpha rose during the fade");
            prev = next;
        }
    }

    #[test]
    fn ring_alpha_never_goes_below_zero() {
        assert_eq!(ring_alpha(false, 0.0, LONG_PRESS_RING_FADE, 0.12), 0.0);
        assert_eq!(ring_alpha(false, 0.0, 100.0, 0.12), 0.0);
    }

    #[test]
    fn pulse_progress_reports_a_retired_pulse_as_finished() {
        assert_eq!(pulse_progress(-1.0), 1.0);
        assert_eq!(pulse_progress(0.0), 0.0);
        assert_eq!(pulse_progress(RING_PULSE_DURATION), 1.0);
        // Saturates rather than overshooting.
        assert_eq!(pulse_progress(RING_PULSE_DURATION * 3.0), 1.0);
    }

    // ── New ring model ────────────────────────────────────────────────

    const HOLD_DELAY: f64 = 0.12;
    const DURATION: f64 = 0.45;

    #[test]
    fn hold_progress_credits_a_lead_in_immediately() {
        // Nothing before the hold delay, so a click paints no ring.
        assert_eq!(hold_progress(0.0, HOLD_DELAY, DURATION), 0.0);
        assert_eq!(hold_progress(HOLD_DELAY, HOLD_DELAY, DURATION), 0.0);
        // Just past it, the lead-in is already visible.
        let p = hold_progress(HOLD_DELAY + 0.001, HOLD_DELAY, DURATION);
        assert!(p >= RING_LEAD_IN, "expected lead-in credit, got {p}");
    }

    #[test]
    fn hold_progress_completes_exactly_at_duration() {
        assert!((hold_progress(DURATION, HOLD_DELAY, DURATION) - 1.0).abs() < 1e-9);
        assert!((hold_progress(DURATION * 4.0, HOLD_DELAY, DURATION) - 1.0).abs() < 1e-9);
    }

    #[test]
    fn hold_progress_is_monotonic() {
        let mut prev = 0.0;
        for i in 0..=100 {
            let t = DURATION * i as f64 / 100.0;
            let p = hold_progress(t, HOLD_DELAY, DURATION);
            assert!(p >= prev - 1e-12, "regressed at t={t}: {p} < {prev}");
            prev = p;
        }
    }

    #[test]
    fn held_cursor_follows_the_press_offer_and_the_live_gesture() {
        use PressArm::{ClickOnly, Eligible, NotOnBody};
        assert!(held_drag_cursor(false, true, Eligible, true));
        assert!(!held_drag_cursor(false, true, Eligible, false));
        assert!(
            !held_drag_cursor(false, false, Eligible, true),
            "a refused press cannot arm again"
        );
        for arm in [ClickOnly, NotOnBody] {
            assert!(
                !held_drag_cursor(false, true, arm, true),
                "a later idle phase cannot offer a drag to this press"
            );
            assert!(!held_drag_cursor(false, true, arm, false));
        }
        assert!(
            held_drag_cursor(true, false, Eligible, false),
            "an active drag retains ownership even if availability changes"
        );
    }

    #[test]
    fn a_still_hand_never_crosses_the_drag_slop() {
        // A click with a tremor is still a click: every offset inside the slop
        // has to stay on the click side, in any direction.
        for (dx, dy) in [
            (0.0, 0.0),
            (DRAG_SLOP, 0.0),
            (-DRAG_SLOP, 0.0),
            (0.0, DRAG_SLOP),
            (DRAG_SLOP * 0.7, DRAG_SLOP * 0.7),
        ] {
            assert!(
                !moved_past_drag_slop((100.0, 100.0), (100.0 + dx, 100.0 + dy)),
                "({dx}, {dy}) should still be a press"
            );
        }
    }

    #[test]
    fn a_pushing_hand_crosses_the_drag_slop_in_any_direction() {
        // The other side of the same line: the drag must not depend on which
        // way the hand went, and the diagonal is measured as a distance rather
        // than per axis (8px right and 8px up is 11.3px of travel).
        for (dx, dy) in [
            (DRAG_SLOP + 0.5, 0.0),
            (-(DRAG_SLOP + 0.5), 0.0),
            (0.0, -(DRAG_SLOP + 0.5)),
            (DRAG_SLOP * 0.75, DRAG_SLOP * 0.75),
        ] {
            assert!(
                moved_past_drag_slop((100.0, 100.0), (100.0 + dx, 100.0 + dy)),
                "({dx}, {dy}) should be a drag"
            );
        }
    }

    /// A fast flick that was released before the tick that would have armed it is
    /// still a drag, so it must not run the click action.
    ///
    /// This was the shared defect: all three platforms suppressed the click on
    /// `dragging` alone, and `dragging` is only set from the frame tick. A press
    /// that crossed the slop and came up between two ticks was reported as a
    /// click at the end of a gesture the user made as a drag. The unarmed-but-
    /// moved case is the one this predicate exists for; the armed case is kept
    /// beside it so a regression that dropped either check fails here.
    #[test]
    fn a_flick_released_before_it_armed_is_not_a_click() {
        let start = (100.0, 100.0);
        let gone = (100.0 + DRAG_SLOP * 4.0, 100.0);
        // The defect: unarmed, not cancelled, on the body, released past the slop.
        assert!(
            !release_is_a_click(false, false, true, start, gone),
            "a release past the slop must not run the click action"
        );
        // Armed as a drag, even released where it started -- the tick may have
        // armed it before any motion was reported to the release handler.
        assert!(!release_is_a_click(true, false, true, start, start));
        // Cancelled.
        assert!(!release_is_a_click(false, true, true, start, start));
        // And the case that must still click: an unarmed, uncancelled release
        // that never moved. Without this the predicate could return false always.
        assert!(release_is_a_click(false, false, true, start, start));
        // A release inside the slop is a click, not a drag: the slope is symmetric
        // and the boundary is what `moved_past_drag_slop` already defines.
        let inside = (100.0 + DRAG_SLOP * 0.5, 100.0);
        assert!(release_is_a_click(false, false, true, start, inside));
    }

    #[test]
    fn an_unknown_body_press_or_release_cannot_authorize_a_click() {
        let valid = (100.0, 100.0);
        for unknown in [(f64::NAN, 100.0), (100.0, f64::NAN), (f64::INFINITY, 100.0)] {
            assert!(!release_is_a_click(false, false, true, unknown, valid));
            assert!(!release_is_a_click(false, false, true, valid, unknown));
            // Controls have no recorded body origin; their click still works.
            assert!(release_is_a_click(false, false, false, unknown, valid));
        }
        assert!(release_is_a_click(false, false, true, valid, valid));
    }

    /// A press that was never offered a drag cannot acquire one by waiting.
    ///
    /// The two platform ticks asked "is a drag available *now*" when deciding whether to
    /// arm. That is a different question from "was this press offered a drag", and the
    /// gap between them is a take ending under a still hand: the press opened during the
    /// take as `ClickOnly`, the phase returns to Idle, and "available now" answers yes.
    #[test]
    fn a_click_only_press_never_arms_a_drag() {
        assert!(!may_still_arm_a_drag(PressArm::ClickOnly));
        assert!(may_still_arm_a_drag(PressArm::Eligible));
        // A press that was not on the body is not a drag candidate either, whatever the
        // pill can do now.
        assert!(!may_still_arm_a_drag(PressArm::NotOnBody));
        // The two predicates have to answer the same way for every arm, because a tick
        // and a release decide about one gesture from two sides: a press may still arm a
        // drag exactly when ending that press is a refusal rather than a click. They are
        // *not* complements -- both are true for `Eligible` -- and an earlier version of
        // this test asserted they were, which failed the moment it ran. The real claim is
        // coincidence, over the whole enum, so a new variant that breaks it fails here.
        for arm in [PressArm::Eligible, PressArm::ClickOnly, PressArm::NotOnBody] {
            assert_eq!(
                may_still_arm_a_drag(arm),
                refuses_the_click(arm),
                "arming and click-refusal must agree for {arm:?}"
            );
        }
    }

    /// A press that opens where no drag is on offer is a click, not a refused drag.
    ///
    /// The frame tick used to cancel a press on a recording body simply because a
    /// drag was unavailable. That suppressed a click held across a tick even though
    /// no drag had been offered. An eligible press that loses its offer is different:
    /// the release must not turn that refused gesture into a click.
    #[test]
    fn a_press_that_could_never_drag_is_not_a_cancelled_gesture() {
        let start = (100.0, 100.0);
        // The press that stops a take: on the body, no drag available.
        let arm = PressArm::for_press(true, false);
        assert_eq!(arm, PressArm::ClickOnly);
        // The tick refuses the hold without cancelling the click.
        let cancelled = refuses_the_click(arm);
        assert!(!cancelled, "a click-only press must survive the tick");
        assert!(
            release_is_a_click(false, cancelled, true, start, start),
            "the stationary click has to reach the desktop"
        );
        // The press that has to stay suppressed: offered a drag, and the pill began
        // typing under the still hand.
        let arm = PressArm::for_press(true, true);
        assert_eq!(arm, PressArm::Eligible);
        let cancelled = refuses_the_click(arm);
        assert!(
            cancelled,
            "an eligible press that lost the offer is refused"
        );
        assert!(
            !release_is_a_click(false, cancelled, true, start, start),
            "an unmoved release must not click the body that was just refused"
        );
        // A control press is not a body press at all.
        assert_eq!(PressArm::for_press(false, true), PressArm::NotOnBody);
        assert_eq!(PressArm::for_press(false, false), PressArm::NotOnBody);
        assert!(!refuses_the_click(PressArm::NotOnBody));
        // A flick on a click-only press is still a flick.
        let gone = (100.0 + DRAG_SLOP * 4.0, 100.0);
        assert!(!release_is_a_click(false, false, true, start, gone));
    }

    /// The shared step answers every gesture the same way on every platform.
    ///
    /// This is the whole policy in one place, so each case here is a case the three
    /// platform ticks used to answer separately.
    #[test]
    fn a_held_press_step_owns_the_arm_and_refusal_decision() {
        use HeldPressStep::{Arm, Idle, Refuse, Wait};
        let eligible = PressArm::Eligible;
        let click_only = PressArm::ClickOnly;

        // No press, nothing to decide.
        assert_eq!(
            held_press_step(false, true, eligible, 0.0, 0.1, false),
            Idle
        );

        // A press that can still drag waits, and the clock advances.
        assert_eq!(
            held_press_step(true, true, eligible, 0.1, 0.1, false),
            Wait { elapsed: 0.2 }
        );

        // The hold completing arms it.
        assert_eq!(
            held_press_step(true, true, eligible, LONG_PRESS_DURATION, 0.1, false),
            Arm
        );

        // Crossing the slop arms it before the hold completes.
        assert_eq!(held_press_step(true, true, eligible, 0.0, 0.1, true), Arm);

        // A press that was never offered a drag never arms, by either route, and
        // its clock freezes so the grab ring never promises a drag it cannot make.
        assert_eq!(
            held_press_step(true, true, click_only, 0.4, 0.1, false),
            Wait { elapsed: 0.4 }
        );
        assert_eq!(
            held_press_step(true, true, click_only, 0.4, 0.1, true),
            Wait { elapsed: 0.4 }
        );

        // A press that lost its offer is refused, and the release follows what the
        // press was offered rather than what the pill can do now.
        assert_eq!(
            held_press_step(true, false, eligible, 0.1, 0.1, false),
            Refuse { refuse_click: true }
        );
        assert_eq!(
            held_press_step(true, false, click_only, 0.1, 0.1, false),
            Refuse {
                refuse_click: false
            }
        );
    }

    /// Only a travelling press that was never offered a drag withdraws its click.
    #[test]
    fn an_excursion_withdraws_a_click_only_press() {
        // The stop click, held still: it reaches the desktop.
        assert!(!excursion_withdraws_click(
            true,
            true,
            PressArm::ClickOnly,
            false
        ));
        // The same press that travels is withdrawn, even though it cannot drag.
        assert!(excursion_withdraws_click(
            true,
            true,
            PressArm::ClickOnly,
            true
        ));
        // An eligible press is not governed by this rule, and neither is a press
        // that began on a control.
        assert!(!excursion_withdraws_click(
            true,
            true,
            PressArm::Eligible,
            true
        ));
        assert!(!excursion_withdraws_click(
            true,
            false,
            PressArm::ClickOnly,
            true
        ));
        // A released pointer is no longer a press.
        assert!(!excursion_withdraws_click(
            false,
            true,
            PressArm::ClickOnly,
            true
        ));
    }

    /// A press that began on a control, not on the body, is never withheld by the
    /// distance test.
    ///
    /// The adapters keep one press origin and they record it only for presses
    /// that started on the body. A control such as Pause or the style selector is
    /// pressed outside the body, so the field still holds the previous body
    /// press, or `(0, 0)` before any body press has happened. Measuring the
    /// control release from that unrelated point makes a stationary control click
    /// look like a flick: with `(0, 0)` it is off by the whole screen distance,
    /// and a click that never moved withdrew the click action. Every control
    /// click on all three platforms would have been dead.
    ///
    /// The distance test therefore only applies to a press that began on the
    /// body. A control press cannot arm a drag, so nothing needs withholding.
    #[test]
    fn a_control_click_is_not_measured_from_the_body_press() {
        // A control press never writes the origin, so it reads as (0, 0).
        let unset = (0.0, 0.0);
        let pause = (412.0, 96.0);
        // Where an earlier body press left the field: the value a control press
        // inherits when one has happened before it.
        let previous_body_press = (100.0, 100.0);
        assert!(
            release_is_a_click(false, false, false, unset, pause),
            "a stationary control click must not be withheld for being far from (0, 0)"
        );
        // Even further than the slop from a *previous* body press, which is the
        // state a body press leaves behind for the next control press.
        assert!(release_is_a_click(
            false,
            false,
            false,
            previous_body_press,
            pause
        ));
        // A control gesture is still withheld when it armed or was cancelled:
        // `began_on_body` only gates the distance term, not the other two.
        assert!(!release_is_a_click(true, false, false, unset, pause));
        assert!(!release_is_a_click(false, true, false, unset, pause));
    }

    #[test]
    fn hold_progress_decelerates_into_completion() {
        // Smootherstep: the last slice of time must advance less than a slice
        // taken mid-ramp, otherwise the ring arrives at full speed.
        let mid =
            hold_progress(0.30, HOLD_DELAY, DURATION) - hold_progress(0.29, HOLD_DELAY, DURATION);
        let end =
            hold_progress(0.45, HOLD_DELAY, DURATION) - hold_progress(0.44, HOLD_DELAY, DURATION);
        assert!(end < mid, "expected deceleration: end {end} >= mid {mid}");
    }

    /// The bug the seal exists to fix: on a closed ring, distance 0 and
    /// distance `total_len` are the same physical point, so an unsealed comet
    /// envelope leaves a hard brightness step there.
    #[test]
    fn envelope_seals_the_seam_at_completion() {
        let total = 1000.0;
        let head = total;
        let before = ring_envelope(total, head, 1.0, total);
        let after = ring_envelope(0.0, head, 1.0, total);
        assert!(
            (before - after).abs() < 1e-9,
            "seam step at completion: {before} vs {after}",
        );
        assert!((before - 1.0).abs() < 1e-9, "sealed ring must be uniform");
    }

    #[test]
    fn envelope_seam_step_shrinks_monotonically_into_completion() {
        // Measured from the point the seal has actually engaged. Just after
        // `RING_SEAL_FROM` the tail is still growing, which nudges the step up
        // by ~0.01 before the seal takes over; that bump is invisible because
        // the ring is still obviously a comet there. What must hold is that
        // once the seal is doing the work the step only ever falls, to zero.
        let total = 1000.0;
        let start = 0.78;
        let mut prev = f64::INFINITY;
        for i in 0..=40 {
            let p = start + (1.0 - start) * i as f64 / 40.0;
            let head = total * p;
            let step =
                (ring_envelope(head, head, p, total) - ring_envelope(0.0, head, p, total)).abs();
            assert!(step <= prev + 1e-9, "seam step grew at p={p}");
            prev = step;
        }
        assert!(prev < 1e-9, "seam never closed, final step {prev}");
    }

    #[test]
    fn sealing_strictly_reduces_the_seam_step() {
        // Guards the seal itself: without it the envelope keeps a large step
        // at the seam no matter how long the tail grows.
        let total = 1000.0;
        let head = total;
        let unsealed_tail = ring_tail_len(1.0, total);
        let u = ((head - 0.0) / unsealed_tail).clamp(0.0, 1.0);
        let unsealed = (1.0 - u).powf(1.7).max(RING_TRAIL_FLOOR);
        let unsealed_step = (1.0 - unsealed).abs();
        assert!(
            unsealed_step > 0.5,
            "expected a large raw seam step, got {unsealed_step}",
        );
        let sealed_step =
            (ring_envelope(head, head, 1.0, total) - ring_envelope(0.0, head, 1.0, total)).abs();
        assert!(sealed_step < 1e-9, "seal failed to close the seam");
    }

    #[test]
    fn envelope_is_brightest_at_the_head_while_filling() {
        let total = 1000.0;
        let p = 0.5;
        let head = total * p;
        let at_head = ring_envelope(head, head, p, total);
        let behind = ring_envelope(head - 100.0, head, p, total);
        assert!(
            at_head > behind,
            "head {at_head} not brighter than {behind}"
        );
    }

    #[test]
    fn envelope_never_falls_below_the_trail_floor() {
        let total = 1000.0;
        let p = 0.6;
        let head = total * p;
        for i in 0..=100 {
            let d = total * i as f64 / 100.0;
            let e = ring_envelope(d, head, p, total);
            assert!(
                (0.0..=1.0 + 1e-9).contains(&e),
                "envelope out of range: {e}"
            );
        }
    }

    #[test]
    fn glimmer_is_continuous_across_the_seam() {
        // A whole number of cycles must meet itself at the seam.
        assert_eq!(RING_GLIMMER_CYCLES.fract(), 0.0);
        let total = 1000.0;
        for &phase in &[0.0, 1.0, 2.5, 4.2] {
            let a = ring_glimmer(0.0, total, phase, 1.0);
            let b = ring_glimmer(total, total, phase, 1.0);
            assert!(
                (a - b).abs() < 1e-9,
                "glimmer seam mismatch at phase {phase}"
            );
        }
    }

    #[test]
    fn glimmer_stays_within_unit_range() {
        let total = 1000.0;
        for i in 0..200 {
            let d = total * i as f64 / 200.0;
            let g = ring_glimmer(d, total, 1.7, 0.8);
            assert!((0.0..=1.0).contains(&g), "glimmer out of range: {g}");
        }
    }

    fn comet_plan(alpha: f64) -> RingPaint {
        RingPaint {
            alpha,
            pulsing: 0.0,
            progress: 1.0,
            ox: 0.0,
            oy: 0.0,
            ow: 0.0,
            oh: 0.0,
            r: 0.0,
            path: Vec::new(),
            distances: Vec::new(),
            total_len: 500.0,
            head_len: 200.0,
            wave_phase: 0.0,
            arm_t: 0.0,
        }
    }

    fn comet_points() -> Vec<(f64, f64, f64)> {
        (0..=50)
            .map(|i| (i as f64 * 10.0, 0.0, i as f64 * 10.0))
            .collect()
    }

    #[test]
    fn comet_segments_stop_at_the_head() {
        let points = comet_points();
        let segments: Vec<_> = comet_segments(&points, &comet_plan(1.0), (1.0, 1.0, 1.0)).collect();
        assert!(
            !segments.is_empty(),
            "the comet body must survive the filter"
        );
        assert!(
            segments.iter().all(|s| s.x2 <= 200.0),
            "a segment past the head was drawn",
        );
        assert_eq!(segments[0].x1, 0.0);
        assert_eq!(segments[0].x2, 10.0);
    }

    #[test]
    fn comet_segments_drop_pieces_below_the_cutoff() {
        let points = comet_points();
        let drawn = comet_segments(&points, &comet_plan(0.0), (1.0, 1.0, 1.0)).count();
        assert_eq!(drawn, 0, "an invisible frame must yield no segments");
    }

    #[test]
    fn head_is_fully_gone_before_completion() {
        assert!(ring_head_fade(1.0, 0.0).abs() < 1e-9);
        assert!(
            ring_head_fade(0.98, 0.0) < 0.01,
            "head still visible near completion",
        );
        // And it is bright early on.
        assert!(ring_head_fade(0.4, 0.0) > 0.5);
    }

    #[test]
    fn head_fade_is_monotonic_after_it_starts_dissolving() {
        let mut prev = f64::INFINITY;
        for i in 0..=50 {
            let p = RING_HEAD_FADE_FROM + (1.0 - RING_HEAD_FADE_FROM) * i as f64 / 50.0;
            let f = ring_head_fade(p, 0.0);
            assert!(f <= prev + 1e-9, "head brightened at p={p}");
            prev = f;
        }
    }

    #[test]
    fn head_blooms_outward_as_it_dissolves() {
        let early = ring_head_radius(0.5);
        let late = ring_head_radius(1.0);
        assert!(late > early, "head must expand while fading");
        assert!((early - RING_HEAD_RADIUS).abs() < 1e-9);
    }

    #[test]
    fn ring_head_index_lands_within_one_segment_of_head_len() {
        let path =
            rounded_rectangle_perimeter(0.0, 0.0, 120.0, 32.0, 16.0, RoundedRectArcSteps::Auto);
        let (distances, total) = path_distances(&path);
        let mut pts = Vec::new();
        resample_perimeter(&path, &distances, total, RING_SEGMENT_PX, &mut pts);
        for p in [0.1, 0.3, 0.5, 0.8, 1.0] {
            let head_len = total * p;
            let idx = ring_head_index(head_len, total, pts.len());
            assert!(
                (pts[idx].2 - head_len).abs() <= RING_SEGMENT_PX + 1e-9,
                "head point {idx} is {}px from head_len {head_len}",
                (pts[idx].2 - head_len).abs(),
            );
        }
    }

    #[test]
    fn ring_head_index_is_bounded_and_monotonic() {
        // Clamps into the valid range, including the seam point at full ring.
        assert_eq!(ring_head_index(0.0, 100.0, 10), 1);
        assert_eq!(ring_head_index(100.0, 100.0, 10), 9);
        let mut prev = 0usize;
        for i in 0..=20 {
            let idx = ring_head_index(100.0 * i as f64 / 20.0, 100.0, 10);
            assert!(idx >= prev, "head index regressed at {i}");
            prev = idx;
        }
    }

    #[test]
    fn ring_head_index_handles_degenerate_input() {
        assert_eq!(ring_head_index(50.0, 100.0, 0), 0);
        assert_eq!(ring_head_index(50.0, 100.0, 1), 0);
        // A zero path length must not produce NaN.
        assert_eq!(ring_head_index(0.0, 0.0, 10), 1);
        assert_eq!(ring_head_index(5.0, 0.0, 10), 1);
    }

    #[test]
    fn ring_head_disc_fractions_and_falloff() {
        let steps = RING_HEAD_STEPS;
        // Discs are numbered 1..=steps from the inside out, so walking `k`
        // upward walks outward from the head centre: the radius grows with
        // every step while the falloff dims, which is the same statement as
        // "brightness increases inward".
        let mut prev_radius = 0.0;
        let mut prev_falloff = f64::INFINITY;
        for k in 1..=steps {
            let (radius_frac, falloff) = ring_head_disc(k, steps);
            assert!(
                (0.0..=1.0).contains(&radius_frac),
                "radius out of range: {radius_frac}"
            );
            assert!(
                (0.0..=1.0).contains(&falloff),
                "falloff out of range: {falloff}"
            );
            assert!(
                radius_frac > prev_radius,
                "disc radius must grow outward at k={k}"
            );
            assert!(falloff < prev_falloff, "falloff must dim outward at k={k}");
            prev_radius = radius_frac;
            prev_falloff = falloff;
        }
        // The outermost disc spans the whole head radius, so the stack covers
        // the head exactly rather than stopping short of the rim.
        assert_eq!(ring_head_disc(steps, steps).0, 1.0);
        // Innermost disc is unattenuated; the outermost carries the exponent.
        assert_eq!(ring_head_disc(1, steps).1, 1.0);
        let (_, outer) = ring_head_disc(steps, steps);
        assert!((outer - (1.0 / steps as f64).powf(RING_HEAD_FALLOFF_EXP)).abs() < 1e-12);
    }

    #[test]
    fn ring_head_disc_clamps_its_inputs() {
        assert_eq!(ring_head_disc(0, 4), ring_head_disc(1, 4));
        assert_eq!(ring_head_disc(9, 4), ring_head_disc(4, 4));
        // Zero steps collapses to a single full-radius, full-alpha disc.
        assert_eq!(ring_head_disc(1, 0), (1.0, 1.0));
    }

    /// These are all `const`, so an `assert!(CONST)` in a `#[test]` is folded
    /// away at compile time and the test passes whatever the constants say —
    /// `clippy::assertions_on_constants` is right about that. `const _` blocks
    /// are evaluated during compilation, so an inequality that stops holding
    /// fails the build instead of a test nobody would have read anyway.
    const _: () = {
        // Roughly one 8-bit alpha step (1/255 ≈ 0.0039): below it a disc would
        // contribute less than a single alpha step and is not worth painting.
        assert!(RING_HEAD_FADE_CUTOFF > 0.0);
        assert!(RING_HEAD_FADE_CUTOFF <= 1.0 / 255.0 * 1.5);
        // The comet's per-segment cutoff is deliberately the coarser of the two
        // -- hundreds of segments per frame versus a handful of discs -- but
        // must still stay within a few 8-bit alpha steps.
        assert!(RING_SEGMENT_ALPHA_CUTOFF > RING_HEAD_FADE_CUTOFF);
        assert!(RING_SEGMENT_ALPHA_CUTOFF <= 1.0 / 255.0 * 4.0);
        // The path-length guard must stay far below any real pixel distance.
        assert!(RING_PATH_LEN_EPSILON > 0.0 && RING_PATH_LEN_EPSILON < 1e-3);
    };

    /// A resampled perimeter of the size the pills actually draw.
    fn sample_ring() -> (Vec<(f64, f64, f64)>, f64) {
        let path =
            rounded_rectangle_perimeter(0.0, 0.0, 120.0, 32.0, 16.0, RoundedRectArcSteps::Auto);
        let (distances, total) = path_distances(&path);
        let mut points = Vec::new();
        resample_perimeter(&path, &distances, total, RING_SEGMENT_PX, &mut points);
        (points, total)
    }

    #[test]
    fn ring_layers_reports_nothing_to_paint_for_degenerate_frames() {
        let (points, total) = sample_ring();
        // Fewer than two points, a faded-out ring and a comet that has not
        // set off all mean "draw nothing" — the renderers rely on this to
        // avoid indexing an empty buffer.
        assert!(RingLayers::new(&points[..1], total * 0.5, total, 0.5, 0.0, 1.0).is_none());
        assert!(RingLayers::new(&[], total * 0.5, total, 0.5, 0.0, 1.0).is_none());
        assert!(RingLayers::new(&points, total * 0.5, total, 0.5, 0.0, 0.0).is_none());
        assert!(RingLayers::new(&points, 0.0, total, 0.0, 0.0, 1.0).is_none());
        assert!(RingLayers::new(&points, total * 0.5, total, 0.5, 0.0, 1.0).is_some());
    }

    #[test]
    fn ring_layers_places_the_head_on_the_shared_index() {
        let (points, total) = sample_ring();
        for p in [0.05, 0.4, 1.0] {
            let head_len = total * p;
            let layers = RingLayers::new(&points, head_len, total, p, 0.0, 1.0).unwrap();
            // Same placement the shadow arc slices to, so the halo can never
            // stop short of (or run past) the head it sits under.
            assert_eq!(
                layers.head_index,
                ring_head_index(head_len, total, points.len())
            );
            let (hx, hy, _) = points[layers.head_index];
            assert_eq!((layers.head_x, layers.head_y), (hx, hy));
            assert!(layers.head_index < points.len());
        }
    }

    #[test]
    fn ring_layers_shadow_passes_carry_the_ring_alpha() {
        let (points, total) = sample_ring();
        let ring_alpha = 0.4;
        let layers = RingLayers::new(&points, total * 0.5, total, 0.5, 0.0, ring_alpha).unwrap();
        let passes: Vec<(f64, f64)> = layers.shadow_passes().collect();
        assert_eq!(passes.len(), RING_SHADOW_LAYERS.len());
        for (&(want_w, want_a), &(got_w, got_a)) in RING_SHADOW_LAYERS.iter().zip(passes.iter()) {
            assert_eq!(got_w, want_w);
            // Applied exactly once — a renderer multiplying by `alpha` again
            // would darken the halo quadratically as the ring fades.
            assert!((got_a - want_a * ring_alpha).abs() < 1e-12);
        }
    }

    #[test]
    fn ring_layers_discs_are_painted_outermost_first() {
        let (points, total) = sample_ring();
        let layers = RingLayers::new(&points, total * 0.3, total, 0.3, 0.0, 1.0).unwrap();
        for discs in [
            layers.head_discs().collect::<Vec<_>>(),
            layers.underlay_discs().collect::<Vec<_>>(),
        ] {
            assert_eq!(discs.len(), RING_HEAD_STEPS);
            // Widest and dimmest first, so each brighter disc lands on top.
            for pair in discs.windows(2) {
                assert!(pair[1].radius < pair[0].radius, "discs must shrink inward");
                assert!(pair[1].alpha > pair[0].alpha, "discs must brighten inward");
            }
            assert!((discs[0].radius - ring_head_radius(0.3)).abs() < 1e-12);
            for d in &discs {
                assert_eq!((d.cx, d.cy), (layers.head_x, layers.head_y));
                assert!((0.0..=1.0).contains(&d.alpha));
            }
        }
    }

    #[test]
    fn ring_layers_underlay_tracks_the_head_it_sits_under() {
        let (points, total) = sample_ring();
        let layers = RingLayers::new(&points, total * 0.3, total, 0.3, 0.0, 1.0).unwrap();
        let head: Vec<_> = layers.head_discs().collect();
        let under: Vec<_> = layers.underlay_discs().collect();
        assert_eq!(head.len(), under.len());
        for (h, u) in head.iter().zip(under.iter()) {
            // Same geometry, so the dark disc is never visible around the rim
            // of the silver one it is meant to back.
            assert_eq!(h.radius, u.radius);
            assert!(u.alpha < h.alpha, "underlay must stay dimmer than the head");
        }
    }

    #[test]
    fn ring_layers_drops_disc_stacks_once_the_head_dissolves() {
        let (points, total) = sample_ring();
        // At completion the head is gone; nothing bright (or dark) may be
        // left parked at the seam.
        let done = RingLayers::new(&points, total, total, 1.0, 0.0, 1.0).unwrap();
        assert_eq!(done.head_discs().count(), 0);
        assert_eq!(done.underlay_discs().count(), 0);
        // Same story once the ring has nearly faded out after release.
        let faint = RingLayers::new(&points, total * 0.3, total, 0.3, 0.0, 0.001).unwrap();
        assert_eq!(faint.head_discs().count(), 0);
        assert_eq!(faint.underlay_discs().count(), 0);
        // But the shadow arc still exists while any ring is visible.
        assert_eq!(faint.shadow_passes().count(), RING_SHADOW_LAYERS.len());
    }

    #[test]
    fn shadow_layers_fall_off_outward() {
        // Widths grow and alphas shrink monotonically, so the passes sum to a
        // halo that is strongest at the ring and fades outward.
        let mut prev_w = 0.0;
        let mut prev_a = f64::INFINITY;
        let mut total = 0.0;
        for &(w, a) in RING_SHADOW_LAYERS {
            assert!(w > prev_w, "layer widths must grow");
            assert!(a < prev_a, "layer alphas must shrink");
            assert!((0.0..=1.0).contains(&a), "layer alpha out of range: {a}");
            prev_w = w;
            prev_a = a;
            total += a;
        }
        // Combined alpha stays low so dark backdrops remain unaffected.
        assert!(total < 0.3, "combined shadow alpha too strong: {total}");
    }

    #[test]
    fn inflate_starts_midway_through_the_hold() {
        assert_eq!(inflate_target(0.0, true, false), 0.0);
        assert_eq!(inflate_target(INFLATE_PRE_AT, true, false), 0.0);
        let mid = inflate_target(0.8, true, false);
        assert!(
            mid > 0.0 && mid < 1.0,
            "expected partial pre-inflate, got {mid}"
        );
        // Arming completes it.
        assert_eq!(inflate_target(1.0, true, true), 1.0);
        // Not held: fully deflated.
        assert_eq!(inflate_target(0.9, false, false), 0.0);
    }

    #[test]
    fn pre_inflate_never_exceeds_its_cap() {
        let full = inflate_target(1.0, true, false);
        assert!((full - INFLATE_PRE_AMOUNT).abs() < 1e-9);
    }

    #[test]
    fn press_dip_decays_and_yields_to_inflate() {
        let at_press = press_dip(0.0, 0.0);
        assert!((at_press - PRESS_DIP).abs() < 1e-9);
        assert!(press_dip(0.2, 0.0) < at_press);
        // Once the pill inflates the dip is suppressed.
        assert_eq!(press_dip(0.0, 1.0), 0.0);
    }

    #[test]
    fn drag_affordance_stays_closed_until_the_hold_passes_the_delay() {
        // A plain press opens nothing, however long the frame has counted it,
        // until it is strictly past the same delay the outline waits behind.
        assert!(!drag_affordance_active(false, true, 0.0));
        assert!(!drag_affordance_active(false, true, LONG_PRESS_HOLD_DELAY));
        assert!(drag_affordance_active(
            false,
            true,
            LONG_PRESS_HOLD_DELAY + 1e-6
        ));
        // An armed drag opens it regardless of the hold flags, and nothing
        // pressed shows nothing.
        assert!(drag_affordance_active(true, false, 0.0));
        assert!(!drag_affordance_active(false, false, 10.0));
    }

    #[test]
    fn ordinary_click_never_starts_the_drag_label_crossfade() {
        let inflate_t = Cell::new(0.0);
        let inflate_velocity = Cell::new(0.0);
        let drag_label_t = Cell::new(0.0);
        let drag_label_velocity = Cell::new(0.0);
        let gesture = |long_press_active: bool, long_press_elapsed: f64, dragging: bool| DragTick {
            inflate_t: &inflate_t,
            inflate_velocity: &inflate_velocity,
            drag_label_t: &drag_label_t,
            drag_label_velocity: &drag_label_velocity,
            long_press_active,
            long_press_elapsed,
            dragging,
        };
        let frame = 1.0 / 60.0;

        // The click itself: press down, hold for less than the delay, release.
        // Every frame of it runs through the shared spring, and the label must
        // never leave zero -- this is the flicker issue #477 is about.
        let mut held = 0.0;
        while held < LONG_PRESS_HOLD_DELAY {
            tick_drag(&gesture(true, held, false), frame);
            assert_eq!(
                drag_label_t.get(),
                0.0,
                "an ordinary press must not start the crossfade at {held:.3}s"
            );
            held += frame;
        }
        for _ in 0..10 {
            tick_drag(&gesture(false, 0.0, false), frame);
        }
        assert_eq!(
            drag_label_t.get(),
            0.0,
            "a released press must leave the label where it started"
        );

        // Past the delay the same hold does open it, so the gate is the delay
        // and not a permanent mute.
        tick_drag(&gesture(true, LONG_PRESS_HOLD_DELAY + 0.05, false), frame);
        assert!(drag_label_t.get() > 0.0);
        // And an armed drag still opens it outright.
        for _ in 0..120 {
            tick_drag(&gesture(false, 0.0, true), frame);
        }
        assert!((drag_label_t.get() - 1.0).abs() < 1e-6);
    }

    #[test]
    fn press_feedback_compresses_on_pointer_down_and_eases_out_after_release() {
        let press = PressFeedback::new();
        let frame = 1.0 / 60.0;

        // At rest the pill starts at full size, never mid-press.
        for _ in 0..5 {
            press.tick(false, frame);
            assert_eq!(press.dip(0.0), 0.0);
        }

        // The first frame of a press already compresses.
        press.tick(true, frame);
        let pressed = press.dip(0.0);
        assert!(pressed > 0.0 && pressed <= PRESS_DIP);

        // Held, the curve decays; it never resets while the button is down.
        press.tick(true, frame);
        let held = press.dip(0.0);
        assert!(held < pressed && held > 0.0);

        // Release eases the rest of the way: the first released frame is
        // still compressed, then the curve falls monotonically to rest. No
        // snap to zero, no bounce back up.
        press.tick(false, frame);
        let released = press.dip(0.0);
        assert!(released > 0.0 && released < held);
        let mut previous = released;
        for _ in 0..60 {
            press.tick(false, frame);
            let current = press.dip(0.0);
            assert!(
                current <= previous,
                "the restore must never bounce back up: {current} > {previous}"
            );
            previous = current;
        }
        assert!(
            previous < 1e-6,
            "one second after release, rest: {previous}"
        );
    }

    #[test]
    fn press_feedback_keeps_its_curve_when_a_cancelled_hold_still_holds_the_button() {
        let press = PressFeedback::new();
        let frame = 1.0 / 60.0;

        press.tick(true, frame);
        press.tick(true, frame);
        let before_cancel = press.dip(0.0);

        // A movement cancels the hold: the gesture flags fall, the button
        // does not. The compression keeps decaying on the same curve -- no
        // reset to the top of a press that did not restart, no snap to rest
        // while the finger is still down.
        for _ in 0..5 {
            press.tick(true, frame);
        }
        let after_cancel = press.dip(0.0);
        assert!(after_cancel < before_cancel && after_cancel > 0.0);

        // A genuine new press opens at the top again.
        press.tick(false, frame);
        press.tick(true, frame);
        assert!(press.dip(0.0) > after_cancel);
    }

    #[test]
    fn a_press_the_handlers_latched_still_opens_at_the_top_of_the_curve() {
        let frame = 1.0 / 60.0;
        let press = PressFeedback::new();
        press.tick(true, frame);
        for _ in 0..20 {
            press.tick(true, frame);
        }
        let decayed = press.dip(0.0);

        // Release and re-press both land between frame ticks, so the pointer
        // never reads as up at a boundary. The handlers latch the press and
        // the next frame opens the curve again instead of inheriting the
        // first click's decay.
        press.record_press();
        press.tick(true, frame);

        let fresh = PressFeedback::new();
        fresh.tick(true, frame);
        assert_eq!(
            press.dip(0.0),
            fresh.dip(0.0),
            "a latched press must restart on the very frame it is seen"
        );
        assert!(fresh.dip(0.0) > decayed);
    }

    /// A host that exists to drive [`RingHost::tick_hold_and_ring`] with the
    /// reduced-motion preference under the test's control, so the preference
    /// is toggled through the real frame tick instead of asserted around it.
    struct PreferenceHost {
        ring: RingState,
        press: PressFeedback,
        reduced: Cell<bool>,
        pointer_down: Cell<bool>,
        long_press_active: Cell<bool>,
        long_press_elapsed: Cell<f64>,
        dragging: Cell<bool>,
        inflate_t: Cell<f64>,
        inflate_velocity: Cell<f64>,
        drag_label_t: Cell<f64>,
        drag_label_velocity: Cell<f64>,
        phase: Cell<Phase>,
        hovered: Cell<bool>,
        assistant_active: Cell<bool>,
        assistant_compact: Cell<bool>,
        pause_t: Cell<f64>,
        pause_velocity: Cell<f64>,
        cancel_t: Cell<f64>,
        cancel_velocity: Cell<f64>,
        scroll_offset: Cell<f64>,
        content_height: Cell<f64>,
        viewport_height: Cell<f64>,
        should_stick: Cell<bool>,
        flash_visible: Cell<bool>,
        flash_timer: Cell<f64>,
        flash_t: Cell<f64>,
        flash_velocity: Cell<f64>,
        flash_action: RefCell<Option<String>>,
        flash_action_label: RefCell<Option<String>>,
        flash_reject_action: RefCell<Option<String>>,
        flash_reject_action_label: RefCell<Option<String>>,
        ring_points: RefCell<Vec<(f64, f64, f64)>>,
    }

    impl Default for PreferenceHost {
        fn default() -> Self {
            Self {
                ring: RingState::new(),
                press: PressFeedback::new(),
                reduced: Cell::new(false),
                pointer_down: Cell::new(false),
                long_press_active: Cell::new(false),
                long_press_elapsed: Cell::new(0.0),
                dragging: Cell::new(false),
                inflate_t: Cell::new(0.0),
                inflate_velocity: Cell::new(0.0),
                drag_label_t: Cell::new(0.0),
                drag_label_velocity: Cell::new(0.0),
                phase: Cell::new(Phase::Idle),
                hovered: Cell::new(false),
                assistant_active: Cell::new(false),
                assistant_compact: Cell::new(false),
                pause_t: Cell::new(0.0),
                pause_velocity: Cell::new(0.0),
                cancel_t: Cell::new(0.0),
                cancel_velocity: Cell::new(0.0),
                scroll_offset: Cell::new(0.0),
                content_height: Cell::new(0.0),
                viewport_height: Cell::new(0.0),
                should_stick: Cell::new(false),
                flash_visible: Cell::new(false),
                flash_timer: Cell::new(0.0),
                flash_t: Cell::new(0.0),
                flash_velocity: Cell::new(0.0),
                flash_action: RefCell::new(None),
                flash_action_label: RefCell::new(None),
                flash_reject_action: RefCell::new(None),
                flash_reject_action_label: RefCell::new(None),
                ring_points: RefCell::new(Vec::new()),
            }
        }
    }

    impl RingHost for PreferenceHost {
        fn ring(&self) -> &RingState {
            &self.ring
        }
        fn ring_gesture(&self) -> RingGesture {
            RingGesture {
                pointer_down: self.pointer_down.get(),
                long_press_active: self.long_press_active.get(),
                long_press_elapsed: self.long_press_elapsed.get(),
                dragging: self.dragging.get(),
                reduced_motion: self.reduced.get(),
            }
        }
        fn press_feedback(&self) -> &PressFeedback {
            &self.press
        }
        fn reduced_motion(&self) -> bool {
            self.reduced.get()
        }
        fn drag_tick(&self) -> DragTick<'_> {
            DragTick {
                inflate_t: &self.inflate_t,
                inflate_velocity: &self.inflate_velocity,
                drag_label_t: &self.drag_label_t,
                drag_label_velocity: &self.drag_label_velocity,
                long_press_active: self.long_press_active.get(),
                long_press_elapsed: self.long_press_elapsed.get(),
                dragging: self.dragging.get(),
            }
        }
        fn hold_tail(&self) -> HoldTail<'_> {
            HoldTail {
                phase: self.phase.get(),
                hovered: self.hovered.get(),
                assistant_active: self.assistant_active.get(),
                assistant_compact: self.assistant_compact.get(),
                pause_t: &self.pause_t,
                pause_velocity: &self.pause_velocity,
                cancel_t: &self.cancel_t,
                cancel_velocity: &self.cancel_velocity,
                scroll_offset: &self.scroll_offset,
                content_height: self.content_height.get(),
                viewport_height: self.viewport_height.get(),
                should_stick: self.should_stick.get(),
                stiffness: LABEL_SPRING_STIFFNESS,
            }
        }
        fn flash_tick(&self, tooltip_revealed: bool) -> FlashTick<'_> {
            FlashTick {
                visible: &self.flash_visible,
                timer: &self.flash_timer,
                t: &self.flash_t,
                velocity: &self.flash_velocity,
                action: &self.flash_action,
                action_label: &self.flash_action_label,
                reject_action: &self.flash_reject_action,
                reject_action_label: &self.flash_reject_action_label,
                tooltip_revealed,
                stiffness: LABEL_SPRING_STIFFNESS,
            }
        }
        fn inflate(&self) -> f64 {
            self.inflate_t.get()
        }
        fn ring_points(&self) -> &RefCell<Vec<(f64, f64, f64)>> {
            &self.ring_points
        }
        fn ring_paint(
            &self,
            _pill: PillRect,
            _pill_radius: f64,
            _hold_delay: f64,
            _hold_duration: f64,
            _body: Option<&boundary::BodyPlan>,
        ) -> Option<RingPaint> {
            // The preference's effect on the painted plan is covered by the
            // locate tests; this host only drives the frame tick.
            None
        }
    }

    #[test]
    fn reduced_motion_keeps_the_clicks_own_feedback() {
        // Reduced motion removes decorative travel, not the feedback that
        // tells a click happened. Toggle the preference through the shared
        // frame tick itself: the press compression must come up with the
        // preference off, with it on, and across a flip mid-press.
        let dt = 1.0 / 60.0;
        let press_with_motion = PreferenceHost::default();
        press_with_motion.pointer_down.set(true);
        for _ in 0..4 {
            press_with_motion.tick_hold_and_ring(dt);
        }
        let with_motion = press_with_motion.press_feedback().dip(0.0);
        assert!(
            with_motion > 0.0,
            "a press with reduced motion off must compress"
        );

        let press_still = PreferenceHost {
            reduced: Cell::new(true),
            ..PreferenceHost::default()
        };
        press_still.pointer_down.set(true);
        for _ in 0..4 {
            press_still.tick_hold_and_ring(dt);
        }
        let still = press_still.press_feedback().dip(0.0);
        assert!(
            still > 0.0,
            "a press with reduced motion on must compress the same way"
        );
        assert_eq!(
            still, with_motion,
            "the press clock reads the pointer, not the preference"
        );

        // Flipping the preference mid-press flows through the same tick: the
        // gesture now reports reduced motion and the compression continues.
        press_with_motion.reduced.set(true);
        assert!(press_with_motion.ring_gesture().reduced_motion);
        for _ in 0..4 {
            press_with_motion.tick_hold_and_ring(dt);
        }
        assert!(
            press_with_motion.press_feedback().dip(0.0) > 0.0,
            "flipping reduced motion mid-press must not drop the feedback"
        );

        // The drag affordance still waits for the delay under reduced motion.
        assert!(!drag_affordance_active(false, true, 0.05));
        assert!(drag_affordance_active(
            false,
            true,
            LONG_PRESS_HOLD_DELAY + 0.01
        ));
    }

    #[test]
    fn all_three_pills_take_click_feedback_from_the_shared_press_clock() {
        let manifest = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        for crate_dir in ["rust_gtk_pill", "rust_macos_pill", "rust_windows_pill"] {
            // The painter reads the shared press clock, never the gesture
            // flag: the flag is what used to snap the scale on release.
            let draw =
                std::fs::read_to_string(manifest.join(format!("../{crate_dir}/src/draw.rs")))
                    .unwrap_or_else(|e| panic!("{crate_dir} draw.rs: {e}"));
            assert!(
                draw.contains("state.press_feedback.dip("),
                "{crate_dir}: the press dip must come from PressFeedback"
            );
            assert!(
                !draw.contains("press_dip(state.long_press_elapsed"),
                "{crate_dir}: the press dip must not read the hold clock"
            );

            // The platform frame tick advances the shared sequence once and
            // keeps no spring of its own for the drag label or the inflate:
            // a second copy is what ran them at twice dt.
            let tick_src = std::fs::read_to_string(manifest.join(format!(
                "../{crate_dir}/src/{}",
                if crate_dir == "rust_macos_pill" {
                    "app.rs"
                } else {
                    "pill.rs"
                }
            )))
            .unwrap_or_else(|e| panic!("{crate_dir} tick source: {e}"));
            let tick_body = tick_src
                .split("fn tick(")
                .nth(1)
                .and_then(|rest| rest.split("\n}\n").next())
                .unwrap_or_else(|| panic!("{crate_dir}: fn tick not found"));
            assert!(
                tick_body.contains("tick_hold_and_ring("),
                "{crate_dir}: fn tick must run the shared sequence"
            );
            // The inline copies addressed the cells directly (`&state.x`); a
            // reintroduced duplicate spring shows up as one of these.
            for duplicate in [
                "&state.drag_label_t",
                "&state.inflate_t",
                "&state.pause_t",
                "&state.cancel_t",
            ] {
                assert!(
                    !tick_body.contains(duplicate),
                    "{crate_dir}: fn tick must not re-run the shared spring for {duplicate}"
                );
            }

            // The state owns one press clock, wired into the shared host.
            let state_src =
                std::fs::read_to_string(manifest.join(format!("../{crate_dir}/src/state.rs")))
                    .unwrap_or_else(|e| panic!("{crate_dir} state.rs: {e}"));
            assert!(
                state_src.contains("press_feedback: rust_pill_shared::PressFeedback::new()")
                    || tick_src.contains("press_feedback: rust_pill_shared::PressFeedback::new()"),
                "{crate_dir}: PillState must own a PressFeedback"
            );
        }

        // And the shared host is what ticks it.
        let shared = std::fs::read_to_string(manifest.join("src/lib.rs"))
            .unwrap_or_else(|e| panic!("lib.rs: {e}"));
        let hold_and_ring = shared
            .split("fn tick_hold_and_ring(")
            .nth(1)
            .and_then(|rest| rest.split("\n    }").next())
            .unwrap_or("tick_hold_and_ring not found");
        assert!(
            hold_and_ring.contains("press_feedback()"),
            "tick_hold_and_ring must advance the press clock"
        );
        assert!(
            hold_and_ring.contains("pointer_down"),
            "the press clock must read the physical pointer"
        );
    }

    #[test]
    fn ring_alpha_rises_fast_and_exits_faster_than_it_enters() {
        // Reaches near-full within the rise window.
        let risen = ring_alpha(true, HOLD_DELAY + RING_ALPHA_RISE, 0.0, HOLD_DELAY);
        assert!(
            risen > 0.99,
            "alpha should be up by the rise window: {risen}"
        );
        // Release is an accelerating curve: the first half sheds less than the
        // second, i.e. it lingers then drops.
        let half = ring_alpha(false, 0.0, LONG_PRESS_RING_FADE * 0.5, HOLD_DELAY);
        assert!(
            (half - 0.75).abs() < 1e-9,
            "expected quadratic exit, got {half}"
        );
        assert_eq!(
            ring_alpha(false, 0.0, LONG_PRESS_RING_FADE, HOLD_DELAY),
            0.0
        );
    }

    #[test]
    fn ring_alpha_is_monotonic_while_fading() {
        let mut prev = 1.0;
        for i in 0..=40 {
            let t = LONG_PRESS_RING_FADE * i as f64 / 40.0;
            let a = ring_alpha(false, 0.0, t, HOLD_DELAY);
            assert!(a <= prev + 1e-9, "alpha rose during fade at t={t}");
            prev = a;
        }
        assert_eq!(prev, 0.0);
    }

    #[test]
    fn release_drift_is_bounded() {
        assert_eq!(ring_release_drift(0.0), 0.0);
        let full = ring_release_drift(LONG_PRESS_RING_FADE);
        assert!((full - RING_RELEASE_DRIFT).abs() < 1e-9);
        // Saturates rather than running away.
        assert!((ring_release_drift(10.0) - RING_RELEASE_DRIFT).abs() < 1e-9);
    }

    #[test]
    fn resample_produces_evenly_spaced_points() {
        let path =
            rounded_rectangle_perimeter(0.0, 0.0, 120.0, 32.0, 16.0, RoundedRectArcSteps::Auto);
        let (distances, total) = path_distances(&path);
        let mut out = Vec::new();
        resample_perimeter(&path, &distances, total, RING_SEGMENT_PX, &mut out);

        assert!(out.len() > 24);
        // First and last land on the seam.
        assert!(out[0].2.abs() < 1e-9);
        assert!((out.last().unwrap().2 - total).abs() < 1e-9);

        // Spacing is uniform to within a hair.
        let expected = total / (out.len() - 1) as f64;
        for w in out.windows(2) {
            let gap = w[1].2 - w[0].2;
            assert!((gap - expected).abs() < 1e-9, "uneven spacing: {gap}");
            // Points stay on the path, so the chord never exceeds the arc.
            let chord = ((w[1].0 - w[0].0).powi(2) + (w[1].1 - w[0].1).powi(2)).sqrt();
            assert!(chord <= gap + 1e-9);
        }
    }

    #[test]
    fn resample_reuses_the_caller_buffer() {
        let path =
            rounded_rectangle_perimeter(0.0, 0.0, 120.0, 32.0, 16.0, RoundedRectArcSteps::Auto);
        let (distances, total) = path_distances(&path);
        let mut out = Vec::new();
        resample_perimeter(&path, &distances, total, RING_SEGMENT_PX, &mut out);
        let first_len = out.len();
        let cap = out.capacity();
        resample_perimeter(&path, &distances, total, RING_SEGMENT_PX, &mut out);
        assert_eq!(out.len(), first_len, "buffer must be cleared, not appended");
        assert_eq!(out.capacity(), cap, "second pass must not reallocate");
    }

    #[test]
    fn resample_tolerates_degenerate_input() {
        let mut out = Vec::new();
        resample_perimeter(&[], &[], 0.0, RING_SEGMENT_PX, &mut out);
        assert!(out.is_empty());
        resample_perimeter(&[(0.0, 0.0)], &[0.0], 0.0, RING_SEGMENT_PX, &mut out);
        assert!(out.is_empty());
    }

    #[test]
    fn easings_are_well_behaved_at_their_endpoints() {
        for f in [
            smootherstep as fn(f64) -> f64,
            ease_out_cubic as fn(f64) -> f64,
            ease_out_expo as fn(f64) -> f64,
        ] {
            assert!(f(0.0).abs() < 1e-9);
            assert!((f(1.0) - 1.0).abs() < 1e-9);
            // Clamped outside the unit interval.
            assert!(f(-5.0).abs() < 1e-9);
            assert!((f(5.0) - 1.0).abs() < 1e-9);
        }
    }

    #[test]
    fn advance_ring_pins_alpha_while_held_and_fades_after() {
        let mut a = RingAnim {
            release_elapsed: LONG_PRESS_RING_FADE,
            ..Default::default()
        };
        let hd = 0.12;
        // Held: alpha rises to full.
        for _ in 0..20 {
            advance_ring(
                &mut a,
                RingTick {
                    held: true,
                    dragging: false,
                    progress: 0.5,
                    delta_seconds: 0.016,
                },
                hd,
            );
        }
        assert!(
            a.alpha > 0.99,
            "alpha should be pinned high while held: {}",
            a.alpha
        );
        assert!((a.release_progress - 0.5).abs() < 1e-9);

        // Released: fades to zero and stays there.
        for _ in 0..60 {
            advance_ring(
                &mut a,
                RingTick {
                    held: false,
                    dragging: false,
                    progress: 0.0,
                    delta_seconds: 0.016,
                },
                hd,
            );
        }
        assert_eq!(a.alpha, 0.0);
    }

    #[test]
    fn advance_ring_records_the_level_reached_at_release() {
        let mut a = RingAnim::default();
        let hd = 0.12;
        advance_ring(
            &mut a,
            RingTick {
                held: true,
                dragging: false,
                progress: 0.37,
                delta_seconds: 0.016,
            },
            hd,
        );
        advance_ring(
            &mut a,
            RingTick {
                held: false,
                dragging: false,
                progress: 0.0,
                delta_seconds: 0.016,
            },
            hd,
        );
        assert!(
            (a.release_progress - 0.37).abs() < 1e-9,
            "must fade from the level reached"
        );
    }

    #[test]
    fn dragging_pins_release_progress_to_a_full_ring() {
        let mut a = RingAnim::default();
        advance_ring(
            &mut a,
            RingTick {
                held: true,
                dragging: true,
                progress: 0.2,
                delta_seconds: 0.016,
            },
            0.12,
        );
        assert_eq!(a.release_progress, 1.0);
    }

    #[test]
    fn arm_ramps_in_while_dragging_and_out_after() {
        let mut a = RingAnim::default();
        let hd = 0.12;
        for _ in 0..(ARM_RAMP_IN / 0.016) as usize + 2 {
            advance_ring(
                &mut a,
                RingTick {
                    held: true,
                    dragging: true,
                    progress: 1.0,
                    delta_seconds: 0.016,
                },
                hd,
            );
        }
        assert_eq!(a.arm_t, 1.0);
        for _ in 0..(ARM_RAMP_OUT / 0.016) as usize + 2 {
            advance_ring(
                &mut a,
                RingTick {
                    held: false,
                    dragging: false,
                    progress: 0.0,
                    delta_seconds: 0.016,
                },
                hd,
            );
        }
        assert_eq!(a.arm_t, 0.0);
    }

    /// Regression: `RingAnim` uses non-zero sentinels, so a derived all-zeroes
    /// `Default` would mean "a pulse is running" and "the button was released
    /// this instant" — painting a phantom ring on the very first frame.
    #[test]
    fn default_starts_idle_and_faded_out() {
        let a = RingAnim::default();
        assert!(
            !pulse_is_running(a.arm_pulse),
            "a fresh anim must not be mid-pulse",
        );
        assert_eq!(a.arm_pulse, PULSE_IDLE);
        // Seeded past the end of the fade, so the ring starts invisible.
        assert_eq!(a.release_elapsed, LONG_PRESS_RING_FADE);
        assert_eq!(ring_alpha(false, 0.0, a.release_elapsed, 0.12), 0.0);
    }

    #[test]
    fn arm_pulse_runs_once_and_retires() {
        let mut a = RingAnim::default();
        assert!(!pulse_is_running(a.arm_pulse));

        a.arm_pulse = pulse_armed();
        assert!(pulse_is_running(a.arm_pulse));
        assert_eq!(pulse_progress(a.arm_pulse), 0.0);

        let mut ticks = 0;
        while pulse_is_running(a.arm_pulse) && ticks < 1000 {
            advance_ring(
                &mut a,
                RingTick {
                    held: true,
                    dragging: true,
                    progress: 1.0,
                    delta_seconds: 0.016,
                },
                0.12,
            );
            ticks += 1;
        }
        assert!(ticks < 1000, "pulse never retired");
        assert!(!pulse_is_running(a.arm_pulse));
        // A retired pulse reports a finished ramp, so renderers skip it.
        assert_eq!(pulse_progress(a.arm_pulse), 1.0);
    }

    #[test]
    fn release_fades_from_the_reached_alpha_and_never_snaps_up() {
        let mut a = RingAnim::default();
        let hd = 0.12;
        // A press that only just crossed the hold delay: the outline has
        // started rising but is nowhere near full opacity.
        advance_ring(
            &mut a,
            RingTick {
                held: true,
                dragging: false,
                progress: 0.04,
                delta_seconds: 0.016,
            },
            hd,
        );
        let reached = a.alpha;
        assert!(
            reached > 0.0 && reached < 1.0,
            "a brief hold should stop below full alpha: {reached}"
        );
        // The first released frame continues from that level; snapping to a
        // full ring here is the ordinary-click flash this guards against.
        advance_ring(
            &mut a,
            RingTick {
                held: false,
                dragging: false,
                progress: 0.0,
                delta_seconds: 0.016,
            },
            hd,
        );
        assert!(
            a.alpha <= reached + 1e-9,
            "release must not snap the outline up: {} > {reached}",
            a.alpha
        );
        // The fade still completes.
        for _ in 0..60 {
            advance_ring(
                &mut a,
                RingTick {
                    held: false,
                    dragging: false,
                    progress: 0.0,
                    delta_seconds: 0.016,
                },
                hd,
            );
        }
        assert_eq!(a.alpha, 0.0);
    }

    #[test]
    fn a_press_that_never_holds_paints_no_ring_on_release() {
        let mut a = RingAnim::default();
        let hd = 0.12;
        // Sub-delay presses accumulate release time only; with no held frame
        // there is no release level, so the release frame must paint nothing.
        for _ in 0..8 {
            advance_ring(
                &mut a,
                RingTick {
                    held: false,
                    dragging: false,
                    progress: 0.0,
                    delta_seconds: 0.016,
                },
                hd,
            );
        }
        assert_eq!(a.alpha, 0.0);
        assert_eq!(a.release_alpha, 0.0);
    }

    #[test]
    fn advance_ring_tolerates_a_negative_delta() {
        let mut a = RingAnim::default();
        advance_ring(
            &mut a,
            RingTick {
                held: true,
                dragging: false,
                progress: 0.5,
                delta_seconds: -1.0,
            },
            0.12,
        );
        assert!(a.press_elapsed >= 0.0);
        assert!((0.0..=1.0).contains(&a.alpha));
    }

    #[test]
    fn eligible_action_emits_feedback() {
        assert!(can_emit_interaction_feedback(true, false));
    }

    #[test]
    fn loading_action_is_inert() {
        assert!(!can_emit_interaction_feedback(true, true));
    }

    #[test]
    fn unavailable_action_is_inert() {
        assert!(!can_emit_interaction_feedback(false, false));
        assert!(!can_emit_interaction_feedback(false, true));
    }

    #[test]
    fn style_tooltip_follows_hover_mid_take_so_the_chevrons_stay_clickable() {
        // A running take must not pin the tooltip open, but the pointer on
        // the pill still reveals it mid-take so a chevron click switches style.
        assert!(style_tooltip_visible(false, 3, false, true, 1.0));
        // The pin was the bug: recording with the pointer elsewhere keeps
        // the tooltip faded out.
        assert!(!style_tooltip_visible(false, 3, false, false, 1.0));
    }

    #[test]
    fn style_tooltip_stays_hidden_while_paused() {
        // Paused keeps the tooltip hidden even on hover, as it was before
        // the rule was shared.
        assert!(!style_tooltip_visible(false, 3, true, true, 1.0));
        assert!(!style_tooltip_visible(false, 3, true, false, 1.0));
    }

    #[test]
    fn style_tooltip_is_hover_revealed_when_idle_or_processing() {
        assert!(style_tooltip_visible(false, 3, false, true, 1.0));
        // Processing the finished take keeps the hover reveal.
        assert!(style_tooltip_visible(false, 3, false, true, 0.5));
        assert!(!style_tooltip_visible(false, 3, false, false, 1.0));
    }

    #[test]
    fn style_tooltip_stays_hidden_when_it_has_nothing_to_switch() {
        // One active style leaves nothing to cycle, and the assistant panel
        // owns the window; a collapsing pill must not float a tooltip either.
        assert!(!style_tooltip_visible(false, 1, false, true, 1.0));
        assert!(!style_tooltip_visible(true, 3, false, true, 1.0));
        assert!(!style_tooltip_visible(false, 3, false, true, 0.1));
    }

    #[test]
    fn style_tooltip_fades_when_a_take_starts_under_a_parked_pointer() {
        // The repro the pure rule could not decide on its own: the pointer
        // never leaves the pill, yet the tooltip must fade when the take
        // starts.
        let gate = StyleTooltipGate::default();
        assert_eq!(style_tooltip_target(&gate, false, 3, false, true, 1.0), 1.0);
        gate.set_take_running(true);
        assert_eq!(style_tooltip_target(&gate, false, 3, false, true, 1.0), 0.0);
    }

    #[test]
    fn style_tooltip_returns_after_the_pointer_leaves_and_re_enters() {
        // Mid-take hover re-entry reveals the tooltip again, keeping the
        // chevrons clickable while recording.
        let gate = StyleTooltipGate::default();
        gate.set_take_running(true);
        assert_eq!(style_tooltip_target(&gate, false, 3, false, true, 1.0), 0.0);
        // Pointer leaves the pill: the latch releases.
        assert!(!gate.is_suppressed(false));
        assert_eq!(style_tooltip_target(&gate, false, 3, false, true, 1.0), 1.0);
    }

    #[test]
    fn style_tooltip_latch_releases_when_the_take_ends() {
        // A pointer parked on the pill through the whole take gets the
        // tooltip back once the take ends (Idle or Loading).
        let gate = StyleTooltipGate::default();
        gate.set_take_running(true);
        assert_eq!(style_tooltip_target(&gate, false, 3, false, true, 1.0), 0.0);
        gate.set_take_running(false);
        assert_eq!(style_tooltip_target(&gate, false, 3, false, true, 1.0), 1.0);
        // Hover never dropped, so a later take must re-latch cleanly.
        gate.set_take_running(true);
        assert_eq!(style_tooltip_target(&gate, false, 3, false, true, 1.0), 0.0);
    }

    /// Regression: the latch must release even when the pure rule is false
    /// when the pointer leaves. Evaluating the gate only behind
    /// style_tooltip_visible() skipped is_suppressed() whenever the tooltip
    /// was ineligible for another reason (single style, assistant panel,
    /// collapsed pill), so the tooltip stayed hidden on the next hover entry
    /// in the same take.
    #[test]
    fn style_tooltip_latch_releases_while_the_rule_is_false_for_other_reasons() {
        let gate = StyleTooltipGate::default();
        gate.set_take_running(true);
        // Pointer leaves while only one style is active: the rule is false,
        // but the leave must still release the latch.
        assert_eq!(
            style_tooltip_target(&gate, false, 1, false, false, 1.0),
            0.0
        );
        // A second style becomes active and the pointer re-enters mid-take.
        assert_eq!(style_tooltip_target(&gate, false, 3, false, true, 1.0), 1.0);
    }

    #[test]
    fn flash_banner_yields_the_strip_to_a_revealed_tooltip() {
        // The retranscribing banner has no action button: hovering the pill
        // must swap it for the style selector instead of sitting on top of it.
        assert_eq!(flash_banner_target(true, false, true), 0.0);
        // Pointer leaves before the banner expires: it returns.
        assert_eq!(flash_banner_target(true, false, false), 1.0);
    }

    #[test]
    fn a_banner_that_keeps_the_strip_ignores_the_tooltip() {
        // An interactive banner (cancel-dictation confirm) and a terminal
        // outcome must not vanish the moment the pill is hovered. The outcome
        // is the only report of whether the take was kept, so it must not
        // expire behind the selector; the tooltip waits beneath either banner.
        assert_eq!(flash_banner_target(true, true, true), 1.0);
        assert_eq!(flash_banner_target(true, true, false), 1.0);
    }

    /// A toast can offer a reject button with no accept button. The draw code
    /// paints and registers the reject button from the reject label alone, so
    /// hit testing has to accept that toast as interactive too. macOS gated
    /// the hit test on `flash_action` alone, so the drawn reject button sat
    /// there and could not be clicked.
    #[test]
    fn a_reject_only_toast_is_clickable() {
        assert!(
            flash_banner_is_clickable(false, true, 1.0),
            "a toast with only a reject button draws that button, so it must be hit-testable"
        );
    }

    #[test]
    fn an_accept_only_toast_is_clickable() {
        assert!(flash_banner_is_clickable(true, false, 1.0));
        assert!(flash_banner_is_clickable(true, true, 1.0));
    }

    #[test]
    fn a_toast_with_no_buttons_is_not_clickable() {
        // An informational banner (retranscribing) draws no buttons, so it must
        // not claim input: the click would fall through to the pill behind it.
        assert!(!flash_banner_is_clickable(false, false, 1.0));
    }

    #[test]
    fn a_toast_is_only_clickable_once_it_has_mostly_faded_in() {
        // Both platforms hold the buttons inert until the banner is mostly
        // drawn, so a click during the scale-in does not fire an action for a
        // button the user has not seen yet.
        assert!(!flash_banner_is_clickable(true, true, 0.49));
        assert!(flash_banner_is_clickable(true, true, 0.5));
        assert!(flash_banner_is_clickable(false, true, 0.5));
    }

    #[test]
    fn flash_banner_stays_hidden_when_not_visible() {
        assert_eq!(flash_banner_target(false, false, false), 0.0);
        assert_eq!(flash_banner_target(false, true, true), 0.0);
    }

    #[test]
    fn scoped_dismissal_only_clears_the_matching_action_or_safety_owner() {
        assert!(toast_dismiss_matches(None, None, None, None));
        assert!(toast_dismiss_matches(None, Some("other"), None, None));
        assert!(toast_dismiss_matches(
            Some("cancel#one"),
            Some("cancel#one"),
            None,
            None
        ));
        assert!(!toast_dismiss_matches(
            Some("cancel#one"),
            Some("cancel#two"),
            None,
            None
        ));
        assert!(!toast_dismiss_matches(Some("cancel#one"), None, None, None));
        assert!(toast_dismiss_matches(
            None,
            None,
            Some("owner-a"),
            Some("owner-a")
        ));
        assert!(!toast_dismiss_matches(
            None,
            None,
            Some("owner-a"),
            Some("owner-b")
        ));
        assert!(!toast_dismiss_matches(
            None,
            Some("other"),
            Some("owner-a"),
            None
        ));
    }

    #[test]
    fn only_a_live_scoped_stop_cancel_prompt_overrides_hidden_visibility() {
        for (visible, action, expected) in [
            (true, Some("cancel_recording_stop#owner"), true),
            (false, Some("cancel_recording_stop#owner"), false),
            (true, Some("cancel_recording_stop#"), false),
            (true, Some("cancel_recording_stop"), false),
            (true, Some("confirm_cancel_transcription"), false),
            (true, None, false),
        ] {
            let owns_attention = is_recording_stop_safety_notice(visible, false, action);
            assert_eq!(owns_attention, expected);
            assert_eq!(
                should_show_pill(PillVisibility::Hidden, true, owns_attention, false, false),
                expected
            );
        }
    }

    #[test]
    fn safety_notice_does_not_overlap_native_typing_entry() {
        assert_eq!(safety_notice_top(300.0, true, 304.0, 6.0, 32.0), 266.0);
        assert_eq!(safety_notice_top(200.0, true, 304.0, 6.0, 32.0), 200.0);
        assert_eq!(safety_notice_top(300.0, false, 304.0, 6.0, 32.0), 300.0);
    }

    #[test]
    fn safety_notice_fits_available_width_without_enlarging_short_messages() {
        assert_eq!(safety_notice_fit_scale(200.0, 584.0), 1.0);
        assert_eq!(safety_notice_fit_scale(800.0, 400.0), 0.5);
        assert_eq!(safety_notice_fit_scale(800.0, -1.0), 0.0);
        assert_eq!(safety_notice_fit_scale(0.0, 400.0), 1.0);
    }

    #[test]
    fn microphone_safety_notice_overrides_hidden_visibility_only_while_visible() {
        assert!(is_recording_stop_safety_notice(true, true, None));
        assert!(!is_recording_stop_safety_notice(false, true, None));
        assert!(!is_recording_stop_safety_notice(true, false, None));
    }

    #[test]
    fn actionable_flash_owns_a_surface_without_becoming_an_assistant_panel() {
        for (visible, action, reject_action, expected) in [
            (true, Some("open_clipboard_transcript#one"), None, true),
            (true, None, Some("ignore#two"), true),
            (false, Some("open_clipboard_transcript#one"), None, false),
            (true, Some(""), None, false),
            (true, None, None, false),
        ] {
            let owns_surface = answerable_surface_owns(false, visible, action, reject_action);
            assert_eq!(owns_surface, expected);
            assert!(answerable_surface_owns(
                true,
                visible,
                action,
                reject_action
            ));
            // WhileActive and Hidden both reveal the banner after Loading -> Idle.
            assert_eq!(
                should_show_pill(
                    PillVisibility::WhileActive,
                    false,
                    owns_surface,
                    false,
                    false
                ),
                expected
            );
            assert_eq!(
                should_show_pill(PillVisibility::Hidden, false, owns_surface, false, false),
                expected
            );
            // This predicate is only the flash/banner contribution. Callers OR
            // it with `owns_panel()` for visibility but keep panel layout keyed
            // to `owns_panel()` alone.
        }
    }

    #[test]
    fn hidden_pill_stays_hidden_while_recording() {
        assert!(!should_show_pill(
            PillVisibility::Hidden,
            true,
            false,
            false,
            false
        ));
        assert!(!should_show_pill(
            PillVisibility::Hidden,
            false,
            false,
            false,
            false
        ));
    }

    #[test]
    fn hidden_pill_still_shows_when_it_owns_the_surface() {
        assert!(should_show_pill(
            PillVisibility::Hidden,
            false,
            true,
            false,
            false
        ));
        assert!(should_show_pill(
            PillVisibility::Hidden,
            true,
            true,
            false,
            false
        ));
    }

    #[test]
    fn while_active_shows_only_when_busy() {
        assert!(!should_show_pill(
            PillVisibility::WhileActive,
            false,
            false,
            false,
            false
        ));
        assert!(should_show_pill(
            PillVisibility::WhileActive,
            true,
            false,
            false,
            false
        ));
        assert!(should_show_pill(
            PillVisibility::WhileActive,
            false,
            true,
            false,
            false
        ));
    }

    /// The readout a dictation ends on arrives after the phase is idle, so under
    /// `WhileActive` it used to be drawn into a window the caller had already
    /// hidden. A visible banner keeps the surface mapped for as long as it is up.
    #[test]
    fn while_active_keeps_the_pill_mapped_for_a_banner() {
        assert!(should_show_pill(
            PillVisibility::WhileActive,
            false,
            false,
            false,
            true
        ));
    }

    /// `Hidden` withholds the pill from messages its owner chose not to see, so a
    /// banner does not override it. The answerable banner still does, through
    /// `owns_surface`.
    #[test]
    fn a_hidden_pill_is_not_revealed_by_a_banner() {
        assert!(!should_show_pill(
            PillVisibility::Hidden,
            false,
            false,
            false,
            true
        ));
    }

    /// A locate replay over a non-answerable banner stays click-through: the
    /// banner has nothing to click, so the pill must not eat a click aimed at the
    /// app underneath it.
    #[test]
    fn a_locate_over_a_banner_stays_click_through() {
        assert!(locate_is_the_only_reason_shown(
            PillVisibility::WhileActive,
            false,
            false,
            true
        ));
    }

    #[test]
    fn persistent_always_shows() {
        assert!(should_show_pill(
            PillVisibility::Persistent,
            false,
            false,
            false,
            false
        ));
        assert!(should_show_pill(
            PillVisibility::Persistent,
            true,
            false,
            false,
            false
        ));
    }

    #[test]
    fn locate_indication_reveals_a_hidden_pill_without_changing_the_preference() {
        for preference in [
            PillVisibility::Hidden,
            PillVisibility::WhileActive,
            PillVisibility::Persistent,
        ] {
            assert!(should_show_pill(preference, false, false, true, false));
            assert!(
                !should_show_pill(preference, false, false, false, false)
                    || preference == PillVisibility::Persistent
            );
        }
    }

    #[test]
    fn locate_timeline_sweeps_then_fades_inside_its_pulse_window() {
        let tail = if RING_PULSE_DURATION > LONG_PRESS_RING_FADE {
            RING_PULSE_DURATION
        } else {
            LONG_PRESS_RING_FADE
        };
        assert!(locate_held(0.0));
        assert!(locate_held(LOCATE_FILL_SECONDS - 0.01));
        assert!(!locate_held(LOCATE_FILL_SECONDS));
        assert!(locate_active(0.0));
        assert!(locate_active(LOCATE_FILL_SECONDS));
        assert!(locate_active(LOCATE_FILL_SECONDS + tail - 0.01));
        assert!(!locate_active(LOCATE_FILL_SECONDS + tail));
        assert!(!locate_active(-0.01));
        assert!(!locate_active(f64::NAN));
    }

    #[test]
    fn locate_progress_fills_monotonically_and_arrives_complete() {
        assert_eq!(locate_progress(0.0), 0.0);
        assert!(locate_progress(0.01) > 0.0);
        assert_eq!(locate_progress(LOCATE_FILL_SECONDS), 1.0);
        let mut previous = 0.0;
        for step in 0..20 {
            let progress = locate_progress(LOCATE_FILL_SECONDS * step as f64 / 19.0);
            assert!(progress >= previous);
            previous = progress;
        }
    }

    #[test]
    fn locate_step_cancels_before_writing_ring_state() {
        let cancelled = advance_locate(true, LOCATE_FILL_SECONDS * 0.5, 0.016, true);
        assert_eq!(
            cancelled,
            LocateStep {
                active: false,
                elapsed: 0.0,
                arm_pulse: false
            }
        );
        let inactive = advance_locate(false, 0.0, 0.016, false);
        assert!(!inactive.active);
        assert_eq!(inactive.elapsed, 0.0);
    }

    #[test]
    fn locate_step_arms_the_pulse_at_the_fill_boundary_and_ends_cleanly() {
        let before = advance_locate(true, 0.0, 0.01, false);
        assert!(before.active);
        assert!(!before.arm_pulse);
        assert!((before.elapsed - 0.01).abs() < 1e-9);

        let crossing = advance_locate(true, LOCATE_FILL_SECONDS - 0.01, 0.02, false);
        assert!(crossing.active);
        assert!(crossing.arm_pulse);

        let end = advance_locate(
            true,
            LOCATE_FILL_SECONDS + RING_PULSE_DURATION,
            0.016,
            false,
        );
        assert!(!end.active);
        assert_eq!(end.elapsed, 0.0);
    }

    #[test]
    fn pointer_gestures_outrank_a_locate_replay() {
        assert!(!locate_yields_to_pointer(false, false, false));
        assert!(locate_yields_to_pointer(true, false, false));
        assert!(locate_yields_to_pointer(false, true, false));
        assert!(locate_yields_to_pointer(false, false, true));
    }

    /// Records every ring field so `apply_to` can be checked against a frame.
    #[derive(Default)]
    struct RecordingRing {
        values: RefCell<[f64; 7]>,
    }

    impl RingSink for RecordingRing {
        fn set_alpha(&self, value: f64) {
            self.values.borrow_mut()[0] = value;
        }
        fn set_release_alpha(&self, value: f64) {
            self.values.borrow_mut()[1] = value;
        }
        fn set_release_progress(&self, value: f64) {
            self.values.borrow_mut()[2] = value;
        }
        fn set_press_elapsed(&self, value: f64) {
            self.values.borrow_mut()[3] = value;
        }
        fn set_release_elapsed(&self, value: f64) {
            self.values.borrow_mut()[4] = value;
        }
        fn set_arm_t(&self, value: f64) {
            self.values.borrow_mut()[5] = value;
        }
        fn set_arm_pulse(&self, value: f64) {
            self.values.borrow_mut()[6] = value;
        }
    }

    #[test]
    fn ring_frame_reaches_every_sink_field() {
        let frame = RingAnim {
            alpha: 0.6,
            release_alpha: 0.55,
            release_progress: 0.5,
            press_elapsed: 0.4,
            release_elapsed: 0.3,
            arm_t: 0.2,
            arm_pulse: 0.1,
        };
        let sink = RecordingRing::default();
        frame.apply_to(&sink);
        assert_eq!(*sink.values.borrow(), [0.6, 0.55, 0.5, 0.4, 0.3, 0.2, 0.1]);
    }

    #[test]
    fn reset_frame_clears_every_sink_field_except_the_seeded_release_timer() {
        let sink = RecordingRing {
            values: RefCell::new([1.0; 7]),
        };
        RingAnim::default().apply_to(&sink);
        let values = *sink.values.borrow();
        assert_eq!(values[0], 0.0);
        assert_eq!(values[1], 0.0);
        assert_eq!(values[2], 0.0);
        assert_eq!(values[3], 0.0);
        assert_eq!(values[4], LONG_PRESS_RING_FADE);
        assert_eq!(values[5], 0.0);
        assert!(values[6] < 0.0);
    }

    #[test]
    fn locate_step_is_stable_across_random_frame_times_and_cancels_cleanly() {
        let mut seed: u64 = 0x335335;
        let mut random = || {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1);
            (seed >> 33) as f64 / (1u64 << 31) as f64
        };
        let tail = if RING_PULSE_DURATION > LONG_PRESS_RING_FADE {
            RING_PULSE_DURATION
        } else {
            LONG_PRESS_RING_FADE
        };

        for _ in 0..2000 {
            let mut active = true;
            let mut elapsed = 0.0;
            let mut pulses = 0;
            for _ in 0..100 {
                let dt = random() * 0.05;
                let step = advance_locate(active, elapsed, dt, false);
                if step.arm_pulse {
                    pulses += 1;
                }
                if !step.active {
                    assert_eq!(step.elapsed, 0.0);
                    break;
                }
                assert!(step.elapsed >= elapsed);
                assert!(step.elapsed < LOCATE_FILL_SECONDS + tail);
                active = step.active;
                elapsed = step.elapsed;
            }
            assert!(pulses <= 1);

            let cancel_at = random() * (LOCATE_FILL_SECONDS + tail);
            let cancelled = advance_locate(true, cancel_at, random() * 0.05, true);
            assert!(!cancelled.active);
            assert_eq!(cancelled.elapsed, 0.0);
            assert!(!cancelled.arm_pulse);
        }
    }

    #[test]
    fn style_tooltip_stays_hidden_while_paused_even_after_re_entry() {
        // Paused hides the tooltip regardless of the latch, and a resume
        // re-latches so the tooltip does not pop in under a parked pointer.
        let gate = StyleTooltipGate::default();
        gate.set_take_running(true);
        gate.is_suppressed(false);
        assert_eq!(style_tooltip_target(&gate, false, 3, true, true, 1.0), 0.0);
        gate.set_take_running(true);
        assert_eq!(style_tooltip_target(&gate, false, 3, false, true, 1.0), 0.0);
    }

    #[test]
    fn a_button_fully_inside_the_band_is_untouched() {
        assert_eq!(
            clip_span_to_band(120.0, 44.0, 100.0, 200.0),
            Some((120.0, 44.0))
        );
    }

    #[test]
    fn a_button_sliding_off_the_top_keeps_only_the_visible_strip() {
        // 20 of the 44 points scrolled above the panel, so only the lower 24
        // may take a click.
        assert_eq!(
            clip_span_to_band(80.0, 44.0, 100.0, 200.0),
            Some((100.0, 24.0))
        );
    }

    #[test]
    fn a_button_sliding_off_the_bottom_keeps_only_the_visible_strip() {
        assert_eq!(
            clip_span_to_band(280.0, 44.0, 100.0, 200.0),
            Some((280.0, 20.0))
        );
    }

    #[test]
    fn a_button_with_its_centre_inside_still_loses_its_hidden_half() {
        // This is the case the centre test got wrong: the top half is off the
        // panel, painted over by the chrome, and must not be clickable.
        let (top, height) =
            clip_span_to_band(90.0, 44.0, 100.0, 200.0).expect("the lower half is still on screen");
        assert_eq!(top, 100.0);
        assert_eq!(height, 34.0);
    }

    #[test]
    fn a_button_with_its_centre_outside_keeps_the_sliver_that_shows() {
        // The mirror case: the centre test dropped this one even though a
        // visible sliver is still on the panel.
        assert_eq!(
            clip_span_to_band(70.0, 44.0, 100.0, 200.0),
            Some((100.0, 14.0))
        );
    }

    #[test]
    fn a_button_scrolled_clear_of_the_band_is_dropped() {
        assert_eq!(clip_span_to_band(20.0, 44.0, 100.0, 200.0), None);
        assert_eq!(clip_span_to_band(400.0, 44.0, 100.0, 200.0), None);
    }

    #[test]
    fn an_unscaled_transform_leaves_the_rectangle_where_it_was() {
        assert_eq!(
            scaled_click_rect(300.0, 40.0, 60.0, 22.0, 200.0, 51.0, 1.0),
            (300.0, 40.0, 60.0, 22.0)
        );
    }

    #[test]
    fn a_scaled_button_is_registered_where_it_is_painted() {
        // The toast banner is drawn from half size up, about its centre, so the
        // button on the banner's right edge is painted 50 points further left
        // and half as wide while the banner is half size. A rectangle left at 300
        // covers the empty space to the right of the button the user can see.
        let (x, y, w, h) = scaled_click_rect(300.0, 40.0, 60.0, 22.0, 200.0, 51.0, 0.5);
        assert_eq!((x, y, w, h), (250.0, 45.5, 30.0, 11.0));
    }

    #[test]
    fn scaling_a_button_gives_the_rectangle_the_transform_paints() {
        // The property the call sites rely on: the rectangle this returns, put
        // back through the same transform, is the rectangle the draw code laid
        // out. A rectangle left unscaled does not survive that round trip at any
        // step of the animation, which is the whole defect.
        let (x, y, w, h) = (300.0, 40.0, 60.0, 22.0);
        let (cx, cy) = (200.0, 51.0);
        for step in 0..=10 {
            let scale = 0.5 + 0.5 * f64::from(step) / 10.0;
            let (rx, ry, rw, rh) = scaled_click_rect(x, y, w, h, cx, cy, scale);
            for (corner_x, corner_y) in [(rx, ry), (rx + rw, ry + rh)] {
                let painted_x = cx + (corner_x - cx) / scale;
                let painted_y = cy + (corner_y - cy) / scale;
                let expected_x = if corner_x == rx { x } else { x + w };
                let expected_y = if corner_y == ry { y } else { y + h };
                assert!(
                    (painted_x - expected_x).abs() < 1e-9 && (painted_y - expected_y).abs() < 1e-9,
                    "at scale {scale} the painted corner came back at ({painted_x}, {painted_y}) \
                     instead of ({expected_x}, {expected_y})"
                );
            }
        }
    }

    #[test]
    fn a_button_touching_a_band_edge_is_dropped() {
        // Zero visible height is nothing to click.
        assert_eq!(clip_span_to_band(56.0, 44.0, 100.0, 200.0), None);
        assert_eq!(clip_span_to_band(300.0, 44.0, 100.0, 200.0), None);
    }

    #[test]
    fn review_preview_bounding_preserves_short_text() {
        let text = "This is a brief transcribed sentence.";
        let (preview, truncated) = bound_review_preview_text(text);
        assert!(!truncated);
        assert_eq!(preview, text);
    }

    #[test]
    fn review_preview_bounding_truncates_huge_transcripts_cleanly() {
        let word = "transcription ";
        let huge_text = word.repeat(10_000); // ~140,000 characters
        let (preview, truncated) = bound_review_preview_text(&huge_text);

        assert!(truncated);
        // In characters: the budget is a character budget, and a byte assertion
        // would pass for a preview that kept a fraction of it.
        assert!(preview.chars().count() <= MAX_REVIEW_PREVIEW_CHARS + 60);
        assert!(preview.contains("Full transcript preserved"));
        // The range the function read is the budget's, not the transcript's:
        // an offset proportional to the input is what made every rendered frame
        // cost time proportional to the whole transcript.
        let end =
            review_preview_scan_end(&huge_text).expect("a transcript of this size is over budget");
        assert!(
            end < MAX_REVIEW_PREVIEW_CHARS * 8,
            "the scan read {end} bytes of a {} byte transcript",
            huge_text.len()
        );
    }

    #[test]
    fn ellipsize_keeps_text_that_already_fits() {
        let text = "short prompt";
        let out = ellipsize_to_fit(text, |_| true);
        assert_eq!(out, text);
        assert!(!out.contains('…'));
    }

    #[test]
    fn ellipsize_cuts_by_whole_characters_on_multibyte_text() {
        // A fixed byte subtraction from `len()` lands inside these characters
        // and panics, which is what the three pill renderers used to do.
        let text = "プロンプトのプレビューを表示する長いテキスト".repeat(4);
        let limit = 60.0;
        let out = ellipsize_to_fit(&text, |candidate| candidate.chars().count() as f64 <= limit);
        assert!(out.ends_with('…'));
        assert!(out.chars().count() as f64 <= limit);
        assert!(text.starts_with(out.trim_end_matches('…')));
    }

    #[test]
    fn ellipsize_falls_back_to_a_lone_ellipsis_when_nothing_fits() {
        assert_eq!(ellipsize_to_fit("prompt", |_| false), "…");
    }

    #[test]
    fn ellipsize_returns_the_longest_prefix_that_fits() {
        let text = "abcdefghij";
        let out = ellipsize_to_fit(text, |candidate| candidate.chars().count() <= 5);
        // Four characters plus the ellipsis is the widest five-character cut,
        // and the six-character candidate does not fit.
        assert_eq!(out, "abcd…");
    }

    #[test]
    fn review_preview_bounding_respects_utf8_multibyte_boundaries() {
        let emoji_text = "🎙️✨⚡🦀".repeat(1000);
        let (preview, truncated) = bound_review_preview_text(&emoji_text);
        assert!(truncated);
        assert!(preview.chars().count() <= MAX_REVIEW_PREVIEW_CHARS + 60);
    }

    #[test]
    fn review_preview_bounding_spends_the_budget_in_characters_not_bytes() {
        // The budget is documented in characters, so a multibyte transcript has
        // to get all of it. Measuring `str::len` spent 3000 *bytes* instead,
        // which for this text is about 700 characters: a CJK or emoji transcript
        // lost two thirds of the preview it was allowed.
        let text = "🎙️✨⚡🦀".repeat(1000); // 4_000 characters, ~17_000 bytes
        assert!(
            text.len() > MAX_REVIEW_PREVIEW_CHARS * 4,
            "the fixture must be over budget in both units to be meaningful"
        );
        let (preview, truncated) = bound_review_preview_text(&text);
        assert!(truncated);

        let shown = preview
            .strip_suffix("\n… [Full transcript preserved for insert]")
            .expect("the truncation notice is appended to a bounded preview");
        assert!(
            shown.chars().count() >= MAX_REVIEW_PREVIEW_CHARS - 4,
            "preview kept {} characters of a {MAX_REVIEW_PREVIEW_CHARS} character budget",
            shown.chars().count()
        );
    }

    #[test]
    fn review_preview_bounding_leaves_multibyte_text_at_the_budget_intact() {
        // A transcript exactly on the budget must not be truncated at all, which
        // a byte comparison got wrong in the other direction: 3000 CJK
        // characters are 9000 bytes, so the byte check truncated text that
        // fitted the documented limit.
        let text = "あ".repeat(MAX_REVIEW_PREVIEW_CHARS);
        assert!(text.len() > MAX_REVIEW_PREVIEW_CHARS);
        let (preview, truncated) = bound_review_preview_text(&text);
        assert!(
            !truncated,
            "text exactly on the character budget was truncated"
        );
        assert_eq!(preview, text);
    }

    #[test]
    fn review_preview_bounding_keeps_the_budget_when_whitespace_is_sparse() {
        // The trim back to a word boundary searched the whole 3000-character
        // window for the last whitespace, so a transcript that mentions a word
        // once near the top and then runs on kept 2 characters of a
        // 3000-character budget. Long unbroken runs — a URL, a hash, a CJK
        // sentence — are exactly where the budget exists to bound layout, so
        // the trim may only give back a character or two, never the window.
        let text = format!("{} {}", "Hi", "あ".repeat(MAX_REVIEW_PREVIEW_CHARS * 2));
        let (preview, truncated) = bound_review_preview_text(&text);
        assert!(truncated);
        let shown = preview
            .strip_suffix("\n… [Full transcript preserved for insert]")
            .expect("the truncation notice is appended to a bounded preview");
        // The floor, not the trim window, is the point: 64 characters back is
        // the worst a bounded trim can give up. Asserting it against
        // `MAX_REVIEW_PREVIEW_CHARS - REVIEW_PREVIEW_TRIM_WINDOW` made the
        // comparison hold for any budget — shrink the budget to 600 and the
        // fixture still kept 600 characters against a floor of 536. The
        // numbers are written out so moving either constant has to move this
        // test deliberately.
        assert!(
            shown.chars().count() >= 3000 - 64,
            "preview kept {} characters of a 3000 character budget",
            shown.chars().count()
        );
        // This fixture has no whitespace anywhere near the cut, so the trim
        // cannot fire at all and the preview keeps the budget to the character.
        // That is the strongest form of the claim and it pins the budget's
        // size, not just the trim's reach.
        assert_eq!(
            shown.chars().count(),
            3000,
            "a transcript with no whitespace near the cut must keep the whole budget"
        );
    }

    #[test]
    fn review_preview_budget_is_3000_characters() {
        // `MAX_REVIEW_PREVIEW_CHARS` is public and every test that mentions it
        // compares against it, so a change to its value silently changed the
        // meaning of all of them: 3000 -> 600 left every assertion passing while
        // the preview quietly shrank to a fifth of its budget. The budget is a
        // documented promise about layout cost, so it is pinned against the
        // literal 3000 here, and separately from the trim window.
        let at_budget = "a".repeat(3000);
        let (whole, truncated) = bound_review_preview_text(&at_budget);
        assert!(
            !truncated,
            "3000 characters fit the budget, so nothing should be trimmed"
        );
        assert_eq!(whole.chars().count(), 3000);

        // One character over: the preview is trimmed, and what survives the
        // trim is exactly the budget.
        let over = "a".repeat(3001);
        let (preview, truncated) = bound_review_preview_text(&over);
        assert!(truncated);
        let shown = preview
            .strip_suffix("\n… [Full transcript preserved for insert]")
            .expect("the truncation notice is appended to a bounded preview");
        assert_eq!(shown.chars().count(), 3000);

        // The budget is in characters, not bytes: 3000 CJK characters are 9000
        // bytes and must still fit whole.
        let cjk = "あ".repeat(3000);
        assert!(cjk.len() > 3000);
        let (preview, truncated) = bound_review_preview_text(&cjk);
        assert!(
            !truncated,
            "3000 characters are 9000 bytes but still on budget"
        );
        assert_eq!(preview.chars().count(), 3000);
    }

    #[test]
    fn review_preview_bounding_reads_the_same_range_at_every_length() {
        // The preview is bounded on the render path, once per drawn frame, so
        // `chars().count()` walking the entire transcript made every frame linear
        // in the full text size.
        //
        // What is asserted here is the range the function reads, not how long it
        // takes: a stopwatch around a sub-microsecond call is a test that fails
        // on a contended runner and under a sanitizer, and the range is the thing
        // that actually bounds the work. It is a property of the budget and not
        // of the input's length, so the same two fixtures must produce the same
        // offset and the same preview whether one is barely over budget and the
        // other is ten million characters.
        let barely_over = "word ".repeat(MAX_REVIEW_PREVIEW_CHARS / 5 + 2);
        let huge = "word ".repeat(2_000_000); // 10M characters
        assert!(
            barely_over.chars().count() > MAX_REVIEW_PREVIEW_CHARS,
            "the baseline must itself be over budget or it would return early"
        );

        let small_end = review_preview_scan_end(&barely_over);
        let huge_end = review_preview_scan_end(&huge);
        assert!(
            small_end.is_some() && huge_end.is_some(),
            "both fixtures must be over the budget"
        );
        assert_eq!(
            small_end, huge_end,
            "the scan stopped at a different offset for a longer transcript, so its \
             cost still scales with the input"
        );

        let (small_preview, small_truncated) = bound_review_preview_text(&barely_over);
        let (huge_preview, huge_truncated) = bound_review_preview_text(&huge);
        assert!(small_truncated && huge_truncated);
        assert_eq!(
            small_preview.chars().count(),
            huge_preview.chars().count(),
            "a ten-million character transcript produced a different preview length than a \
             barely-over-budget one"
        );
    }

    // ── Idle/drag label crossfade ──────────────────────────────────────
    //
    // `label_crossfade_alpha` and `label_slide_y` are called by all three pill
    // renderers on every drawn frame and had no test at all: three mutations to
    // `label_crossfade_alpha` — dropping `(1.0 - drag_t)` from the idle arm,
    // swapping the two arms, and dropping `expand_t` from the idle arm — left
    // the suite green. The last is a visible regression by itself, so these
    // tests pin the contract rather than the arithmetic.

    /// The cutoff is the width of the crossfade, so its value is the thing the
    /// handoff depends on. Pinned as a number: 0.01 left both labels drawn for
    /// 96% of the transition, and 0.275 (exactly half the peak) would blink a
    /// blank frame at `drag_t == 0.5` because the renderers gate on `>`.
    #[test]
    fn label_alpha_cutoff_sits_just_under_half_the_peak() {
        assert!(
            (LABEL_ALPHA_CUTOFF - 0.2475).abs() < 1e-12,
            "LABEL_ALPHA_CUTOFF is {LABEL_ALPHA_CUTOFF}"
        );
        let half_peak = LABEL_BASE_ALPHA * 0.5;
        assert!(
            LABEL_ALPHA_CUTOFF < half_peak,
            "at or above half the peak, both arms fall under the cutoff together at \
             drag_t == 0.5 and the pill draws no label for a frame"
        );
    }

    #[test]
    fn label_crossfade_hands_over_around_the_midpoint_without_a_blank_frame() {
        // Both alphas above the cutoff at once is the smudge the cutoff exists
        // to prevent; neither above it is a blank frame. At 45% of peak the
        // overlap is one frame wide and it straddles the midpoint.
        let mut overlap_frames = Vec::new();
        let mut blank_frames = Vec::new();
        let mut both_drawn = 0;
        let mut neither_drawn = 0;
        for step in 0..=1000 {
            let drag_t = step as f64 / 1000.0;
            let (idle, drag) = label_crossfade_alpha(drag_t, 1.0);
            let idle_drawn = idle > LABEL_ALPHA_CUTOFF;
            let drag_drawn = drag > LABEL_ALPHA_CUTOFF;
            match (idle_drawn, drag_drawn) {
                (true, true) => both_drawn += 1,
                (false, false) => neither_drawn += 1,
                _ => {}
            }
            if idle_drawn && drag_drawn {
                overlap_frames.push(drag_t);
            }
            if !idle_drawn && !drag_drawn {
                blank_frames.push(drag_t);
            }
        }

        assert!(
            blank_frames.is_empty(),
            "no label is drawn for drag_t in {blank_frames:?}: the pill blinks"
        );
        // The window is open at both ends and the grid has 1001 samples, so
        // (0.45, 0.55) holds 99 of them.
        assert_eq!(
            overlap_frames.len(),
            99,
            "both labels are drawn across {both_drawn}/1000 of the transition"
        );
        // The first and last overlapping samples bracket the window, which is
        // open: the edges fall at 0.45 and 0.55 in `drag_t`.
        let (lo, hi) = (overlap_frames[0], overlap_frames[overlap_frames.len() - 1]);
        assert!(
            (0.4505..0.452).contains(&lo) && (0.548..0.5495).contains(&hi),
            "the overlap window runs from {lo} to {hi}, not from 0.45 to 0.55"
        );
        // The edges are the cutoff as a fraction of the peak, which is what
        // makes this a property of the constant rather than a magic number.
        let fraction = LABEL_ALPHA_CUTOFF / LABEL_BASE_ALPHA;
        assert!(
            (fraction - 0.45).abs() < 1e-12,
            "the cutoff is {fraction} of the peak, so the window edges are not 0.45 and 0.55"
        );

        // Over 96% of the transition the two labels were both above a 0.01
        // cutoff. One tenth is the replacement, and the window must stay
        // centred so the handoff does not drift toward either label.
        assert_eq!(neither_drawn, 0);
    }

    #[test]
    fn label_crossfade_endpoints_pick_exactly_one_label() {
        // Fully idle: the idle label at full peak, the drag label not drawn.
        let (idle, drag) = label_crossfade_alpha(0.0, 1.0);
        assert!(
            (idle - LABEL_BASE_ALPHA).abs() < 1e-12,
            "the idle label must reach full peak when idle, got {idle}"
        );
        assert!(
            drag <= LABEL_ALPHA_CUTOFF,
            "the drag label must not be drawn while idle, got {drag}"
        );

        // Fully dragging: the mirror image. This is the assertion a swapped
        // pair of arms fails first.
        let (idle, drag) = label_crossfade_alpha(1.0, 1.0);
        assert!(
            idle <= LABEL_ALPHA_CUTOFF,
            "the idle label must not be drawn while dragging, got {idle}"
        );
        assert!(
            (drag - LABEL_BASE_ALPHA).abs() < 1e-12,
            "the drag label must reach full peak while dragging, got {drag}"
        );
    }

    #[test]
    fn a_collapsed_pill_draws_no_label_at_any_drag_progress() {
        // `expand_t == 0` is a collapsed pill. Every renderer skips the label
        // painter below `expand_t > 0.5`, so the multiplier is the last line of
        // defence — and losing it painted "Click to dictate" on a pill with
        // nowhere to put it.
        for step in 0..=100 {
            let drag_t = step as f64 / 100.0;
            let (idle, drag) = label_crossfade_alpha(drag_t, 0.0);
            assert!(
                idle <= LABEL_ALPHA_CUTOFF,
                "drag_t {drag_t}: a collapsed pill drew the idle label at {idle}"
            );
            assert!(
                drag <= LABEL_ALPHA_CUTOFF,
                "drag_t {drag_t}: a collapsed pill drew the drag label at {drag}"
            );
        }
    }

    #[test]
    fn label_crossfade_alpha_scales_with_expansion_and_clamps_its_inputs() {
        // Half-expanded is half as opaque, which is what keeps the label from
        // arriving at full strength on a pill that is still growing.
        for step in 0..=100 {
            let drag_t = step as f64 / 100.0;
            for expand_t in [0.25, 0.5, 0.75, 1.0] {
                let (idle, drag) = label_crossfade_alpha(drag_t, expand_t);
                let peak = LABEL_BASE_ALPHA * expand_t;
                assert!(
                    (idle + drag - peak).abs() < 1e-12,
                    "alphas must sum to {peak}"
                );
                assert!(
                    idle <= peak + 1e-12 && drag <= peak + 1e-12,
                    "neither arm may exceed the peak for expand_t {expand_t}"
                );
            }
        }

        // Out-of-range progress is clamped, not propagated: a spring that
        // overshoots past 1.0 must not paint a label brighter than peak, and a
        // value below 0 must not paint a negative alpha, which every backend
        // treats as opaque.
        for (raw, clamped) in [(-5.0, 0.0), (-0.001, 0.0), (1.001, 1.0), (7.0, 1.0)] {
            assert_eq!(
                label_crossfade_alpha(raw, 1.0),
                label_crossfade_alpha(clamped, 1.0),
                "drag_t {raw} was not clamped to {clamped}"
            );
        }
        for (raw, clamped) in [(-1.0, 0.0), (2.0, 1.0)] {
            assert_eq!(
                label_crossfade_alpha(0.5, raw),
                label_crossfade_alpha(0.5, clamped),
                "expand_t {raw} was not clamped to {clamped}"
            );
        }
        let (idle, drag) = label_crossfade_alpha(-3.0, -3.0);
        assert!((idle).abs() < 1e-12 && (drag).abs() < 1e-12);
    }

    #[test]
    fn label_slide_y_ends_where_the_labels_belong_and_never_parts_them_further() {
        // At rest the idle label sits on the base line and the drag label is
        // parked one offset below it, ready to slide up into place. Fully
        // dragging, they have swapped: the idle label is one offset above the
        // base and the drag label is on it.
        let (idle_y, drag_y) = label_slide_y(100.0, 0.0);
        assert!(
            (idle_y - 100.0).abs() < 1e-12,
            "idle label rest y is {idle_y}"
        );
        assert!(
            (drag_y - 102.0).abs() < 1e-12,
            "the drag label parks one offset below base, got {drag_y}"
        );

        let (idle_y, drag_y) = label_slide_y(100.0, 1.0);
        assert!(
            (idle_y - 98.0).abs() < 1e-12,
            "the idle label ends one offset above base, got {idle_y}"
        );
        assert!(
            (drag_y - 100.0).abs() < 1e-12,
            "drag label rest y is {drag_y}"
        );

        // The slide is what would separate two overlapping labels, and it is
        // fixed at `LABEL_SLIDE_OFFSET` for the whole transition — 2px on 12px
        // glyphs. That is why the cutoff, not the offset, carries the handoff:
        // pinned here so a larger offset cannot arrive unnoticed.
        for step in 0..=100 {
            let drag_t = step as f64 / 100.0;
            let (idle_y, drag_y) = label_slide_y(100.0, drag_t);
            assert!(
                (drag_y - idle_y - LABEL_SLIDE_OFFSET).abs() < 1e-12,
                "at drag_t {drag_t} the labels are parted by {}px, not {LABEL_SLIDE_OFFSET}px",
                drag_y - idle_y
            );
        }

        // base_y is a baseline the renderers computed from font extents, so it
        // has to pass through untouched at the midpoint rather than be pulled
        // toward either label.
        for drag_t in [0.0, 0.5, 1.0] {
            let (idle_y, drag_y) = label_slide_y(-17.5, drag_t);
            assert!(
                idle_y < -17.5 + 1e-12 && drag_y > -17.5 - 1e-12,
                "a negative baseline must still bracket base_y, got {idle_y} and {drag_y}"
            );
        }

        for (raw, clamped) in [(-5.0, 0.0), (1.001, 1.0), (7.0, 1.0)] {
            assert_eq!(
                label_slide_y(100.0, raw),
                label_slide_y(100.0, clamped),
                "drag_t {raw} was not clamped to {clamped}"
            );
        }
    }

    #[test]
    fn label_crossfade_alphas_and_slide_agree_about_when_each_label_is_visible() {
        // The two functions are called back to back by all three renderers with
        // the same `drag_t`, and the renderers gate drawing on the alphas. So
        // the visible range of each label is the same window, and it has to be
        // the one the cutoff intends: nothing drawn, then one label, then both
        // for about a frame, then the other label, then nothing.
        let visible = |drag_t: f64| -> (bool, bool) {
            let (idle, drag) = label_crossfade_alpha(drag_t, 1.0);
            (idle > LABEL_ALPHA_CUTOFF, drag > LABEL_ALPHA_CUTOFF)
        };

        assert_eq!(visible(0.0), (true, false));
        assert_eq!(visible(0.4), (true, false));
        assert_eq!(visible(0.5), (true, true), "the midpoint must not blink");
        assert_eq!(visible(0.6), (false, true));
        assert_eq!(visible(1.0), (false, true));

        // The slide never lifts a suppressed label back over the bar, so the
        // alpha gate and the geometry gate cannot disagree about which strings
        // are on screen at the same time.
        for step in 0..=200 {
            let drag_t = step as f64 / 200.0;
            let (idle_drawn, drag_drawn) = visible(drag_t);
            let (idle_y, drag_y) = label_slide_y(100.0, drag_t);
            assert!(
                idle_y.is_finite() && drag_y.is_finite(),
                "drag_t {drag_t} produced a non-finite baseline"
            );
            if idle_drawn && drag_drawn {
                // Both drawn: they are 2px apart, which is the overlap the
                // cutoff keeps to a single frame.
                assert!((drag_y - idle_y - LABEL_SLIDE_OFFSET).abs() < 1e-12);
            }
        }
    }

    // -- Loading bar + stage text --------------------------------------------

    const _: () = {
        // When stage text is present, the loading bar must be strictly dimmer
        // than the unobstructed loading bar and strictly dimmer than the
        // foreground stage text so it reads as background motion.
        assert!(LOADING_DIMMED_TRACK_ALPHA > 0.0);
        assert!(LOADING_DIMMED_TRACK_ALPHA < LOADING_TRACK_ALPHA);
        assert!(LOADING_DIMMED_INDICATOR_ALPHA > LOADING_DIMMED_TRACK_ALPHA);
        assert!(LOADING_DIMMED_INDICATOR_ALPHA < LOADING_INDICATOR_ALPHA);
        assert!(LOADING_DIMMED_INDICATOR_ALPHA < LOADING_STAGE_TEXT_ALPHA * 0.5);
    };

    #[test]
    fn active_stage_text_rejects_missing_and_whitespace_only_labels() {
        assert_eq!(active_stage_text(None), None);
        assert_eq!(active_stage_text(Some("")), None);
        assert_eq!(active_stage_text(Some("   \t\n ")), None);
        assert_eq!(
            active_stage_text(Some("  Transcribing  ")),
            Some("Transcribing")
        );
        assert_eq!(
            active_stage_text(Some("Finalizing audio")),
            Some("Finalizing audio")
        );
    }

    #[test]
    fn loading_bar_alphas_dim_when_stage_text_is_present_and_clamp_expand() {
        let (full_track, full_ind) = loading_bar_alphas(1.0, false);
        let (dim_track, dim_ind) = loading_bar_alphas(1.0, true);
        let text_alpha = loading_stage_text_alpha(1.0);

        assert!((full_track - LOADING_TRACK_ALPHA).abs() < 1e-12);
        assert!((full_ind - LOADING_INDICATOR_ALPHA).abs() < 1e-12);
        assert!((dim_track - LOADING_DIMMED_TRACK_ALPHA).abs() < 1e-12);
        assert!((dim_ind - LOADING_DIMMED_INDICATOR_ALPHA).abs() < 1e-12);
        assert!(dim_track < full_track);
        assert!(dim_ind < full_ind);
        assert!(dim_ind < text_alpha);

        // Collapsed or negative expand_t produces zero alpha; overshoot clamps to 1.0.
        assert_eq!(loading_bar_alphas(0.0, true), (0.0, 0.0));
        assert_eq!(loading_bar_alphas(-2.0, false), (0.0, 0.0));
        assert_eq!(loading_bar_alphas(1.5, true), loading_bar_alphas(1.0, true));
        assert_eq!(loading_stage_text_alpha(-1.0), 0.0);
        assert_eq!(loading_stage_text_alpha(2.0), loading_stage_text_alpha(1.0));

        // Non-finite expand_t values must resolve to 0.0 rather than NaN.
        for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            assert_eq!(loading_bar_alphas(bad, false), (0.0, 0.0));
            assert_eq!(loading_bar_alphas(bad, true), (0.0, 0.0));
            assert_eq!(loading_stage_text_alpha(bad), 0.0);
        }
    }

    #[test]
    fn loading_bar_layout_clips_indicator_to_track_and_handles_degenerate_widths() {
        let mid = loading_bar_layout(40.0, 20.0, 120.0, 32.0, 0.5, 1.0, true);
        assert!((mid.bar_h - 2.0).abs() < 1e-12);
        assert!((mid.bar_y - 35.0).abs() < 1e-12);
        assert!((mid.center_y - 36.0).abs() < 1e-12);
        assert!((mid.track_x - 43.2).abs() < 1e-12);
        assert!((mid.track_w - 113.6).abs() < 1e-12);
        let (left, right) = mid.indicator_span.expect("midpoint indicator is visible");
        assert!(left >= mid.track_x - 1e-12);
        assert!(right <= mid.track_x + mid.track_w + 1e-12);
        assert!((right - left - mid.track_w * LOADING_BAR_WIDTH_FRAC).abs() < 1e-9);

        // At offset 0.0 and 1.0 the indicator sits just outside the track ends.
        let at_start = loading_bar_layout(40.0, 20.0, 120.0, 32.0, 0.0, 1.0, false);
        let at_end = loading_bar_layout(40.0, 20.0, 120.0, 32.0, 1.0, 1.0, false);
        assert_eq!(at_start.indicator_span, None);
        assert_eq!(at_end.indicator_span, None);

        // Non-finite loading_offset must map to 0.0 (no indicator span) rather
        // than letting IEEE 754 max/min turn NaN into a full-track indicator.
        for bad_offset in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            let layout = loading_bar_layout(40.0, 20.0, 120.0, 32.0, bad_offset, 1.0, true);
            assert_eq!(layout.indicator_span, None);
        }

        // Non-finite or non-positive pill geometry yields an inert layout with no NaNs.
        for bad_w in [0.0, -10.0, f64::NAN, f64::INFINITY] {
            let layout = loading_bar_layout(40.0, 20.0, bad_w, 32.0, 0.5, 1.0, true);
            assert_eq!(layout.track_w, 0.0);
            assert_eq!(layout.indicator_span, None);
            assert_eq!(layout.track_alpha, 0.0);
            assert_eq!(layout.indicator_alpha, 0.0);
        }

        // Degenerate pill width where 2 * pad >= pill_w yields a zero-width track
        // and no indicator span rather than a negative width.
        let tiny = loading_bar_layout(0.0, 0.0, 4.0, 32.0, 0.5, 1.0, true);
        assert_eq!(tiny.track_w, 0.0);
        assert_eq!(tiny.indicator_span, None);
    }

    #[test]
    fn stage_text_phase_clearing_and_loading_offset_respect_ordering_and_reduced_motion() {
        // Entering Idle always clears stage_text.
        assert!(should_clear_stage_text_on_phase(false, true, false));
        assert!(should_clear_stage_text_on_phase(true, true, false));
        // Leaving Loading for Recording/Paused clears stale stage_text.
        assert!(should_clear_stage_text_on_phase(true, false, false));
        // Staying in Loading or still in Recording/Paused (when stopRecording sends
        // "Finalizing audio" right before Phase::Loading) preserves stage_text.
        assert!(!should_clear_stage_text_on_phase(true, false, true));
        assert!(!should_clear_stage_text_on_phase(false, false, false));
        assert!(!should_clear_stage_text_on_phase(false, false, true));

        // Reduced motion centers the indicator at 0.5 without sweeping.
        assert_eq!(advance_loading_offset(0.1, 0.015, 1.0 / 60.0, true), 0.5);
        // Normal motion scales by 60fps-relative dt and wraps into 0.0..1.0.
        let step_60hz = advance_loading_offset(0.2, 0.015, 1.0 / 60.0, false);
        assert!((step_60hz - 0.215).abs() < 1e-12);
        let wrapped = advance_loading_offset(0.995, 0.015, 1.0 / 60.0, false);
        assert!((wrapped - 0.01).abs() < 1e-12);

        // Stage text width budget stays stable across spring expansion.
        assert!((loading_stage_text_budget(55.2, 120.0) - 104.0).abs() < 1e-12);
        assert!((loading_stage_text_budget(120.0, 120.0) - 104.0).abs() < 1e-12);
        assert_eq!(loading_stage_text_budget(f64::NAN, f64::NAN), 0.0);
    }

    #[test]
    fn loading_stage_scrim_follows_rendered_bounds_and_feathers() {
        // Short label: narrow scrim centred on the text, not pill-wide.
        let short = loading_stage_scrim(40.0, 20.0, 120.0, 32.0, 85.0, 30.0, 30.0, 12.0, 1.0)
            .expect("short label gets a scrim");
        assert!((short.center_x - 100.0).abs() < 1e-12);
        assert!((short.center_y - 36.0).abs() < 1e-12);
        assert!(
            (short.radius_x
                - (30.0 / 2.0 + LOADING_STAGE_SCRIM_PAD_X + LOADING_STAGE_SCRIM_FEATHER_X))
                .abs()
                < 1e-12
        );
        assert!(
            short.radius_x * 2.0 < 120.0,
            "short label must not get a pill-wide scrim"
        );
        // Long label: wider scrim, still clamped inside the pill.
        let long = loading_stage_scrim(40.0, 20.0, 120.0, 32.0, 48.0, 30.0, 104.0, 12.0, 1.0)
            .expect("long label gets a scrim");
        assert!(long.radius_x > short.radius_x);
        // The flat region covers the wide label's corners, not just its
        // axis midpoints: the fade only begins at the clamped corner stop.
        assert!((long.stops()[1].0 - 0.9).abs() < 1e-12);
        assert!(long.center_x - long.radius_x >= 40.0 - 1e-12);
        assert!(long.center_x + long.radius_x <= 160.0 + 1e-12);
        // Feather: flat core then transparent edge, peak scales with expand_t.
        let stops = short.stops();
        assert_eq!(stops[0], (0.0, LOADING_STAGE_SCRIM_ALPHA));
        assert_eq!(stops[1].1, LOADING_STAGE_SCRIM_ALPHA);
        assert!(stops[1].0 > 0.0 && stops[1].0 < 0.9);
        assert_eq!(stops[2], (1.0, 0.0));
        let half = loading_stage_scrim(40.0, 20.0, 120.0, 32.0, 85.0, 30.0, 30.0, 12.0, 0.5)
            .expect("half-expanded pill still gets a scrim");
        assert!((half.alpha - LOADING_STAGE_SCRIM_ALPHA * 0.5).abs() < 1e-12);
        // Degenerate inputs paint nothing rather than NaN geometry.
        assert!(loading_stage_scrim(40.0, 20.0, 120.0, 32.0, 85.0, 30.0, 0.0, 12.0, 1.0).is_none());
        assert!(
            loading_stage_scrim(40.0, 20.0, 120.0, 32.0, 85.0, 30.0, 30.0, 12.0, 0.0).is_none()
        );
        for bad in [f64::NAN, f64::INFINITY] {
            assert!(
                loading_stage_scrim(bad, 20.0, 120.0, 32.0, 85.0, 30.0, 30.0, 12.0, 1.0).is_none()
            );
            assert!(
                loading_stage_scrim(40.0, 20.0, 120.0, 32.0, 85.0, 30.0, bad, 12.0, 1.0).is_none()
            );
        }
    }

    #[test]
    fn all_three_pills_draw_loading_bar_behind_stage_text_with_balanced_state() {
        let manifest = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        for crate_dir in ["rust_gtk_pill", "rust_macos_pill", "rust_windows_pill"] {
            let path = manifest.join(format!("../{crate_dir}/src/draw.rs"));
            let src = std::fs::read_to_string(&path)
                .unwrap_or_else(|e| panic!("failed to read {}: {e}", path.display()));
            let function_body = |name: &str| -> String {
                let raw = src
                    .split(&format!("fn {name}("))
                    .nth(1)
                    .and_then(|rest| rest.split("\n}\n").next())
                    .unwrap_or_else(|| panic!("{crate_dir}: {name} not found"));
                raw.lines()
                    .map(|line| line.split("//").next().unwrap_or(""))
                    .collect::<Vec<_>>()
                    .join("\n")
            };

            // The dispatcher picks one of the two indicators and nothing else.
            let dispatch = function_body("draw_loading");
            assert!(dispatch.contains("draw_loading_circular("), "{crate_dir}");
            assert!(dispatch.contains("draw_loading_bar("), "{crate_dir}");
            assert!(
                !dispatch.contains(".save()") && !dispatch.contains("fill"),
                "{crate_dir}"
            );

            // The circular indicator never paints a scrim behind text and
            // draws the arc before the label. The label is placed in the slot
            // beside the arc and painted by the shared helpers, so the
            // placement cannot drift between renderers.
            let circular = function_body("draw_loading_circular");
            assert!(circular.contains("paint_circular_loading("), "{crate_dir}");
            assert!(
                circular.contains("StageSlot::beside_arc(&layout)"),
                "{crate_dir}: the label must sit in the slot beside the arc"
            );
            assert!(circular.contains("place_stage_label("), "{crate_dir}");
            assert!(circular.contains("paint_stage_label("), "{crate_dir}");
            assert!(
                !circular.contains("loading_scrim_for_centered_text!("),
                "{crate_dir}"
            );
            assert!(
                circular.find("paint_circular_loading(").unwrap()
                    < circular.find("paint_stage_label(").unwrap(),
                "{crate_dir}: arc must be painted before the text"
            );
            assert_eq!(
                circular.matches("draw_edge_gradient(").count(),
                1,
                "{crate_dir}"
            );
            assert_eq!(
                circular.matches(".save()").count(),
                circular.matches(".restore()").count(),
                "{crate_dir}: circular save/restore must balance"
            );

            // The verbatim bar keeps the single-exit layout it has always had.
            let body = function_body("draw_loading_bar");
            assert!(!body.contains("return;"));
            assert!(body.contains("rust_pill_shared::active_stage_text("));
            assert!(body.contains("bar.track_alpha") && body.contains("bar.indicator_alpha"));
            assert!(body.contains("StageSlot::bar(rx, pill_w, EXPANDED_PILL_WIDTH)"));
            assert!(body.contains("place_stage_label("));
            assert!(body.contains("paint_stage_label("));
            assert!(body.contains("rust_pill_shared::loading_scrim_for_centered_text!("));
            // Trimming, alpha and the centring budget are shared, so neither
            // loading body repeats them.
            for body_name in ["draw_loading_bar", "draw_loading_circular"] {
                let text = function_body(body_name);
                for shared_only in [
                    "elide_to_width(",
                    "loading_stage_text_budget(",
                    "loading_stage_text_alpha(",
                ] {
                    assert!(
                        !text.contains(shared_only),
                        "{crate_dir}: {body_name} must not repeat {shared_only}"
                    );
                }
            }
            assert!(src.contains("fn place_stage_label("), "{crate_dir}");
            assert!(src.contains("fn paint_stage_label("), "{crate_dir}");
            let bar_pos = body.find("rust_pill_shared::loading_bar_layout(").unwrap();
            let stage_pos = body.find("if let Some(stage) = stage").unwrap();
            let scrim_pos = body
                .find("rust_pill_shared::loading_scrim_for_centered_text!(")
                .unwrap();
            assert!(
                bar_pos < scrim_pos && stage_pos < scrim_pos,
                "{crate_dir}: scrim must follow the bar and the rendered stage bounds"
            );
            let grad_pos = body.find("draw_edge_gradient(").unwrap();
            assert!(bar_pos < stage_pos && stage_pos < grad_pos);
            assert_eq!(body.matches("draw_edge_gradient(").count(), 1);
            let saves = body.matches(".save()").count();
            let restores = body.matches(".restore()").count();
            assert_eq!(saves, restores);
        }
    }

    fn idle_gesture() -> RingGesture {
        RingGesture::default()
    }

    fn paint_input(ring: &RingState, static_outline: bool) -> RingPaintInput<'_> {
        RingPaintInput {
            ring,
            static_outline,
            dragging: false,
            long_press_active: false,
            long_press_elapsed: 0.0,
            inflate: 0.0,
            wave_phase: 0.0,
            pill_x: 10.0,
            pill_y: 10.0,
            pill_w: 120.0,
            pill_h: 32.0,
            pill_radius: 16.0,
            hold_delay: LONG_PRESS_HOLD_DELAY,
            hold_duration: LONG_PRESS_DURATION,
            body: None,
        }
    }

    fn reduced_motion_gesture() -> RingGesture {
        RingGesture {
            reduced_motion: true,
            ..RingGesture::default()
        }
    }

    #[test]
    fn attached_ring_progress_and_halos_follow_the_deformed_body() {
        use crate::boundary::{body_plan_for, pill_transform, WindowContact};
        let ring = RingState::new();
        ring.alpha.set(1.0);
        ring.release_progress.set(0.45);
        let mut input = paint_input(&ring, true);
        let legacy_progress = RingPaint::resolve(&input).unwrap().progress;
        let contact = WindowContact {
            depth_x: 1.0,
            toward_x: 1,
            ..WindowContact::NONE
        };
        let transform = pill_transform((1.0, 1.0), contact.influence()).with_lean(0.5, 0.0);
        let body = body_plan_for(transform, (10.0, 10.0, 120.0, 32.0), 1.0, 0.0, false).unwrap();
        input.body = Some(&body);
        let mut plan = RingPaint::resolve(&input).unwrap();
        plan.pulsing = 0.5;
        let attachment = RingAttachment::new(&body, input.pill_x - plan.ox).unwrap();
        assert_eq!(plan.path.len(), crate::contour::CONTOUR_SAMPLES + 2);
        assert_eq!(plan.path.first(), plan.path.last());
        assert_eq!(plan.progress, legacy_progress);
        assert!((plan.head_len - plan.total_len * legacy_progress).abs() < 1e-9);
        let offset = body.outline.outset(attachment.outset);
        let start = attachment.angle.rem_euclid(2.0 * std::f64::consts::PI)
            / (2.0 * std::f64::consts::PI)
            * crate::contour::CONTOUR_SAMPLES as f64;
        let index = start.floor() as usize;
        assert_eq!(
            plan.path[1],
            offset.points()[(index + 1) % crate::contour::CONTOUR_SAMPLES]
        );
        for delay in [0.0, RING_PULSE_ECHO_DELAY] {
            let halo = plan.pulse_halo_attached(delay, Some(&attachment)).unwrap();
            assert_eq!(halo.path.len(), crate::contour::CONTOUR_SAMPLES + 2);
            assert_eq!(halo.path.first(), halo.path.last());
            let tt = ((plan.pulsing - delay) / (1.0 - delay)).clamp(0.0, 1.0);
            let spread = RING_PULSE_SPREAD * ease_out_cubic(tt);
            let expected = body.outline.outset(attachment.outset + spread);
            assert_eq!(
                halo.path[1],
                expected.points()[(index + 1) % crate::contour::CONTOUR_SAMPLES]
            );
            let old = plan.pulse_halo(delay).unwrap();
            assert_eq!((halo.alpha, halo.width), (old.alpha, old.width));
        }
    }

    #[test]
    fn painter_strokes_both_pulse_halos_on_the_attached_contour() {
        use crate::boundary::{body_plan_for, pill_transform, WindowContact};
        #[derive(Default)]
        struct Capture {
            strokes: Vec<Vec<(f64, f64)>>,
        }
        impl RingPainter for Capture {
            fn set_round_caps(&mut self) {}
            fn begin_stroke(&mut self, _: [f64; 4], _: f64) {
                self.strokes.push(Vec::new());
            }
            fn move_to(&mut self, x: f64, y: f64) {
                self.strokes.last_mut().unwrap().push((x, y));
            }
            fn line_to(&mut self, x: f64, y: f64) {
                self.strokes.last_mut().unwrap().push((x, y));
            }
            fn stroke(&mut self) {}
            fn fill_circle(&mut self, _: f64, _: f64, _: f64, _: [f64; 4]) {}
            fn shaded_segments<I: Iterator<Item = RingSegment>>(&mut self, _: I) {}
        }
        let ring = RingState::new();
        ring.alpha.set(1.0);
        let contact = WindowContact {
            depth_x: 1.0,
            toward_x: 1,
            ..WindowContact::NONE
        };
        let body = body_plan_for(
            pill_transform((1.0, 1.0), contact.influence()).with_lean(0.5, 0.0),
            (10.0, 10.0, 120.0, 32.0),
            1.0,
            0.0,
            false,
        )
        .unwrap();
        let mut input = paint_input(&ring, true);
        input.body = Some(&body);
        let mut plan = RingPaint::resolve(&input).unwrap();
        plan.alpha = 0.0; // isolate the two pulse strokes from track and comet
        plan.pulsing = 0.5;
        let attachment = RingAttachment::new(&body, input.pill_x - plan.ox).unwrap();
        let mut painter = Capture::default();
        paint_ring_attached(
            &mut painter,
            &plan,
            &mut Vec::new(),
            (1.0, 1.0, 1.0),
            Some(&attachment),
        );
        assert_eq!(
            painter.strokes.len(),
            2,
            "leading pulse and echo must both paint"
        );
        let start = attachment.angle.rem_euclid(2.0 * std::f64::consts::PI)
            / (2.0 * std::f64::consts::PI)
            * crate::contour::CONTOUR_SAMPLES as f64;
        let index = (start.floor() as usize + 1) % crate::contour::CONTOUR_SAMPLES;
        for (stroke, delay) in painter.strokes.iter().zip([0.0, RING_PULSE_ECHO_DELAY]) {
            let tt = ((plan.pulsing - delay) / (1.0 - delay)).clamp(0.0, 1.0);
            let offset = attachment.outset + RING_PULSE_SPREAD * ease_out_cubic(tt);
            assert_eq!(stroke.len(), crate::contour::CONTOUR_SAMPLES + 2);
            assert_eq!(stroke[1], body.outline.outset(offset).points()[index]);
            assert_eq!(stroke.first(), stroke.last());
        }
    }

    #[test]
    fn ring_buffer_reuse_keeps_owned_plans_independent_and_bounds_retention() {
        let ring = RingState::new();
        ring.alpha.set(1.0);
        let input = paint_input(&ring, true);
        let first = RingPaint::resolve(&input).unwrap();
        let first_path = first.path.clone();
        let first_distances = first.distances.clone();
        let second = RingPaint::resolve(&input).unwrap();
        ring.recycle_paint_buffers(second);

        let cloned_ring = ring.clone();
        let mut changed = input;
        changed.pill_w *= 2.0;
        let third = RingPaint::resolve(&changed).unwrap();
        assert_ne!(third.path, first_path);
        assert_eq!(first.path, first_path);
        assert_eq!(first.distances, first_distances);
        let cloned_input = paint_input(&cloned_ring, true);
        let cloned_plan = RingPaint::resolve(&cloned_input).unwrap();
        assert_eq!(cloned_plan.path, first_path);
        assert_eq!(cloned_plan.distances, first_distances);
        ring.recycle_paint_buffers(third);
        let cached_capacity = ring.paint_buffers.borrow().path.capacity();
        ring.alpha.set(0.0);
        assert!(RingPaint::resolve(&input).is_none());
        assert_eq!(ring.paint_buffers.borrow().path.capacity(), cached_capacity);
        ring.alpha.set(1.0);

        let mut oversized = RingPaint::resolve(&input).unwrap();
        oversized.path = Vec::with_capacity((contour::CONTOUR_SAMPLES + 2) * 3);
        oversized.distances = Vec::with_capacity((contour::CONTOUR_SAMPLES + 2) * 3);
        ring.recycle_paint_buffers(oversized);
        let buffers = ring.paint_buffers.borrow();
        assert!(buffers.path.capacity() <= (contour::CONTOUR_SAMPLES + 2) * 2);
        assert!(buffers.distances.capacity() <= (contour::CONTOUR_SAMPLES + 2) * 2);
    }

    #[test]
    fn recycled_ring_geometry_matches_a_cold_state_across_frame_changes() {
        use crate::boundary::{body_plan_for, pill_transform, PillTransform, WindowContact};

        let ring = RingState::new();
        let mut seed = 0x42dd_7021_5d5e_5eed_u64;
        let mut random = || {
            seed = seed
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            (seed >> 11) as f64 / ((1_u64 << 53) as f64)
        };
        let mut held: Option<(RingPaint, RingPaint)> = None;
        for frame in 0..256 {
            ring.alpha.set(if frame % 13 == 0 {
                0.0
            } else {
                0.2 + random() * 0.8
            });
            ring.release_progress.set(random());
            ring.release_elapsed.set(random());
            ring.arm_t.set(random());
            let mut input = paint_input(&ring, frame % 5 == 0);
            input.pill_x = random() * 400.0 - 200.0;
            input.pill_y = random() * 400.0 - 200.0;
            input.pill_w = 6.0 + random() * 300.0;
            input.pill_h = 3.0 + random() * 80.0;
            input.pill_radius = random() * input.pill_h;
            input.dragging = frame % 7 == 0;
            input.long_press_active = frame % 3 == 0;
            input.long_press_elapsed = random() * 3.0;
            input.wave_phase = random() * 30.0;
            let influence = WindowContact {
                depth_x: random(),
                depth_y: random(),
                toward_x: if frame % 4 == 0 { 1 } else { -1 },
                toward_y: if frame % 8 < 4 { 1 } else { -1 },
            }
            .influence();
            let transform = PillTransform {
                lean_x: random() * 2.0 - 1.0,
                lean_y: random() * 2.0 - 1.0,
                ..pill_transform((1.0, 1.0), influence)
            };
            let body = body_plan_for(
                transform,
                (input.pill_x, input.pill_y, input.pill_w, input.pill_h),
                1.0,
                0.0,
                false,
            )
            .unwrap();
            input.body = (frame % 2 == 0).then_some(&body);

            let cold = ring.clone();
            cold.paint_buffers.replace(RingBuffers::default());
            let mut reference_input = input;
            reference_input.ring = &cold;
            let expected = RingPaint::resolve(&reference_input);
            let actual = RingPaint::resolve(&input);
            match (actual, expected) {
                (None, None) => {}
                (Some(actual), Some(expected)) => {
                    assert_eq!(actual.path, expected.path, "path at frame {frame}");
                    assert_eq!(
                        actual.distances, expected.distances,
                        "distances at frame {frame}"
                    );
                    assert_eq!(
                        [
                            actual.alpha,
                            actual.pulsing,
                            actual.progress,
                            actual.ox,
                            actual.oy,
                            actual.ow,
                            actual.oh,
                            actual.r,
                            actual.total_len,
                            actual.head_len,
                            actual.wave_phase,
                            actual.arm_t,
                        ],
                        [
                            expected.alpha,
                            expected.pulsing,
                            expected.progress,
                            expected.ox,
                            expected.oy,
                            expected.ow,
                            expected.oh,
                            expected.r,
                            expected.total_len,
                            expected.head_len,
                            expected.wave_phase,
                            expected.arm_t,
                        ],
                        "plan scalars at frame {frame}"
                    );
                    if frame == 7 {
                        held = Some((actual, expected));
                    } else {
                        ring.recycle_paint_buffers(actual);
                    }
                }
                _ => panic!("visibility differed at frame {frame}"),
            }
        }
        let (held, original) = held.expect("frame seven is visible");
        assert_eq!(held.path, original.path);
        assert_eq!(held.distances, original.distances);
    }

    #[test]
    fn streamed_halos_match_the_public_path_and_stroke_attributes() {
        use crate::boundary::{body_plan_for, pill_transform, WindowContact};

        #[derive(Debug, PartialEq)]
        struct Stroke {
            rgba: [f64; 4],
            width: f64,
            moves: usize,
            finished: bool,
            points: Vec<(f64, f64)>,
        }
        #[derive(Default)]
        struct Capture(Vec<Stroke>);
        impl RingPainter for Capture {
            fn set_round_caps(&mut self) {}
            fn begin_stroke(&mut self, rgba: [f64; 4], width: f64) {
                self.0.push(Stroke {
                    rgba,
                    width,
                    moves: 0,
                    finished: false,
                    points: Vec::new(),
                });
            }
            fn move_to(&mut self, x: f64, y: f64) {
                let stroke = self.0.last_mut().unwrap();
                stroke.moves += 1;
                stroke.points.push((x, y));
            }
            fn line_to(&mut self, x: f64, y: f64) {
                self.0.last_mut().unwrap().points.push((x, y));
            }
            fn stroke(&mut self) {
                self.0.last_mut().unwrap().finished = true;
            }
            fn fill_circle(&mut self, _: f64, _: f64, _: f64, _: [f64; 4]) {}
            fn shaded_segments<I: Iterator<Item = RingSegment>>(&mut self, _: I) {}
        }

        let ring = RingState::new();
        ring.alpha.set(1.0);
        let influence = WindowContact {
            depth_x: 0.8,
            toward_x: 1,
            ..WindowContact::NONE
        }
        .influence();
        let body = body_plan_for(
            pill_transform((1.0, 1.0), influence).with_lean(0.4, 0.0),
            (10.0, 10.0, 120.0, 32.0),
            1.0,
            0.0,
            false,
        )
        .unwrap();
        for attached in [false, true] {
            let mut input = paint_input(&ring, true);
            input.body = attached.then_some(&body);
            let mut plan = RingPaint::resolve(&input).unwrap();
            plan.alpha = 0.0;
            let attachment =
                attached.then(|| RingAttachment::new(&body, input.pill_x - plan.ox).unwrap());
            for phase in [0.0, 0.1, RING_PULSE_ECHO_DELAY, 0.2, 0.5, 1.0] {
                plan.pulsing = phase;
                let expected: Vec<_> = [0.0, RING_PULSE_ECHO_DELAY]
                    .into_iter()
                    .filter_map(|delay| plan.pulse_halo_attached(delay, attachment.as_ref()))
                    .map(|halo| Stroke {
                        rgba: [0.2, 0.4, 0.8, halo.alpha],
                        width: halo.width,
                        moves: 1,
                        finished: true,
                        points: halo.path,
                    })
                    .collect();
                let mut actual = Capture::default();
                paint_ring_attached(
                    &mut actual,
                    &plan,
                    &mut Vec::new(),
                    (0.2, 0.4, 0.8),
                    attachment.as_ref(),
                );
                assert_eq!(actual.0, expected, "attached={attached}, phase={phase}");
            }
        }
    }

    #[test]
    fn contour_ring_meets_the_legacy_ring_continuously_at_rest() {
        use crate::boundary::{body_plan_for, PillTransform};
        let ring = RingState::new();
        ring.alpha.set(1.0);
        ring.release_progress.set(0.5);
        let mut input = paint_input(&ring, true);
        let mut legacy = RingPaint::resolve(&input).unwrap();
        let body = body_plan_for(
            PillTransform::IDENTITY,
            (10.0, 10.0, 120.0, 32.0),
            1.0,
            0.0,
            false,
        )
        .unwrap();
        input.body = Some(&body);
        let mut following = RingPaint::resolve(&input).unwrap();
        fn at(path: &[(f64, f64)], distances: &[f64], f: f64) -> (f64, f64) {
            let target = distances.last().unwrap() * f;
            let end = distances
                .iter()
                .position(|d| *d >= target)
                .unwrap_or(distances.len() - 1)
                .max(1);
            let (a, b) = (path[end - 1], path[end]);
            let length = distances[end] - distances[end - 1];
            let t = if length > 0.0 {
                (target - distances[end - 1]) / length
            } else {
                0.0
            };
            (a.0 + (b.0 - a.0) * t, a.1 + (b.1 - a.1) * t)
        }
        for i in 0..=200 {
            let fraction = i as f64 / 200.0;
            let a = at(&legacy.path, &legacy.distances, fraction);
            let b = at(&following.path, &following.distances, fraction);
            let delta = (a.0 - b.0).hypot(a.1 - b.1);
            assert!(
                delta < 0.6,
                "progress {fraction}: rest path jumps {delta}px"
            );
        }
        legacy.pulsing = 0.5;
        following.pulsing = 0.5;
        let attachment = RingAttachment::new(&body, input.pill_x - following.ox).unwrap();
        for delay in [0.0, RING_PULSE_ECHO_DELAY] {
            let a = legacy.pulse_halo(delay).unwrap();
            let b = following
                .pulse_halo_attached(delay, Some(&attachment))
                .unwrap();
            let (ad, _) = path_distances(&a.path);
            let (bd, _) = path_distances(&b.path);
            for i in 0..=200 {
                let fraction = i as f64 / 200.0;
                let (a, b) = (at(&a.path, &ad, fraction), at(&b.path, &bd, fraction));
                let delta = (a.0 - b.0).hypot(a.1 - b.1);
                assert!(
                    delta < 0.8,
                    "pulse {delay}, progress {fraction}: rest path jumps {delta}px"
                );
            }
        }
    }

    #[test]
    fn only_a_reduced_motion_replay_freezes_the_outline() {
        assert!(ring_outline_is_static(true, true));
        assert!(!ring_outline_is_static(true, false));
        assert!(!ring_outline_is_static(false, true));
        assert!(!ring_outline_is_static(false, false));
    }

    #[test]
    fn a_reduced_motion_replay_fades_without_moving_the_outline() {
        let ring = RingState::new();
        ring.start_locate(reduced_motion_gesture());
        let first = RingPaint::resolve(&paint_input(&ring, true)).expect("visible");

        for _ in 0..10 {
            ring.tick(reduced_motion_gesture(), 1.0 / 60.0);
        }
        let later = RingPaint::resolve(&paint_input(&ring, true)).expect("still fading");

        assert!(later.alpha < first.alpha, "the opacity fade still runs");
        assert_eq!((later.ox, later.oy), (first.ox, first.oy));
        assert_eq!((later.ow, later.oh), (first.ow, first.oh));
    }

    #[test]
    fn a_keyboard_locate_holds_a_complete_outline_from_the_first_frame() {
        let ring = RingState::new();
        ring.start_locate_still(idle_gesture());

        let static_outline = ring_outline_is_static(ring.locate_active(), ring.locate_still());
        assert!(static_outline, "the keyboard replay is static on its own");
        let first = RingPaint::resolve(&paint_input(&ring, static_outline)).expect("visible");
        assert_eq!(first.alpha, 1.0, "no sweep to wait for");

        // Every frame of the window shows the same complete outline. A fade
        // here would dim the outline from the first frame the person looks at
        // it, and DESIGN.md keeps keyboard-invoked actions still.
        for _ in 0..10 {
            ring.tick(idle_gesture(), 1.0 / 60.0);
            let frame = RingPaint::resolve(&paint_input(&ring, static_outline)).expect("visible");
            assert_eq!(
                frame.alpha, first.alpha,
                "the outline holds at full opacity"
            );
            assert_eq!((frame.ox, frame.oy), (first.ox, first.oy));
            assert_eq!((frame.ow, frame.oh), (first.ow, first.oh));
        }
    }

    #[test]
    fn a_keyboard_locate_cuts_its_outline_when_the_window_ends() {
        let ring = RingState::new();
        ring.start_locate_still(idle_gesture());

        let mut frames = 0;
        let mut cleared = false;
        while !cleared && frames < 600 {
            let alpha_before = ring.alpha();
            let frame = ring.tick(idle_gesture(), 1.0 / 60.0);
            if frame.cleared {
                cleared = true;
            } else {
                assert_eq!(ring.alpha(), alpha_before, "no fade while it holds");
            }
            frames += 1;
        }

        assert!(cleared, "the frame that ends the window reports the clear");
        assert_eq!(ring.alpha(), 0.0, "the outline cuts rather than fades");
        assert_eq!(ring.release_progress(), 0.0);
    }

    #[test]
    fn a_pointer_locate_keeps_its_sweep() {
        let ring = RingState::new();
        ring.start_locate(idle_gesture());

        assert!(!ring.locate_still(), "only the keyboard trigger is still");
        assert!(!ring_outline_is_static(
            ring.locate_active(),
            ring.locate_still()
        ));
        assert!(
            RingPaint::resolve(&paint_input(&ring, false)).is_none(),
            "the sweep starts from an empty ring, so nothing paints yet"
        );
    }

    #[test]
    fn the_still_flag_clears_when_the_replay_ends() {
        let ring = RingState::new();
        ring.start_locate_still(idle_gesture());
        assert!(ring.locate_still());

        for _ in 0..240 {
            ring.tick(idle_gesture(), 1.0 / 60.0);
        }
        assert!(!ring.locate_active(), "the replay expired");
        assert!(
            !ring.locate_still(),
            "a later pointer replay must sweep again"
        );
    }

    #[test]
    fn a_static_outline_keeps_one_glimmer_whatever_the_wave_does() {
        let ring = RingState::new();
        ring.start_locate(reduced_motion_gesture());

        let segment_alphas = |static_outline: bool, wave_phase: f64| {
            let mut input = paint_input(&ring, static_outline);
            input.wave_phase = wave_phase;
            let plan = RingPaint::resolve(&input).expect("visible");
            let points: Vec<(f64, f64, f64)> = plan
                .path
                .iter()
                .zip(&plan.distances)
                .map(|(point, dist)| (point.0, point.1, *dist))
                .collect();
            comet_segments(&points, &plan, (1.0, 1.0, 1.0))
                .map(|segment| segment.rgba[3])
                .collect::<Vec<_>>()
        };

        let still = segment_alphas(true, 0.0);
        assert!(!still.is_empty(), "the outline must paint segments");
        assert_eq!(
            segment_alphas(true, 1.7),
            still,
            "a static outline must not shimmer with the wave phase"
        );
        assert_ne!(
            segment_alphas(false, 1.7),
            segment_alphas(false, 0.0),
            "the same phases must still differ while the outline sweeps"
        );
    }

    #[test]
    fn enabling_reduced_motion_mid_replay_freezes_the_outline_immediately() {
        let ring = RingState::new();
        ring.start_locate(idle_gesture());
        for _ in 0..10 {
            ring.tick(idle_gesture(), 1.0 / 60.0);
        }
        let sweeping = RingPaint::resolve(&paint_input(&ring, false)).expect("visible");
        assert!(sweeping.progress < 1.0, "the sweep must be in flight");

        ring.tick(reduced_motion_gesture(), 1.0 / 60.0);
        let frozen = RingPaint::resolve(&paint_input(&ring, true)).expect("visible");
        assert_eq!(frozen.progress, 1.0, "the outline completes at once");
        assert!(
            !pulse_is_running(ring.arm_pulse()),
            "the confirmation pulse must not arm under reduced motion"
        );

        for _ in 0..10 {
            ring.tick(reduced_motion_gesture(), 1.0 / 60.0);
        }
        let later = RingPaint::resolve(&paint_input(&ring, true)).expect("still fading");
        assert!(later.alpha < frozen.alpha, "the opacity fade still runs");
        assert_eq!(
            (later.ox, later.oy, later.ow, later.oh),
            (frozen.ox, frozen.oy, frozen.ow, frozen.oh)
        );
    }

    #[test]
    fn a_replayed_outline_drifts_while_it_fades_without_reduced_motion() {
        let ring = RingState::new();
        ring.start_locate(idle_gesture());
        for _ in 0..40 {
            ring.tick(idle_gesture(), 1.0 / 60.0);
        }
        let early = RingPaint::resolve(&paint_input(&ring, false)).expect("fading");

        for _ in 0..10 {
            ring.tick(idle_gesture(), 1.0 / 60.0);
        }
        let later = RingPaint::resolve(&paint_input(&ring, false)).expect("still fading");

        assert!(
            later.ow > early.ow,
            "a normal replay expands as the outline fades"
        );
    }

    #[test]
    fn a_locate_replay_runs_to_completion_and_arms_the_pulse() {
        let ring = RingState::new();
        ring.start_locate(idle_gesture());
        assert!(ring.locate_active());

        let mut frames = 0;
        let mut cleared = false;
        // The ring finishes fading a frame or two after the replay stops being
        // active, so keep ticking until the clearing frame is reported.
        while !cleared && frames < 600 {
            cleared = ring.tick(idle_gesture(), 1.0 / 60.0).cleared;
            frames += 1;
        }

        assert!(!ring.locate_active(), "replay should end on its own");
        assert!(frames > 1, "replay should span more than one frame");
        assert!(cleared, "the frame that clears the ring must be reported");
        assert_eq!(ring.alpha(), 0.0);
        assert!(!pulse_is_running(ring.arm_pulse()));
    }

    #[test]
    fn a_pointer_gesture_takes_the_ring_from_a_running_replay() {
        let ring = RingState::new();
        ring.start_locate(idle_gesture());
        ring.tick(idle_gesture(), 1.0 / 60.0);
        assert!(ring.locate_active());

        let pointer = RingGesture {
            pointer_down: true,
            ..RingGesture::default()
        };
        ring.tick(pointer, 1.0 / 60.0);

        assert!(!ring.locate_active(), "a live pointer cancels the replay");
        assert_eq!(ring.alpha(), 0.0, "and the ring restarts from clean");
    }

    #[test]
    fn a_replay_never_starts_over_an_active_pointer_gesture() {
        let ring = RingState::new();
        ring.start_locate(RingGesture {
            long_press_active: true,
            ..RingGesture::default()
        });
        assert!(!ring.locate_active());
    }

    #[test]
    fn a_second_locate_restarts_the_sweep_instead_of_inheriting_the_fade() {
        let ring = RingState::new();
        ring.start_locate(idle_gesture());
        for _ in 0..40 {
            ring.tick(idle_gesture(), 1.0 / 60.0);
        }
        assert!(ring.alpha() > 0.0, "mid-replay the ring is visible");

        ring.start_locate(idle_gesture());
        assert_eq!(ring.alpha(), 0.0, "a fresh trigger clears the old fade");
        assert!(ring.locate_active());
    }

    #[test]
    fn a_held_long_press_lifts_the_ring_and_release_fades_it_out() {
        let ring = RingState::new();
        let held = RingGesture {
            pointer_down: true,
            long_press_active: true,
            long_press_elapsed: LONG_PRESS_HOLD_DELAY + 0.2,
            ..RingGesture::default()
        };
        for _ in 0..30 {
            ring.tick(held, 1.0 / 60.0);
        }
        assert!(ring.alpha() > 0.0, "a held press shows the ring");

        let released = RingGesture::default();
        let mut cleared = false;
        for _ in 0..600 {
            if ring.tick(released, 1.0 / 60.0).cleared {
                cleared = true;
                break;
            }
        }
        assert!(cleared, "release must fade the ring back out");
        assert_eq!(ring.alpha(), 0.0);
    }
    #[test]
    fn a_held_long_press_raises_the_ring_across_frames() {
        // The pointer stays down for the whole hold, so every frame is a
        // pointer-down frame. Clearing the ring on those frames would reset
        // `press_elapsed` and freeze alpha one frame into the ramp.
        let ring = RingState::new();
        let held = RingGesture {
            pointer_down: true,
            long_press_active: true,
            long_press_elapsed: LONG_PRESS_HOLD_DELAY + 0.2,
            ..RingGesture::default()
        };
        let mut samples = Vec::new();
        for _ in 0..20 {
            ring.tick(held, 1.0 / 60.0);
            samples.push(ring.alpha());
        }
        assert!(
            samples[19] > samples[1] + 0.05,
            "alpha must rise across held frames, got {samples:?}"
        );
    }

    #[test]
    fn a_drag_raises_the_arm_ramp_across_frames() {
        let ring = RingState::new();
        let drag = RingGesture {
            pointer_down: true,
            dragging: true,
            ..RingGesture::default()
        };
        let mut samples = Vec::new();
        for _ in 0..20 {
            ring.tick(drag, 1.0 / 60.0);
            samples.push(ring.arm_t());
        }
        assert!(
            samples[19] > samples[1] + 0.05,
            "arm_t must rise across drag frames, got {samples:?}"
        );
    }

    #[test]
    fn an_armed_pulse_survives_the_pointer_frame_that_holds_it() {
        // Windows and macOS arm the pulse before the shared tick in the same
        // frame, so a pointer-down reset here would wipe it before it plays.
        let ring = RingState::new();
        ring.arm_pulse.set(pulse_armed());
        ring.tick(
            RingGesture {
                pointer_down: true,
                long_press_active: true,
                long_press_elapsed: LONG_PRESS_HOLD_DELAY + 0.2,
                ..RingGesture::default()
            },
            1.0 / 60.0,
        );
        assert!(
            pulse_is_running(ring.arm_pulse()),
            "an armed pulse must survive a held-pointer tick"
        );
    }

    #[test]
    fn the_fill_boundary_frame_commits_the_complete_sweep() {
        // Advance in uneven steps so one frame straddles LOCATE_FILL_SECONDS.
        // The outline must be complete on that frame, and the fade must begin
        // from there rather than from the previous frame's partial sweep.
        let ring = RingState::new();
        ring.start_locate(idle_gesture());
        let step = 1.0 / 30.0;
        let mut previous = 0.0;
        let mut crossed = false;
        for _ in 0..40 {
            let before = ring.release_progress();
            ring.tick(idle_gesture(), step);
            let elapsed = previous + step;
            if previous < LOCATE_FILL_SECONDS && elapsed >= LOCATE_FILL_SECONDS {
                assert!(
                    (ring.release_progress() - 1.0).abs() < 1e-9,
                    "the crossing frame must commit a full sweep, got {} (was {before})",
                    ring.release_progress()
                );
                crossed = true;
                break;
            }
            previous = elapsed;
        }
        assert!(crossed, "the loop must observe the fill boundary");
    }
    #[test]
    fn a_locate_only_window_is_click_through_but_a_visible_pill_is_not() {
        // Hidden and idle: the locate is the only reason the window is mapped.
        assert!(locate_is_the_only_reason_shown(
            PillVisibility::Hidden,
            false,
            false,
            true
        ));
        // Persistent is on screen anyway, so the locate changes nothing.
        assert!(!locate_is_the_only_reason_shown(
            PillVisibility::Persistent,
            false,
            false,
            true
        ));
        // WhileActive during a take would be visible without the locate.
        assert!(!locate_is_the_only_reason_shown(
            PillVisibility::WhileActive,
            true,
            false,
            true
        ));
        // WhileActive and idle: locate is again the only reason.
        assert!(locate_is_the_only_reason_shown(
            PillVisibility::WhileActive,
            false,
            false,
            true
        ));
        // A surface the pill owns keeps its own click handling.
        assert!(!locate_is_the_only_reason_shown(
            PillVisibility::Hidden,
            false,
            true,
            true
        ));
        // No indication running means this predicate never applies.
        assert!(!locate_is_the_only_reason_shown(
            PillVisibility::Hidden,
            false,
            false,
            false
        ));
    }
    #[test]
    fn a_reduced_motion_locate_skips_the_sweep_but_still_ends() {
        let ring = RingState::new();
        ring.start_locate(RingGesture {
            reduced_motion: true,
            ..RingGesture::default()
        });
        assert!(ring.locate_active());
        // Tick once: a full-motion replay would overwrite progress with a
        // partial sweep here. Under reduced motion the outline must still be
        // complete, so there is nothing to animate and only the fade runs.
        let reduced = RingGesture {
            reduced_motion: true,
            ..RingGesture::default()
        };
        ring.tick(reduced, 1.0 / 60.0);
        assert!(
            (ring.release_progress() - 1.0).abs() < 1e-9,
            "reduced motion must not sweep, got {}",
            ring.release_progress()
        );
        assert!(ring.alpha() > 0.99, "the outline is held, not fading yet");

        let mut frames = 0;
        let mut cleared = false;
        while !cleared && frames < 600 {
            cleared = ring
                .tick(
                    RingGesture {
                        reduced_motion: true,
                        ..RingGesture::default()
                    },
                    1.0 / 60.0,
                )
                .cleared;
            frames += 1;
        }
        assert!(cleared, "the reduced-motion indication must still finish");
        assert!(!ring.locate_active());
    }

    #[test]
    fn a_full_motion_locate_starts_the_sweep_from_zero() {
        let ring = RingState::new();
        ring.start_locate(RingGesture {
            reduced_motion: false,
            ..RingGesture::default()
        });
        assert!(ring.locate_active());
        assert_eq!(ring.release_progress(), 0.0);
    }
}
