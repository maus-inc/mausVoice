use crate::constants::*;
use crate::gfx::Gfx;
use crate::ipc::{Phase, PillMessage, PillPermission, PillStreaming};
use crate::state::{ClickAction, ClickRegion, PillState, PresentedEditLayout, RocketPhase};
use rust_pill_shared::flash_banner::{flash_row_widths, BannerButton, FlashActionGlyph};
use rust_pill_shared::stage_label::{self, LabelMetrics, StageLabel, StageSlot};
use rust_pill_shared::{DRAG_INFLATE_SCALE, LONG_PRESS_OUTLINE_COLOR};

/// Paints the whole pill window: begins the Direct2D frame, clears, then
/// draws the pill, panel, transcript, and overlays in z-order.
pub(crate) fn draw_all(gfx: &mut Gfx, state: &PillState) -> crate::gfx::FrameResult {
    if let Err(outcome) = gfx.begin_frame() {
        return outcome;
    }
    gfx.clear();

    state.click_regions_staging.borrow_mut().clear();
    state.staged_edit_layout.set(None);
    state.presented_owner.borrow_mut().stage();
    let ww = state.draw_width.get();
    let wh = state.draw_height.get();
    let (ox, oy) = state.content_offset();
    state
        .hit_mapping
        .borrow_mut()
        .stage(rust_pill_shared::surface::HitMapping::new(
            gfx.content_scale(),
            (ox, oy),
        ));

    gfx.save();
    gfx.translate(ox, oy);

    if state.assistant_active.get() || state.panel_open_t.get() > 0.01 {
        draw_assistant_panel(gfx, state, ww, wh);
    } else if state.flash_t.get() < 0.01 {
        draw_tooltip(gfx, state, ww, wh);
    }

    if !state.assistant_active.get() && state.flame_active.get() {
        draw_flame(gfx, state, ww, wh);
    }

    // No transform around the body: it is the one surface that already carries the
    // crossing scale, because `PillTransform::body_rect` applies
    // `crossing_x`/`crossing_y` about the laid-out centre itself. Pushing the
    // crossing transform here as well scaled a seam twice.
    draw_pill(gfx, state, ww, wh);

    if state.flash_blue_active.get() {
        let frame = rust_pill_shared::boundary::frame_for(
            state,
            pill_position(state, ww, wh),
            state.expand_t.get(),
        );
        if let Some((_, plan)) = frame.filter(|(transform, _)| transform.requires_contour_overlay())
        {
            draw_flash_blue(gfx, state, ww, wh, Some(&plan.outline));
        } else {
            paint_pill_attached(gfx, state, ww, wh, |gfx| {
                draw_flash_blue(gfx, state, ww, wh, None);
            });
        }
    }

    if state.assistant_active.get() {
        draw_keyboard_button(gfx, state, ww, wh);
    }

    if !state.assistant_active.get() {
        if !state.fireworks_rockets.borrow().is_empty() {
            draw_fireworks(gfx, state);
        }

        if state.flash_t.get() > 0.01 {
            draw_flash_message(gfx, state, ww, wh);
        }

        if state.transcript_opacity.get() > 0.001 {
            draw_broadcast_transcript(gfx, state, ww, wh);
        }

        draw_cancel_button(gfx, state, ww, wh);
    }

    // Long-press and locate outline. The ring alpha stays pinned for the whole
    // hold and eases out after release, so the outline survives the press→drag
    // hand-off and never vanishes under an inflated pill. It draws with the
    // assistant panel open too, because a locate replay answers "where is the
    // pill" and the long-press ring is the only feedback for a hold that arms a
    // drag, which the panel does not disable. GTK draws it the same way.
    if state.ring.alpha() > 0.0 || rust_pill_shared::pulse_is_running(state.ring.arm_pulse()) {
        let frame = rust_pill_shared::boundary::frame_for(
            state,
            pill_position(state, ww, wh),
            state.expand_t.get(),
        );
        if let Some((_, plan)) = frame.filter(|(transform, _)| transform.requires_contour_overlay())
        {
            draw_long_press_ring(gfx, state, ww, wh, Some(&plan));
        } else {
            paint_pill_attached(gfx, state, ww, wh, |gfx| {
                draw_long_press_ring(gfx, state, ww, wh, None);
            });
        }
    }

    gfx.restore();
    // The native editor uses the exact input rectangle staged by this frame,
    // converted with the same scale and offset as the accepted bitmap.
    if let Some(region) = state
        .click_regions_staging
        .borrow()
        .iter()
        .find(|region| matches!(region.action, ClickAction::InputField))
    {
        let scale = gfx.content_scale();
        state.staged_edit_layout.set(Some(PresentedEditLayout {
            x: (ox + region.x) * scale,
            y: (oy + region.y) * scale,
            width: region.w * scale,
            height: region.h * scale,
            alpha: (state.panel_open_t.get() * PANEL_BG_ALPHA * 255.0) as u8,
        }));
    }
    // The staged regions are not published here. `Presented` only says `EndDraw`
    // succeeded; the bitmap still has to be uploaded, and `UpdateLayeredWindow` can
    // refuse it -- in which case the previous picture is still on screen and clicks on
    // buttons that were never drawn would dispatch. `draw_and_present` publishes on the
    // upload's own success arm, which is the first moment the frame is really visible.
    gfx.end_frame()
}

/// Replace the live hit regions with the ones the finished frame staged.
///
/// Only for a frame that reached the screen: hit regions describe what the user can
/// see and click, not what the renderer intended. The staged list is what the painters
/// fill; the live one is written here and nowhere else.
pub(crate) fn publish_staged_regions(state: &PillState) {
    let staged = state.click_regions_staging.borrow();
    let mut live = state.click_regions.borrow_mut();
    live.clear();
    live.extend(staged.iter().cloned());
    state.hit_mapping.borrow_mut().publish();
    state.presented_owner.borrow_mut().publish();
    state
        .presented_edit_layout
        .set(state.staged_edit_layout.get());
}

