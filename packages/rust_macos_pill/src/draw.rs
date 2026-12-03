use crate::gfx::{self, trace_contour, Ctx};
use crate::ipc::{Phase, PillMessage, PillPermission, PillStreaming};

use crate::constants::*;
use crate::state::{ClickAction, ClickRegion, PillState, RocketPhase};
use rust_pill_shared::flash_banner::BannerButton;
use rust_pill_shared::stage_label::{self, LabelMetrics, StageLabel, StageSlot};
use rust_pill_shared::{DRAG_INFLATE_SCALE, LONG_PRESS_OUTLINE_COLOR};

/// Paints the whole pill window: clears, scales for the UI scale factor, then
/// draws the pill, panel, transcript, and overlays in z-order.
pub(crate) fn draw_all(ctx: &Ctx, state: &PillState, view_w: f64, view_h: f64) {
    ctx.paint_clear(view_w, view_h);

    let s = state.ui_scale;
    if s != 1.0 {
        ctx.scale(s, s);
    }

    state.click_regions.borrow_mut().clear();

    let ww = state.draw_width.get();
    let wh = state.draw_height.get();
    let (ox, oy) = state.content_offset();

    ctx.save();
    ctx.translate(ox, oy);

    if state.assistant_active.get() || state.panel_open_t.get() > 0.01 {
        draw_assistant_panel(ctx, state, ww, wh);
    } else if state.flash_t.get() < 0.01 {
        draw_tooltip(ctx, state, ww, wh);
    }

    if !state.assistant_active.get() && state.flame_active.get() {
        draw_flame(ctx, state, ww, wh);
    }

    // No transform around the body: it is the one surface that already carries the
    // crossing scale, because `PillTransform::body_rect` applies
    // `crossing_x`/`crossing_y` about the laid-out centre itself. Pushing the
    // crossing transform here as well scaled a seam twice.
    draw_pill(ctx, state, ww, wh);

    if state.flash_blue_active.get() {
        paint_pill_attached(ctx, state, ww, wh, |ctx| {
            draw_flash_blue(ctx, state, ww, wh);
        });
    }

    if state.assistant_active.get() {
        draw_keyboard_button(ctx, state, ww, wh);
    }

    if !state.assistant_active.get() {
        if !state.fireworks_rockets.borrow().is_empty() {
            draw_fireworks(ctx, state, ww, wh);
        }

        if state.flash_t.get() > 0.01 {
            draw_flash_message(ctx, state, ww, wh);
        }

        if state.transcript_opacity.get() > 0.001 {
            draw_broadcast_transcript(ctx, state, ww, wh);
        }

        draw_cancel_button(ctx, state, ww, wh);
    }

    // Long-press and locate outline. The ring alpha stays pinned for the whole
    // hold and eases out after release, so the outline survives the press→drag
    // hand-off and never vanishes under an inflated pill. It draws with the
    // assistant panel open too, because a locate replay answers "where is the
    // pill" and the long-press ring is the only feedback for a hold that arms a
    // drag, which the panel does not disable. GTK draws it the same way.
    if state.ring.alpha() > 0.0 || rust_pill_shared::pulse_is_running(state.ring.arm_pulse()) {
        paint_pill_attached(ctx, state, ww, wh, |ctx| {
            draw_long_press_ring(ctx, state, ww, wh);
        });
    }

    ctx.restore();
}

pub(crate) fn pill_position(state: &PillState, ww: f64, wh: f64) -> (f64, f64, f64, f64) {
    let expand_t = state.expand_t.get();
    let inflate = state.inflate_t.get();
    let base_w = gfx::lerp(MIN_PILL_WIDTH, EXPANDED_PILL_WIDTH, expand_t);
    let base_h = gfx::lerp(MIN_PILL_HEIGHT, EXPANDED_PILL_HEIGHT, expand_t);

    // Inflate by scaling BOTH axes about the pill's centre. An additive pixel
    // amount grows the small height disproportionately (reading as "only got
    // taller"), and anchoring to the bottom edge grows the pill upward-only;
    // scaling about the centre preserves the squircle's proportions and grows
    // it diagonally, the way a physical pill would.
    // A brief anticipation dip on press: the pill "gives" a little before it
    // inflates, so the press registers physically. It decays in ~70ms and is
    // suppressed as soon as the inflate spring takes over.
    let dip = if state.long_press_active.get() {
        rust_pill_shared::press_dip(state.long_press_elapsed.get(), inflate)
    } else {
        0.0
    };
    let scale = (1.0 + inflate * DRAG_INFLATE_SCALE) * (1.0 - dip);
    let pill_w = base_w * scale;
    let pill_h = base_h * scale;

    let base_x = (ww - base_w) / 2.0;
    let base_y = if state.assistant_active.get() || state.panel_open_t.get() > 0.01 {
        let panel_bottom = wh - PANEL_BOTTOM_MARGIN;
        panel_bottom - PILL_BOTTOM_INSET - base_h
    } else {
        // Collapsed: sit closer to the bottom; expanded: rise up to centered position
        let collapsed_bottom = COLLAPSED_BOTTOM_INSET;
        let expanded_bottom = (PILL_AREA_HEIGHT - EXPANDED_PILL_HEIGHT) / 2.0;
        let bottom_offset = gfx::lerp(collapsed_bottom, expanded_bottom, expand_t);
        wh - bottom_offset - base_h
    };

    let center_x = base_x + base_w / 2.0;
    let center_y = base_y + base_h / 2.0;
    (
        center_x - pill_w / 2.0,
        center_y - pill_h / 2.0,
        pill_w,
        pill_h,
    )
}

/// Corner radius for the pill at its *current* size.
///
/// Derived from the live geometry rather than `expand_t` so the radius can
/// never drift away from the width/height animation: the corners stay exactly
/// half of the shortest side (a true capsule) on every frame, capped at the
/// expanded design radius so a drag-inflated pill does not over-round.
/// Corner radius for the pill at its *current* size. The cap scales with
/// the drag-inflate amount so the corners stay true semicircles while the
/// pill grows; at rest (`inflate = 0`) this is exactly the previous
/// `EXPANDED_RADIUS` clamp.
pub(crate) fn pill_radius(pill_w: f64, pill_h: f64, inflate: f64) -> f64 {
    let cap = EXPANDED_RADIUS * (1.0 + inflate * DRAG_INFLATE_SCALE);
    (pill_w.min(pill_h) * 0.5).min(cap)
}

/// Share the exact paint-only transform between the body and attached outlines.
/// Register click regions in unscaled coordinates and preserve overlay order.
fn paint_pill_attached(ctx: &Ctx, state: &PillState, ww: f64, wh: f64, paint: impl FnOnce(&Ctx)) {
    // The *window* half of the influence is deliberately not scaled here: it is
    // already in the body rect, anchored per side so only the edge that met the
    // window moves. Applying it again would multiply the same squeeze in twice and,
    // being centre-anchored, cancel the asymmetry.
    //
    // The monitor-crossing half must still be applied: a seam is a whole-pill squish
    // about the centre, so an outline that hangs off the pill has to carry it or it
    // detaches from the body as the pill crosses a display boundary. Suppressing the
    // whole transform here to stop the double squeeze also suppressed the seam.
    let transform = pill_paint_transform(state);
    let scaled = (transform.crossing_x - 1.0).abs() > f64::EPSILON
        || (transform.crossing_y - 1.0).abs() > f64::EPSILON;
    if !scaled {
        paint(ctx);
        return;
    }
    let (rx, ry, pill_w, pill_h) = pill_position(state, ww, wh);
    ctx.save();
    ctx.translate(rx + pill_w / 2.0, ry + pill_h / 2.0);
    ctx.scale(transform.crossing_x, transform.crossing_y);
    ctx.translate(-(rx + pill_w / 2.0), -(ry + pill_h / 2.0));
    paint(ctx);
    ctx.restore();
}

/// The one paint-only transform for this frame.
///
/// Both deformation sources are composed into one transform here rather than
/// applied as two nested ones, so a pill crossing a monitor seam while it
/// straddles an application window edge gets one push/pop around one body instead
/// of two, with two origins to keep in agreement. The scales do multiply, by
/// design: that is what `pill_transform` is for. Nothing here moves the pill --
/// the transform is pushed around the body and popped again -- which is why hit
/// regions and saved positions are unaffected (issue #428).
fn pill_paint_transform(state: &PillState) -> rust_pill_shared::boundary::PillTransform {
    let boundary = state.boundary.borrow();
    let (lean_x, lean_y) = boundary.lean();
    rust_pill_shared::boundary::pill_transform(
        state.crossing.borrow().scales(),
        boundary.influence(),
    )
    .with_lean(lean_x, lean_y)
}

/// Renders the pill body and its current content (waveform, paused bar,
/// loading, transcript, controls) and registers the pill's click region.
fn draw_pill(ctx: &Ctx, state: &PillState, ww: f64, wh: f64) {
    let expand_t = state.expand_t.get();
    // One call for the transform and the plan together, from the transform this backend
    // already defines. The border and the ring read their emphasis from that same
    // transform, which is the only way they can agree with a body that is leaning while
    // they are drawn around it. The borrows end on the line they are read on, before the
    // layout is asked for, so a renderer that lays out differently cannot deadlock here.
    let Some((transform, plan)) = rust_pill_shared::boundary::body_frame(
        pill_paint_transform(state),
        pill_position(state, ww, wh),
        expand_t,
        state.inflate_t.get(),
        state.is_typing(),
    ) else {
        return;
    };
    // The content rectangle, not the body rectangle. The body is drawn from the
    // contour, which gives way inside that rectangle, so content laid out against it
    // hangs out of an outline that is no longer there -- the waveform version of a ring
    // drawn outside a smaller shape. `plan.content` is the region the ring encloses.
    let (bx, by, bw, bh) = plan.content.rect();
    let body_radius = plan.radius;
    let fill = plan.fill;

    trace_contour(ctx, &plan.outline);
    ctx.set_source_rgba(fill[0], fill[1], fill[2], fill[3]);
    ctx.fill();

    match state.phase.get() {
        Phase::Recording | Phase::Paused if expand_t > 0.1 => {
            // Crossfade the live waveform into the paused bar. `pause_t` is
            // spring-driven so a pause/resume settles instead of hard-cutting.
            let pause_t = state.pause_t.get();
            // The content lives in the dented body, not the laid-out rect: drawing
            // it into `rx..rx+pill_w` while the body has moved spills the waveform
            // outside its own outline.
            if pause_t < 0.999 {
                draw_waveform(ctx, bx, by, bw, bh, expand_t, 1.0 - pause_t, state);
            }
            if pause_t > 0.001 {
                draw_paused(ctx, bx, by, bw, bh, expand_t, pause_t, state);
            }
            draw_edge_gradient(ctx, bx, by, bw, bh, body_radius, expand_t);
        }
        Phase::Loading if expand_t > 0.1 => {
            draw_loading(ctx, bx, by, bw, bh, body_radius, expand_t, state);
        }
        Phase::Idle if expand_t > 0.5 && (state.hovered.get() || state.assistant_active.get()) => {
            draw_idle_label(ctx, bx, by, bw, bh, expand_t, state);
        }
        _ => {}
    }

    // The outline follows the same silhouette inset by half a pixel, so the border is
    // an even thickness on a dented pill instead of a rounded rectangle drawn over a
    // shape that has given way.
    trace_contour(ctx, &plan.outline.inset(0.5));
    ctx.set_source_rgba(
        1.0,
        1.0,
        1.0,
        (BORDER_ALPHA * transform.border_lift()).min(1.0),
    );
    ctx.set_line_width(1.0);
    ctx.stroke();

    // The ring's stroke width is constant and its alpha carries the depth: a width
    // that grew with the contact read as a second border appearing, and 1.5px is
    // half again as heavy as the 1px outline it sits inside.
    let ring_alpha = rust_pill_shared::boundary::CONTACT_RING_ALPHA * transform.contact;
    if ring_alpha > 0.0 {
        let ring = rust_pill_shared::boundary::WINDOW_CONTACT_RING_PX;
        trace_contour(ctx, &plan.outline.inset(ring / 2.0 + 1.0));
        ctx.set_source_rgba(1.0, 1.0, 1.0, ring_alpha.min(1.0));
        ctx.set_line_width(ring);
        ctx.stroke();
    }

    // What was painted is what can be clicked; the laid-out rect would keep a
    // strip that is no longer drawn looking clickable.
    state.click_regions.borrow_mut().push(ClickRegion {
        x: bx,
        y: by,
        w: bw,
        h: bh,
        action: ClickAction::Pill,
    });
}