pub(crate) fn pill_position(state: &PillState, ww: f64, wh: f64) -> (f64, f64, f64, f64) {
    let expand_t = state.expand_t.get();
    let inflate = state.inflate_t.get();

    let base_w = lerp(MIN_PILL_WIDTH, EXPANDED_PILL_WIDTH, expand_t);
    let base_h = lerp(MIN_PILL_HEIGHT, EXPANDED_PILL_HEIGHT, expand_t);

    // Inflate by scaling BOTH axes about the pill's centre. An additive pixel
    // amount grows the small height disproportionately (reading as "only got
    // taller"), and anchoring to the bottom edge grows the pill upward-only;
    // scaling about the centre preserves the squircle's proportions and grows
    // it diagonally, the way a physical pill would.
    // A brief anticipation dip on press: the pill "gives" a little before it
    // inflates, so the press registers physically. It decays in ~70ms and is
    // suppressed as soon as the inflate spring takes over. Win32's clock
    // is the pointer's, so Direct2D eases the release back, never snaps.
    let dip = state.press_feedback.dip(inflate);
    let scale = (1.0 + inflate * DRAG_INFLATE_SCALE) * (1.0 - dip);
    let pill_w = base_w * scale;
    let pill_h = base_h * scale;

    let base_x = (ww - base_w) / 2.0;
    let base_y = if state.assistant_active.get() || state.panel_open_t.get() > 0.01 {
        let panel_bottom = wh - PANEL_BOTTOM_MARGIN;
        panel_bottom - PILL_BOTTOM_INSET - base_h
    } else {
        // Collapsed: hug the bottom; expanded: rise to the centered position
        let collapsed_bottom = COLLAPSED_BOTTOM_INSET;
        let expanded_bottom = (PILL_AREA_HEIGHT - EXPANDED_PILL_HEIGHT) / 2.0;
        let bottom_offset = lerp(collapsed_bottom, expanded_bottom, expand_t);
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

/// Map a legacy rounded overlay to the body box in resting frames.
/// Deformed and seam-crossing frames use the contour-aware path instead: an
/// affine map cannot reproduce their actual rounded or dented silhouette.
/// Never wrap the body or the contour-aware path here, because their geometry
/// already contains the deformation.
fn paint_pill_attached(
    gfx: &mut Gfx,
    state: &PillState,
    ww: f64,
    wh: f64,
    paint: impl FnOnce(&mut Gfx),
) {
    let (rx, ry, pill_w, pill_h) = pill_position(state, ww, wh);
    let Some((_, _, frame)) = rust_pill_shared::boundary::body_paint_for(
        state,
        (rx, ry, pill_w, pill_h),
        state.expand_t.get(),
    ) else {
        paint(gfx);
        return;
    };
    let (sx, sy, centre_x, centre_y) =
        rust_pill_shared::boundary::outline_follows_body((rx, ry, pill_w, pill_h), frame.body);
    let (laid_cx, laid_cy) = (rx + pill_w / 2.0, ry + pill_h / 2.0);
    let moved = (centre_x - laid_cx).abs() > f64::EPSILON
        || (centre_y - laid_cy).abs() > f64::EPSILON
        || (sx - 1.0).abs() > f64::EPSILON
        || (sy - 1.0).abs() > f64::EPSILON;
    if !moved {
        paint(gfx);
        return;
    }
    gfx.save();
    gfx.translate(centre_x - laid_cx, centre_y - laid_cy);
    gfx.scale_around(laid_cx, laid_cy, sx, sy);
    paint(gfx);
    gfx.restore();
}

rust_pill_shared::impl_body_renderer!(crate::state::PillState, pill_paint_transform);

/// Renders the pill body and its current content (waveform, paused bar,
/// loading, transcript, controls) and registers the pill's click region.
fn draw_pill(gfx: &mut Gfx, state: &PillState, ww: f64, wh: f64) {
    let expand_t = state.expand_t.get();
    // The transform, the plan and the four numbers the draws take, in one call. Every
    // backend opened `draw_pill` by asking for exactly this; the shared version is what
    // stops one of them laying content out against the body rectangle instead.
    let Some((transform, plan, paint)) =
        rust_pill_shared::boundary::body_paint_for(state, pill_position(state, ww, wh), expand_t)
    else {
        return;
    };
    let (bx, by, bw, bh, fill) = paint.cols();

    gfx.fill_contour(&plan.outline, fill);
    // Everything inside the pill follows the dented body, not the laid-out rect.
    // Painting the content into `rx..rx+pill_w` while the body has moved spills it
    // outside its own outline -- a sliver of waveform hanging past the pressed edge
    // with bare wallpaper behind it. GTK has always used the body here; the two
    // platforms disagreeing about which rectangle the content lives in is the whole
    // defect.
    // ...and clipped to the contour, not only laid out inside the body rect. The
    // rectangle and the silhouette agree at rest and diverge on a lean, where the
    // sheared outline bows away from the box and leaves a sliver of interior ink
    // outside the body. GTK clips to `plan.outline` for exactly this reason, and the
    // save/restore pair stays balanced because the clip skips rather than fails.
    gfx.save();
    gfx.clip_contour(&plan.outline);
    match state.phase.get() {
        Phase::Recording | Phase::Paused if expand_t > 0.1 => {
            // Crossfade the live waveform into the paused bar. `pause_t` is
            // spring-driven so a pause/resume settles instead of hard-cutting.
            let pause_t = state.pause_t.get();
            if pause_t < 0.999 {
                draw_waveform(gfx, bx, by, bw, bh, expand_t, 1.0 - pause_t, state);
            }
            if pause_t > 0.001 {
                draw_paused(gfx, bx, by, bw, bh, expand_t, pause_t, state);
            }
            draw_edge_gradient(gfx, bx, by, bw, bh, expand_t, state);
        }
        Phase::Loading if expand_t > 0.1 => {
            draw_loading(gfx, bx, by, bw, bh, expand_t, state);
        }
        Phase::Idle if expand_t > 0.5 && (state.hovered.get() || state.assistant_active.get()) => {
            draw_idle_label(gfx, bx, by, bw, bh, expand_t, state);
        }
        _ => {}
    }
    gfx.restore();

    // The outline and the contact ring are painted *after* the interior, which is what
    // macOS has always done. Before it, the 0.9-alpha edge gradient the recording, pause
    // and loading paths lay over the outer 18% dimmed the very cue those paths are
    // supposed to show -- including under reduced motion, where the contact ring is the
    // only feedback the press gets. The body fill stays before the content, because the
    // content is painted into it.
    //
    // The border follows the silhouette inset by half a pixel, so a dented pill gets
    // an even outline rather than a rounded rectangle drawn over a shape that gave way.
    gfx.stroke_contour(
        &plan.outline.inset(0.5),
        [
            1.0,
            1.0,
            1.0,
            (BORDER_ALPHA * transform.border_lift()).min(1.0),
        ],
        1.0,
    );

    // The ring's stroke width is constant and its alpha carries the depth: a width
    // that grew with the contact read as a second border appearing, and 1.5px is
    // half again as heavy as the 1px outline it sits inside.
    let ring_alpha = transform.contact_ring_alpha();
    if ring_alpha > 0.0 {
        let ring = rust_pill_shared::boundary::WINDOW_CONTACT_RING_PX;
        gfx.stroke_contour(
            &plan.outline.inset(ring / 2.0 + 1.0),
            [1.0, 1.0, 1.0, ring_alpha],
            ring,
        );
    }

    // Boundary deformation is paint-only; retain the layout interaction
    // rectangle, excluding the brief press anticipation dip.
    let dip = state.press_feedback.dip(state.inflate_t.get());
    let (body_x, body_y, body_w, body_h) =
        rust_pill_shared::boundary::undipped_body_rect(pill_position(state, ww, wh), dip);
    state
        .click_regions_staging
        .borrow_mut()
        .push(ClickRegion::rect(
            body_x,
            body_y,
            body_w,
            body_h,
            ClickAction::Pill,
        ));
}

#[allow(clippy::too_many_arguments)]
fn draw_waveform(
    gfx: &mut Gfx,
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

    gfx.save();
    gfx.clip_rounded_rect(
        rx,
        ry,
        pill_w,
        pill_h,
        pill_radius(pill_w, pill_h, state.inflate_t.get()),
    );

    for config in WAVE_CONFIGS {
        let amplitude_factor = (level * config.multiplier).clamp(MIN_AMPLITUDE, MAX_AMPLITUDE);
        // `fade` flattens the wave towards the baseline as it hands over to
        // the paused bar, so the two states share the same centre line.
        let amplitude = (pill_h * 0.75 * amplitude_factor).max(1.0) * fade;
        let phase = wave_phase + config.phase_offset;
        let alpha = config.opacity * expand_t * fade;
        let rgba = [1.0, 1.0, 1.0, alpha];

        let segments = (pill_w / 2.0).max(72.0) as i32;
        for i in 0..segments {
            let t0 = i as f64 / segments as f64;
            let t1 = (i + 1) as f64 / segments as f64;
            let x0 = rx + pill_w * t0;
            let x1 = rx + pill_w * t1;
            let theta0 = config.frequency * t0 * TAU + phase;
            let theta1 = config.frequency * t1 * TAU + phase;
            let y0 = baseline + amplitude * theta0.sin();
            let y1 = baseline + amplitude * theta1.sin();
            gfx.draw_line(x0, y0, x1, y1, rgba, STROKE_WIDTH);
        }
    }

    gfx.restore();
}

#[allow(clippy::too_many_arguments)]
fn draw_edge_gradient(
    gfx: &mut Gfx,
    rx: f64,
    ry: f64,
    pill_w: f64,
    pill_h: f64,
    expand_t: f64,
    state: &PillState,
) {
    let alpha = 0.9 * expand_t;

    gfx.save();
    gfx.clip_rounded_rect(
        rx,
        ry,
        pill_w,
        pill_h,
        pill_radius(pill_w, pill_h, state.inflate_t.get()),
    );

    gfx.fill_gradient_rect(
        rx,
        ry,
        pill_w * 0.18,
        pill_h,
        rx,
        0.0,
        rx + pill_w * 0.18,
        0.0,
        &[(0.0, [0.0, 0.0, 0.0, alpha]), (1.0, [0.0, 0.0, 0.0, 0.0])],
    );

    let right_start = rx + pill_w * 0.85;
    gfx.fill_gradient_rect(
        right_start,
        ry,
        pill_w * 0.15,
        pill_h,
        right_start,
        0.0,
        rx + pill_w,
        0.0,
        &[(0.0, [0.0, 0.0, 0.0, 0.0]), (1.0, [0.0, 0.0, 0.0, alpha])],
    );

    gfx.restore();
}

/// The parts to draw for the current style and stage label. A text-only pill
/// with no label falls back to the bar, so the pill is never left blank.
fn loading_presentation(state: &PillState) -> rust_pill_shared::loading_arc::LoadingPresentation {
    let stage_ref = state.stage_text.borrow();
    let has_stage_text = rust_pill_shared::active_stage_text(stage_ref.as_deref()).is_some();
    state.loading_style.get().presentation_for(has_stage_text)
}

fn draw_loading(
    gfx: &mut Gfx,
    rx: f64,
    ry: f64,
    pill_w: f64,
    pill_h: f64,
    expand_t: f64,
    state: &PillState,
) {
    if loading_presentation(state).arc {
        draw_loading_circular(gfx, rx, ry, pill_w, pill_h, expand_t, state);
    } else {
        draw_loading_bar(gfx, rx, ry, pill_w, pill_h, expand_t, state);
    }
}

/// Measures and places the stage label in `slot` with DirectWrite. Every
/// measurement succeeds, so the label is only skipped when there is no text.
/// Direct2D positions text by its top-left corner, so the bearings stay zero.
fn place_stage_label(
    gfx: &Gfx,
    stage: &str,
    slot: StageSlot,
    pill_y: f64,
    pill_h: f64,
    expand_t: f64,
) -> Option<StageLabel> {
    stage_label::place(stage, slot, pill_y, pill_h, expand_t, |s| {
        let (width, height) = gfx.measure_text(s, 12.0, false);
        Some(LabelMetrics {
            width,
            height,
            x_bearing: 0.0,
            y_bearing: 0.0,
        })
    })
}

/// Paints a placed stage label at its top-left corner.
fn paint_stage_label(gfx: &mut Gfx, label: &StageLabel) {
    gfx.draw_text_top_left(
        &label.text,
        label.left,
        label.top,
        12.0,
        false,
        false,
        [1.0, 1.0, 1.0, label.alpha],
    );
}

/// Draws the verbatim loading bar and the stage text it sits behind.
#[allow(clippy::too_many_arguments)]
fn draw_loading_bar(
    gfx: &mut Gfx,
    rx: f64,
    ry: f64,
    pill_w: f64,
    pill_h: f64,
    expand_t: f64,
    state: &PillState,
) {
    // `TextOnly` draws the text with no line and `LineOnly` the line with no
    // text, so the presentation decides which of the two reaches the layout.
    let presentation = loading_presentation(state);
    gfx.save();
    gfx.clip_rounded_rect(
        rx,
        ry,
        pill_w,
        pill_h,
        pill_radius(pill_w, pill_h, state.inflate_t.get()),
    );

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
        gfx.fill_rect(
            bar.track_x,
            bar.bar_y,
            bar.track_w,
            bar.bar_h,
            [1.0, 1.0, 1.0, bar.track_alpha],
        );

        if let Some((draw_left, draw_right)) = bar.indicator_span {
            gfx.fill_rect(
                draw_left,
                bar.bar_y,
                draw_right - draw_left,
                bar.bar_h,
                [1.0, 1.0, 1.0, bar.indicator_alpha],
            );
        }
    }

    if let Some(stage) = stage {
        let slot = StageSlot::bar(rx, pill_w, EXPANDED_PILL_WIDTH);
        if let Some(label) = place_stage_label(gfx, stage, slot, ry, pill_h, expand_t) {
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
                gfx.fill_loading_scrim(&scrim);
            }
            paint_stage_label(gfx, &label);
        }
    }

    gfx.restore();

    // The edge fade belongs to every loading style, as it did before the
    // styles existed. Only the bar and the text are chosen by the style.
    draw_edge_gradient(gfx, rx, ry, pill_w, pill_h, expand_t, state);
}