#[allow(clippy::too_many_arguments)]
fn draw_waveform(
    ctx: &Ctx,
    rx: f64,
    ry: f64,
    pill_w: f64,
    pill_h: f64,
    expand_t: f64,
    fade: f64,
    state: &PillState,
) {
    let wave_phase = state.wave_phase.get();
    let level = state.current_level.get();
    let baseline = ry + pill_h / 2.0;

    ctx.save();
    gfx::rounded_rect(
        ctx,
        rx,
        ry,
        pill_w,
        pill_h,
        pill_radius(pill_w, pill_h, state.inflate_t.get()),
    );
    ctx.clip();

    for config in WAVE_CONFIGS {
        let amplitude_factor = (level * config.multiplier).clamp(MIN_AMPLITUDE, MAX_AMPLITUDE);
        // `fade` flattens the wave towards the baseline as it hands over to
        // the paused bar, so the two states share the same centre line.
        let amplitude = (pill_h * 0.75 * amplitude_factor).max(1.0) * fade;
        let phase = wave_phase + config.phase_offset;
        let alpha = config.opacity * expand_t * fade;

        ctx.set_source_rgba(1.0, 1.0, 1.0, alpha);
        ctx.set_line_width(STROKE_WIDTH);
        ctx.set_line_cap_round();
        ctx.set_line_join_round();

        let pad = pill_h * 0.1;
        let wave_w = pill_w - pad * 2.0;
        let segments = (wave_w / 2.0).max(72.0) as i32;
        for i in 0..=segments {
            let t = i as f64 / segments as f64;
            let x = rx + pad + wave_w * t;
            let theta = config.frequency * t * TAU + phase;
            let y = baseline + amplitude * theta.sin();

            if i == 0 {
                ctx.move_to(x, y);
            } else {
                ctx.line_to(x, y);
            }
        }
        ctx.stroke();
    }

    ctx.restore();
}

#[allow(clippy::too_many_arguments)]
fn draw_edge_gradient(
    ctx: &Ctx,
    rx: f64,
    ry: f64,
    pill_w: f64,
    pill_h: f64,
    radius: f64,
    expand_t: f64,
) {
    ctx.save();
    gfx::rounded_rect(ctx, rx, ry, pill_w, pill_h, radius);
    ctx.clip();

    let alpha = 0.9 * expand_t;

    // Left edge gradient
    ctx.draw_linear_gradient_in_rect(
        rx,
        ry,
        pill_w * 0.18,
        pill_h,
        rx,
        0.0,
        rx + pill_w * 0.18,
        0.0,
        &[(0.0, 0.0, 0.0, 0.0, alpha), (1.0, 0.0, 0.0, 0.0, 0.0)],
    );

    // Right edge gradient
    let right_start = rx + pill_w * 0.85;
    ctx.draw_linear_gradient_in_rect(
        right_start,
        ry,
        pill_w * 0.15,
        pill_h,
        right_start,
        0.0,
        rx + pill_w,
        0.0,
        &[(0.0, 0.0, 0.0, 0.0, 0.0), (1.0, 0.0, 0.0, 0.0, alpha)],
    );

    ctx.restore();
}

/// The parts to draw for the current style and stage label. A text-only pill
/// with no label falls back to the bar, so the pill is never left blank.
fn loading_presentation(state: &PillState) -> rust_pill_shared::loading_arc::LoadingPresentation {
    let stage_ref = state.stage_text.borrow();
    let has_stage_text = rust_pill_shared::active_stage_text(stage_ref.as_deref()).is_some();
    state.loading_style.get().presentation_for(has_stage_text)
}

#[allow(clippy::too_many_arguments)]
fn draw_loading(
    ctx: &Ctx,
    rx: f64,
    ry: f64,
    pill_w: f64,
    pill_h: f64,
    radius: f64,
    expand_t: f64,
    state: &PillState,
) {
    if loading_presentation(state).arc {
        draw_loading_circular(ctx, rx, ry, pill_w, pill_h, radius, expand_t, state);
    } else {
        draw_loading_bar(ctx, rx, ry, pill_w, pill_h, radius, expand_t, state);
    }
}

/// Measures and places the stage label in `slot` with CoreGraphics. Every
/// measurement succeeds, so the label is only skipped when there is no text.
fn place_stage_label(
    ctx: &Ctx,
    stage: &str,
    slot: StageSlot,
    pill_y: f64,
    pill_h: f64,
    expand_t: f64,
) -> Option<StageLabel> {
    ctx.select_font_face("Satoshi", false, false);
    ctx.set_font_size(12.0);
    stage_label::place(stage, slot, pill_y, pill_h, expand_t, |s| {
        let ext = ctx.text_extents(s);
        Some(LabelMetrics {
            width: ext.width,
            height: ext.height,
            x_bearing: ext.x_bearing,
            y_bearing: ext.y_bearing,
        })
    })
}

/// Paints a placed stage label. CoreGraphics positions text by its baseline.
fn paint_stage_label(ctx: &Ctx, label: &StageLabel) {
    let (x, y) = label.baseline();
    ctx.set_source_rgba(1.0, 1.0, 1.0, label.alpha);
    ctx.move_to(x, y);
    ctx.show_text(&label.text);
}

/// Draws the verbatim loading bar and the stage text it sits behind.
#[allow(clippy::too_many_arguments)]
fn draw_loading_bar(
    ctx: &Ctx,
    rx: f64,
    ry: f64,
    pill_w: f64,
    pill_h: f64,
    radius: f64,
    expand_t: f64,
    state: &PillState,
) {
    // `TextOnly` draws the text with no line and `LineOnly` the line with no
    // text, so the presentation decides which of the two reaches the layout.
    let presentation = loading_presentation(state);
    ctx.save();
    gfx::rounded_rect(ctx, rx, ry, pill_w, pill_h, radius);
    ctx.clip();

    let stage_ref = state.stage_text.borrow();
    let stage = rust_pill_shared::active_stage_text(stage_ref.as_deref())
        .filter(|_| presentation.stage_text);
    let bar = rust_pill_shared::loading_bar_layout(
        rx,
        ry,
        pill_w,
        pill_h,
        state.loading_offset.get(),
        expand_t,
        stage.is_some(),
    );

    // Paint the loading bar first so it sits dimly behind any stage text.
    if presentation.bar && bar.track_w > 0.0 {
        ctx.set_source_rgba(1.0, 1.0, 1.0, bar.track_alpha);
        ctx.rectangle(bar.track_x, bar.bar_y, bar.track_w, bar.bar_h);
        ctx.fill();

        if let Some((draw_left, draw_right)) = bar.indicator_span {
            ctx.set_source_rgba(1.0, 1.0, 1.0, bar.indicator_alpha);
            ctx.rectangle(draw_left, bar.bar_y, draw_right - draw_left, bar.bar_h);
            ctx.fill();
        }
    }

    if let Some(stage) = stage {
        let slot = StageSlot::bar(rx, pill_w, EXPANDED_PILL_WIDTH);
        if let Some(label) = place_stage_label(ctx, stage, slot, ry, pill_h, expand_t) {
            // Feathered scrim behind the rendered bounds, below the text.
            if let Some(scrim) = rust_pill_shared::loading_scrim_for_centered_text!(
                rx,
                ry,
                pill_w,
                pill_h,
                label.metrics.width,
                label.metrics.height,
                expand_t
            )
            .filter(|_| presentation.bar)
            {
                ctx.draw_loading_scrim(&scrim);
            }
            paint_stage_label(ctx, &label);
        }
    }

    ctx.restore();

    // The edge fade belongs to every loading style, as it did before the
    // styles existed. Only the bar and the text are chosen by the style.
    draw_edge_gradient(ctx, rx, ry, pill_w, pill_h, radius, expand_t);
}

/// Draws the circular loading indicator beside the stage text, or alone for
/// `CircularOnly`, where the arc is centred and no text is drawn.
///
/// The arc sits in its own slot at the left end and the text is centred in the
/// rest, so the text is never drawn behind it. Geometry and painting are shared
/// with the other renderers through `rust_pill_shared::loading_arc`.
#[allow(clippy::too_many_arguments)]
fn draw_loading_circular(
    ctx: &Ctx,
    rx: f64,
    ry: f64,
    pill_w: f64,
    pill_h: f64,
    radius: f64,
    expand_t: f64,
    state: &PillState,
) {
    ctx.save();
    gfx::rounded_rect(ctx, rx, ry, pill_w, pill_h, radius);
    ctx.clip();

    let stage_ref = state.stage_text.borrow();
    // `CircularOnly` draws the arc alone, so no stage text reaches the layout.
    let stage = rust_pill_shared::active_stage_text(stage_ref.as_deref())
        .filter(|_| state.loading_style.get().shows_stage_text());
    let layout = rust_pill_shared::loading_arc::circular_loading_layout(
        rx,
        ry,
        pill_w,
        pill_h,
        stage.is_some(),
    );
    rust_pill_shared::loading_arc::paint_circular_loading(
        &mut CgRing(ctx),
        &layout,
        state.loading_turn.get(),
        expand_t,
        (1.0, 1.0, 1.0),
    );

    if let Some(stage) = stage {
        let slot = StageSlot::beside_arc(&layout);
        if let Some(label) = place_stage_label(ctx, stage, slot, ry, pill_h, expand_t) {
            paint_stage_label(ctx, &label);
        }
    }

    ctx.restore();

    draw_edge_gradient(ctx, rx, ry, pill_w, pill_h, radius, expand_t);
}