/// Draws the circular loading indicator beside the stage text, or alone for
/// `CircularOnly`, where the arc is centred and no text is drawn.
///
/// The arc sits in its own slot at the left end and the text is centred in the
/// rest, so the text is never drawn behind it. Geometry and painting are shared
/// with the other renderers through `rust_pill_shared::loading_arc`.
fn draw_loading_circular(
    gfx: &mut Gfx,
    rx: f64,
    ry: f64,
    pill_w: f64,
    pill_h: f64,
    expand_t: f64,
    state: &PillState,
) {
    gfx.save();
    gfx.clip_rounded_rect(
        rx,
        ry,
        pill_w,
        pill_h,
        pill_radius(pill_w, pill_h, state.inflate_t.get()),
    );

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
        &mut D2DRing::new(gfx, state.path_scratch.borrow_mut()),
        &layout,
        state.loading_turn.get(),
        expand_t,
        (1.0, 1.0, 1.0),
    );

    if let Some(stage) = stage {
        let slot = StageSlot::beside_arc(&layout);
        if let Some(label) = place_stage_label(gfx, stage, slot, ry, pill_h, expand_t) {
            paint_stage_label(gfx, &label);
        }
    }

    gfx.restore();

    draw_edge_gradient(gfx, rx, ry, pill_w, pill_h, expand_t, state);
}

fn draw_idle_label(
    gfx: &Gfx,
    rx: f64,
    ry: f64,
    pill_w: f64,
    pill_h: f64,
    expand_t: f64,
    state: &PillState,
) {
    let drag_t = state.drag_label_t.get();
    let (alpha_idle, alpha_drag) = rust_pill_shared::label_crossfade_alpha(drag_t, expand_t);

    // Normalize baseline to pill vertical center (same concept as macOS/GTK base_y)
    let base_y = ry + pill_h / 2.0;
    let (y_idle_target, y_drag_target) = rust_pill_shared::label_slide_y(base_y, drag_t);

    if alpha_idle > rust_pill_shared::LABEL_ALPHA_CUTOFF {
        gfx.draw_text_centered(
            rust_pill_shared::LABEL_IDLE_TEXT,
            rx,
            y_idle_target - pill_h / 2.0,
            pill_w,
            pill_h,
            12.0,
            false,
            [1.0, 1.0, 1.0, alpha_idle],
        );
    }

    if alpha_drag > rust_pill_shared::LABEL_ALPHA_CUTOFF {
        gfx.draw_text_centered(
            rust_pill_shared::LABEL_DRAG_TEXT,
            rx,
            y_drag_target - pill_h / 2.0,
            pill_w,
            pill_h,
            12.0,
            false,
            [1.0, 1.0, 1.0, alpha_drag],
        );
    }
}

// ── Tooltip (dictation style selector) ────────────────────────────

fn tooltip_rendered_origin(pill: (f64, f64, f64, f64), blend: f64, tooltip_t: f64) -> (f64, f64) {
    let (x, y) = rust_pill_shared::placement::tooltip_origin(
        pill.0,
        pill.1,
        pill.2,
        pill.3,
        TOOLTIP_FIXED_WIDTH,
        TOOLTIP_HEIGHT,
        TOOLTIP_GAP,
        blend,
    );
    (x, y + (1.0 - tooltip_t) * 4.0 * (1.0 - 2.0 * blend))
}

/// Stage selector regions for the frame being drawn. Input uses the last
/// successfully presented regions rather than refreshing from newer state.
fn stage_selector_click_regions(state: &PillState) {
    let mut regions = state.click_regions_staging.borrow_mut();
    refresh_selector_regions(state, &mut regions);
}

/// Replace selector entries in the staging list for the current frame.
fn refresh_selector_regions(state: &PillState, regions: &mut Vec<ClickRegion>) {
    regions.retain(|r| {
        !matches!(
            r.action,
            ClickAction::StyleBackward | ClickAction::StyleForward
        )
    });
    if state.owns_panel()
        || state.panel_open_t.get() > 0.01
        || state.flash_t.get() >= 0.01
        || state.tooltip_opacity() < 0.01
        || state.style_count.get() <= 1
        || state.style_name.borrow().is_empty()
        || state.tooltip_width.get() <= 0.0
    {
        return;
    }
    let (x, y) = tooltip_rendered_origin(
        pill_position(state, state.draw_width.get(), state.draw_height.get()),
        state.selector_placement.borrow().blend(),
        state.tooltip_t.get(),
    );
    let width = TOOLTIP_FIXED_WIDTH;
    regions.splice(
        0..0,
        [
            ClickRegion::rect(
                x,
                y,
                width / 2.0,
                TOOLTIP_HEIGHT,
                ClickAction::StyleBackward,
            ),
            ClickRegion::rect(
                x + width / 2.0,
                y,
                width / 2.0,
                TOOLTIP_HEIGHT,
                ClickAction::StyleForward,
            ),
        ],
    );
}

fn draw_tooltip(gfx: &Gfx, state: &PillState, ww: f64, wh: f64) {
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
        tooltip_rendered_origin(pill_position(state, ww, wh), blend, tooltip_t);

    gfx.fill_rounded_rect(
        tooltip_rx,
        tooltip_ry,
        tooltip_w,
        TOOLTIP_HEIGHT,
        TOOLTIP_RADIUS,
        [0.0, 0.0, 0.0, 0.92 * alpha],
    );

    let center_y = tooltip_ry + TOOLTIP_HEIGHT / 2.0;
    let chevron_area = 28.0;
    let padding_h = 12.0;

    // Left chevron — clean, centered arrow
    let left_cx = tooltip_rx + padding_h + 6.0;
    let ca = [1.0, 1.0, 1.0, 0.7 * alpha];
    gfx.draw_line(
        left_cx + 3.0,
        center_y - 5.0,
        left_cx - 2.0,
        center_y,
        ca,
        1.5,
    );
    gfx.draw_line(
        left_cx - 2.0,
        center_y,
        left_cx + 3.0,
        center_y + 5.0,
        ca,
        1.5,
    );

    // Right chevron
    let right_cx = tooltip_rx + tooltip_w - padding_h - 6.0;
    gfx.draw_line(
        right_cx - 3.0,
        center_y - 5.0,
        right_cx + 2.0,
        center_y,
        ca,
        1.5,
    );
    gfx.draw_line(
        right_cx + 2.0,
        center_y,
        right_cx - 3.0,
        center_y + 5.0,
        ca,
        1.5,
    );

    // Style name text — larger font, centered in remaining area
    let text_area_left = tooltip_rx + padding_h + chevron_area;
    let text_area_right = tooltip_rx + tooltip_w - padding_h - chevron_area;
    let text_area_w = text_area_right - text_area_left;
    gfx.draw_text_centered(
        &style_name,
        text_area_left,
        tooltip_ry,
        text_area_w,
        TOOLTIP_HEIGHT,
        13.0,
        false,
        [1.0, 1.0, 1.0, 0.95 * alpha],
    );

    stage_selector_click_regions(state);
}

// ── Flash message ────────────────────────────────────────────────