fn draw_idle_label(
    ctx: &Ctx,
    rx: f64,
    ry: f64,
    pill_w: f64,
    pill_h: f64,
    expand_t: f64,
    state: &PillState,
) {
    ctx.select_font_face("Satoshi", false, false);
    ctx.set_font_size(12.0);

    let drag_t = state.drag_label_t.get();
    let text_idle = rust_pill_shared::LABEL_IDLE_TEXT;
    let text_drag = rust_pill_shared::LABEL_DRAG_TEXT;

    // Pre-measure for stable centering
    let ext_idle = ctx.text_extents(text_idle);
    let ext_drag = ctx.text_extents(text_drag);

    let base_y = ry + (pill_h - ext_idle.height) / 2.0 - ext_idle.y_bearing;

    // Crossfade with slight vertical slide (shared constants)
    let (alpha_idle, alpha_drag) = rust_pill_shared::label_crossfade_alpha(drag_t, expand_t);
    let (y_idle_offset, y_drag_offset) = rust_pill_shared::label_slide_y(base_y, drag_t);

    // Idle label slides slightly up as it fades
    if alpha_idle > rust_pill_shared::LABEL_ALPHA_CUTOFF {
        ctx.set_source_rgba(1.0, 1.0, 1.0, alpha_idle);
        let tx = rx + (pill_w - ext_idle.width) / 2.0 - ext_idle.x_bearing;
        ctx.save();
        ctx.move_to(tx, y_idle_offset);
        ctx.show_text(text_idle);
        ctx.restore();
    }

    // Drag label slides slightly down as it fades in
    if alpha_drag > rust_pill_shared::LABEL_ALPHA_CUTOFF {
        ctx.set_source_rgba(1.0, 1.0, 1.0, alpha_drag);
        let tx = rx + (pill_w - ext_drag.width) / 2.0 - ext_drag.x_bearing;
        ctx.save();
        ctx.move_to(tx, y_drag_offset);
        ctx.show_text(text_drag);
        ctx.restore();
    }
}

// ── Tooltip (dictation style selector) ────────────────────────────

pub(crate) fn tooltip_rendered_origin(
    pill: (f64, f64, f64, f64),
    tooltip_width: f64,
    progress: f64,
    blend: f64,
) -> (f64, f64) {
    let (x, y) = rust_pill_shared::placement::tooltip_origin(
        pill.0,
        pill.1,
        pill.2,
        pill.3,
        tooltip_width,
        TOOLTIP_HEIGHT,
        TOOLTIP_GAP,
        blend,
    );
    (x, y + (1.0 - progress) * 4.0 * (1.0 - 2.0 * blend))
}

fn selector_click_regions(
    pill: (f64, f64, f64, f64),
    width: f64,
    progress: f64,
    blend: f64,
) -> [ClickRegion; 2] {
    let (x, y) = tooltip_rendered_origin(pill, width, progress, blend);
    [
        ClickRegion {
            x,
            y,
            w: width / 2.0,
            h: TOOLTIP_HEIGHT,
            action: ClickAction::StyleBackward,
        },
        ClickRegion {
            x: x + width / 2.0,
            y,
            w: width / 2.0,
            h: TOOLTIP_HEIGHT,
            action: ClickAction::StyleForward,
        },
    ]
}

pub(crate) fn refresh_selector_click_regions(state: &PillState) {
    let mut regions = state.click_regions.borrow_mut();
    regions.retain(|r| {
        !matches!(
            r.action,
            ClickAction::StyleBackward | ClickAction::StyleForward
        )
    });
    if state.assistant_active.get()
        || state.panel_open_t.get() > 0.01
        || state.flash_t.get() >= 0.01
        || state.tooltip_opacity() < 0.01
        || state.style_count.get() <= 1
        || state.style_name.borrow().is_empty()
        || state.tooltip_width.get() <= 0.0
    {
        return;
    }
    let pill = pill_position(state, state.draw_width.get(), state.draw_height.get());
    let targets = selector_click_regions(
        pill,
        state.tooltip_width.get(),
        state.tooltip_t.get(),
        state.selector_placement.borrow().blend(),
    );
    // The selector paints first, underneath the pill and its other controls.
    regions.splice(0..0, targets);
}

fn draw_tooltip(ctx: &Ctx, state: &PillState, ww: f64, wh: f64) {
    let tooltip_t = state.tooltip_t.get();
    let alpha = state.tooltip_opacity();
    if alpha < 0.01 {
        return;
    }

    let style_name = state.style_name.borrow();
    if state.style_count.get() <= 1 || style_name.is_empty() {
        return;
    }

    let tooltip_w = TOOLTIP_FIXED_WIDTH;
    state.tooltip_width.set(tooltip_w);

    let blend = state.selector_placement.borrow().blend();
    let (tooltip_rx, tooltip_ry) =
        tooltip_rendered_origin(pill_position(state, ww, wh), tooltip_w, tooltip_t, blend);

    gfx::rounded_rect(
        ctx,
        tooltip_rx,
        tooltip_ry,
        tooltip_w,
        TOOLTIP_HEIGHT,
        TOOLTIP_RADIUS,
    );
    ctx.set_source_rgba(0.0, 0.0, 0.0, 0.92 * alpha);
    ctx.fill();

    let center_y = tooltip_ry + TOOLTIP_HEIGHT / 2.0;
    let chevron_area = 28.0;
    let padding_h = 12.0;

    // Left chevron (SF Symbol)
    let left_cx = tooltip_rx + padding_h + 6.0;
    ctx.set_source_rgba(1.0, 1.0, 1.0, 0.7 * alpha);
    ctx.draw_symbol("chevron.left", left_cx, center_y, 10.0);

    // Right chevron (SF Symbol)
    let right_cx = tooltip_rx + tooltip_w - padding_h - 6.0;
    ctx.set_source_rgba(1.0, 1.0, 1.0, 0.7 * alpha);
    ctx.draw_symbol("chevron.right", right_cx, center_y, 10.0);

    // Style name text
    ctx.set_source_rgba(1.0, 1.0, 1.0, 0.9 * alpha);
    ctx.select_font_face("Satoshi", false, false);
    ctx.set_font_size(13.0);
    let text_extents = ctx.text_extents(&style_name);
    let text_area_left = tooltip_rx + padding_h + chevron_area;
    let text_area_right = tooltip_rx + tooltip_w - padding_h - chevron_area;
    let text_area_center = (text_area_left + text_area_right) / 2.0;
    let tx = text_area_center - text_extents.width / 2.0 - text_extents.x_bearing;
    let ty = center_y - text_extents.height / 2.0 - text_extents.y_bearing;

    ctx.save();
    ctx.rectangle(
        text_area_left,
        tooltip_ry,
        text_area_right - text_area_left,
        TOOLTIP_HEIGHT,
    );
    ctx.clip();
    ctx.move_to(tx, ty);
    ctx.show_text(&style_name);
    ctx.restore();

    state
        .click_regions
        .borrow_mut()
        .extend(selector_click_regions(
            pill_position(state, ww, wh),
            tooltip_w,
            tooltip_t,
            blend,
        ));
}

// ── Flash message ────────────────────────────────────────────────

/// Draws the flash banner above the pill.
///
/// The geometry is entirely [`rust_pill_shared::flash_banner`]'s: it bounds the
/// banner by the window, wraps the message to the room the buttons leave and
/// grows the height with the line count. This function measures and paints, and
/// nothing else, so the three pills cannot disagree about where the banner goes.
fn draw_flash_message(ctx: &Ctx, state: &PillState, ww: f64, wh: f64) {
    let flash_t = state.flash_t.get();
    if flash_t < 0.01 {
        return;
    }

    let message = state.flash_message.borrow();
    if message.is_empty() {
        return;
    }

    let is_error = state.flash_is_error.get();
    let action_label = state.flash_action_label.borrow();
    let reject_label = state.flash_reject_action_label.borrow();

    // The preferred width is measured at the size the banner has always used
    // for it, one point above the paint size, so a short toast keeps exactly the
    // width it had. The wrap measures at the paint size, because those are the
    // glyphs that have to fit.
    ctx.select_font_face("Satoshi", false, true);
    ctx.set_font_size(13.0);
    let preferred_w = ctx.text_extents(&message).width;
    let measure = |text: &str| {
        ctx.select_font_face("Satoshi", false, true);
        ctx.set_font_size(12.0);
        ctx.text_extents(text).width
    };

    let action_text: Option<&String> = (*action_label).as_ref();
    let reject_text: Option<&String> = (*reject_label).as_ref();
    let button_width = |label: Option<&String>| -> Option<f64> {
        let text = label?;
        ctx.select_font_face("Satoshi", false, true);
        ctx.set_font_size(11.0);
        Some(ctx.text_extents(text).width + FLASH_ACTION_PADDING_H * 2.0)
    };
    let widths = (
        preferred_w,
        button_width(action_text),
        button_width(reject_text),
    );
    let (pill_x, pill_y, pill_w, _) = pill_position(state, ww, wh);
    // The banner may use the whole window, and it is laid out in the painter's
    // own space, which `draw_all` has already shifted by `content_offset`. So the
    // surface is the room the painter actually fills rather than the pill's own
    // box, which used to cap a dictation toast at 196 units in a 600-unit window.
    let surface =
        rust_pill_shared::flash_banner::BannerSurface::of_painter(ww, state.content_offset().0);
    let (layout, scale, alpha, (center_x, center_y)) =
        rust_pill_shared::flash_banner::FlashFrame::resolve_for_window(
            &message,
            measure,
            widths,
            (pill_y, surface, wh, pill_x + pill_w / 2.0),
            flash_t,
            (&state.banner_lines, &state.banner_center),
        );

    ctx.save();
    ctx.translate(center_x, center_y);
    ctx.scale(scale, scale);
    ctx.translate(-center_x, -center_y);

    // Background
    let (bg_r, bg_g, bg_b) = if is_error {
        (0.35, 0.05, 0.05)
    } else {
        (0.0, 0.0, 0.0)
    };
    let banner = layout.banner;
    gfx::rounded_rect(ctx, banner.x, banner.y, banner.w, banner.h, FLASH_RADIUS);
    ctx.set_source_rgba(bg_r, bg_g, bg_b, 0.92 * alpha);
    ctx.fill();

    // Message text, one painted line per entry the shared wrap produced. A
    // button keeps the block left aligned against its padding; without one the
    // line is centred, which is the compact look a short toast has always had.
    ctx.set_source_rgba(1.0, 1.0, 1.0, 0.9 * alpha);
    ctx.select_font_face("Satoshi", false, true);
    ctx.set_font_size(12.0);
    for (index, line, x) in layout.text_runs(|l| ctx.text_extents(l).width) {
        let extents = ctx.text_extents(line);
        let y = layout.text.line_top(index, extents.height);
        ctx.move_to(x - extents.x_bearing, y - extents.y_bearing);
        ctx.show_text(line);
    }

    for (rect, button) in layout.buttons() {
        let label = rust_pill_shared::flash_banner::button_label(button, action_text, reject_text);
        let Some(label) = label else {
            continue;
        };

        gfx::rounded_rect(ctx, rect.x, rect.y, rect.w, rect.h, FLASH_ACTION_RADIUS);
        ctx.set_source_rgba(1.0, 1.0, 1.0, 0.2 * alpha);
        ctx.fill();

        ctx.set_source_rgba(1.0, 1.0, 1.0, 0.95 * alpha);
        ctx.select_font_face("Satoshi", false, true);
        ctx.set_font_size(11.0);
        let extents = ctx.text_extents(label);
        ctx.move_to(
            rect.x + (rect.w - extents.width) / 2.0 - extents.x_bearing,
            rect.y + (rect.h - extents.height) / 2.0 - extents.y_bearing,
        );
        ctx.show_text(label);

        // The banner is painted inside the scale transform above, and a click
        // arrives in unscaled window space, so the region has to be the painted
        // rectangle rather than the laid-out one.
        let action = match button {
            BannerButton::Action => ClickAction::FlashAction,
            BannerButton::Reject => ClickAction::FlashReject,
        };
        register_scaled_click(
            state, rect.x, rect.y, rect.w, rect.h, center_x, center_y, scale, action,
        );
    }

    ctx.restore();
}

/// Register the hit target for a toast button the banner painted inside the
/// scale transform.
///
/// Pointer coordinates and the input shape are both in unscaled window space,
/// so a target registered with the laid-out rectangle covers a different part
/// of the window than the pixels drawn there, and for the whole scale animation
/// a click on the visible half of the button misses. Both buttons go through
/// here so the transform and the region construction have one implementation
/// each, and so a change to either reaches the reject and accept buttons
/// together.
#[allow(clippy::too_many_arguments)]
fn register_scaled_click(
    state: &PillState,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    center_x: f64,
    center_y: f64,
    scale: f64,
    action: ClickAction,
) {
    let (region_x, region_y, region_w, region_h) =
        rust_pill_shared::scaled_click_rect(x, y, w, h, center_x, center_y, scale);
    state.click_regions.borrow_mut().push(ClickRegion {
        x: region_x,
        y: region_y,
        w: region_w,
        h: region_h,
        action,
    });
}

// ── Flash blue border ────────────────────────────────────────────

fn draw_flash_blue(ctx: &Ctx, state: &PillState, ww: f64, wh: f64) {
    let elapsed = state.flash_blue_elapsed.get();
    if elapsed <= 0.0 || elapsed >= FLASH_BLUE_DURATION {
        return;
    }
    let t = elapsed / FLASH_BLUE_DURATION;
    let alpha = (t * std::f64::consts::PI).sin().max(0.0);
    if alpha < 0.01 {
        return;
    }

    let (px, py, pw, ph) = pill_position(state, ww, wh);
    let inset = -FLASH_BLUE_INSET;
    let rx = px + inset;
    let ry = py + inset;
    let rw = pw - inset * 2.0;
    let rh = ph - inset * 2.0;

    let radius = pill_radius(pw, ph, state.inflate_t.get()) + FLASH_BLUE_INSET;

    let (gr, gg, gb) = FLASH_BLUE_GLOW_COLOR;
    gfx::rounded_rect(ctx, rx - 1.5, ry - 1.5, rw + 3.0, rh + 3.0, radius + 1.5);
    ctx.set_source_rgba(gr, gg, gb, 0.35 * alpha);
    ctx.set_line_width(FLASH_BLUE_BORDER_WIDTH + 2.0);
    ctx.stroke();

    let (r, g, b) = FLASH_BLUE_COLOR;
    gfx::rounded_rect(ctx, rx, ry, rw, rh, radius);
    ctx.set_source_rgba(r, g, b, alpha);
    ctx.set_line_width(FLASH_BLUE_BORDER_WIDTH);
    ctx.stroke();
}

// ── Broadcast transcript ─────────────────────────────────────────

fn draw_broadcast_transcript(ctx: &Ctx, state: &PillState, ww: f64, wh: f64) {
    let alpha = state.transcript_opacity.get();
    if alpha < 0.01 {
        return;
    }
    let text = state.transcript_text.borrow();
    if text.is_empty() {
        return;
    }

    ctx.select_font_face("Satoshi", false, false);
    ctx.set_font_size(TRANSCRIPT_FONT_SIZE);
    let text_extents = ctx.text_extents(&text);
    let box_w = (text_extents.width + TRANSCRIPT_PADDING_H * 2.0).min(TRANSCRIPT_MAX_WIDTH);

    let (_, pill_y, _, _) = pill_position(state, ww, wh);
    let box_x = (ww - box_w) / 2.0;
    let rise = (1.0 - alpha) * 6.0;
    let box_y = pill_y - TRANSCRIPT_GAP - TRANSCRIPT_HEIGHT + rise;

    gfx::rounded_rect(
        ctx,
        box_x,
        box_y,
        box_w,
        TRANSCRIPT_HEIGHT,
        TRANSCRIPT_RADIUS,
    );
    ctx.set_source_rgba(0.0, 0.0, 0.0, alpha);
    ctx.fill();

    gfx::rounded_rect(
        ctx,
        box_x + 0.5,
        box_y + 0.5,
        box_w - 1.0,
        TRANSCRIPT_HEIGHT - 1.0,
        TRANSCRIPT_RADIUS - 0.5,
    );
    ctx.set_source_rgba(0.45, 0.75, 1.0, 0.35 * alpha);
    ctx.set_line_width(1.0);
    ctx.stroke();

    let tx = box_x + (box_w - text_extents.width) / 2.0 - text_extents.x_bearing;
    let ty = box_y + (TRANSCRIPT_HEIGHT - text_extents.height) / 2.0 - text_extents.y_bearing;
    ctx.set_source_rgba(1.0, 1.0, 1.0, 0.95 * alpha);
    ctx.move_to(tx, ty);
    ctx.show_text(&text);
}

// ── Flame ────────────────────────────────────────────────────────

fn draw_flame_tongue(
    ctx: &Ctx,
    cx: f64,
    base_y: f64,
    h: f64,
    hw: f64,
    sway: f64,
    gradient_stops: &[(f64, f64, f64, f64, f64)],
) {
    use std::f64::consts::PI;
    let tip_x = cx + sway;
    let tip_y = base_y - h;
    let base_r = hw.min(h * 0.15);

    ctx.save();
    ctx.new_sub_path();
    // Start at left side, just above the rounded base
    ctx.move_to(cx - hw, base_y - base_r);
    // Left edge: bulges out slightly in lower third, then narrows to tip
    ctx.curve_to(
        cx - hw * 1.15,
        base_y - h * 0.35,
        cx - hw * 0.12 + sway * 0.3,
        base_y - h * 0.72,
        tip_x,
        tip_y,
    );
    // Right edge: mirror, tip back down to base
    ctx.curve_to(
        cx + hw * 0.12 + sway * 0.3,
        base_y - h * 0.72,
        cx + hw * 1.15,
        base_y - h * 0.35,
        cx + hw,
        base_y - base_r,
    );
    // Rounded bottom: arc from right to left
    ctx.arc(cx, base_y - base_r, hw, 0.0, PI);
    ctx.close_path();
    ctx.clip();
    ctx.draw_gradient_raw(cx, base_y, cx, tip_y, gradient_stops);
    ctx.restore();
}

fn draw_flame(ctx: &Ctx, state: &PillState, ww: f64, wh: f64) {
    let elapsed = state.flame_elapsed.get();
    let tongues = state.flame_tongues.borrow();
    if tongues.is_empty() {
        return;
    }

    let (pill_x, pill_y, pill_w, pill_h) = pill_position(state, ww, wh);
    let base_y = pill_y + pill_h * 0.35;
    let inset = pill_w * 0.12;
    let usable = pill_w - inset * 2.0;

    let fade_in = (elapsed / 0.3).clamp(0.0, 1.0);
    let fade_out =
        ((rust_pill_shared::flame::FLAME_TOTAL_DURATION - elapsed) / 0.8).clamp(0.0, 1.0);
    let alpha = fade_in * fade_out;
    if alpha < 0.01 {
        return;
    }

    for tongue in tongues.iter() {
        let flicker = (tongue.phase.sin() * 0.5 + 0.5) * 0.25 + 0.75;
        let flicker2 = ((tongue.phase * 1.6 + 0.8).sin() * 0.5 + 0.5) * 0.15 + 0.85;
        let h = tongue.height * flicker * flicker2;
        let w = tongue.width * (0.85 + 0.15 * flicker);
        let hw = w / 2.0;

        let sway = tongue.phase.sin() * rust_pill_shared::flame::FLAME_SWAY
            + (tongue.phase * 1.7 + 1.0).sin() * rust_pill_shared::flame::FLAME_SWAY * 0.4;

        let base_x = pill_x + inset + usable * tongue.t;
        let cx = base_x + sway * 0.3;

        // Layer 1: outer glow — wide, soft, dim
        draw_flame_tongue(
            ctx,
            cx,
            base_y,
            h * 1.2,
            hw * 1.5,
            sway * 1.1,
            &[
                (0.0, 0.7, 0.7, 0.7, alpha * 0.15),
                (0.4, 0.4, 0.4, 0.4, alpha * 0.08),
                (1.0, 0.0, 0.0, 0.0, 0.0),
            ],
        );

        // Layer 2: main flame body
        draw_flame_tongue(
            ctx,
            cx,
            base_y,
            h,
            hw,
            sway,
            &[
                (0.0, 1.0, 1.0, 1.0, alpha * 0.85),
                (0.25, 1.0, 1.0, 1.0, alpha * 0.65),
                (0.55, 0.8, 0.8, 0.8, alpha * 0.3),
                (1.0, 0.0, 0.0, 0.0, 0.0),
            ],
        );

        // Layer 3: inner bright core — narrow, hot white
        draw_flame_tongue(
            ctx,
            cx,
            base_y,
            h * 0.55,
            hw * 0.35,
            sway * 0.5,
            &[
                (0.0, 1.0, 1.0, 1.0, alpha * 0.95),
                (0.5, 1.0, 1.0, 1.0, alpha * 0.5),
                (1.0, 1.0, 1.0, 1.0, 0.0),
            ],
        );
    }
}

// ── Fireworks ────────────────────────────────────────────────────

fn draw_fireworks(ctx: &Ctx, state: &PillState, _ww: f64, _wh: f64) {
    let rockets = state.fireworks_rockets.borrow();

    for rocket in rockets.iter() {
        let (cr, cg, cb) = rocket.color;

        // Trail
        if rocket.trail.len() > 1 && rocket.trail_alpha > 0.01 {
            let n = rocket.trail.len();
            ctx.set_line_width(rust_pill_shared::fireworks::FIREWORKS_ROCKET_LINE_WIDTH);
            ctx.set_line_cap_round();
            for i in 1..n {
                let alpha = (i as f64 / n as f64) * rocket.trail_alpha * 0.8;
                ctx.set_source_rgba(cr, cg, cb, alpha);
                ctx.move_to(rocket.trail[i - 1].0, rocket.trail[i - 1].1);
                ctx.line_to(rocket.trail[i].0, rocket.trail[i].1);
                ctx.stroke();
            }
        }

        // Bright head while rising
        if rocket.phase == RocketPhase::Rising {
            let hs = rust_pill_shared::fireworks::FIREWORKS_HEAD_SIZE / 2.0;
            ctx.set_source_rgba(cr, cg, cb, 0.95);
            gfx::rounded_rect(
                ctx,
                rocket.x - hs,
                rocket.y - hs,
                rust_pill_shared::fireworks::FIREWORKS_HEAD_SIZE,
                rust_pill_shared::fireworks::FIREWORKS_HEAD_SIZE,
                hs,
            );
            ctx.fill();
        }

        // Sparks
        ctx.set_line_width(rust_pill_shared::fireworks::FIREWORKS_SPARK_LINE_WIDTH);
        ctx.set_line_cap_round();
        for spark in &rocket.sparks {
            if spark.life <= 0.0 {
                continue;
            }
            let alpha = spark.life.clamp(0.0, 1.0) * 0.9;
            ctx.set_source_rgba(cr, cg, cb, alpha);

            let speed = (spark.vx * spark.vx + spark.vy * spark.vy).sqrt();
            let line_len = (speed * 0.04).clamp(2.0, 10.0);
            let (nx, ny) = if speed > 0.01 {
                (spark.vx / speed, spark.vy / speed)
            } else {
                (0.0, -1.0)
            };

            ctx.move_to(spark.x - nx * line_len, spark.y - ny * line_len);
            ctx.line_to(spark.x, spark.y);
            ctx.stroke();
        }
    }
}