/// Draws the flash banner above the pill.
///
/// The geometry is entirely [`rust_pill_shared::flash_banner`]'s: it bounds the
/// banner by the window, wraps the message to the room the buttons leave and
/// grows the height with the line count. This function measures and paints, and
/// nothing else, so the three pills cannot disagree about where the banner goes.
fn draw_flash_message(gfx: &mut Gfx, state: &PillState, ww: f64, wh: f64) {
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

    // A shared reborrow, so the closures that measure cannot hold the mutable
    // borrow this function needs for the draw calls below.
    let gfx_ref: &Gfx = gfx;
    let (preferred_w, _) = gfx_ref.measure_text(&message, 12.0, true);
    let measure = |text: &str| gfx_ref.measure_text(text, 12.0, true).0;

    let action_text: Option<&String> = (*action_label).as_ref();
    let reject_text: Option<&String> = (*reject_label).as_ref();
    let (glyph, widths) = flash_row_widths(
        (*state.flash_action.borrow()).as_deref(),
        preferred_w,
        FLASH_ACTION_PADDING_H,
        action_text.map(String::as_str),
        reject_text.map(String::as_str),
        |text| gfx_ref.measure_text(text, 11.0, true).0,
    );
    let (pill_x, pill_y, pill_w, _) = pill_position(state, ww, wh);
    // The banner may use the whole window, and it is laid out in the painter's
    // own space, which `draw_all` has already shifted by `content_offset`. So the
    // surface is the canvas seen from that offset rather than the 200-unit
    // content box, which used to cap a dictation toast at 196 units.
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

    gfx.save();
    gfx.scale_around(center_x, center_y, scale, scale);

    // Background
    let (bg_r, bg_g, bg_b) = if is_error {
        (0.35, 0.05, 0.05)
    } else {
        (0.0, 0.0, 0.0)
    };
    let banner = layout.banner;
    gfx.fill_rounded_rect(
        banner.x,
        banner.y,
        banner.w,
        banner.h,
        FLASH_RADIUS,
        [bg_r, bg_g, bg_b, 0.92 * alpha],
    );

    // Message text, one painted line per entry the shared wrap produced. A
    // button keeps the block left aligned against its padding; without one the
    // line is centred, which is the compact look a short toast has always had.
    for (index, line, x) in layout.text_runs(|l| gfx.measure_text(l, 12.0, true).0) {
        let (_, line_h) = gfx.measure_text(line, 12.0, true);
        let y = layout.text.line_top(index, line_h);
        gfx.draw_text_top_left(line, x, y, 12.0, true, false, [1.0, 1.0, 1.0, 0.9 * alpha]);
    }

    for (rect, button) in layout.buttons() {
        let label = rust_pill_shared::flash_banner::button_label(button, action_text, reject_text);
        // A button is painted only when it can also be clicked. Its click region needs the
        // action token, so a label without one would be a control that answers nothing.
        let has_token = match button {
            BannerButton::Action => state.flash_action.borrow().is_some(),
            BannerButton::Reject => state.flash_reject_action.borrow().is_some(),
        };
        let Some(label) = label.filter(|_| has_token) else {
            continue;
        };

        gfx.fill_rounded_rect(
            rect.x,
            rect.y,
            rect.w,
            rect.h,
            FLASH_ACTION_RADIUS,
            [1.0, 1.0, 1.0, 0.2 * alpha],
        );

        if matches!(button, BannerButton::Action) && glyph != FlashActionGlyph::Label {
            draw_flash_icon(
                gfx,
                rect.x + rect.w / 2.0,
                rect.y + rect.h / 2.0,
                alpha,
                glyph,
            );
        } else {
            gfx.draw_text_centered(
                label,
                rect.x,
                rect.y,
                rect.w,
                rect.h,
                11.0,
                true,
                [1.0, 1.0, 1.0, 0.95 * alpha],
            );
        }

        // The banner is painted inside the scale transform above, and a click
        // arrives in unscaled window space, so the region has to be the painted
        // rectangle rather than the laid-out one. The transform lives in the
        // shared crate so this cannot drift from the GTK and macOS pills on the
        // one number the painted pixels and the registered hit target have to
        // agree on.
        // The token is stamped into the region, not read again at dispatch. A banner
        // can be replaced between this paint and the click -- the regions survive
        // until the next paint rebuilds them -- and then the handler would send the
        // *new* banner's action from a click on the old banner's button, dismissing
        // a banner the user never saw.
        let token = if matches!(button, BannerButton::Action) {
            state.flash_action.borrow().clone()
        } else {
            state.flash_reject_action.borrow().clone()
        };
        // No token, no action to send: a region with an empty token would only clear
        // a banner nobody answered.
        let Some(token) = token else { continue };
        // The generation is stamped alongside the token, because the token alone does
        // not identify the toast: the desktop can present two toasts carrying the same
        // action (a `surface_window` failure with no correlation ID is the concrete
        // case), and then a click on the region left by the first passes the token
        // comparison and dismisses the second before it is seen. The generation is
        // bumped whenever a toast is presented, so the stale region never matches.
        let generation = state.flash_generation.get();
        let action = match button {
            BannerButton::Action => ClickAction::FlashAction {
                token: token.clone(),
                generation,
            },
            BannerButton::Reject => ClickAction::FlashReject { token, generation },
        };
        let (sx, sy, sw, sh) = rust_pill_shared::scaled_click_rect(
            rect.x, rect.y, rect.w, rect.h, center_x, center_y, scale,
        );
        state
            .click_regions_staging
            .borrow_mut()
            .push(ClickRegion::rect(sx, sy, sw, sh, action));
    }

    gfx.restore();
}

fn draw_flash_icon(gfx: &Gfx, cx: f64, cy: f64, alpha: f64, glyph: FlashActionGlyph) {
    let color = [1.0, 1.0, 1.0, 0.95 * alpha];
    match glyph {
        FlashActionGlyph::Checkmark => {
            let (width, points) = (1.6, &rust_pill_shared::flash_banner::CHECKMARK_POLYLINE[..]);
            gfx.stroke_polyline(&offset_points(points, cx, cy), color, width);
        }
        _ => {
            let (dx, dy, w, h, r) = rust_pill_shared::flash_banner::COPY_FRONT_RECT;
            gfx.stroke_rounded_rect(cx + dx, cy + dy, w, h, r, color, 1.3);
            let points = &rust_pill_shared::flash_banner::COPY_BACK_POLYLINE[..];
            gfx.stroke_polyline(&offset_points(points, cx, cy), color, 1.3);
        }
    }
}

/// Shift glyph vertices to the button centre at the width `stroke_polyline` wants.
fn offset_points(points: &[(f64, f64)], cx: f64, cy: f64) -> Vec<(f64, f64, f64)> {
    points
        .iter()
        .map(|(px, py)| (cx + px, cy + py, 1.0))
        .collect()
}

// ── Flame ────────────────────────────────────────────────────────