// ── Assistant panel ───────────────────────────────────────────────

fn draw_assistant_panel(ctx: &Ctx, state: &PillState, ww: f64, wh: f64) {
    let panel_t = state.panel_open_t.get();
    if panel_t < 0.01 {
        return;
    }

    // A pending review always needs the full panel: the transcript and its
    // buttons do not fit the compact surface.
    let review_id = state.pending_review_id();
    let is_compact = state.assistant_compact.get() && review_id.is_none();
    // A review types into the same entry the assistant uses.
    let is_typing = state.is_typing();
    let review_actions_h = if review_id.is_some() {
        REVIEW_ACTIONS_HEIGHT
    } else {
        0.0
    };

    let panel_w = if is_compact {
        PANEL_COMPACT_WIDTH
    } else {
        PANEL_EXPANDED_WIDTH
    };
    let panel_x = (ww - panel_w) / 2.0;
    let panel_y = PANEL_TOP_MARGIN;
    let panel_h = wh - PANEL_TOP_MARGIN - PANEL_BOTTOM_MARGIN;

    let alpha = panel_t;
    let y_shift = (1.0 - panel_t) * 12.0;

    // Panel background
    ctx.save();
    gfx::rounded_rect(
        ctx,
        panel_x,
        panel_y + y_shift,
        panel_w,
        panel_h,
        PANEL_RADIUS,
    );
    ctx.set_source_rgba(0.0, 0.0, 0.0, PANEL_BG_ALPHA * alpha);
    ctx.fill();

    gfx::rounded_rect(
        ctx,
        panel_x + 0.5,
        panel_y + y_shift + 0.5,
        panel_w - 1.0,
        panel_h - 1.0,
        PANEL_RADIUS - 0.5,
    );
    ctx.set_source_rgba(1.0, 1.0, 1.0, PANEL_BORDER_ALPHA * alpha);
    ctx.set_line_width(1.0);
    ctx.stroke();
    ctx.restore();

    let py = panel_y + y_shift;

    let pill_top_in_panel = panel_h - PILL_BOTTOM_INSET - EXPANDED_PILL_HEIGHT;

    if is_compact {
        draw_compact_content(ctx, panel_x, py, panel_w, pill_top_in_panel, alpha, state);
    } else {
        ctx.save();
        gfx::rounded_rect(ctx, panel_x, py, panel_w, panel_h, PANEL_RADIUS);
        ctx.clip();

        let content_x = panel_x + PANEL_CONTENT_SIDE_INSET;
        let content_w = panel_w - PANEL_CONTENT_SIDE_INSET * 2.0;

        let scroll_bottom = if is_typing {
            py + panel_h - PANEL_INPUT_HEIGHT - review_actions_h
        } else {
            py + panel_h
        };
        let scroll_h = (scroll_bottom - py).max(0.0);
        state.viewport_height.set(scroll_h);

        let top_pad = PANEL_TRANSCRIPT_TOP_OFFSET + SCROLL_TOP_PAD;
        let bottom_pad = if is_typing {
            SCROLL_BOTTOM_PAD
        } else {
            PILL_BOTTOM_INSET + EXPANDED_PILL_HEIGHT + SCROLL_BOTTOM_PAD
        };

        draw_transcript(
            ctx, state, content_x, py, content_w, scroll_h, alpha, top_pad, bottom_pad,
        );

        // Top gradient
        let grad_h = PANEL_TRANSCRIPT_TOP_OFFSET + 16.0;
        ctx.draw_linear_gradient_in_rect(
            panel_x,
            py,
            panel_w,
            grad_h,
            0.0,
            py,
            0.0,
            py + grad_h,
            &[
                (0.0, 0.0, 0.0, 0.0, 0.98 * alpha),
                (0.38, 0.0, 0.0, 0.0, 0.82 * alpha),
                (1.0, 0.0, 0.0, 0.0, 0.0),
            ],
        );

        // Bottom gradient
        let bot_area = if is_typing {
            0.0
        } else {
            PILL_BOTTOM_INSET + EXPANDED_PILL_HEIGHT
        };
        let bot_grad_h = bot_area + 16.0;
        let bot_y = scroll_bottom - bot_grad_h;
        ctx.draw_linear_gradient_in_rect(
            panel_x,
            bot_y,
            panel_w,
            bot_grad_h,
            0.0,
            bot_y,
            0.0,
            scroll_bottom,
            &[
                (0.0, 0.0, 0.0, 0.0, 0.0),
                (0.28, 0.0, 0.0, 0.0, 0.82 * alpha),
                (1.0, 0.0, 0.0, 0.0, 0.98 * alpha),
            ],
        );

        ctx.restore();

        // Header elements drawn on top of gradients
        if let Some(ref prompt) = *state.assistant_user_prompt.borrow() {
            draw_user_prompt_preview(ctx, panel_x, py, panel_w, prompt, alpha);
        }

        let open_x = panel_x + PANEL_HEADER_OFFSET_LEFT + HEADER_BUTTON_SIZE + 4.0;
        draw_panel_button(
            ctx,
            open_x,
            py + PANEL_HEADER_OFFSET_TOP,
            HEADER_BUTTON_SIZE,
            alpha,
            ButtonIcon::OpenInNew,
        );
        state.click_regions.borrow_mut().push(ClickRegion {
            x: open_x,
            y: py + PANEL_HEADER_OFFSET_TOP,
            w: HEADER_BUTTON_SIZE,
            h: HEADER_BUTTON_SIZE,
            action: ClickAction::OpenInNew,
        });

        // Review buttons sit between the text and the input bar, outside the
        // scroll area so they cannot be scrolled out of reach.
        if let Some(ref review_id) = review_id {
            draw_review_actions(
                ctx,
                state,
                review_id,
                panel_x,
                py + panel_h - PANEL_INPUT_HEIGHT - REVIEW_ACTIONS_HEIGHT,
                panel_w,
                alpha,
            );
        }

        // Input bar
        if is_typing {
            let input_y = py + panel_h - PANEL_INPUT_HEIGHT;
            ctx.set_source_rgba(1.0, 1.0, 1.0, 0.1 * alpha);
            ctx.set_line_width(1.0);
            ctx.move_to(panel_x + PANEL_CONTENT_SIDE_INSET, input_y);
            ctx.line_to(panel_x + panel_w - PANEL_CONTENT_SIDE_INSET, input_y);
            ctx.stroke();

            // Send button
            let send_btn_size = 28.0;
            let send_x = panel_x + panel_w - PANEL_CONTENT_SIDE_INSET - send_btn_size;
            let send_y = input_y + (PANEL_INPUT_HEIGHT - send_btn_size) / 2.0;
            let has_text = !state.entry_text.borrow().trim().is_empty();
            let text_alpha = if has_text { 0.82 } else { 0.2 };

            ctx.set_source_rgba(1.0, 1.0, 1.0, text_alpha * alpha);
            let cx = send_x + send_btn_size / 2.0;
            let cy = send_y + send_btn_size / 2.0;
            ctx.draw_symbol("arrow.up.circle.fill", cx, cy, 18.0);

            if has_text {
                state.click_regions.borrow_mut().push(ClickRegion {
                    x: send_x,
                    y: send_y,
                    w: send_btn_size,
                    h: send_btn_size,
                    action: ClickAction::SendButton,
                });
            }
        }
    }

    // Close button drawn last
    draw_panel_button(
        ctx,
        panel_x + PANEL_HEADER_OFFSET_LEFT,
        py + PANEL_HEADER_OFFSET_TOP,
        HEADER_BUTTON_SIZE,
        alpha,
        ButtonIcon::Close,
    );
    state.click_regions.borrow_mut().push(ClickRegion {
        x: panel_x + PANEL_HEADER_OFFSET_LEFT,
        y: py + PANEL_HEADER_OFFSET_TOP,
        w: HEADER_BUTTON_SIZE,
        h: HEADER_BUTTON_SIZE,
        action: ClickAction::AssistantClose,
    });
}

#[allow(clippy::too_many_arguments)]
fn draw_compact_content(
    ctx: &Ctx,
    panel_x: f64,
    panel_y: f64,
    panel_w: f64,
    content_height: f64,
    alpha: f64,
    state: &PillState,
) {
    let text = "What can I help you with?";
    let text_alpha = if state.phase.get() == Phase::Recording {
        0.96
    } else {
        0.8
    };
    ctx.set_source_rgba(1.0, 1.0, 1.0, text_alpha * alpha);
    ctx.select_font_face("Satoshi", false, false);
    ctx.set_font_size(18.0);
    let extents = ctx.text_extents(text);
    let tx = panel_x + (panel_w - extents.width) / 2.0 - extents.x_bearing;
    let ty = panel_y + (content_height - extents.height) / 2.0 - extents.y_bearing;
    ctx.move_to(tx, ty);
    ctx.show_text(text);
}

fn draw_message_separator(ctx: &Ctx, index: usize, area_x: f64, y: f64, alpha: f64) -> f64 {
    if index == 0 {
        return y;
    }
    let y = y + 16.0;
    ctx.set_source_rgba(1.0, 1.0, 1.0, 0.45 * alpha);
    ctx.set_line_width(1.0);
    ctx.move_to(area_x, y);
    ctx.line_to(area_x + 36.0, y);
    ctx.stroke();
    y + 8.0
}

fn draw_tool_result_line(ctx: &Ctx, msg: &PillMessage, area_x: f64, y: f64, alpha: f64) -> f64 {
    let tool_desc = msg
        .tool_description
        .as_deref()
        .or(msg.tool_name.as_deref())
        .unwrap_or("Tool");
    let reason = msg.reason.as_deref().unwrap_or("");
    let display = if reason.is_empty() {
        tool_desc.to_string()
    } else {
        format!("{tool_desc} — {reason}")
    };

    ctx.set_source_rgba(1.0, 1.0, 1.0, 0.5 * alpha);
    ctx.select_font_face("Satoshi", false, false);
    ctx.set_font_size(12.0);

    draw_wrench_icon(ctx, area_x, y + 2.0, 12.0, 0.5 * alpha);
    let text_x = area_x + 18.0;
    ctx.move_to(text_x, y + 12.0);
    ctx.show_text(&display);
    y + 18.0
}

fn draw_message_text(
    ctx: &Ctx,
    content: &str,
    is_error: bool,
    area_x: f64,
    y: f64,
    area_w: f64,
    alpha: f64,
) -> f64 {
    let color_alpha = if is_error { 0.94 } else { 0.92 };
    let (r, g, b) = if is_error {
        (1.0, 0.4, 0.4)
    } else {
        (1.0, 1.0, 1.0)
    };

    ctx.set_source_rgba(r, g, b, color_alpha * alpha);
    ctx.select_font_face("Satoshi", false, false);
    ctx.set_font_size(14.0);

    let mut y = y;
    for line in &wrap_text(ctx, content, area_w) {
        ctx.move_to(area_x, y + 20.0 * 0.75);
        ctx.show_text(line);
        y += 20.0;
    }
    y
}

#[allow(clippy::too_many_arguments)]
fn draw_transcript(
    ctx: &Ctx,
    state: &PillState,
    area_x: f64,
    area_y: f64,
    area_w: f64,
    area_h: f64,
    alpha: f64,
    top_pad: f64,
    bottom_pad: f64,
) {
    let messages = state.assistant_messages.borrow();
    let streaming = state.assistant_streaming.borrow();
    let permissions = state.assistant_permissions.borrow();
    let review = state.assistant_review.borrow();

    if messages.is_empty() && permissions.is_empty() && review.is_none() {
        // Both halves of the scroll state go with the content. Nothing sets
        // them on this path below, so a panel that has just been emptied keeps
        // the height of the transcript it used to hold: the wheel can then
        // scroll the next transcript past its own last line, and the content is
        // not visible even though it is there. The offset is the other half of
        // the same state, and it is what the next transcript is laid out from —
        // a panel emptied while scrolled drew the following transcript starting
        // above its own first line, and its opening lines were off the top.
        // An empty panel has no scrollable content and no place in it.
        state.scroll_offset.set(0.0);
        state.content_height.set(0.0);
        return;
    }

    ctx.save();
    ctx.rectangle(area_x, area_y, area_w, area_h);
    ctx.clip();

    // Everything drawn from here on scrolls, so its click regions have to be
    // checked against the visible band before they are handed to the input
    // layer. See the filter at the end of this function.
    let region_start = state.click_regions.borrow().len();

    let scroll = state.scroll_offset.get();
    let mut y = area_y + top_pad - scroll;

    ctx.select_font_face("Satoshi", false, false);
    ctx.set_font_size(14.0);

    for (i, msg) in messages.iter().enumerate() {
        y = draw_message_separator(ctx, i, area_x, y, alpha);

        if let Some(ref stream) = *streaming {
            if stream.message_id == msg.id {
                y = draw_streaming_activity(ctx, stream, area_x, y, area_w, alpha);
            }
        }

        if msg.is_tool_result {
            y = draw_tool_result_line(ctx, msg, area_x, y, alpha);
        } else if let Some(ref content) = msg.content {
            y = draw_message_text(ctx, content, msg.is_error, area_x, y, area_w, alpha);
        } else {
            y = draw_thinking_text(ctx, area_x, y, alpha, state);
        }
    }

    for perm in permissions.iter() {
        y += 12.0;
        y = draw_permission_card(ctx, state, perm, area_x, y, area_w, alpha);
    }

    if review.is_some() {
        if !messages.is_empty() || !permissions.is_empty() {
            y += 12.0;
        }
        y = draw_review_text(ctx, state, area_x, y, area_w, alpha);
    }

    let total_height = y + scroll - area_y + bottom_pad;
    state.content_height.set(total_height);

    // Trim the click targets to the part of the panel still on screen. A
    // button the user cannot see must not take their click, and a button that
    // is half out must only answer on the half that shows.
    {
        let mut regions = state.click_regions.borrow_mut();
        let scrolled = regions.split_off(region_start);
        regions.extend(scrolled.into_iter().filter_map(|mut region| {
            let (y, h) = rust_pill_shared::clip_span_to_band(region.y, region.h, area_y, area_h)?;
            region.y = y;
            region.h = h;
            Some(region)
        }));
    }

    ctx.restore();
}

fn draw_streaming_activity(
    ctx: &Ctx,
    streaming: &PillStreaming,
    x: f64,
    mut y: f64,
    _w: f64,
    alpha: f64,
) -> f64 {
    ctx.select_font_face("Satoshi", true, false);
    ctx.set_font_size(12.0);
    ctx.set_source_rgba(1.0, 1.0, 1.0, 0.5 * alpha);

    for tc in &streaming.tool_calls {
        let text = if tc.done {
            format!("Used {}", tc.name)
        } else {
            format!("Using {}…", tc.name)
        };
        ctx.move_to(x, y + 12.0);
        ctx.show_text(&text);
        y += 16.0;
    }

    if !streaming.reasoning.is_empty() {
        let label = if streaming.is_streaming {
            "Thinking…"
        } else {
            "Thought process"
        };
        ctx.move_to(x, y + 12.0);
        ctx.show_text(label);
        y += 16.0;
    }

    y
}

fn draw_thinking_text(ctx: &Ctx, x: f64, y: f64, alpha: f64, state: &PillState) -> f64 {
    let text = "Thinking";
    ctx.select_font_face("Satoshi", false, false);
    ctx.set_font_size(14.0);
    let extents = ctx.text_extents(text);
    let text_y = y + 14.0;

    // Shimmer effect: sweep a bright spot across the text
    let shimmer = state.shimmer_phase.get();
    let full_width = extents.width;
    let grad_center = shimmer * 4.0 - 1.0; // sweeps from -1 to 3

    let mut char_x = x;
    for ch in text.chars() {
        let ch_str = ch.to_string();
        let ch_ext = ctx.text_extents(&ch_str);
        let pos = if full_width > 0.0 {
            (char_x - x) / full_width
        } else {
            0.0
        };
        let dist = (pos - grad_center).abs();
        let ch_alpha = gfx::lerp(0.92, 0.34, (dist * 2.0).clamp(0.0, 1.0));

        ctx.set_source_rgba(1.0, 1.0, 1.0, ch_alpha * alpha);
        ctx.move_to(char_x, text_y);
        ctx.show_text(&ch_str);
        char_x += ch_ext.width;
    }

    y + 20.0
}

/// The transcript under review, drawn in the panel body like an assistant
/// message. The text comes from the entry, which is loaded with the transcript
/// when the review arrives, so what is shown here is exactly what will be
/// inserted, edits included. It scrolls with the rest of the panel, so there is
/// no cap on its length.
fn draw_review_text(ctx: &Ctx, state: &PillState, x: f64, y: f64, w: f64, alpha: f64) -> f64 {
    ctx.set_source_rgba(1.0, 1.0, 1.0, 0.5 * alpha);
    ctx.select_font_face("Satoshi", false, true);
    ctx.set_font_size(11.0);
    ctx.move_to(x, y + 12.0);
    ctx.show_text("REVIEW TRANSCRIPT");

    let mut text_y = y + REVIEW_TITLE_HEIGHT;

    ctx.select_font_face("Satoshi", false, false);
    ctx.set_font_size(14.0);
    ctx.set_source_rgba(1.0, 1.0, 1.0, 0.92 * alpha);
    let text = state.entry_text.borrow();
    let (preview, _) = rust_pill_shared::bound_review_preview_text(&text);
    for line in wrap_text(ctx, preview.as_str(), w)
        .into_iter()
        .take(rust_pill_shared::MAX_REVIEW_PREVIEW_LINES)
    {
        ctx.move_to(x, text_y + REVIEW_LINE_HEIGHT * 0.75);
        ctx.show_text(&line);
        text_y += REVIEW_LINE_HEIGHT;
    }

    text_y
}