fn draw_flame(gfx: &Gfx, state: &PillState, ww: f64, wh: f64) {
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
        gfx.fill_flame_tongue(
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
        gfx.fill_flame_tongue(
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
        gfx.fill_flame_tongue(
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

// ── Flash blue border ────────────────────────────────────────────

fn draw_flash_blue(
    gfx: &mut Gfx,
    state: &PillState,
    ww: f64,
    wh: f64,
    outline: Option<&rust_pill_shared::contour::Contour>,
) {
    let elapsed = state.flash_blue_elapsed.get();
    if elapsed <= 0.0 || elapsed >= FLASH_BLUE_DURATION {
        return;
    }
    let t = elapsed / FLASH_BLUE_DURATION;
    let alpha = (t * std::f64::consts::PI).sin().max(0.0);
    if alpha < 0.01 {
        return;
    }

    if let Some(outline) = outline {
        let (gr, gg, gb) = FLASH_BLUE_GLOW_COLOR;
        gfx.stroke_contour(
            &outline.outset(FLASH_BLUE_INSET + 1.5),
            [gr, gg, gb, 0.35 * alpha],
            FLASH_BLUE_BORDER_WIDTH + 2.0,
        );
        let (r, g, b) = FLASH_BLUE_COLOR;
        gfx.stroke_contour(
            &outline.outset(FLASH_BLUE_INSET),
            [r, g, b, alpha],
            FLASH_BLUE_BORDER_WIDTH,
        );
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
    gfx.stroke_rounded_rect(
        rx - 1.5,
        ry - 1.5,
        rw + 3.0,
        rh + 3.0,
        radius + 1.5,
        [gr, gg, gb, 0.35 * alpha],
        FLASH_BLUE_BORDER_WIDTH + 2.0,
    );

    let (r, g, b) = FLASH_BLUE_COLOR;
    gfx.stroke_rounded_rect(
        rx,
        ry,
        rw,
        rh,
        radius,
        [r, g, b, alpha],
        FLASH_BLUE_BORDER_WIDTH,
    );
}

// ── Broadcast transcript ─────────────────────────────────────────

fn draw_broadcast_transcript(gfx: &mut Gfx, state: &PillState, ww: f64, wh: f64) {
    let alpha = state.transcript_opacity.get();
    if alpha < 0.01 {
        return;
    }
    let text = state.transcript_text.borrow();
    if text.is_empty() {
        return;
    }

    let (text_w, _) = gfx.measure_text(&text, TRANSCRIPT_FONT_SIZE, false);
    let box_w = (text_w + TRANSCRIPT_PADDING_H * 2.0).min(TRANSCRIPT_MAX_WIDTH);

    let (_, pill_y, _, _) = pill_position(state, ww, wh);
    let box_x = (ww - box_w) / 2.0;
    let rise = (1.0 - alpha) * 6.0;
    let box_y = pill_y - TRANSCRIPT_GAP - TRANSCRIPT_HEIGHT + rise;

    gfx.fill_rounded_rect(
        box_x,
        box_y,
        box_w,
        TRANSCRIPT_HEIGHT,
        TRANSCRIPT_RADIUS,
        [0.0, 0.0, 0.0, alpha],
    );
    gfx.stroke_rounded_rect(
        box_x + 0.5,
        box_y + 0.5,
        box_w - 1.0,
        TRANSCRIPT_HEIGHT - 1.0,
        TRANSCRIPT_RADIUS - 0.5,
        [0.45, 0.75, 1.0, 0.35 * alpha],
        1.0,
    );

    gfx.draw_text_centered(
        &text,
        box_x,
        box_y,
        box_w,
        TRANSCRIPT_HEIGHT,
        TRANSCRIPT_FONT_SIZE,
        false,
        [1.0, 1.0, 1.0, 0.95 * alpha],
    );
}

// ── Fireworks ────────────────────────────────────────────────────

fn draw_fireworks(gfx: &Gfx, state: &PillState) {
    let rockets = state.fireworks_rockets.borrow();

    for rocket in rockets.iter() {
        let (rc, gc, bc) = rocket.color;

        if rocket.trail.len() > 1 && rocket.trail_alpha > 0.01 {
            let n = rocket.trail.len();
            for i in 1..n {
                let alpha = (i as f64 / n as f64) * rocket.trail_alpha * 0.8;
                gfx.draw_line(
                    rocket.trail[i - 1].0,
                    rocket.trail[i - 1].1,
                    rocket.trail[i].0,
                    rocket.trail[i].1,
                    [rc, gc, bc, alpha],
                    rust_pill_shared::fireworks::FIREWORKS_ROCKET_LINE_WIDTH,
                );
            }
        }

        if rocket.phase == RocketPhase::Rising {
            let hs = rust_pill_shared::fireworks::FIREWORKS_HEAD_SIZE / 2.0;
            gfx.fill_rounded_rect(
                rocket.x - hs,
                rocket.y - hs,
                rust_pill_shared::fireworks::FIREWORKS_HEAD_SIZE,
                rust_pill_shared::fireworks::FIREWORKS_HEAD_SIZE,
                hs,
                [rc, gc, bc, 0.95],
            );
        }

        for spark in &rocket.sparks {
            if spark.life <= 0.0 {
                continue;
            }
            let alpha = spark.life.clamp(0.0, 1.0) * 0.9;
            let speed = (spark.vx * spark.vx + spark.vy * spark.vy).sqrt();
            let line_len = (speed * 0.04).clamp(2.0, 10.0);
            let (nx, ny) = if speed > 0.01 {
                (spark.vx / speed, spark.vy / speed)
            } else {
                (0.0, -1.0)
            };
            gfx.draw_line(
                spark.x - nx * line_len,
                spark.y - ny * line_len,
                spark.x,
                spark.y,
                [rc, gc, bc, alpha],
                rust_pill_shared::fireworks::FIREWORKS_SPARK_LINE_WIDTH,
            );
        }
    }
}

// ── Assistant panel ───────────────────────────────────────────────

fn draw_assistant_panel(gfx: &mut Gfx, state: &PillState, ww: f64, wh: f64) {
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

    gfx.fill_rounded_rect(
        panel_x,
        panel_y + y_shift,
        panel_w,
        panel_h,
        PANEL_RADIUS,
        [0.0, 0.0, 0.0, PANEL_BG_ALPHA * alpha],
    );
    gfx.stroke_rounded_rect(
        panel_x + 0.5,
        panel_y + y_shift + 0.5,
        panel_w - 1.0,
        panel_h - 1.0,
        PANEL_RADIUS - 0.5,
        [1.0, 1.0, 1.0, PANEL_BORDER_ALPHA * alpha],
        1.0,
    );

    let py = panel_y + y_shift;
    let pill_top_in_panel = panel_h - PILL_BOTTOM_INSET - EXPANDED_PILL_HEIGHT;

    if is_compact {
        draw_compact_content(gfx, panel_x, py, panel_w, pill_top_in_panel, alpha, state);
    } else {
        gfx.save();
        gfx.clip_rounded_rect(panel_x, py, panel_w, panel_h, PANEL_RADIUS);

        let content_x = panel_x + PANEL_CONTENT_SIDE_INSET;
        let content_w = panel_w - PANEL_CONTENT_SIDE_INSET * 2.0;

        let (scroll_h, bottom_pad, scroll_bottom) =
            expanded_scroll_metrics(is_typing, py, panel_h, review_actions_h);
        state.viewport_height.set(scroll_h);

        let top_pad = PANEL_TRANSCRIPT_TOP_OFFSET + SCROLL_TOP_PAD;

        draw_transcript(
            gfx, state, content_x, py, content_w, scroll_h, alpha, top_pad, bottom_pad,
        );

        // Top gradient
        let grad_h = PANEL_TRANSCRIPT_TOP_OFFSET + 16.0;
        gfx.fill_gradient_rect(
            panel_x,
            py,
            panel_w,
            grad_h,
            0.0,
            py,
            0.0,
            py + grad_h,
            &[
                (0.0, [0.0, 0.0, 0.0, 0.98 * alpha]),
                (0.38, [0.0, 0.0, 0.0, 0.82 * alpha]),
                (1.0, [0.0, 0.0, 0.0, 0.0]),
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
        gfx.fill_gradient_rect(
            panel_x,
            bot_y,
            panel_w,
            bot_grad_h,
            0.0,
            bot_y,
            0.0,
            scroll_bottom,
            &[
                (0.0, [0.0, 0.0, 0.0, 0.0]),
                (0.28, [0.0, 0.0, 0.0, 0.82 * alpha]),
                (1.0, [0.0, 0.0, 0.0, 0.98 * alpha]),
            ],
        );

        gfx.restore();

        // Header elements on top of gradients
        if let Some(ref prompt) = *state.assistant_user_prompt.borrow() {
            draw_user_prompt_preview(gfx, panel_x, py, panel_w, prompt, alpha);
        }

        let open_x = panel_x + PANEL_HEADER_OFFSET_LEFT + HEADER_BUTTON_SIZE + 4.0;
        let open_y = py + PANEL_HEADER_OFFSET_TOP;
        let open_hovered = is_mouse_over(
            state,
            open_x,
            open_y,
            HEADER_BUTTON_SIZE,
            HEADER_BUTTON_SIZE,
        );
        draw_panel_button(
            gfx,
            open_x,
            open_y,
            HEADER_BUTTON_SIZE,
            alpha,
            ButtonIcon::OpenInNew,
            open_hovered,
        );
        state
            .click_regions_staging
            .borrow_mut()
            .push(ClickRegion::rect(
                open_x,
                open_y,
                HEADER_BUTTON_SIZE,
                HEADER_BUTTON_SIZE,
                ClickAction::OpenInNew,
            ));

        // Review buttons sit between the text and the input bar, outside the
        // scroll area so they cannot be scrolled out of reach.
        if let Some(ref review_id) = review_id {
            draw_review_actions(
                gfx,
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
            gfx.draw_line(
                panel_x + PANEL_CONTENT_SIDE_INSET,
                input_y,
                panel_x + panel_w - PANEL_CONTENT_SIDE_INSET,
                input_y,
                [1.0, 1.0, 1.0, 0.1 * alpha],
                1.0,
            );

            // Send button
            let send_btn_size = 28.0;
            let send_x = panel_x + panel_w - PANEL_CONTENT_SIDE_INSET - send_btn_size;
            let send_y = input_y + (PANEL_INPUT_HEIGHT - send_btn_size) / 2.0;
            let has_text = !state.entry_text.borrow().trim().is_empty();
            let send_hovered =
                has_text && is_mouse_over(state, send_x, send_y, send_btn_size, send_btn_size);
            let text_alpha = if send_hovered {
                1.0
            } else if has_text {
                0.82
            } else {
                0.2
            };
            let ca = [1.0, 1.0, 1.0, text_alpha * alpha];

            let cx = send_x + send_btn_size / 2.0;
            let cy = send_y + send_btn_size / 2.0;
            // Filled circle with up arrow (like arrow.up.circle.fill)
            gfx.fill_circle(cx, cy, 9.0, ca);
            let arrow_color = [0.0, 0.0, 0.0, 0.9];
            gfx.draw_line(cx, cy + 3.5, cx, cy - 3.5, arrow_color, 1.8);
            gfx.draw_line(cx - 3.0, cy - 1.0, cx, cy - 4.0, arrow_color, 1.8);
            gfx.draw_line(cx + 3.0, cy - 1.0, cx, cy - 4.0, arrow_color, 1.8);

            // Text input area — native Edit control overlays this region
            let input_x = panel_x + PANEL_CONTENT_SIDE_INSET;
            let input_w = panel_w - PANEL_CONTENT_SIDE_INSET * 2.0 - send_btn_size - 8.0;

            // Click region for cursor (IDC_IBEAM) and focus
            state
                .click_regions_staging
                .borrow_mut()
                .push(ClickRegion::rect(
                    input_x,
                    input_y + 1.0,
                    input_w,
                    PANEL_INPUT_HEIGHT - 1.0,
                    ClickAction::InputField,
                ));

            if has_text {
                state
                    .click_regions_staging
                    .borrow_mut()
                    .push(ClickRegion::rect(
                        send_x,
                        send_y,
                        send_btn_size,
                        send_btn_size,
                        ClickAction::SendButton {
                            review: state.pending_review_id(),
                        },
                    ));
            }
        }
    }

    // Close button
    let close_x = panel_x + PANEL_HEADER_OFFSET_LEFT;
    let close_y = py + PANEL_HEADER_OFFSET_TOP;
    let close_hovered = is_mouse_over(
        state,
        close_x,
        close_y,
        HEADER_BUTTON_SIZE,
        HEADER_BUTTON_SIZE,
    );
    draw_panel_button(
        gfx,
        close_x,
        close_y,
        HEADER_BUTTON_SIZE,
        alpha,
        ButtonIcon::Close,
        close_hovered,
    );
    state
        .click_regions_staging
        .borrow_mut()
        .push(ClickRegion::rect(
            close_x,
            close_y,
            HEADER_BUTTON_SIZE,
            HEADER_BUTTON_SIZE,
            ClickAction::AssistantClose {
                review: state.pending_review_id(),
            },
        ));
}

fn draw_compact_content(
    gfx: &Gfx,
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
    gfx.draw_text_centered(
        text,
        panel_x,
        panel_y,
        panel_w,
        content_height,
        18.0,
        false,
        [1.0, 1.0, 1.0, text_alpha * alpha],
    );
}

fn draw_message_separator(gfx: &mut Gfx, index: usize, area_x: f64, y: f64, alpha: f64) -> f64 {
    if index == 0 {
        return y;
    }
    let y = y + 16.0;
    gfx.draw_line(
        area_x,
        y,
        area_x + 36.0,
        y,
        [1.0, 1.0, 1.0, 0.45 * alpha],
        1.0,
    );
    y + 8.0
}

fn draw_tool_result_line(gfx: &mut Gfx, msg: &PillMessage, area_x: f64, y: f64, alpha: f64) -> f64 {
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

    draw_wrench_icon(gfx, area_x, y + 2.0, 12.0, 0.5 * alpha);
    gfx.draw_text_top_left(
        &display,
        area_x + 18.0,
        y,
        12.0,
        false,
        false,
        [1.0, 1.0, 1.0, 0.5 * alpha],
    );
    y + 18.0
}

fn draw_message_text(
    gfx: &mut Gfx,
    content: &str,
    is_error: bool,
    area_x: f64,
    y: f64,
    area_w: f64,
    alpha: f64,
) -> f64 {
    let (r, g, b) = if is_error {
        (1.0, 0.4, 0.4)
    } else {
        (1.0, 1.0, 1.0)
    };
    let color_alpha = if is_error { 0.94 } else { 0.92 };
    let mut y = y;
    for line in &wrap_text(gfx, content, area_w) {
        gfx.draw_text_top_left(
            line,
            area_x,
            y,
            14.0,
            false,
            false,
            [r, g, b, color_alpha * alpha],
        );
        y += 20.0;
    }
    y
}

/// The transcript band of the expanded panel shrinks while the input row is up,
/// and the padding below it changes with it, so the two are computed together.
fn expanded_scroll_metrics(
    is_typing: bool,
    py: f64,
    panel_h: f64,
    review_actions_h: f64,
) -> (f64, f64, f64) {
    let scroll_bottom = if is_typing {
        py + panel_h - PANEL_INPUT_HEIGHT - review_actions_h
    } else {
        py + panel_h
    };
    let bottom_pad = if is_typing {
        SCROLL_BOTTOM_PAD
    } else {
        PILL_BOTTOM_INSET + EXPANDED_PILL_HEIGHT + SCROLL_BOTTOM_PAD
    };
    ((scroll_bottom - py).max(0.0), bottom_pad, scroll_bottom)
}

#[allow(clippy::too_many_arguments)]
fn draw_transcript(
    gfx: &mut Gfx,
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

    gfx.save();
    gfx.clip_rect(area_x, area_y, area_w, area_h);

    // Everything drawn from here on scrolls, so its click regions have to be
    // checked against the visible band before they are handed to the input
    // layer. See the filter at the end of this function.
    let region_start = state.click_regions_staging.borrow().len();

    let scroll = state.scroll_offset.get();
    let mut y = area_y + top_pad - scroll;

    for (i, msg) in messages.iter().enumerate() {
        y = draw_message_separator(gfx, i, area_x, y, alpha);

        if let Some(ref stream) = *streaming {
            if stream.message_id == msg.id {
                y = draw_streaming_activity(gfx, stream, area_x, y, alpha);
            }
        }

        if msg.is_tool_result {
            y = draw_tool_result_line(gfx, msg, area_x, y, alpha);
        } else if let Some(ref content) = msg.content {
            y = draw_message_text(gfx, content, msg.is_error, area_x, y, area_w, alpha);
        } else {
            y = draw_thinking_text(gfx, area_x, y, alpha, state);
        }
    }

    for perm in permissions.iter() {
        y += 12.0;
        y = draw_permission_card(gfx, state, perm, area_x, y, area_w, alpha);
    }

    if review.is_some() {
        if !messages.is_empty() || !permissions.is_empty() {
            y += 12.0;
        }
        y = draw_review_text(gfx, state, area_x, y, area_w, alpha);
    }

    let total_height = y + scroll - area_y + bottom_pad;
    state.content_height.set(total_height);

    // Trim the click targets to the part of the panel still on screen. A
    // button the user cannot see must not take their click, and a button that
    // is half out must only answer on the half that shows.
    {
        let mut regions = state.click_regions_staging.borrow_mut();
        let scrolled = regions.split_off(region_start);
        regions.extend(scrolled.into_iter().filter_map(|mut region| {
            let (y, h) = rust_pill_shared::clip_span_to_band(region.y, region.h, area_y, area_h)?;
            region.y = y;
            region.h = h;
            Some(region)
        }));
    }

    gfx.restore();
}

fn draw_streaming_activity(
    gfx: &Gfx,
    streaming: &PillStreaming,
    x: f64,
    mut y: f64,
    alpha: f64,
) -> f64 {
    for tc in &streaming.tool_calls {
        let text = if tc.done {
            format!("Used {}", tc.name)
        } else {
            format!("Using {}…", tc.name)
        };
        gfx.draw_text_top_left(&text, x, y, 12.0, false, true, [1.0, 1.0, 1.0, 0.5 * alpha]);
        y += 16.0;
    }

    if !streaming.reasoning.is_empty() {
        let label = if streaming.is_streaming {
            "Thinking…"
        } else {
            "Thought process"
        };
        gfx.draw_text_top_left(label, x, y, 12.0, false, true, [1.0, 1.0, 1.0, 0.5 * alpha]);
        y += 16.0;
    }

    y
}

fn draw_thinking_text(gfx: &Gfx, x: f64, y: f64, alpha: f64, state: &PillState) -> f64 {
    let text = "Thinking";
    let (full_width, _) = gfx.measure_text(text, 14.0, false);

    let shimmer = state.shimmer_phase.get();
    let grad_center = shimmer * 4.0 - 1.0; // sweeps from -1 to 3

    // Per-character shimmer — each char gets its own alpha based on distance
    // from the shimmer center, matching the macOS pill
    let mut char_x = x;
    for ch in text.chars() {
        let ch_str = ch.to_string();
        let (ch_w, _) = gfx.measure_text(&ch_str, 14.0, false);
        let pos = if full_width > 0.0 {
            (char_x - x) / full_width
        } else {
            0.0
        };
        let dist = (pos - grad_center).abs();
        let ch_alpha = lerp(0.92, 0.34, (dist * 2.0).clamp(0.0, 1.0));

        gfx.draw_text_top_left(
            &ch_str,
            char_x,
            y,
            14.0,
            false,
            false,
            [1.0, 1.0, 1.0, ch_alpha * alpha],
        );
        char_x += ch_w;
    }

    y + 20.0
}

fn draw_permission_card(
    gfx: &Gfx,
    state: &PillState,
    perm: &PillPermission,
    x: f64,
    y: f64,
    w: f64,
    alpha: f64,
) -> f64 {
    let card_h = PERM_CARD_HEIGHT;

    gfx.fill_rounded_rect(x, y, w, card_h, 12.0, [1.0, 1.0, 1.0, 0.06 * alpha]);
    gfx.stroke_rounded_rect(
        x + 0.5,
        y + 0.5,
        w - 1.0,
        card_h - 1.0,
        11.5,
        [1.0, 1.0, 1.0, 0.12 * alpha],
        1.0,
    );

    let tool_label = perm.description.as_deref().unwrap_or(&perm.tool_name);
    gfx.draw_text_top_left(
        tool_label,
        x + 12.0,
        y + 6.0,
        12.0,
        true,
        false,
        [1.0, 1.0, 1.0, 0.82 * alpha],
    );

    if let Some(ref reason) = perm.reason {
        gfx.draw_text_top_left(
            reason,
            x + 12.0,
            y + 22.0,
            11.0,
            false,
            false,
            [1.0, 1.0, 1.0, 0.5 * alpha],
        );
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

        let hovered = is_mouse_over(state, btn_x, btn_y, btn_w, PERM_BUTTON_HEIGHT);
        let bg_alpha = if hovered { 0.18 } else { 0.08 };
        let border_alpha = if hovered { 0.25 } else { 0.15 };
        gfx.fill_rounded_rect(
            btn_x,
            btn_y,
            btn_w,
            PERM_BUTTON_HEIGHT,
            6.0,
            [1.0, 1.0, 1.0, bg_alpha * alpha],
        );
        gfx.stroke_rounded_rect(
            btn_x + 0.5,
            btn_y + 0.5,
            btn_w - 1.0,
            PERM_BUTTON_HEIGHT - 1.0,
            5.5,
            [1.0, 1.0, 1.0, border_alpha * alpha],
            1.0,
        );

        let text_a = if hovered { 1.0 } else { *text_alpha };
        gfx.draw_text_centered(
            label,
            btn_x,
            btn_y,
            btn_w,
            PERM_BUTTON_HEIGHT,
            11.0,
            false,
            [1.0, 1.0, 1.0, text_a * alpha],
        );

        let action = match 2 - i {
            0 => ClickAction::PermissionDeny(perm.id.clone()),
            1 => ClickAction::PermissionAllow(perm.id.clone()),
            _ => ClickAction::PermissionAlwaysAllow(perm.id.clone()),
        };
        state
            .click_regions_staging
            .borrow_mut()
            .push(ClickRegion::rect(
                btn_x,
                btn_y,
                btn_w,
                PERM_BUTTON_HEIGHT,
                action,
            ));

        btn_x -= PERM_BUTTON_GAP;
    }

    y + card_h
}

/// The transcript under review, drawn in the panel body like an assistant
/// message. The text comes from the entry, which is loaded with the transcript
/// when the review arrives, so what is shown here is exactly what will be
/// inserted, edits included. It scrolls with the rest of the panel, so there is
/// no cap on its length.
fn draw_review_text(gfx: &Gfx, state: &PillState, x: f64, y: f64, w: f64, alpha: f64) -> f64 {
    gfx.draw_text_top_left(
        "REVIEW TRANSCRIPT",
        x,
        y,
        11.0,
        true,
        false,
        [1.0, 1.0, 1.0, 0.5 * alpha],
    );

    let mut text_y = y + REVIEW_TITLE_HEIGHT;
    let text = state.entry_text.borrow();
    let (preview, _) = rust_pill_shared::bound_review_preview_text(&text);
    for line in wrap_text(gfx, preview.as_str(), w)
        .into_iter()
        .take(rust_pill_shared::MAX_REVIEW_PREVIEW_LINES)
    {
        gfx.draw_text_top_left(
            &line,
            x,
            text_y,
            14.0,
            false,
            false,
            [1.0, 1.0, 1.0, 0.92 * alpha],
        );
        text_y += REVIEW_LINE_HEIGHT;
    }

    text_y
}

/// The decisions the user can take on the transcript. Drawn as a fixed row
/// above the input bar, so a long transcript can scroll behind it without ever
/// taking the buttons with it.
#[allow(clippy::too_many_arguments)]
fn draw_review_actions(
    gfx: &Gfx,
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
    let btn_widths: Vec<f64> = buttons
        .iter()
        .map(|(label, _, _)| {
            let text_width = gfx.measure_text(label, 11.0, false).0;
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
        gfx.measure_text(s, 11.0, false).0
    });
    if !hint.is_empty() {
        gfx.draw_text_top_left(
            &hint,
            hint_x,
            y + (REVIEW_ACTIONS_HEIGHT - 14.0) / 2.0,
            11.0,
            false,
            false,
            [1.0, 1.0, 1.0, 0.45 * alpha],
        );
    }

    let btn_y = y + (REVIEW_ACTIONS_HEIGHT - PERM_BUTTON_HEIGHT) / 2.0;
    let mut btn_x = panel_x + panel_w - PANEL_CONTENT_SIDE_INSET;

    for ((label, action, text_alpha), btn_w) in buttons.into_iter().zip(btn_widths) {
        btn_x -= btn_w;

        let hovered = is_mouse_over(state, btn_x, btn_y, btn_w, PERM_BUTTON_HEIGHT);
        let bg_alpha = if hovered { 0.18 } else { 0.08 };
        let border_alpha = if hovered { 0.25 } else { 0.15 };
        gfx.fill_rounded_rect(
            btn_x,
            btn_y,
            btn_w,
            PERM_BUTTON_HEIGHT,
            6.0,
            [1.0, 1.0, 1.0, bg_alpha * alpha],
        );
        gfx.stroke_rounded_rect(
            btn_x + 0.5,
            btn_y + 0.5,
            btn_w - 1.0,
            PERM_BUTTON_HEIGHT - 1.0,
            5.5,
            [1.0, 1.0, 1.0, border_alpha * alpha],
            1.0,
        );

        let text_a = if hovered { 1.0 } else { text_alpha };
        gfx.draw_text_centered(
            label,
            btn_x,
            btn_y,
            btn_w,
            PERM_BUTTON_HEIGHT,
            11.0,
            false,
            [1.0, 1.0, 1.0, text_a * alpha],
        );

        state
            .click_regions_staging
            .borrow_mut()
            .push(ClickRegion::rect(
                btn_x,
                btn_y,
                btn_w,
                PERM_BUTTON_HEIGHT,
                action,
            ));

        btn_x -= PERM_BUTTON_GAP;
    }
}

fn draw_user_prompt_preview(
    gfx: &Gfx,
    panel_x: f64,
    panel_y: f64,
    panel_w: f64,
    prompt: &str,
    alpha: f64,
) {
    let max_w = panel_w * 0.5;
    let mut display = prompt.to_string();
    loop {
        let (tw, _) = gfx.measure_text(&display, 14.0, false);
        if tw <= max_w || display.len() < 4 {
            break;
        }
        display.truncate(display.len() - 4);
        display.push('…');
    }

    let (tw, th) = gfx.measure_text(&display, 14.0, false);
    let tx = panel_x + panel_w - PANEL_HEADER_OFFSET_RIGHT - tw;
    let ty = panel_y + PANEL_HEADER_OFFSET_TOP + (HEADER_BUTTON_SIZE - th) / 2.0;
    gfx.draw_text_top_left(
        &display,
        tx,
        ty,
        14.0,
        false,
        false,
        [1.0, 1.0, 1.0, 0.5 * alpha],
    );
}

#[derive(Debug, Clone, Copy)]
enum ButtonIcon {
    Close,
    OpenInNew,
}

fn draw_panel_button(
    gfx: &Gfx,
    x: f64,
    y: f64,
    size: f64,
    alpha: f64,
    icon: ButtonIcon,
    hovered: bool,
) {
    let bg_alpha = if hovered { 0.16 } else { 0.06 };
    gfx.fill_rounded_rect(
        x,
        y,
        size,
        size,
        size / 4.0,
        [1.0, 1.0, 1.0, bg_alpha * alpha],
    );

    let cx = x + size / 2.0;
    let cy = y + size / 2.0;
    let ca = [1.0, 1.0, 1.0, 0.82 * alpha];

    match icon {
        ButtonIcon::Close => {
            // Thicker, bolder X like macOS xmark
            let s = 4.5;
            gfx.draw_line(cx - s, cy - s, cx + s, cy + s, ca, 1.8);
            gfx.draw_line(cx + s, cy - s, cx - s, cy + s, ca, 1.8);
        }
        ButtonIcon::OpenInNew => {
            // Arrow going up-right out of a rounded rect (like arrow.up.forward.app)
            let s = 4.5;
            // Diagonal arrow
            gfx.draw_line(cx - 1.0, cy + 1.0, cx + s, cy - s, ca, 1.5);
            // Arrowhead
            gfx.draw_line(cx + s - 3.5, cy - s, cx + s, cy - s, ca, 1.5);
            gfx.draw_line(cx + s, cy - s, cx + s, cy - s + 3.5, ca, 1.5);
            // Rounded rect base
            gfx.draw_line(cx - s, cy - 1.5, cx - s, cy + s, ca, 1.3);
            gfx.draw_line(cx - s, cy + s, cx + 1.5, cy + s, ca, 1.3);
        }
    }
}

/// Draws the keyboard/voice toggle button next to the pill while the
/// assistant's keyboard button spring is active.
fn draw_keyboard_button(gfx: &mut Gfx, state: &PillState, ww: f64, wh: f64) {
    let kb_t = state.kb_button_t.get();
    if kb_t < 0.01 {
        return;
    }

    let (_, pill_y, _, _) = pill_position(state, ww, wh);
    let pill_center_x = ww / 2.0;

    let target_x = pill_center_x + EXPANDED_PILL_WIDTH / 2.0 + KB_BUTTON_GAP;
    let hidden_x = pill_center_x - KB_BUTTON_SIZE / 2.0;
    let btn_x = lerp(hidden_x, target_x, kb_t);
    let btn_y = pill_y + (EXPANDED_PILL_HEIGHT - KB_BUTTON_SIZE) / 2.0;
    let scale = lerp(0.5, 1.0, kb_t);
    let alpha = kb_t;

    gfx.save();
    gfx.translate(btn_x + KB_BUTTON_SIZE / 2.0, btn_y + KB_BUTTON_SIZE / 2.0);
    gfx.scale(scale, scale);
    gfx.translate(-(KB_BUTTON_SIZE / 2.0), -(KB_BUTTON_SIZE / 2.0));

    let kb_hovered = is_mouse_over(state, btn_x, btn_y, KB_BUTTON_SIZE, KB_BUTTON_SIZE);
    let kb_bg = if kb_hovered { 1.0 } else { 0.92 };
    let kb_border = if kb_hovered { 0.5 } else { BORDER_ALPHA };
    gfx.fill_circle(
        KB_BUTTON_SIZE / 2.0,
        KB_BUTTON_SIZE / 2.0,
        KB_BUTTON_SIZE / 2.0,
        [0.0, 0.0, 0.0, kb_bg * alpha],
    );
    gfx.stroke_circle(
        KB_BUTTON_SIZE / 2.0,
        KB_BUTTON_SIZE / 2.0,
        KB_BUTTON_SIZE / 2.0 - 0.5,
        [1.0, 1.0, 1.0, kb_border * alpha],
        1.0,
    );

    let cx = KB_BUTTON_SIZE / 2.0;
    let cy = KB_BUTTON_SIZE / 2.0;
    let kw = 12.0;
    let kh = 8.0;
    let kx = cx - kw / 2.0;
    let ky = cy - kh / 2.0;

    let ka = [1.0, 1.0, 1.0, 0.7 * alpha];
    gfx.stroke_rounded_rect(kx, ky, kw, kh, 2.0, ka, 1.0);

    // Row 1: three key rectangles
    for d in 0..3 {
        let key_x = kx + 2.0 + d as f64 * 3.2;
        gfx.fill_rounded_rect(key_x, ky + 1.8, 2.0, 1.6, 0.4, ka);
    }
    // Row 2: two key rectangles
    for d in 0..2 {
        let key_x = kx + 3.5 + d as f64 * 3.2;
        gfx.fill_rounded_rect(key_x, ky + 4.6, 2.0, 1.6, 0.4, ka);
    }

    gfx.restore();

    if kb_t > 0.5 {
        state
            .click_regions_staging
            .borrow_mut()
            .push(ClickRegion::rect(
                btn_x,
                btn_y,
                KB_BUTTON_SIZE,
                KB_BUTTON_SIZE,
                ClickAction::KeyboardButton,
            ));
    }
}

/// Draws the dimmed pause bar that replaces the waveform while paused,
/// crossfading in with `fade`.
#[allow(clippy::too_many_arguments)]
fn draw_paused(
    gfx: &mut Gfx,
    rx: f64,
    ry: f64,
    pill_w: f64,
    pill_h: f64,
    expand_t: f64,
    fade: f64,
    state: &PillState,
) {
    // Same loading bar as the loading phase, but static/dimmed to convey "held".
    gfx.save();
    gfx.clip_rounded_rect(
        rx,
        ry,
        pill_w,
        pill_h,
        pill_radius(pill_w, pill_h, state.inflate_t.get()),
    );

    let bar_h = 2.0;
    let bar_y = ry + (pill_h - bar_h) / 2.0;
    let pad = pill_h * 0.1;
    let track_x = rx + pad;
    let track_w = pill_w - pad * 2.0;

    // Dimmed track line
    gfx.fill_rect(
        track_x,
        bar_y,
        track_w,
        bar_h,
        [1.0, 1.0, 1.0, 0.1 * expand_t * fade],
    );

    // Static indicator bar centered — same width as loading bar but dimmed
    let indicator_w = track_w * LOADING_BAR_WIDTH_FRAC;
    let ind_x = track_x + (track_w - indicator_w) / 2.0;
    gfx.fill_rect(
        ind_x,
        bar_y,
        indicator_w,
        bar_h,
        [1.0, 1.0, 1.0, 0.45 * expand_t * fade],
    );

    gfx.restore();
}

fn draw_cancel_button(gfx: &Gfx, state: &PillState, ww: f64, wh: f64) {
    let t = state.cancel_t.get();
    if t < 0.01 {
        return;
    }

    let (pill_x, pill_y, pill_w, pill_h) = pill_position(state, ww, wh);
    let phase = state.phase.get();
    let scale = 0.5 + 0.5 * t;
    let r = ((CANCEL_BUTTON_SIZE - 2.0) / 2.0) * scale;

    // Pause / resume on the LEFT side, fully clear of the pill body.
    let (pause_x, pause_y) =
        rust_pill_shared::controls::pause_origin(pill_x, pill_y, pill_h, CANCEL_BUTTON_SIZE);
    let pause_cx = pause_x + CANCEL_BUTTON_SIZE / 2.0;
    let pause_cy = pause_y + CANCEL_BUTTON_SIZE / 2.0;
    let pause_hovered = is_mouse_over(
        state,
        pause_x,
        pause_y,
        CANCEL_BUTTON_SIZE,
        CANCEL_BUTTON_SIZE,
    );
    let pause_brightness = if pause_hovered { 0.72 } else { 0.52 };
    gfx.fill_circle(
        pause_cx,
        pause_cy,
        r,
        [pause_brightness, pause_brightness, pause_brightness, t],
    );

    if phase == Phase::Paused {
        // Resume: small play triangle via lines
        let s = 4.0 * scale;
        let col = [1.0, 1.0, 1.0, t];
        gfx.draw_line(
            pause_cx - s * 0.35,
            pause_cy - s,
            pause_cx + s * 0.75,
            pause_cy,
            col,
            1.8,
        );
        gfx.draw_line(
            pause_cx + s * 0.75,
            pause_cy,
            pause_cx - s * 0.35,
            pause_cy + s,
            col,
            1.8,
        );
        gfx.draw_line(
            pause_cx - s * 0.35,
            pause_cy - s,
            pause_cx - s * 0.35,
            pause_cy + s,
            col,
            1.8,
        );
    } else {
        // Pause: two bars, sized as a proportion of the control so the glyph
        // stays balanced (previously the bars read as a thin, wide-set pair).
        let bw = CANCEL_BUTTON_SIZE * 0.13 * scale;
        let bh = CANCEL_BUTTON_SIZE * 0.42 * scale;
        // Centre-to-centre distance; keeps a bar-width gutter between the bars.
        let offset = bw;
        gfx.fill_rounded_rect(
            pause_cx - offset - bw / 2.0,
            pause_cy - bh / 2.0,
            bw,
            bh,
            bw / 2.0,
            [1.0, 1.0, 1.0, t],
        );
        gfx.fill_rounded_rect(
            pause_cx + offset - bw / 2.0,
            pause_cy - bh / 2.0,
            bw,
            bh,
            bw / 2.0,
            [1.0, 1.0, 1.0, t],
        );
    }

    // Cancel (X) on the RIGHT side, fully clear of the pill body.
    let (btn_x, btn_y) = rust_pill_shared::controls::cancel_origin(
        pill_x,
        pill_y,
        pill_w,
        pill_h,
        CANCEL_BUTTON_SIZE,
    );
    let cx = btn_x + CANCEL_BUTTON_SIZE / 2.0;
    let cy = btn_y + CANCEL_BUTTON_SIZE / 2.0;
    let cancel_hovered = is_mouse_over(state, btn_x, btn_y, CANCEL_BUTTON_SIZE, CANCEL_BUTTON_SIZE);
    let cancel_brightness = if cancel_hovered { 0.6 } else { 0.46 };
    gfx.fill_circle(
        cx,
        cy,
        r,
        [cancel_brightness, cancel_brightness, cancel_brightness, t],
    );
    let s = 3.0 * scale;
    gfx.draw_line(cx - s, cy - s, cx + s, cy + s, [1.0, 1.0, 1.0, t], 1.8);
    gfx.draw_line(cx + s, cy - s, cx - s, cy + s, [1.0, 1.0, 1.0, t], 1.8);

    if t > 0.5 {
        let pause_action = if phase == Phase::Paused {
            ClickAction::ResumeDictation
        } else {
            ClickAction::PauseDictation
        };
        state
            .click_regions_staging
            .borrow_mut()
            .push(ClickRegion::rect(
                pause_x,
                pause_y,
                CANCEL_BUTTON_SIZE,
                CANCEL_BUTTON_SIZE,
                pause_action,
            ));
        state
            .click_regions_staging
            .borrow_mut()
            .push(ClickRegion::rect(
                btn_x,
                btn_y,
                CANCEL_BUTTON_SIZE,
                CANCEL_BUTTON_SIZE,
                ClickAction::CancelDictation,
            ));
    }
}

fn draw_wrench_icon(gfx: &Gfx, x: f64, y: f64, size: f64, alpha: f64) {
    let ca = [1.0, 1.0, 1.0, alpha];
    let cx = x + size / 2.0;
    let cy = y + size / 2.0;
    // Wrench: circle head + angled handle
    let r = size * 0.28;
    gfx.stroke_circle(cx - r * 0.3, cy - r * 0.3, r, ca, 1.2);
    gfx.draw_line(
        cx + r * 0.3,
        cy + r * 0.3,
        cx + size * 0.42,
        cy + size * 0.42,
        ca,
        1.2,
    );
}

// ── Text wrapping ─────────────────────────────────────────────────

fn wrap_text(gfx: &Gfx, text: &str, max_width: f64) -> Vec<String> {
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
            let (tw, _) = gfx.measure_text(&test, 14.0, false);
            if tw > max_width && !current_line.is_empty() {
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

fn is_mouse_over(state: &PillState, x: f64, y: f64, w: f64, h: f64) -> bool {
    let mx = state.mouse_x.get();
    let my = state.mouse_y.get();
    mx >= x && mx <= x + w && my >= y && my <= y + h
}

fn lerp(a: f64, b: f64, t: f64) -> f64 {
    a + (b - a) * t
}

// ── Long-press outline progress indicator ──────────────────────────

/// Draws the long-press progress ring around the pill, kept at full
/// completion while dragging so the outline reads as a drag affordance.
/// Opacity is owned by the ring state (pinned while held, eased out after
/// release), never by the press-progress ramp.
/// Direct2D adapter for the shared ring painter.
///
/// D2D has no cheap per-frame path object for a single-colour stroke, so the
/// shared painter's `begin_stroke`/`move_to`/`line_to`/`stroke` calls are
/// accumulated into a polyline and drawn in one `DrawGeometry` per stroke.
struct D2DRing<'a> {
    gfx: &'a Gfx,
    rgba: [f64; 4],
    width: f64,
    /// Borrowed from the pill state so the path reuses one allocation.
    path: std::cell::RefMut<'a, Vec<(f64, f64, f64)>>,
}

impl<'a> D2DRing<'a> {
    fn new(gfx: &'a Gfx, path: std::cell::RefMut<'a, Vec<(f64, f64, f64)>>) -> Self {
        Self {
            gfx,
            rgba: [0.0; 4],
            width: 0.0,
            path,
        }
    }
}

impl rust_pill_shared::RingPainter for D2DRing<'_> {
    fn set_round_caps(&mut self) {
        // Every Windows line draw already uses `round_stroke_style`, which is
        // round-capped, so there is no per-stroke state to set.
    }

    fn begin_stroke(&mut self, rgba: [f64; 4], width: f64) {
        self.rgba = rgba;
        self.width = width;
        self.path.clear();
    }

    fn move_to(&mut self, x: f64, y: f64) {
        self.path.push((x, y, 0.0));
    }

    fn line_to(&mut self, x: f64, y: f64) {
        self.path.push((x, y, 0.0));
    }

    fn stroke(&mut self) {
        self.gfx.stroke_polyline(&self.path, self.rgba, self.width);
    }

    fn fill_circle(&mut self, cx: f64, cy: f64, radius: f64, rgba: [f64; 4]) {
        self.gfx.fill_circle(cx, cy, radius, rgba);
    }

    fn shaded_segments<I: Iterator<Item = rust_pill_shared::RingSegment>>(&mut self, segments: I) {
        // The backend strokes the shared segment type directly, so the ring's
        // per-frame segments reach the rasteriser without a copy.
        self.gfx.draw_line_shaded(segments);
    }
}

fn draw_long_press_ring(
    gfx: &Gfx,
    state: &PillState,
    ww: f64,
    wh: f64,
    body: Option<&rust_pill_shared::boundary::BodyPlan>,
) {
    let (x, y, w, h) = pill_position(state, ww, wh);
    let pill = rust_pill_shared::PillRect::new(x, y, w, h);
    let mut painter = D2DRing::new(gfx, state.path_scratch.borrow_mut());
    if let Some(body) = body {
        rust_pill_shared::paint_ring_frame_on_body(
            &mut painter,
            state,
            pill,
            body,
            LONG_PRESS_OUTLINE_COLOR,
        );
    } else {
        rust_pill_shared::paint_ring_frame(&mut painter, state, pill, LONG_PRESS_OUTLINE_COLOR);
    }
}

#[cfg(test)]
mod flash_action_glyph_tests {
    // Which glyph an action id picks, and the width rule that makes an icon
    // button square, are `rust_pill_shared`'s to prove -- `draw_flash_action`
    // reads them from there. What is left to this crate is the vertex shift
    // `stroke_polyline` needs, which only this draw site has.
    #[test]
    fn the_offset_glyph_points_land_on_the_button_centre() {
        let points = super::offset_points(&[(0.0, 0.0), (2.0, -2.0)], 100.0, 50.0);
        assert_eq!(points, vec![(100.0, 50.0, 1.0), (102.0, 48.0, 1.0)]);
    }
}

#[cfg(test)]
mod selector_geometry_tests {
    use super::*;

    #[test]
    fn selector_keeps_its_gap_from_the_live_pill_on_both_sides() {
        for pill in [(150.0, 100.0, 60.0, 12.0), (120.0, 80.0, 120.0, 40.0)] {
            let (above_x, above_y) = tooltip_rendered_origin(pill, 0.0, 1.0);
            let (below_x, below_y) = tooltip_rendered_origin(pill, 1.0, 1.0);
            assert_eq!(above_y + TOOLTIP_HEIGHT + TOOLTIP_GAP, pill.1);
            assert_eq!(below_y, pill.1 + pill.3 + TOOLTIP_GAP);
            assert_eq!(above_x + TOOLTIP_FIXED_WIDTH / 2.0, pill.0 + pill.2 / 2.0);
            assert_eq!(above_x, below_x);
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