/// The decisions the user can take on the transcript. Drawn as a fixed row
/// above the input bar, so a long transcript can scroll behind it without ever
/// taking the buttons with it.
#[allow(clippy::too_many_arguments)]
fn draw_review_actions(
    ctx: &Ctx,
    state: &PillState,
    review_id: &str,
    panel_x: f64,
    y: f64,
    panel_w: f64,
    alpha: f64,
) {
    // Bound to a local: the borrow cannot live inside the temporaries of a
    // single statement, because `hint` outlives them.
    let hint_binding = state.assistant_review.borrow();
    let hint = hint_binding
        .as_ref()
        .and_then(|review| review.hint.as_deref())
        .unwrap_or("Edit below, then press Enter to insert");

    // Every caption here is drawn by the pill, so every caption has to come
    // from the desktop's locale. The English fallbacks only apply to a sender
    // that predates these fields.
    let review = state.assistant_review.borrow();
    let edit_label = review
        .as_ref()
        .and_then(|review| review.edit_label.as_deref())
        .unwrap_or("Edit");
    let insert_label = review
        .as_ref()
        .and_then(|review| review.insert_label.as_deref())
        .unwrap_or("Insert");
    let copy_label = review
        .as_ref()
        .and_then(|review| review.copy_label.as_deref())
        .unwrap_or("Copy");
    let cancel_label = review
        .as_ref()
        .and_then(|review| review.cancel_label.as_deref())
        .unwrap_or("Cancel");

    // Rendered right to left so Insert (the default action) sits closest to
    // the edge of the panel, matching the permission card's layout.
    let buttons = [
        (
            insert_label,
            ClickAction::ReviewInsert(review_id.to_string()),
            0.92,
        ),
        (
            edit_label,
            ClickAction::ReviewEdit(review_id.to_string()),
            0.8,
        ),
        (
            copy_label,
            ClickAction::ReviewCopy(review_id.to_string()),
            0.7,
        ),
        (
            cancel_label,
            ClickAction::ReviewCancel(review_id.to_string()),
            0.5,
        ),
    ];

    // The hint and the buttons share this line, so the hint has to know how much
    // room the button row leaves before it can be drawn. Measuring the buttons
    // first is what makes that possible; previously the hint was drawn first
    // and the French and German translations -- both far longer than the English
    // default -- ran under the leftmost button by 35.7px and 32.6px.
    // Measure at the size the labels are actually drawn at, which is 11px
    // (see `set_font_size` further down, just before `show_text`).
    //
    // Nothing between the last explicit size and here sets it back, and that
    // matters more here than in the GTK port: `Ctx::set_font_size` writes a Rust
    // `Cell` (`gfx.rs:291`) that `save`/`restore` cannot restore, because the
    // state stack belongs to the CGContext while the font size is ours. The 14px
    // set for the transcript text above therefore survives, so every button came out
    // about a quarter wider than its 11px label needed, and `row_width` being the
    // sum of those widths meant the hint was budgeted less room than it had.
    ctx.select_font_face("Satoshi", false, false);
    ctx.set_font_size(11.0);
    let btn_widths: Vec<f64> = buttons
        .iter()
        .map(|(label, _, _)| {
            let text_width = ctx.text_extents(label).width;
            (text_width + 20.0).max(PERM_BUTTON_WIDTH * 0.8)
        })
        .collect();
    let row_width: f64 =
        btn_widths.iter().sum::<f64>() + PERM_BUTTON_GAP * (btn_widths.len() as f64 - 1.0);
    let buttons_left = panel_x + panel_w - PANEL_CONTENT_SIDE_INSET - row_width;
    let hint_x = panel_x + PANEL_CONTENT_SIDE_INSET;
    let hint_budget =
        rust_pill_shared::text_fit::hint_budget(buttons_left, hint_x, PERM_BUTTON_GAP);

    let hint = rust_pill_shared::text_fit::elide_to_width(hint, hint_budget, "…", |s| {
        ctx.text_extents(s).width
    });
    if !hint.is_empty() {
        ctx.set_source_rgba(1.0, 1.0, 1.0, 0.45 * alpha);
        ctx.select_font_face("Satoshi", false, false);
        ctx.set_font_size(11.0);
        ctx.move_to(hint_x, y + REVIEW_ACTIONS_HEIGHT / 2.0 + 4.0);
        ctx.show_text(&hint);
    }

    let btn_y = y + (REVIEW_ACTIONS_HEIGHT - PERM_BUTTON_HEIGHT) / 2.0;
    let mut btn_x = panel_x + panel_w - PANEL_CONTENT_SIDE_INSET;

    for ((label, action, text_alpha), btn_w) in buttons.into_iter().zip(btn_widths) {
        btn_x -= btn_w;

        gfx::rounded_rect(ctx, btn_x, btn_y, btn_w, PERM_BUTTON_HEIGHT, 6.0);
        ctx.set_source_rgba(1.0, 1.0, 1.0, 0.08 * alpha);
        ctx.fill();

        gfx::rounded_rect(
            ctx,
            btn_x + 0.5,
            btn_y + 0.5,
            btn_w - 1.0,
            PERM_BUTTON_HEIGHT - 1.0,
            5.5,
        );
        ctx.set_source_rgba(1.0, 1.0, 1.0, 0.15 * alpha);
        ctx.set_line_width(1.0);
        ctx.stroke();

        ctx.set_source_rgba(1.0, 1.0, 1.0, text_alpha * alpha);
        ctx.select_font_face("Satoshi", false, false);
        ctx.set_font_size(11.0);
        let ext = ctx.text_extents(label);
        ctx.move_to(
            btn_x + (btn_w - ext.width) / 2.0 - ext.x_bearing,
            btn_y + (PERM_BUTTON_HEIGHT - ext.height) / 2.0 - ext.y_bearing,
        );
        ctx.show_text(label);

        state.click_regions.borrow_mut().push(ClickRegion {
            x: btn_x,
            y: btn_y,
            w: btn_w,
            h: PERM_BUTTON_HEIGHT,
            action,
        });

        btn_x -= PERM_BUTTON_GAP;
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_permission_card(
    ctx: &Ctx,
    state: &PillState,
    perm: &PillPermission,
    x: f64,
    y: f64,
    w: f64,
    alpha: f64,
) -> f64 {
    let card_h = PERM_CARD_HEIGHT;

    gfx::rounded_rect(ctx, x, y, w, card_h, 12.0);
    ctx.set_source_rgba(1.0, 1.0, 1.0, 0.06 * alpha);
    ctx.fill();

    gfx::rounded_rect(ctx, x + 0.5, y + 0.5, w - 1.0, card_h - 1.0, 11.5);
    ctx.set_source_rgba(1.0, 1.0, 1.0, 0.12 * alpha);
    ctx.set_line_width(1.0);
    ctx.stroke();

    let tool_label = perm.description.as_deref().unwrap_or(&perm.tool_name);
    ctx.set_source_rgba(1.0, 1.0, 1.0, 0.82 * alpha);
    ctx.select_font_face("Satoshi", false, true);
    ctx.set_font_size(12.0);
    ctx.move_to(x + 12.0, y + 18.0);
    ctx.show_text(tool_label);

    if let Some(ref reason) = perm.reason {
        ctx.set_source_rgba(1.0, 1.0, 1.0, 0.5 * alpha);
        ctx.select_font_face("Satoshi", false, false);
        ctx.set_font_size(11.0);
        ctx.move_to(x + 12.0, y + 32.0);
        ctx.show_text(reason);
    }

    let btn_y = y + card_h - PERM_BUTTON_HEIGHT - 8.0;
    let btn_labels = [("Deny", 0.5), ("Allow", 0.82), ("Always Allow", 0.82)];
    let mut btn_x = x + w - 12.0;

    for (i, (label, text_alpha)) in btn_labels.iter().rev().enumerate() {
        let btn_w = if i == 0 {
            PERM_BUTTON_WIDTH + 16.0
        } else {
            PERM_BUTTON_WIDTH
        };
        btn_x -= btn_w;

        gfx::rounded_rect(ctx, btn_x, btn_y, btn_w, PERM_BUTTON_HEIGHT, 6.0);
        ctx.set_source_rgba(1.0, 1.0, 1.0, 0.08 * alpha);
        ctx.fill();

        gfx::rounded_rect(
            ctx,
            btn_x + 0.5,
            btn_y + 0.5,
            btn_w - 1.0,
            PERM_BUTTON_HEIGHT - 1.0,
            5.5,
        );
        ctx.set_source_rgba(1.0, 1.0, 1.0, 0.15 * alpha);
        ctx.set_line_width(1.0);
        ctx.stroke();

        ctx.set_source_rgba(1.0, 1.0, 1.0, text_alpha * alpha);
        ctx.select_font_face("Satoshi", false, false);
        ctx.set_font_size(11.0);
        let ext = ctx.text_extents(label);
        ctx.move_to(
            btn_x + (btn_w - ext.width) / 2.0 - ext.x_bearing,
            btn_y + (PERM_BUTTON_HEIGHT - ext.height) / 2.0 - ext.y_bearing,
        );
        ctx.show_text(label);

        let action = match 2 - i {
            0 => ClickAction::PermissionDeny(perm.id.clone()),
            1 => ClickAction::PermissionAllow(perm.id.clone()),
            _ => ClickAction::PermissionAlwaysAllow(perm.id.clone()),
        };
        state.click_regions.borrow_mut().push(ClickRegion {
            x: btn_x,
            y: btn_y,
            w: btn_w,
            h: PERM_BUTTON_HEIGHT,
            action,
        });

        btn_x -= PERM_BUTTON_GAP;
    }

    y + card_h
}

fn draw_user_prompt_preview(
    ctx: &Ctx,
    panel_x: f64,
    panel_y: f64,
    panel_w: f64,
    prompt: &str,
    alpha: f64,
) {
    ctx.set_source_rgba(1.0, 1.0, 1.0, 0.5 * alpha);
    ctx.select_font_face("Satoshi", false, false);
    ctx.set_font_size(14.0);

    let max_w = panel_w * 0.5;
    let mut display = prompt.to_string();
    loop {
        let ext = ctx.text_extents(&display);
        if ext.width <= max_w || display.len() < 4 {
            break;
        }
        display.truncate(display.len() - 4);
        display.push('…');
    }

    let ext = ctx.text_extents(&display);
    let tx = panel_x + panel_w - PANEL_HEADER_OFFSET_RIGHT - ext.width - ext.x_bearing;
    let ty = panel_y + PANEL_HEADER_OFFSET_TOP + HEADER_BUTTON_SIZE / 2.0
        - ext.height / 2.0
        - ext.y_bearing;
    ctx.move_to(tx, ty);
    ctx.show_text(&display);
}

#[derive(Debug, Clone, Copy)]
enum ButtonIcon {
    Close,
    OpenInNew,
}

fn draw_panel_button(ctx: &Ctx, x: f64, y: f64, size: f64, alpha: f64, icon: ButtonIcon) {
    gfx::rounded_rect(ctx, x, y, size, size, size / 4.0);
    ctx.set_source_rgba(1.0, 1.0, 1.0, 0.06 * alpha);
    ctx.fill();

    let cx = x + size / 2.0;
    let cy = y + size / 2.0;

    ctx.set_source_rgba(1.0, 1.0, 1.0, 0.82 * alpha);
    let sym = match icon {
        ButtonIcon::Close => "xmark",
        ButtonIcon::OpenInNew => "arrow.up.forward.app",
    };
    ctx.draw_symbol(sym, cx, cy, 11.0);
}

/// Draws the keyboard/voice toggle button next to the pill while the
/// assistant's keyboard button spring is active.
fn draw_keyboard_button(ctx: &Ctx, state: &PillState, ww: f64, wh: f64) {
    let kb_t = state.kb_button_t.get();
    if kb_t < 0.01 {
        return;
    }

    let (_, pill_y, _, _) = pill_position(state, ww, wh);
    let pill_center_x = ww / 2.0;

    let target_x = pill_center_x + EXPANDED_PILL_WIDTH / 2.0 + KB_BUTTON_GAP;
    let hidden_x = pill_center_x - KB_BUTTON_SIZE / 2.0;
    let btn_x = gfx::lerp(hidden_x, target_x, kb_t);
    let btn_y = pill_y + (EXPANDED_PILL_HEIGHT - KB_BUTTON_SIZE) / 2.0;
    let scale = gfx::lerp(0.5, 1.0, kb_t);
    let alpha = kb_t;

    ctx.save();
    ctx.translate(btn_x + KB_BUTTON_SIZE / 2.0, btn_y + KB_BUTTON_SIZE / 2.0);
    ctx.scale(scale, scale);
    ctx.translate(-(KB_BUTTON_SIZE / 2.0), -(KB_BUTTON_SIZE / 2.0));

    ctx.arc(
        KB_BUTTON_SIZE / 2.0,
        KB_BUTTON_SIZE / 2.0,
        KB_BUTTON_SIZE / 2.0,
        0.0,
        TAU,
    );
    ctx.set_source_rgba(0.0, 0.0, 0.0, 0.92 * alpha);
    ctx.fill();

    ctx.arc(
        KB_BUTTON_SIZE / 2.0,
        KB_BUTTON_SIZE / 2.0,
        KB_BUTTON_SIZE / 2.0 - 0.5,
        0.0,
        TAU,
    );
    ctx.set_source_rgba(1.0, 1.0, 1.0, BORDER_ALPHA * alpha);
    ctx.set_line_width(1.0);
    ctx.stroke();

    ctx.set_source_rgba(1.0, 1.0, 1.0, 0.7 * alpha);
    ctx.draw_symbol("keyboard", KB_BUTTON_SIZE / 2.0, KB_BUTTON_SIZE / 2.0, 13.0);

    ctx.restore();

    if kb_t > 0.5 {
        state.click_regions.borrow_mut().push(ClickRegion {
            x: btn_x,
            y: btn_y,
            w: KB_BUTTON_SIZE,
            h: KB_BUTTON_SIZE,
            action: ClickAction::KeyboardButton,
        });
    }
}

/// Draws the dimmed pause bar that replaces the waveform while paused,
/// crossfading in with `fade`.
#[allow(clippy::too_many_arguments)]
fn draw_paused(
    ctx: &Ctx,
    rx: f64,
    ry: f64,
    pill_w: f64,
    pill_h: f64,
    expand_t: f64,
    fade: f64,
    state: &PillState,
) {
    let radius = pill_radius(pill_w, pill_h, state.inflate_t.get());
    ctx.save();
    gfx::rounded_rect(ctx, rx, ry, pill_w, pill_h, radius);
    ctx.clip();

    let bar_h = 2.0;
    let bar_y = ry + (pill_h - bar_h) / 2.0;
    let pad = pill_h * 0.1;
    let track_x = rx + pad;
    let track_w = pill_w - pad * 2.0;

    ctx.set_source_rgba(1.0, 1.0, 1.0, 0.1 * expand_t * fade);
    ctx.rectangle(track_x, bar_y, track_w, bar_h);
    ctx.fill();

    let indicator_w = track_w * LOADING_BAR_WIDTH_FRAC;
    let ind_x = track_x + (track_w - indicator_w) / 2.0;
    ctx.set_source_rgba(1.0, 1.0, 1.0, 0.45 * expand_t * fade);
    ctx.rectangle(ind_x, bar_y, indicator_w, bar_h);
    ctx.fill();

    ctx.restore();
}

fn draw_cancel_button(ctx: &Ctx, state: &PillState, ww: f64, wh: f64) {
    let t = state.cancel_t.get();
    if t < 0.01 {
        return;
    }

    let (pill_x, pill_y, pill_w, pill_h) = pill_position(state, ww, wh);
    let phase = state.phase.get();
    let scale = 0.5 + 0.5 * t;

    // Pause / resume on the LEFT side, fully clear of the pill body.
    let (pause_x, pause_y) = pause_button_origin(pill_x, pill_y, pill_h);
    let pause_cx = pause_x + CANCEL_BUTTON_SIZE / 2.0;
    let pause_cy = pause_y + CANCEL_BUTTON_SIZE / 2.0;
    ctx.save();
    ctx.translate(pause_cx, pause_cy);
    ctx.scale(scale, scale);
    ctx.translate(-pause_cx, -pause_cy);
    ctx.set_source_rgba(0.52, 0.52, 0.52, t);
    let pause_symbol = if phase == Phase::Paused {
        "play.circle.fill"
    } else {
        "pause.circle.fill"
    };
    ctx.draw_symbol(pause_symbol, pause_cx, pause_cy, CANCEL_BUTTON_SIZE - 2.0);
    ctx.restore();

    // Cancel on the RIGHT side, fully clear of the pill body.
    let (btn_x, btn_y) = cancel_button_origin(pill_x, pill_y, pill_w, pill_h);
    let cx = btn_x + CANCEL_BUTTON_SIZE / 2.0;
    let cy = btn_y + CANCEL_BUTTON_SIZE / 2.0;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(scale, scale);
    ctx.translate(-cx, -cy);
    ctx.set_source_rgba(0.46, 0.46, 0.46, t);
    ctx.draw_symbol("xmark.circle.fill", cx, cy, CANCEL_BUTTON_SIZE - 2.0);
    ctx.restore();

    if t > 0.5 {
        let pause_action = if phase == Phase::Paused {
            ClickAction::ResumeDictation
        } else {
            ClickAction::PauseDictation
        };
        state.click_regions.borrow_mut().push(ClickRegion {
            x: pause_x,
            y: pause_y,
            w: CANCEL_BUTTON_SIZE,
            h: CANCEL_BUTTON_SIZE,
            action: pause_action,
        });
        state.click_regions.borrow_mut().push(ClickRegion {
            x: btn_x,
            y: btn_y,
            w: CANCEL_BUTTON_SIZE,
            h: CANCEL_BUTTON_SIZE,
            action: ClickAction::CancelDictation,
        });
    }
}

fn draw_wrench_icon(ctx: &Ctx, x: f64, y: f64, size: f64, alpha: f64) {
    ctx.set_source_rgba(1.0, 1.0, 1.0, alpha);
    ctx.draw_symbol("wrench", x + size / 2.0, y + size / 2.0, size * 0.85);
}

// ── Text wrapping ─────────────────────────────────────────────────

fn wrap_text(ctx: &Ctx, text: &str, max_width: f64) -> Vec<String> {
    let mut lines = Vec::new();
    for paragraph in text.split('\n') {
        let words: Vec<&str> = paragraph.split_whitespace().collect();
        if words.is_empty() {
            lines.push(String::new());
            continue;
        }
        let mut current_line = String::new();
        for word in words {
            let test = if current_line.is_empty() {
                word.to_string()
            } else {
                format!("{current_line} {word}")
            };
            let extents = ctx.text_extents(&test);
            if extents.width > max_width && !current_line.is_empty() {
                lines.push(current_line);
                current_line = word.to_string();
            } else {
                current_line = test;
            }
        }
        if !current_line.is_empty() {
            lines.push(current_line);
        }
    }
    if lines.is_empty() {
        lines.push(String::new());
    }
    lines
}

// ── Long-press ring indicator ─────────────────────────────────────

/// Draws the long-press progress ring around the pill, kept at full
/// completion while dragging so the outline reads as a drag affordance.
/// Opacity is owned by the ring state (pinned while held, eased out after
/// release), never by the press-progress ramp.
/// Core Graphics adapter for the shared ring painter.
struct CgRing<'a>(&'a Ctx);

rust_pill_shared::impl_cairo_ring_painter!(CgRing<'_>, TAU, |ctx| ctx.set_line_cap_round());

fn draw_long_press_ring(ctx: &Ctx, state: &PillState, ww: f64, wh: f64) {
    let (x, y, w, h) = pill_position(state, ww, wh);
    ctx.save();
    ctx.set_line_cap_round();
    ctx.set_line_join_round();
    rust_pill_shared::paint_ring_frame(
        &mut CgRing(ctx),
        state,
        rust_pill_shared::PillRect::new(x, y, w, h),
        LONG_PRESS_OUTLINE_COLOR,
    );
    ctx.restore();
}

// ── Balloon pop animation ─────────────────────────────────────────

/// Horizontal gap between the pill edge and its side controls.
///
/// The controls must sit fully outside the pill body: any overlap would let a
/// control's click region swallow presses meant for the pill itself (which is
/// what starts/stops dictation).
pub(crate) const CONTROL_EDGE_GAP: f64 = 6.0;

/// Top-left corner of the pause/resume control (left of the pill).
pub(crate) fn pause_button_origin(pill_x: f64, pill_y: f64, pill_h: f64) -> (f64, f64) {
    let x = pill_x - CONTROL_EDGE_GAP - CANCEL_BUTTON_SIZE;
    let y = pill_y + (pill_h - CANCEL_BUTTON_SIZE) / 2.0;
    (x, y)
}

/// Top-left corner of the cancel control (right of the pill).
pub(crate) fn cancel_button_origin(
    pill_x: f64,
    pill_y: f64,
    pill_w: f64,
    pill_h: f64,
) -> (f64, f64) {
    let x = pill_x + pill_w + CONTROL_EDGE_GAP;
    let y = pill_y + (pill_h - CANCEL_BUTTON_SIZE) / 2.0;
    (x, y)
}

/// True when the point falls inside either side control (pause or cancel).
///
/// Shared by the draw + input layers so hit-testing can never drift away from
/// where the controls are actually painted.
pub(crate) fn over_side_control(
    x: f64,
    y: f64,
    pill_x: f64,
    pill_y: f64,
    pill_w: f64,
    pill_h: f64,
) -> bool {
    let (px, py) = pause_button_origin(pill_x, pill_y, pill_h);
    let (cx, cy) = cancel_button_origin(pill_x, pill_y, pill_w, pill_h);
    let inside = |ox: f64, oy: f64| {
        x >= ox && x <= ox + CANCEL_BUTTON_SIZE && y >= oy && y <= oy + CANCEL_BUTTON_SIZE
    };
    inside(px, py) || inside(cx, cy)
}

#[cfg(test)]
mod control_layout_tests {
    use super::*;

    const PILL_X: f64 = 240.0;
    const PILL_Y: f64 = 100.0;
    const PILL_W: f64 = 120.0;
    const PILL_H: f64 = 32.0;

    #[test]
    fn pause_sits_left_of_the_pill_without_overlapping() {
        let (x, _) = pause_button_origin(PILL_X, PILL_Y, PILL_H);
        assert!(x < PILL_X, "pause must be left of the pill");
        assert!(
            x + CANCEL_BUTTON_SIZE <= PILL_X,
            "pause must not overlap the pill body"
        );
    }

    #[test]
    fn cancel_sits_right_of_the_pill_without_overlapping() {
        let (x, _) = cancel_button_origin(PILL_X, PILL_Y, PILL_W, PILL_H);
        assert!(
            x >= PILL_X + PILL_W,
            "cancel must not overlap the pill body"
        );
    }

    #[test]
    fn controls_do_not_overlap_each_other() {
        let (px, _) = pause_button_origin(PILL_X, PILL_Y, PILL_H);
        let (cx, _) = cancel_button_origin(PILL_X, PILL_Y, PILL_W, PILL_H);
        assert!(px + CANCEL_BUTTON_SIZE < cx);
    }

    #[test]
    fn controls_are_vertically_centred_on_the_pill() {
        let (_, py) = pause_button_origin(PILL_X, PILL_Y, PILL_H);
        let (_, cy) = cancel_button_origin(PILL_X, PILL_Y, PILL_W, PILL_H);
        assert_eq!(py, cy, "both controls share a baseline");
        let pill_centre = PILL_Y + PILL_H / 2.0;
        assert!((py + CANCEL_BUTTON_SIZE / 2.0 - pill_centre).abs() < f64::EPSILON);
    }
}

#[cfg(test)]
mod selector_geometry_tests {
    use super::*;

    #[test]
    fn selector_gap_and_action_targets_follow_the_live_pill() {
        for pill in [(40.0, 80.0, 120.0, 24.0), (30.0, 75.0, 140.0, 34.0)] {
            let above = tooltip_rendered_origin(pill, 172.0, 1.0, 0.0);
            let below = tooltip_rendered_origin(pill, 172.0, 1.0, 1.0);
            assert_eq!(pill.1 - above.1 - TOOLTIP_HEIGHT, TOOLTIP_GAP);
            assert_eq!(below.1 - pill.1 - pill.3, TOOLTIP_GAP);
            for blend in [0.0, 0.5, 1.0] {
                for progress in [0.11, 0.5, 1.0] {
                    let origin = tooltip_rendered_origin(pill, 172.0, progress, blend);
                    let targets = selector_click_regions(pill, 172.0, progress, blend);
                    assert_eq!((targets[0].x, targets[0].y), origin);
                    assert_eq!(targets[1].x, origin.0 + 86.0);
                    assert_eq!(targets[1].y, origin.1);
                    assert_eq!(targets[0].w + targets[1].w, 172.0);
                }
            }
        }
    }

    #[test]
    fn rendered_selector_origin_tracks_entry_motion_on_both_sides() {
        for blend in [0.0, 0.5, 1.0] {
            let rest = tooltip_rendered_origin((0.0, 100.0, 240.0, 48.0), 172.0, 1.0, blend);
            for progress in [0.11, 0.5, 1.0] {
                let painted =
                    tooltip_rendered_origin((0.0, 100.0, 240.0, 48.0), 172.0, progress, blend);
                assert_eq!(painted.0, rest.0);
                let expected_y = rest.1 + (1.0 - progress) * 4.0 * (1.0 - 2.0 * blend);
                assert!((painted.1 - expected_y).abs() < 1e-6);
            }
        }
    }

    #[test]
    fn long_transcript_review_bounds_text() {
        let long_transcript = "Transcription word ".repeat(4000);
        let (preview, truncated) = rust_pill_shared::bound_review_preview_text(&long_transcript);
        assert!(truncated);
        assert!(preview.len() <= rust_pill_shared::MAX_REVIEW_PREVIEW_CHARS + 60);
    }
}
