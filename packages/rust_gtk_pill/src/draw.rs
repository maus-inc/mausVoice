use std::f64::consts::PI;

use gtk::cairo;

use crate::ipc::{Phase, PillMessage, PillPermission, PillStreaming};

use crate::constants::*;
use crate::state::{ClickAction, ClickRegion, PillState, RocketPhase};
use rust_pill_shared::flash_banner::{flash_action_metrics, BannerButton, BannerRect};
use rust_pill_shared::interaction::permission_button;
use rust_pill_shared::stage_label::{self, LabelMetrics, StageLabel, StageSlot};
use rust_pill_shared::{DRAG_INFLATE_SCALE, LONG_PRESS_OUTLINE_COLOR};

// Cairo retains paint errors on the context; the draw callback reports them.
// Saved-state boundaries abort on failure rather than applying unmatched transforms.
pub(crate) fn draw_all(cr: &cairo::Context, state: &PillState) {
    cr.set_operator(cairo::Operator::Source);
    cr.set_source_rgba(0.0, 0.0, 0.0, 0.0);
    let _ = cr.paint();
    cr.set_operator(cairo::Operator::Over);

    state.click_regions_staging.borrow_mut().clear();
    state.presented_owner.borrow_mut().stage();

    let ww = state.draw_width.get();
    let wh = state.draw_height.get();
    let (ox, oy) = state.content_offset();

    if cr.save().is_err() {
        return;
    }
    cr.translate(ox, oy);

    if state.assistant_active.get() || state.panel_open_t.get() > 0.01 {
        draw_assistant_panel(cr, state, ww, wh);
    } else if state.flash_t.get() < 0.01 {
        draw_tooltip(cr, state, ww, wh);
    }

    if !state.assistant_active.get() && state.flame_active.get() {
        draw_flame(cr, state, ww, wh);
    }

    // The body is painted with no transform at all, because it is the one surface
    // that already carries the crossing scale: `PillTransform::body_rect` applies
    // `crossing_x`/`crossing_y` about the laid-out centre itself. Pushing the
    // crossing transform here as well multiplied the seam squish in twice, so a
    // pill crossing a display seam over-deformed and its painted bounds disagreed
    // with `body_rect`. Hit testing separately retains the layout footprint.
    draw_pill(cr, state, ww, wh);

    if state.flash_blue_active.get() {
        let frame = rust_pill_shared::boundary::frame_for(
            state,
            pill_position(state, ww, wh),
            state.expand_t.get(),
        );
        if let Some((_, plan)) = frame.filter(|(transform, _)| transform.requires_contour_overlay())
        {
            draw_flash_blue(cr, state, ww, wh, Some(&plan.outline));
        } else {
            paint_pill_attached(cr, state, ww, wh, |cr| {
                draw_flash_blue(cr, state, ww, wh, None);
            });
        }
    }

    if state.assistant_active.get() {
        draw_keyboard_button(cr, state, ww, wh);
    }

    if !state.assistant_active.get() {
        if !state.fireworks_rockets.borrow().is_empty() {
            draw_fireworks(cr, state, ww, wh);
        }

        if state.flash_t.get() > 0.01 {
            draw_flash_message(cr, state, ww, wh);
        }

        if state.transcript_opacity.get() > 0.001 {
            draw_broadcast_transcript(cr, state, ww, wh);
        }

        draw_cancel_button(cr, state, ww, wh);
        draw_pause_resume_button(cr, state, ww, wh);
    }

    // Long-press and locate outline. The ring alpha stays pinned for the whole
    // hold and eases out after release, so the outline survives the press→drag
    // hand-off and never vanishes under an inflated pill. It draws with the
    // assistant panel open too, because a locate replay answers "where is the
    // pill" and the long-press ring is the only feedback for a hold that arms a
    // drag, which the panel does not disable.
    if state.ring.alpha() > 0.0 || rust_pill_shared::pulse_is_running(state.ring.arm_pulse()) {
        let frame = rust_pill_shared::boundary::frame_for(
            state,
            pill_position(state, ww, wh),
            state.expand_t.get(),
        );
        if let Some((_, plan)) = frame.filter(|(transform, _)| transform.requires_contour_overlay())
        {
            draw_long_press_ring(cr, state, ww, wh, Some(&plan));
        } else {
            paint_pill_attached(cr, state, ww, wh, |cr| {
                draw_long_press_ring(cr, state, ww, wh, None);
            });
        }
    }

    cr.restore().ok();
}

/// Computes the pill's animated position and size within the window.
///
/// `expand_t` drives the collapsed↔expanded size, `inflate_t` adds the
/// drag-inflation overshoot, and non-X11 backends translate the draw position
/// by the drag offset (X11 moves the real toplevel instead).
pub(crate) fn pill_position(state: &PillState, ww: f64, wh: f64) -> (f64, f64, f64, f64) {
    let inflate = state.inflate_t.get();
    // The press clock is the pointer's, so the dip eases the release back.
    let dip = state.press_feedback.dip(inflate);
    pill_position_scaled(state, ww, wh, inflate, dip)
}

/// Where the pill sits for the purposes of *hit testing*: the drawn geometry without
/// the press dip.
///
/// The dip is anticipation -- the pill gives 3% for about 70ms on a press so the
/// contact registers physically -- and it shrinks the rectangle `pill_position`
/// returns. That rectangle is not only painted: `input.rs` uses it for `is_on_pill_at`
/// and for the X11/Wayland input shape, so the dip also shrank the area that accepts a
/// click. 3% off the 32px short axis is about a pixel a side, which is exactly the
/// margin a release near the edge has: outside the shape the compositor routed the
/// click through, the release is not a pill click at all.
///
/// Hit testing wants the pill as the user thinks of it, which does not anticipate. The
/// dip is paint-only: it starts under the cursor, so the pixels it gives up are ones the
/// pointer is already on.
pub(crate) fn pill_hit_box(state: &PillState, ww: f64, wh: f64) -> (f64, f64, f64, f64) {
    let inflate = state.inflate_t.get();
    pill_position_scaled(state, ww, wh, inflate, 0.0)
}

/// Where the pill sits once the hand is off it: no grab inflate and no press
/// dip.
///
/// The geometry that decides the edge floor and the resting line has to describe
/// the pill the user leaves behind, not the one they are holding. A dumped grab
/// inflates the pill by [`DRAG_INFLATE_SCALE`], which moves its left edge outward
/// by half the growth while the toplevel stays where it was; measuring the drop
/// against the inflated footprint therefore parks the pill a dozen pixels further
/// out than the line it is supposed to land on, and the pill then visibly jumps
/// inward as the inflate decays.
pub(crate) fn pill_position_at_rest(state: &PillState, ww: f64, wh: f64) -> (f64, f64, f64, f64) {
    pill_position_scaled(state, ww, wh, 0.0, 0.0)
}

/// The pill's drawn size, given how far the expand spring has travelled and how much
/// of the press dip is showing.
///
/// Inflate scales BOTH axes about the pill's centre. An additive pixel amount grows the
/// small height disproportionately (reading as "only got taller"), and anchoring to the
/// bottom edge grows the pill upward-only; scaling about the centre preserves the
/// squircle's proportions and grows it diagonally, the way a physical pill would.
///
/// The press dip is the anticipation give: the pill shrinks 3% for about 70ms before it
/// inflates, so the press registers physically, and the term is suppressed as soon as
/// the inflate spring takes over. It is applied here, in the *painted* extent, and
/// deliberately not in [`pill_hit_box`]: a dip that also shrank the clickable rectangle
/// would reject a release near the edge.
fn pill_extent(expand_t: f64, inflate: f64, dip: f64) -> (f64, f64) {
    let base_w = lerp(MIN_PILL_WIDTH, EXPANDED_PILL_WIDTH, expand_t);
    let base_h = lerp(MIN_PILL_HEIGHT, EXPANDED_PILL_HEIGHT, expand_t);
    let scale = (1.0 + inflate * DRAG_INFLATE_SCALE) * (1.0 - dip);
    (base_w * scale, base_h * scale)
}

fn pill_position_scaled(
    state: &PillState,
    ww: f64,
    wh: f64,
    inflate: f64,
    dip: f64,
) -> (f64, f64, f64, f64) {
    let (pill_w, pill_h) = pill_extent(state.expand_t.get(), inflate, dip);
    let base_w = lerp(MIN_PILL_WIDTH, EXPANDED_PILL_WIDTH, state.expand_t.get());
    let base_h = lerp(MIN_PILL_HEIGHT, EXPANDED_PILL_HEIGHT, state.expand_t.get());

    let base_x = (ww - base_w) / 2.0;
    let base_y = if state.assistant_active.get() || state.panel_open_t.get() > 0.01 {
        let panel_bottom = wh - PANEL_BOTTOM_MARGIN;
        panel_bottom - PILL_BOTTOM_INSET - base_h
    } else {
        // Anchor to bottom: pill grows upward from a fixed bottom edge
        let bottom_offset = 6.0;
        wh - bottom_offset - base_h
    };

    let mut pill_x = base_x + base_w / 2.0 - pill_w / 2.0;
    let mut pill_y = base_y + base_h / 2.0 - pill_h / 2.0;

    // On Wayland backends the pill draws inside a full-window canvas, so a
    // drag translates the draw position. X11 moves the real toplevel instead.
    // Apply the offset both while dragging and after release (persisted drop position).
    if state.backend.get() != crate::pill::Backend::X11 {
        pill_x += state.drag_draw_offset_x.get();
        pill_y += state.drag_draw_offset_y.get();
    }

    (pill_x, pill_y, pill_w, pill_h)
}

/// Corner radius for the pill at its *current* size.
///
/// The cap scales with the drag-inflate amount so the corners stay true
/// semicircles while the pill grows: a fixed 16px cap made an inflated pill
/// read as a rounded rectangle ("button"). At rest (`inflate = 0`) this is
/// exactly the previous `EXPANDED_RADIUS` clamp, so the idle and expanded
/// looks are unchanged.
pub(crate) fn pill_radius(pill_w: f64, pill_h: f64, inflate: f64) -> f64 {
    let cap = EXPANDED_RADIUS * (1.0 + inflate * DRAG_INFLATE_SCALE);
    (pill_w.min(pill_h) * 0.5).min(cap)
}

/// Map a legacy rounded overlay to the body box in resting frames.
///
/// Deformed and seam-crossing frames use the contour-aware path instead: an affine
/// map cannot reproduce their actual rounded or dented silhouette. Never wrap the
/// body or the contour-aware path here, because their geometry already contains the
/// deformation.
fn paint_pill_attached(
    cr: &cairo::Context,
    state: &PillState,
    ww: f64,
    wh: f64,
    paint: impl FnOnce(&cairo::Context),
) {
    // No frame to follow -- nothing is deforming. The laid-out rectangle is the only
    // honest answer left.
    let (rx, ry, pill_w, pill_h) = pill_position(state, ww, wh);
    let Some((_, _, frame)) = rust_pill_shared::boundary::body_paint_for(
        state,
        (rx, ry, pill_w, pill_h),
        state.expand_t.get(),
    ) else {
        paint(cr);
        return;
    };
    let Some(follow) =
        rust_pill_shared::boundary::body_follow((rx, ry, pill_w, pill_h), frame.body)
    else {
        paint(cr);
        return;
    };
    cr.save().ok();
    cr.translate(
        follow.laid_centre.0 + follow.shift.0,
        follow.laid_centre.1 + follow.shift.1,
    );
    cr.scale(follow.scale.0, follow.scale.1);
    cr.translate(-follow.laid_centre.0, -follow.laid_centre.1);
    paint(cr);
    cr.restore().ok();
}

rust_pill_shared::impl_body_renderer!(crate::state::PillState, pill_paint_transform);

/// Renders the pill body and its current content (waveform, paused bar,
/// loading, transcript, controls) and registers the pill's click region.
fn draw_pill(cr: &cairo::Context, state: &PillState, ww: f64, wh: f64) {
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

    paint_glass_body(cr, &plan.outline, (bx, by, bw, bh), fill, state);

    // The outline is the same silhouette inset by half a pixel, so a deformed pill
    // does not get a border of uneven thickness where the dent is deepest. The ring
    // and the border both walk the contour rather than a rounded rectangle: a shape
    // that gives way with a rectangular border drawn over it reads as a rectangle
    // moving inside a rectangle.
    // Everything inside the pill follows the dented body, not the laid-out rect.
    // Painting the content into `rx..rx+pill_w` while the body had moved would spill
    // the waveform, the gradient and the loading dots outside their own outline --
    // visible as a sliver of content hanging past the pressed edge.
    let beta = plan.radius;
    // The interior is clipped to the *contour*, not to a rounded rectangle of the
    // content box. On a diagonal lean the two disagree: the sheared outline bows away
    // from the box, so a 120x32 pill at lean (0.5, -0.5) has rounded-rectangle corner
    // points about 1.77px outside its own silhouette. Every interior pass below -- the
    // gradient especially, which is a full-height rectangle -- would paint there, and
    // the result is a dark sliver of "inside" ink outside the body. `plan.outline` is
    // the shape the fill and border already use, so clipping to it makes the interior
    // and the body the same shape by construction rather than by matching two
    // approximations. The separate locate ring and cancel flash stay outside this clip:
    // they are overlays, not interior.
    cr.save().ok();
    trace_contour(cr, &plan.outline);
    cr.clip();
    match state.phase.get() {
        Phase::Recording | Phase::Paused if expand_t > 0.1 => {
            // Crossfade the live waveform into the paused bar. `pause_t` is
            // spring-driven so a pause/resume settles instead of hard-cutting.
            let pause_t = state.pause_t.get();
            if pause_t < 0.999 {
                draw_waveform(cr, bx, by, bw, bh, expand_t, 1.0 - pause_t, state);
            }
            if pause_t > 0.001 {
                draw_paused_bar(cr, bx, by, bw, bh, beta, expand_t, pause_t);
            }
            draw_edge_gradient(cr, bx, by, bw, bh, beta, expand_t);
        }
        Phase::Loading if expand_t > 0.1 => {
            draw_loading(cr, bx, by, bw, bh, beta, expand_t, state);
        }
        Phase::Idle if expand_t > 0.5 && (state.hovered.get() || state.assistant_active.get()) => {
            draw_idle_label(cr, bx, by, bw, bh, expand_t, state);
        }
        _ => {}
    }
    cr.restore().ok();

    // The outline and the contact ring are painted *after* the interior, which is what
    // macOS has always done. Before it, the 0.9-alpha edge gradient the recording, pause
    // and loading paths lay over the outer 18% dimmed the very cue those paths exist to
    // show -- including under reduced motion, where the contact ring is the only
    // feedback the press gets. The body fill stays before the content, because the
    // content is painted into it.
    //
    // The outline follows the silhouette inset by half a pixel, so the border is an
    // even thickness on a dented pill instead of a rounded rectangle drawn over a
    // shape that gives way.
    paint_glass_border(cr, &plan.outline, by, bh, transform.border_lift());

    // The ring's stroke width is constant and its *alpha* carries the depth. A
    // width that grew with the contact made the ring read as a second border
    // appearing from nowhere, and the pill's own outline is 1px, so a 1.5px ring
    // at full contact was half again as heavy as the shape it sits inside.
    let ring_alpha = transform.contact_ring_alpha();
    if ring_alpha > 0.0 {
        let ring = rust_pill_shared::boundary::WINDOW_CONTACT_RING_PX;
        let ring_outline = inset_outline(&plan.outline, ring / 2.0 + 1.0);
        trace_contour(cr, &ring_outline);
        cr.set_source_rgba(1.0, 1.0, 1.0, ring_alpha);
        cr.set_line_width(ring);
        let _ = cr.stroke();
    }

    draw_cancel_flash(cr, bx, by, bw, bh, state);

    // Boundary deformation is paint-only. Keep the same undipped layout
    // rectangle used by the native input shape and by click dispatch.
    let (body_x, body_y, body_w, body_h) = pill_hit_box(state, ww, wh);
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

/// Interaction strength for the material, `0.0` at rest and `1.0` at full contact.
///
/// This reads the drag inflate only. The long-press ring is painted as its own
/// layer over a body that is already on screen, so a body that also answered the
/// ring would make that layer impossible to compare against the frame it is
/// drawn on.
fn glass_energy(state: &PillState) -> f64 {
    let inflate = state.inflate_t.get();
    if inflate.is_finite() {
        inflate.clamp(0.0, 1.0)
    } else {
        0.0
    }
}

/// Paints the glass body: shadow, tint, lensing band and interior glow.
///
/// The three layers are painted in the order light behaves. The shadow sits
/// outside the silhouette and lands first. The tint and the lensing band are
/// clipped to the contour so a dented pill lenses along its own edge instead of
/// a rounded rectangle of the laid-out box. The glow paints last, inside the
/// same clip, so it never spills past the material.
fn paint_glass_body(
    cr: &cairo::Context,
    outline: &rust_pill_shared::contour::Contour,
    body: (f64, f64, f64, f64),
    fill: [f64; 4],
    state: &PillState,
) {
    let (bx, by, bw, bh) = body;
    let glass = rust_pill_shared::glass::GlassMaterial::new(bh, fill[3], glass_energy(state), 1.0);
    if !glass.is_visible() {
        return;
    }
    paint_glass_shadow(cr, outline, &glass);

    cr.save().ok();
    trace_contour(cr, outline);
    cr.clip();

    let tint = cairo::LinearGradient::new(bx, by, bx, by + bh);
    tint.add_color_stop_rgba(0.0, fill[0], fill[1], fill[2], glass.tint_top);
    tint.add_color_stop_rgba(1.0, fill[0], fill[1], fill[2], glass.tint_bottom);
    cr.set_source(&tint).ok();
    cr.paint().ok();

    if glass.sheen_top > 0.0 {
        let sheen = cairo::LinearGradient::new(bx, by, bx, by + bh * glass.sheen_height);
        sheen.add_color_stop_rgba(0.0, 1.0, 1.0, 1.0, glass.sheen_top);
        sheen.add_color_stop_rgba(1.0, 1.0, 1.0, 1.0, 0.0);
        cr.set_source(&sheen).ok();
        cr.paint().ok();
    }

    if glass.rim_top > 0.0 {
        let rim = outline.inset(glass.rim_px * 0.5);
        let band = cairo::LinearGradient::new(bx, by, bx, by + bh);
        band.add_color_stop_rgba(0.0, 1.0, 1.0, 1.0, glass.rim_top);
        band.add_color_stop_rgba(0.55, 1.0, 1.0, 1.0, glass.rim_bottom);
        band.add_color_stop_rgba(1.0, 1.0, 1.0, 1.0, glass.rim_bottom);
        trace_contour(cr, &rim);
        cr.set_source(&band).ok();
        cr.set_line_width(glass.rim_px);
        cr.stroke().ok();
    }

    if glass.glow > 0.0 {
        let cx = bx + bw * 0.5;
        let cy = by + bh * 0.55;
        let radius = (bw * 0.6).max(bh);
        let glow = cairo::RadialGradient::new(cx, cy, 0.0, cx, cy, radius);
        glow.add_color_stop_rgba(0.0, 1.0, 1.0, 1.0, glass.glow);
        glow.add_color_stop_rgba(1.0, 1.0, 1.0, 1.0, 0.0);
        cr.set_source(&glow).ok();
        cr.paint().ok();
    }

    cr.restore().ok();
}

/// The outer shadow, as three stacked outset rings.
///
/// Cairo has no blur, so a single stroke reads as an outline drawn around the
/// pill. Three rings at decreasing alpha approximate the falloff closely enough
/// at this size, and their reach stays inside the gap between the pill and its
/// window edge so the shadow cannot be clipped into a hard line.
fn paint_glass_shadow(
    cr: &cairo::Context,
    outline: &rust_pill_shared::contour::Contour,
    glass: &rust_pill_shared::glass::GlassMaterial,
) {
    if glass.shadow_alpha <= 0.0 || glass.shadow_px <= 0.0 {
        return;
    }
    const PASSES: [(f64, f64); 3] = [(0.30, 0.55), (0.65, 0.30), (1.0, 0.15)];
    cr.save().ok();
    for (reach, weight) in PASSES {
        let spread = glass.shadow_px * reach;
        let ring = outline.outset(spread);
        trace_contour(cr, &ring);
        cr.set_source_rgba(0.0, 0.0, 0.0, glass.shadow_alpha * weight);
        cr.set_line_width(1.2);
        cr.stroke().ok();
    }
    cr.restore().ok();
}

/// The silhouette, lit from above: a specular gradient border with a dark
/// hairline under the top edge so the bright line reads as thickness rather
/// than as a drawn outline.
fn paint_glass_border(
    cr: &cairo::Context,
    outline: &rust_pill_shared::contour::Contour,
    by: f64,
    bh: f64,
    lift: f64,
) {
    let glass = rust_pill_shared::glass::GlassMaterial::new(bh, 0.0, 0.0, lift);
    if !glass.is_visible() {
        return;
    }

    let border = outline.inset(0.5);
    let light = cairo::LinearGradient::new(0.0, by, 0.0, by + bh);
    light.add_color_stop_rgba(0.0, 1.0, 1.0, 1.0, glass.specular_top);
    let middle = (glass.specular_top * 0.62).max(glass.specular_bottom);
    light.add_color_stop_rgba(0.45, 1.0, 1.0, 1.0, middle);
    light.add_color_stop_rgba(1.0, 1.0, 1.0, 1.0, glass.specular_bottom);
    trace_contour(cr, &border);
    cr.set_source(&light).ok();
    cr.set_line_width(1.0);
    cr.stroke().ok();

    if glass.inner_shadow > 0.0 {
        let inner = outline.inset(1.8);
        let shade = cairo::LinearGradient::new(0.0, by, 0.0, by + bh * 0.6);
        shade.add_color_stop_rgba(0.0, 0.0, 0.0, 0.0, glass.inner_shadow);
        shade.add_color_stop_rgba(1.0, 0.0, 0.0, 0.0, 0.0);
        trace_contour(cr, &inner);
        cr.set_source(&shade).ok();
        cr.set_line_width(1.6);
        cr.stroke().ok();
    }
}

/// Draws the long-press progress ring around the pill, kept at full
/// completion while dragging so the outline reads as a drag affordance.
/// Opacity is owned by the ring state (pinned while held, eased out after
/// release), never by the press-progress ramp.
/// Cairo adapter for the shared ring painter.
struct CairoRing<'a>(&'a cairo::Context);

rust_pill_shared::impl_cairo_ring_painter!(CairoRing<'_>, 2.0 * PI, |cr| cr
    .set_line_cap(cairo::LineCap::Round));

fn draw_long_press_ring(
    cr: &cairo::Context,
    state: &PillState,
    ww: f64,
    wh: f64,
    body: Option<&rust_pill_shared::boundary::BodyPlan>,
) {
    let (x, y, w, h) = pill_position(state, ww, wh);
    let pill = rust_pill_shared::PillRect::new(x, y, w, h);
    cr.save().ok();
    cr.set_line_cap(cairo::LineCap::Round);
    cr.set_line_join(cairo::LineJoin::Round);
    let mut painter = CairoRing(cr);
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
    cr.restore().ok();
}

fn draw_cancel_flash(
    cr: &cairo::Context,
    rx: f64,
    ry: f64,
    pill_w: f64,
    pill_h: f64,
    state: &PillState,
) {
    let cf = state.cancel_flash.get();
    if cf <= 0.0 {
        return;
    }

    let cx = rx + pill_w / 2.0;
    let cy = ry + pill_h / 2.0;
    let radius = pill_w / 2.0 + 6.0;
    let alpha = (cf / CANCEL_FLASH_DURATION).clamp(0.0, 1.0) * 0.9;

    cr.save().ok();
    cr.set_source_rgba(1.0, 0.35, 0.35, alpha);
    cr.set_line_width(3.0);
    cr.arc(cx, cy, radius, 0.0, 2.0 * PI);
    let _ = cr.stroke();
    cr.restore().ok();
}

/// Draws the animated waveform layers clipped to the pill shape.
///
/// Amplitude follows the current audio level; `fade` flattens the wave towards
/// the baseline as the paused bar crossfades in, and `expand_t` gates
/// visibility while the pill expands.
#[allow(clippy::too_many_arguments)]
fn draw_waveform(
    cr: &cairo::Context,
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

    cr.save().ok();
    rounded_rect(
        cr,
        rx,
        ry,
        pill_w,
        pill_h,
        pill_radius(pill_w, pill_h, state.inflate_t.get()),
    );
    cr.clip();

    let frame = WaveFrame {
        rx,
        ry,
        pill_w,
        pill_h,
        level,
        fade,
    };
    for config in WAVE_CONFIGS {
        let alpha = config.opacity * expand_t * fade;
        cr.set_source_rgba(1.0, 1.0, 1.0, alpha);
        cr.set_line_width(STROKE_WIDTH);
        cr.set_line_cap(cairo::LineCap::Round);
        cr.set_line_join(cairo::LineJoin::Round);

        let phase = wave_phase + config.phase_offset;
        for (i, (x, y)) in frame.points(config, phase).enumerate() {
            if i == 0 {
                cr.move_to(x, y);
            } else {
                cr.line_to(x, y);
            }
        }
        let _ = cr.stroke();
    }

    cr.restore().ok();
}

#[allow(clippy::too_many_arguments)]
fn draw_edge_gradient(
    cr: &cairo::Context,
    rx: f64,
    ry: f64,
    pill_w: f64,
    pill_h: f64,
    radius: f64,
    expand_t: f64,
) {
    cr.save().ok();
    rounded_rect(cr, rx, ry, pill_w, pill_h, radius);
    cr.clip();

    let alpha = 0.9 * expand_t;

    let left_grad = cairo::LinearGradient::new(rx, 0.0, rx + pill_w * 0.18, 0.0);
    left_grad.add_color_stop_rgba(0.0, 0.0, 0.0, 0.0, alpha);
    left_grad.add_color_stop_rgba(1.0, 0.0, 0.0, 0.0, 0.0);
    cr.set_source(&left_grad).ok();
    cr.rectangle(rx, ry, pill_w * 0.18, pill_h);
    let _ = cr.fill();

    let right_start = rx + pill_w * 0.85;
    let right_grad = cairo::LinearGradient::new(right_start, 0.0, rx + pill_w, 0.0);
    right_grad.add_color_stop_rgba(0.0, 0.0, 0.0, 0.0, 0.0);
    right_grad.add_color_stop_rgba(1.0, 0.0, 0.0, 0.0, alpha);
    cr.set_source(&right_grad).ok();
    cr.rectangle(right_start, ry, pill_w * 0.15, pill_h);
    let _ = cr.fill();

    cr.restore().ok();
}

/// Paints the loading stage-text scrim as a Cairo radial gradient in
/// unit-ellipse space, so both axes feather to transparent.
fn draw_stage_scrim(cr: &cairo::Context, scrim: &rust_pill_shared::LoadingStageScrim) {
    if cr.save().is_err() {
        return;
    }
    cr.translate(scrim.center_x, scrim.center_y);
    cr.scale(scrim.radius_x, scrim.radius_y);
    let grad = cairo::RadialGradient::new(0.0, 0.0, 0.0, 0.0, 0.0, 1.0);
    for (off, a) in scrim.stops() {
        grad.add_color_stop_rgba(off, 0.0, 0.0, 0.0, a);
    }
    let _ = cr.set_source(&grad);
    cr.arc(0.0, 0.0, 1.0, 0.0, 2.0 * std::f64::consts::PI);
    let _ = cr.fill();
    let _ = cr.restore();
}

/// The parts to draw for the current style and stage label. A text-only pill
/// with no label falls back to the bar, so the pill is never left blank.
fn loading_presentation(state: &PillState) -> rust_pill_shared::loading_arc::LoadingPresentation {
    let stage_ref = state.stage_text.borrow();
    let has_stage_text = rust_pill_shared::active_stage_text(stage_ref.as_deref()).is_some();
    state.loading_style.get().presentation_for(has_stage_text)
}

/// The stage label's layout. Pango, not Cairo's toy text API: the toy API picks
/// one face and never falls back, so Chinese and Korean stage text drew as empty
/// boxes. Pango walks the system's fallback fonts for the scripts Satoshi lacks.
fn stage_label_layout(cr: &cairo::Context, text: &str) -> pango::Layout {
    let layout = pangocairo::functions::create_layout(cr);
    // An absolute size is 12 device pixels, the size the cairo text used. A
    // point size would scale with the resolution and draw about a third larger.
    let mut font = pango::FontDescription::from_string("Satoshi");
    font.set_absolute_size(12.0 * f64::from(pango::SCALE));
    layout.set_font_description(Some(&font));
    layout.set_text(text);
    layout
}

/// Measures and places the stage label in `slot`, or `None` when there is
/// nothing to draw.
fn place_stage_label(
    cr: &cairo::Context,
    stage: &str,
    slot: StageSlot,
    pill_y: f64,
    pill_h: f64,
    expand_t: f64,
) -> Option<StageLabel> {
    stage_label::place(stage, slot, pill_y, pill_h, expand_t, |s| {
        let layout = stage_label_layout(cr, s);
        let (width, height) = layout.pixel_size();
        // The layout's top is the box top, so the baseline sits `baseline` below it.
        let baseline = f64::from(layout.baseline()) / f64::from(pango::SCALE);
        Some(LabelMetrics {
            width: f64::from(width),
            height: f64::from(height),
            x_bearing: 0.0,
            y_bearing: -baseline,
        })
    })
}

/// Paints a placed stage label with its layout's top-left at the label's box.
fn paint_stage_label(cr: &cairo::Context, label: &StageLabel) {
    let layout = stage_label_layout(cr, &label.text);
    cr.set_source_rgba(1.0, 1.0, 1.0, label.alpha);
    cr.move_to(label.left, label.top);
    pangocairo::functions::show_layout(cr, &layout);
}

#[allow(clippy::too_many_arguments)]
fn draw_loading(
    cr: &cairo::Context,
    rx: f64,
    ry: f64,
    pill_w: f64,
    pill_h: f64,
    radius: f64,
    expand_t: f64,
    state: &PillState,
) {
    if loading_presentation(state).arc {
        draw_loading_circular(cr, rx, ry, pill_w, pill_h, radius, expand_t, state);
    } else {
        draw_loading_bar(cr, rx, ry, pill_w, pill_h, radius, expand_t, state);
    }
}

/// Draws the sweeping loading line and the stage text, as the style's
/// presentation selects. `Verbatim` draws both, `LineOnly` the line alone and
/// `TextOnly` the text alone.
#[allow(clippy::too_many_arguments)]
fn draw_loading_bar(
    cr: &cairo::Context,
    rx: f64,
    ry: f64,
    pill_w: f64,
    pill_h: f64,
    radius: f64,
    expand_t: f64,
    state: &PillState,
) {
    let presentation = loading_presentation(state);
    cr.save().ok();
    rounded_rect(cr, rx, ry, pill_w, pill_h, radius);
    cr.clip();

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
        cr.set_source_rgba(1.0, 1.0, 1.0, bar.track_alpha);
        cr.rectangle(bar.track_x, bar.bar_y, bar.track_w, bar.bar_h);
        let _ = cr.fill();

        if let Some((draw_left, draw_right)) = bar.indicator_span {
            cr.set_source_rgba(1.0, 1.0, 1.0, bar.indicator_alpha);
            cr.rectangle(draw_left, bar.bar_y, draw_right - draw_left, bar.bar_h);
            let _ = cr.fill();
        }
    }

    if let Some(stage) = stage {
        let slot = StageSlot::bar(rx, pill_w, EXPANDED_PILL_WIDTH);
        if let Some(label) = place_stage_label(cr, stage, slot, ry, pill_h, expand_t) {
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
                draw_stage_scrim(cr, &scrim);
            }
            paint_stage_label(cr, &label);
        }
    }

    cr.restore().ok();

    // The edge fade belongs to every loading style, as it did before the
    // styles existed. Only the bar and the text are chosen by the style.
    draw_edge_gradient(cr, rx, ry, pill_w, pill_h, radius, expand_t);
}

/// Draws the circular loading indicator beside the stage text, or alone for
/// `CircularOnly`, where the arc is centred and no text is drawn.
///
/// The arc sits in its own slot at the left end and the text is centred in the
/// rest, so the text is never drawn behind it. The geometry and the painting
/// are shared with the other renderers, so this only sets up the clip, the
/// text and the edge gradient the verbatim path also uses.
#[allow(clippy::too_many_arguments)]
fn draw_loading_circular(
    cr: &cairo::Context,
    rx: f64,
    ry: f64,
    pill_w: f64,
    pill_h: f64,
    radius: f64,
    expand_t: f64,
    state: &PillState,
) {
    cr.save().ok();
    rounded_rect(cr, rx, ry, pill_w, pill_h, radius);
    cr.clip();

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
        &mut CairoRing(cr),
        &layout,
        state.loading_turn.get(),
        expand_t,
        (1.0, 1.0, 1.0),
    );

    if let Some(stage) = stage {
        let slot = StageSlot::beside_arc(&layout);
        if let Some(label) = place_stage_label(cr, stage, slot, ry, pill_h, expand_t) {
            paint_stage_label(cr, &label);
        }
    }

    cr.restore().ok();

    draw_edge_gradient(cr, rx, ry, pill_w, pill_h, radius, expand_t);
}

/// Draws the paused mark: two bars that read as "held".
///
/// This used to be the loading line, static and dimmed, which made the paused
/// state and the transcribing state the same picture at a glance.
#[allow(clippy::too_many_arguments)]
fn draw_paused_bar(
    cr: &cairo::Context,
    rx: f64,
    ry: f64,
    pill_w: f64,
    pill_h: f64,
    radius: f64,
    expand_t: f64,
    fade: f64,
) {
    cr.save().ok();
    rounded_rect(cr, rx, ry, pill_w, pill_h, radius);
    cr.clip();

    let mark = rust_pill_shared::paused::PausedMark::for_capsule(rx, ry, pill_w, pill_h);
    let alpha = rust_pill_shared::paused::PAUSED_BAR_ALPHA * expand_t * fade;
    cr.set_source_rgba(1.0, 1.0, 1.0, alpha);
    for bar in mark.bars {
        rounded_rect(cr, bar.x, bar.y, bar.w, bar.h, mark.radius);
        let _ = cr.fill();
    }

    cr.restore().ok();
}

fn draw_idle_label(
    cr: &cairo::Context,
    rx: f64,
    ry: f64,
    pill_w: f64,
    pill_h: f64,
    expand_t: f64,
    state: &PillState,
) {
    cr.select_font_face(
        "Satoshi",
        cairo::FontSlant::Normal,
        cairo::FontWeight::Normal,
    );
    cr.set_font_size(12.0);

    let drag_t = state.drag_label_t.get();
    let text_idle = rust_pill_shared::LABEL_IDLE_TEXT;
    let text_drag = rust_pill_shared::LABEL_DRAG_TEXT;

    // `text_extents` errors only when the font backend is already in an error
    // state, in which case nothing else this frame will draw either. Unwrapping
    // would unwind out of the drawing area's draw signal and abort the process
    // rather than skip one label, so both labels are skipped instead.
    let (ext_idle, ext_drag) = match (cr.text_extents(text_idle), cr.text_extents(text_drag)) {
        (Ok(idle), Ok(drag)) => (idle, drag),
        _ => return,
    };
    let base_y = ry + (pill_h - ext_idle.height()) / 2.0 - ext_idle.y_bearing();

    let (alpha_idle, alpha_drag) = rust_pill_shared::label_crossfade_alpha(drag_t, expand_t);
    let (y_idle, y_drag) = rust_pill_shared::label_slide_y(base_y, drag_t);

    if alpha_idle > rust_pill_shared::LABEL_ALPHA_CUTOFF {
        cr.set_source_rgba(1.0, 1.0, 1.0, alpha_idle);
        let tx = rx + (pill_w - ext_idle.width()) / 2.0 - ext_idle.x_bearing();
        cr.move_to(tx, y_idle);
        let _ = cr.show_text(text_idle);
    }

    if alpha_drag > rust_pill_shared::LABEL_ALPHA_CUTOFF {
        cr.set_source_rgba(1.0, 1.0, 1.0, alpha_drag);
        let tx = rx + (pill_w - ext_drag.width()) / 2.0 - ext_drag.x_bearing();
        cr.move_to(tx, y_drag);
        let _ = cr.show_text(text_drag);
    }
}

// ── Tooltip (dictation style selector) ────────────────────────────

/// Vertical slide applied while the tooltip animates in.
///
/// The tooltip starts a few pixels low and rises into place. Hit testing and
/// the input region must apply the same offset, or the bottom few pixels of a
/// partially-shown tooltip fall outside their own input shape.
pub(crate) fn tooltip_entry_offset(tooltip_t: f64) -> f64 {
    (1.0 - tooltip_t) * TOOLTIP_ENTRY_SLIDE
}

/// Top-left corner of the style tooltip, on the side the shared placement
/// controller picked. Drawing, hit testing and the Wayland input region all
/// resolve the tooltip through this one helper (plus the entry offset in
/// `tooltip_rendered_origin`). They previously each derived it separately:
/// draw used a fixed `pill_area_top`, while the input region used the live
/// `pill_y`. Those disagreed by the tooltip gap even at rest, and on Wayland —
/// where a drag translates the draw offset rather than moving the toplevel —
/// they diverged by the whole drag distance, leaving the visible style
/// selector outside its own input region and unclickable.
pub(crate) fn tooltip_origin(
    pill_x: f64,
    pill_y: f64,
    pill_w: f64,
    pill_h: f64,
    tooltip_w: f64,
    blend: f64,
) -> (f64, f64) {
    rust_pill_shared::placement::tooltip_origin(
        pill_x,
        pill_y,
        pill_w,
        pill_h,
        tooltip_w,
        TOOLTIP_HEIGHT,
        TOOLTIP_GAP,
        blend,
    )
}

/// Where the tooltip is actually painted, including the entry animation.
///
/// This is the geometry drawing, hit testing and the input region must all
/// agree on. `tooltip_origin()` alone is the resting position. The entry
/// slide mirrors across the side: above slides up into place, below slides
/// down, so the motion always reads as arriving from the pill.
pub(crate) fn tooltip_rendered_origin(
    pill_x: f64,
    pill_y: f64,
    pill_w: f64,
    pill_h: f64,
    tooltip_w: f64,
    tooltip_t: f64,
    blend: f64,
) -> (f64, f64) {
    let (x, y) = tooltip_origin(pill_x, pill_y, pill_w, pill_h, tooltip_w, blend);
    (x, y + tooltip_entry_offset(tooltip_t) * (1.0 - 2.0 * blend))
}

pub(crate) fn selector_click_regions(
    pill: (f64, f64, f64, f64),
    width: f64,
    progress: f64,
    blend: f64,
) -> [ClickRegion; 2] {
    let (x, y) = tooltip_rendered_origin(pill.0, pill.1, pill.2, pill.3, width, progress, blend);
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
    ]
}

/// Stage selector targets with the frame, beneath the pill and panel targets.
fn stage_selector_click_regions(state: &PillState) {
    let mut regions = state.click_regions_staging.borrow_mut();
    regions.retain(|r| {
        !matches!(
            r.action,
            ClickAction::StyleBackward | ClickAction::StyleForward
        )
    });
    if state.assistant_active.get()
        || state.panel_open_t.get() > 0.01
        || state.flash_t.get() >= 0.01
        || state.tooltip_opacity() < TOOLTIP_VISIBLE_T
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
    regions.splice(0..0, targets);
}

fn draw_tooltip(cr: &cairo::Context, state: &PillState, ww: f64, wh: f64) {
    let tooltip_t = state.tooltip_t.get();
    let alpha = state.tooltip_opacity();
    if alpha < TOOLTIP_VISIBLE_T {
        return;
    }

    let style_name = state.style_name.borrow();
    if state.style_count.get() <= 1 || style_name.is_empty() {
        // Clear the measured width so the input region drops the tooltip.
        // Otherwise a StyleInfo update that removes the switcher leaves the
        // last width in place: nothing is painted, but the Wayland input shape
        // keeps an invisible rectangle above the pill that swallows clicks
        // until tooltip_t decays below TOOLTIP_VISIBLE_T. Changing the width
        // also makes the draw callback rebuild the region right away.
        state.tooltip_width.set(0.0);
        return;
    }

    cr.select_font_face(
        "Satoshi",
        cairo::FontSlant::Normal,
        cairo::FontWeight::Normal,
    );
    cr.set_font_size(12.0);
    // Skip the tooltip rather than unwrap: see the note in `draw_idle_label`.
    // The width goes with it, for the reason the branch above gives: an unpainted
    // tooltip that keeps its measured width is an invisible rectangle the input
    // shape still carries, and the draw callback only rebuilds that shape when
    // the width changes.
    let Ok(text_extents) = cr.text_extents(&style_name) else {
        state.tooltip_width.set(0.0);
        return;
    };
    let text_w = text_extents.width().clamp(20.0, 100.0);

    let chevron_area = 20.0;
    let padding_h = 10.0;
    let tooltip_w = padding_h * 2.0 + chevron_area * 2.0 + text_w;
    state.tooltip_width.set(tooltip_w);

    // Anchor to the live pill so the tooltip tracks a Wayland drag, and stays
    // inside the input region built from the same helper.
    let (pill_x, pill_y, pill_w, pill_h) = pill_position(state, ww, wh);
    let blend = state.selector_placement.borrow().blend();
    let (tooltip_rx, tooltip_ry) =
        tooltip_rendered_origin(pill_x, pill_y, pill_w, pill_h, tooltip_w, tooltip_t, blend);

    rounded_rect(
        cr,
        tooltip_rx,
        tooltip_ry,
        tooltip_w,
        TOOLTIP_HEIGHT,
        TOOLTIP_RADIUS,
    );
    cr.set_source_rgba(0.0, 0.0, 0.0, 0.92 * alpha);
    let _ = cr.fill();

    rounded_rect(
        cr,
        tooltip_rx + 0.5,
        tooltip_ry + 0.5,
        tooltip_w - 1.0,
        TOOLTIP_HEIGHT - 1.0,
        TOOLTIP_RADIUS - 0.5,
    );
    cr.set_source_rgba(1.0, 1.0, 1.0, 0.2 * alpha);
    cr.set_line_width(1.0);
    let _ = cr.stroke();

    let center_y = tooltip_ry + TOOLTIP_HEIGHT / 2.0;

    // Left chevron
    let left_cx = tooltip_rx + padding_h + 5.0;
    cr.set_source_rgba(1.0, 1.0, 1.0, 0.8 * alpha);
    cr.set_line_width(1.5);
    cr.set_line_cap(cairo::LineCap::Round);
    cr.set_line_join(cairo::LineJoin::Round);
    cr.move_to(left_cx + 3.0, center_y - 4.0);
    cr.line_to(left_cx - 3.0, center_y);
    cr.line_to(left_cx + 3.0, center_y + 4.0);
    let _ = cr.stroke();

    // Right chevron
    let right_cx = tooltip_rx + tooltip_w - padding_h - 5.0;
    cr.set_source_rgba(1.0, 1.0, 1.0, 0.8 * alpha);
    cr.set_line_width(1.5);
    cr.set_line_cap(cairo::LineCap::Round);
    cr.set_line_join(cairo::LineJoin::Round);
    cr.move_to(right_cx - 3.0, center_y - 4.0);
    cr.line_to(right_cx + 3.0, center_y);
    cr.line_to(right_cx - 3.0, center_y + 4.0);
    let _ = cr.stroke();

    // Style name text
    cr.set_source_rgba(1.0, 1.0, 1.0, 0.9 * alpha);
    cr.select_font_face(
        "Satoshi",
        cairo::FontSlant::Normal,
        cairo::FontWeight::Normal,
    );
    cr.set_font_size(11.0);
    let text_area_left = tooltip_rx + padding_h + chevron_area;
    let text_area_right = tooltip_rx + tooltip_w - padding_h - chevron_area;
    let text_area_center = (text_area_left + text_area_right) / 2.0;
    let tx = text_area_center - text_extents.width() / 2.0 - text_extents.x_bearing();
    let ty = center_y - text_extents.height() / 2.0 - text_extents.y_bearing();

    cr.save().ok();
    cr.rectangle(
        text_area_left,
        tooltip_ry,
        text_area_right - text_area_left,
        TOOLTIP_HEIGHT,
    );
    cr.clip();
    cr.move_to(tx, ty);
    let _ = cr.show_text(&style_name);
    cr.restore().ok();

    stage_selector_click_regions(state);
}

// ── Flash message ────────────────────────────────────────────────

/// Registers the hit target for a banner button painted inside the scale.
///
/// Pointer coordinates arrive in unscaled window space, so a region registered
/// with the laid-out rectangle would cover a different part of the window than
/// the pixels drawn there for the whole of the scale animation.
fn push_scaled_click(
    state: &PillState,
    rect: rust_pill_shared::flash_banner::BannerRect,
    center_x: f64,
    center_y: f64,
    scale: f64,
    action: ClickAction,
) {
    let (x, y, w, h) = rust_pill_shared::scaled_click_rect(
        rect.x, rect.y, rect.w, rect.h, center_x, center_y, scale,
    );
    state
        .click_regions_staging
        .borrow_mut()
        .push(ClickRegion::rect(x, y, w, h, action));
}

/// Draws the flash banner above the pill.
///
/// The geometry is entirely [`rust_pill_shared::flash_banner`]'s: it bounds the
/// banner by the window, wraps the message to the room the buttons leave and
/// grows the height with the line count. This function measures and paints, and
/// nothing else, so the three pills cannot disagree about where the banner goes.
fn draw_flash_message(cr: &cairo::Context, state: &PillState, ww: f64, wh: f64) {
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

    // One Pango font description for both the message and its wrap measurement,
    // so the lines that are laid out are the lines that were counted.
    let font = pango::FontDescription::from_string("Satoshi Bold 12");
    let measure = |text: &str| {
        let l = pangocairo::functions::create_layout(cr);
        l.set_font_description(Some(&font));
        l.set_text(text);
        l.pixel_size().0 as f64
    };

    let preferred_w = {
        let l = pangocairo::functions::create_layout(cr);
        l.set_font_description(Some(&font));
        l.set_text(&message);
        l.pixel_size().0 as f64
    };

    // Buttons are measured at their own weight and size, and their padding is
    // part of their width, which is what the shared layout reserves.
    let action_text: Option<&String> = (*action_label).as_ref();
    let reject_text: Option<&String> = (*reject_label).as_ref();
    let button = |label: Option<&String>| -> Option<(f64, pango::Layout)> {
        let text = label?;
        let l = pangocairo::functions::create_layout(cr);
        let f = pango::FontDescription::from_string("Satoshi Bold 11");
        l.set_font_description(Some(&f));
        l.set_text(text);
        let (w, _) = l.pixel_size();
        Some((w as f64 + FLASH_ACTION_PADDING_H * 2.0, l))
    };
    let action_button = button(action_text);
    let reject_button = button(reject_text);
    let (glyph, action_w, reject_w) = flash_action_metrics(
        state.flash_action.borrow().as_deref(),
        action_button.as_ref().map(|(w, _)| *w),
        reject_button.as_ref().map(|(w, _)| *w),
    );
    let (pill_x, pill_y, pill_w, _) = pill_position(state, ww, wh);
    // The banner may use the whole window, and it is laid out in the painter's
    // own space, which `draw_all` has already shifted by `content_offset`. So the
    // surface is the canvas seen from that offset rather than the pill's own box,
    // which used to cap a dictation toast at 196 units in a 600-unit window.
    let surface =
        rust_pill_shared::flash_banner::BannerSurface::of_painter(ww, state.content_offset().0);
    let (layout, scale, alpha, (center_x, center_y)) =
        rust_pill_shared::flash_banner::FlashFrame::resolve_for_window(
            &message,
            measure,
            (preferred_w, action_w, reject_w),
            (pill_y, surface, wh, pill_x + pill_w / 2.0),
            flash_t,
            (&state.banner_lines, &state.banner_center),
        );

    cr.save().ok();
    cr.translate(center_x, center_y);
    cr.scale(scale, scale);
    cr.translate(-center_x, -center_y);

    // Background
    let (bg_r, bg_g, bg_b) = if is_error {
        (0.35, 0.05, 0.05)
    } else {
        (0.0, 0.0, 0.0)
    };
    let banner = layout.banner;
    rounded_rect(cr, banner.x, banner.y, banner.w, banner.h, FLASH_RADIUS);
    cr.set_source_rgba(bg_r, bg_g, bg_b, 0.92 * alpha);
    let _ = cr.fill();

    cr.set_source_rgba(1.0, 1.0, 1.0, 0.9 * alpha);
    let line_layout = pangocairo::functions::create_layout(cr);
    line_layout.set_font_description(Some(&font));
    for (index, line, x) in layout.text_runs(|l| {
        line_layout.set_text(l);
        line_layout.pixel_size().0 as f64
    }) {
        line_layout.set_text(line);
        cr.move_to(
            x,
            layout
                .text
                .line_top(index, line_layout.pixel_size().1 as f64),
        );
        pangocairo::functions::show_layout(cr, &line_layout);
    }

    for (rect, button) in layout.buttons() {
        let text = rust_pill_shared::flash_banner::button_label(button, action_text, reject_text);
        let Some(text) = text else {
            continue;
        };
        let label_layout = match button {
            BannerButton::Action => action_button.as_ref(),
            BannerButton::Reject => reject_button.as_ref(),
        };
        let Some((_, label_layout)) = label_layout else {
            continue;
        };
        // A button is painted only when it can also be clicked: its click needs the action
        // token, and a label without one would be a control that answers nothing. Same rule
        // as the macOS and Windows banners.
        let token = match button {
            BannerButton::Action => state.flash_action.borrow().clone(),
            BannerButton::Reject => state.flash_reject_action.borrow().clone(),
        };
        let Some(token) = token else {
            continue;
        };
        let generation = state.flash_generation.get();
        let click = match button {
            BannerButton::Action => ClickAction::FlashAction { token, generation },
            BannerButton::Reject => ClickAction::FlashReject { token, generation },
        };

        // The button's surface, its glyph and its centred label are shared with
        // the macOS pill through `draw_flash_action`; this crate only supplies
        // the cairo calls and the measured layout.
        rust_pill_shared::flash_banner::draw_flash_action(
            &GtkIconCanvas {
                cr,
                layout: label_layout,
            },
            button,
            glyph,
            text,
            rect,
            alpha,
        );

        // The banner is painted inside the scale transform above, and a click
        // arrives in unscaled window space, so the region has to be the painted
        // rectangle rather than the laid-out one.
        push_scaled_click(state, rect, center_x, center_y, scale, click);
    }

    cr.restore().ok();
}

/// Bridges the shared flash-button painter to cairo.
///
/// The layout travels with the context because a GTK label is a `pango::Layout`
/// that has already measured itself; the shared painter asks for the centred
/// label rather than re-measuring text it cannot see.
struct GtkIconCanvas<'a> {
    cr: &'a cairo::Context,
    layout: &'a pango::Layout,
}

impl rust_pill_shared::flash_banner::FlashIconCanvas for GtkIconCanvas<'_> {
    fn icon_begin(&self) {
        self.cr.save().ok();
    }
    fn icon_end(&self) {
        self.cr.restore().ok();
    }
    fn icon_set_line_width(&self, width: f64) {
        self.cr.set_line_width(width);
    }
    fn icon_set_round_stroke(&self) {
        self.cr.set_line_join(cairo::LineJoin::Round);
        self.cr.set_line_cap(cairo::LineCap::Round);
    }
    fn icon_rounded_rect(&self, x: f64, y: f64, w: f64, h: f64, r: f64) {
        rounded_rect(self.cr, x, y, w, h, r);
    }
    fn icon_move_to(&self, x: f64, y: f64) {
        self.cr.move_to(x, y);
    }
    fn icon_line_to(&self, x: f64, y: f64) {
        self.cr.line_to(x, y);
    }
    fn icon_stroke(&self) {
        let _ = self.cr.stroke();
    }
    fn button_fill(&self, rect: BannerRect, radius: f64, alpha: f64) {
        rounded_rect(self.cr, rect.x, rect.y, rect.w, rect.h, radius);
        self.cr.set_source_rgba(1.0, 1.0, 1.0, 0.2 * alpha);
        let _ = self.cr.fill();
    }
    fn button_set_content_color(&self, alpha: f64) {
        self.cr.set_source_rgba(1.0, 1.0, 1.0, 0.95 * alpha);
    }
    fn button_show_label(&self, label: &str, rect: BannerRect) {
        // The shared painter names the text it wants centred, so the layout is
        // set from that argument rather than trusting a caller to have set the
        // same string. A stale layout would otherwise centre the wrong text and
        // no assertion here could see it.
        self.layout.set_text(label);
        let (lw, lh) = self.layout.pixel_size();
        self.cr.move_to(
            rect.x + (rect.w - lw as f64) / 2.0,
            rect.y + (rect.h - lh as f64) / 2.0,
        );
        pangocairo::functions::show_layout(self.cr, self.layout);
    }
}

// ── Flame ────────────────────────────────────────────────────────

fn draw_flame_tongue(
    cr: &cairo::Context,
    cx: f64,
    base_y: f64,
    h: f64,
    hw: f64,
    sway: f64,
    gradient_stops: &[(f64, f64, f64, f64, f64)],
) {
    let tip_x = cx + sway;
    let tip_y = base_y - h;
    let base_r = hw.min(h * 0.15);

    cr.save().ok();
    cr.new_sub_path();
    cr.move_to(cx - hw, base_y - base_r);
    cr.curve_to(
        cx - hw * 1.15,
        base_y - h * 0.35,
        cx - hw * 0.12 + sway * 0.3,
        base_y - h * 0.72,
        tip_x,
        tip_y,
    );
    cr.curve_to(
        cx + hw * 0.12 + sway * 0.3,
        base_y - h * 0.72,
        cx + hw * 1.15,
        base_y - h * 0.35,
        cx + hw,
        base_y - base_r,
    );
    cr.arc(cx, base_y - base_r, hw, 0.0, PI);
    cr.close_path();
    cr.clip();

    let gradient = cairo::LinearGradient::new(cx, base_y, cx, tip_y);
    for &(offset, r, g, b, a) in gradient_stops {
        gradient.add_color_stop_rgba(offset, r, g, b, a);
    }
    cr.set_source(&gradient).ok();
    let _ = cr.paint();

    cr.restore().ok();
}

fn draw_flame(cr: &cairo::Context, state: &PillState, ww: f64, wh: f64) {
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

        draw_flame_tongue(
            cr,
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

        draw_flame_tongue(
            cr,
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

        draw_flame_tongue(
            cr,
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

fn draw_fireworks(cr: &cairo::Context, state: &PillState, _ww: f64, _wh: f64) {
    let rockets = state.fireworks_rockets.borrow();

    for rocket in rockets.iter() {
        let (rc, gc, bc) = rocket.color;

        // Trail
        if rocket.trail.len() > 1 && rocket.trail_alpha > 0.01 {
            let n = rocket.trail.len();
            cr.set_line_width(rust_pill_shared::fireworks::FIREWORKS_ROCKET_LINE_WIDTH);
            cr.set_line_cap(cairo::LineCap::Round);
            for i in 1..n {
                let alpha = (i as f64 / n as f64) * rocket.trail_alpha * 0.8;
                cr.set_source_rgba(rc, gc, bc, alpha);
                cr.move_to(rocket.trail[i - 1].0, rocket.trail[i - 1].1);
                cr.line_to(rocket.trail[i].0, rocket.trail[i].1);
                let _ = cr.stroke();
            }
        }

        // Bright head while rising
        if rocket.phase == RocketPhase::Rising {
            let hs = rust_pill_shared::fireworks::FIREWORKS_HEAD_SIZE / 2.0;
            cr.set_source_rgba(rc, gc, bc, 0.95);
            rounded_rect(
                cr,
                rocket.x - hs,
                rocket.y - hs,
                rust_pill_shared::fireworks::FIREWORKS_HEAD_SIZE,
                rust_pill_shared::fireworks::FIREWORKS_HEAD_SIZE,
                hs,
            );
            let _ = cr.fill();
        }

        // Sparks
        cr.set_line_width(rust_pill_shared::fireworks::FIREWORKS_SPARK_LINE_WIDTH);
        cr.set_line_cap(cairo::LineCap::Round);
        for spark in &rocket.sparks {
            if spark.life <= 0.0 {
                continue;
            }
            let alpha = spark.life.clamp(0.0, 1.0) * 0.9;
            cr.set_source_rgba(rc, gc, bc, alpha);

            let speed = (spark.vx * spark.vx + spark.vy * spark.vy).sqrt();
            let line_len = (speed * 0.04).clamp(2.0, 10.0);
            let (nx, ny) = if speed > 0.01 {
                (spark.vx / speed, spark.vy / speed)
            } else {
                (0.0, -1.0)
            };

            cr.move_to(spark.x - nx * line_len, spark.y - ny * line_len);
            cr.line_to(spark.x, spark.y);
            let _ = cr.stroke();
        }
    }
}

// ── Assistant panel ───────────────────────────────────────────────

fn draw_assistant_panel(cr: &cairo::Context, state: &PillState, ww: f64, wh: f64) {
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
    cr.save().ok();
    rounded_rect(
        cr,
        panel_x,
        panel_y + y_shift,
        panel_w,
        panel_h,
        PANEL_RADIUS,
    );
    cr.set_source_rgba(0.0, 0.0, 0.0, PANEL_BG_ALPHA * alpha);
    let _ = cr.fill();

    rounded_rect(
        cr,
        panel_x + 0.5,
        panel_y + y_shift + 0.5,
        panel_w - 1.0,
        panel_h - 1.0,
        PANEL_RADIUS - 0.5,
    );
    cr.set_source_rgba(1.0, 1.0, 1.0, PANEL_BORDER_ALPHA * alpha);
    cr.set_line_width(1.0);
    let _ = cr.stroke();
    cr.restore().ok();

    let py = panel_y + y_shift;

    let pill_top_in_panel = panel_h - PILL_BOTTOM_INSET - EXPANDED_PILL_HEIGHT;

    if is_compact {
        draw_compact_content(cr, panel_x, py, panel_w, pill_top_in_panel, alpha, state);
    } else {
        cr.save().ok();
        rounded_rect(cr, panel_x, py, panel_w, panel_h, PANEL_RADIUS);
        cr.clip();

        let content_x = panel_x + PANEL_CONTENT_SIDE_INSET;
        let content_w = panel_w - PANEL_CONTENT_SIDE_INSET * 2.0;

        // Scroll view spans the full panel height (minus input bar if typing).
        // Header, pill, and input are layered on top.
        let scroll_bottom = if is_typing {
            py + panel_h - PANEL_INPUT_HEIGHT - review_actions_h
        } else {
            py + panel_h
        };
        let scroll_h = (scroll_bottom - py).max(0.0);
        state.viewport_height.set(scroll_h);

        // Content padding clears the header area at top and pill/input at bottom
        let top_pad = PANEL_TRANSCRIPT_TOP_OFFSET + SCROLL_TOP_PAD;
        let bottom_pad = if is_typing {
            SCROLL_BOTTOM_PAD
        } else {
            PILL_BOTTOM_INSET + EXPANDED_PILL_HEIGHT + SCROLL_BOTTOM_PAD
        };

        draw_transcript(
            cr, state, content_x, py, content_w, scroll_h, alpha, top_pad, bottom_pad,
        );

        // Top gradient: opaque over header area, fades into content
        let grad_h = PANEL_TRANSCRIPT_TOP_OFFSET + 16.0;
        let top_grad = cairo::LinearGradient::new(0.0, py, 0.0, py + grad_h);
        top_grad.add_color_stop_rgba(0.0, 0.0, 0.0, 0.0, 0.98 * alpha);
        top_grad.add_color_stop_rgba(0.38, 0.0, 0.0, 0.0, 0.82 * alpha);
        top_grad.add_color_stop_rgba(1.0, 0.0, 0.0, 0.0, 0.0);
        cr.set_source(&top_grad).ok();
        cr.rectangle(panel_x, py, panel_w, grad_h);
        let _ = cr.fill();

        // Bottom gradient: opaque over pill/bottom area, fades into content
        let bot_area = if is_typing {
            0.0
        } else {
            PILL_BOTTOM_INSET + EXPANDED_PILL_HEIGHT
        };
        let bot_grad_h = bot_area + 16.0;
        let bot_y = scroll_bottom - bot_grad_h;
        let bot_grad = cairo::LinearGradient::new(0.0, bot_y, 0.0, scroll_bottom);
        bot_grad.add_color_stop_rgba(0.0, 0.0, 0.0, 0.0, 0.0);
        bot_grad.add_color_stop_rgba(0.28, 0.0, 0.0, 0.0, 0.82 * alpha);
        bot_grad.add_color_stop_rgba(1.0, 0.0, 0.0, 0.0, 0.98 * alpha);
        cr.set_source(&bot_grad).ok();
        cr.rectangle(panel_x, bot_y, panel_w, bot_grad_h);
        let _ = cr.fill();

        cr.restore().ok();

        // Header elements drawn on top of gradients (matching React zIndex: 3)
        if let Some(ref prompt) = *state.assistant_user_prompt.borrow() {
            draw_user_prompt_preview(cr, panel_x, py, panel_w, prompt, alpha);
        }

        let open_x = panel_x + PANEL_HEADER_OFFSET_LEFT + HEADER_BUTTON_SIZE + 4.0;
        draw_panel_button(
            cr,
            open_x,
            py + PANEL_HEADER_OFFSET_TOP,
            HEADER_BUTTON_SIZE,
            alpha,
            ButtonIcon::OpenInNew,
        );
        state
            .click_regions_staging
            .borrow_mut()
            .push(ClickRegion::rect(
                open_x,
                py + PANEL_HEADER_OFFSET_TOP,
                HEADER_BUTTON_SIZE,
                HEADER_BUTTON_SIZE,
                ClickAction::OpenInNew,
            ));

        // Review buttons sit between the text and the input bar, outside the
        // scroll area so they cannot be scrolled out of reach.
        if let Some(ref review_id) = review_id {
            draw_review_actions(
                cr,
                state,
                review_id,
                panel_x,
                py + panel_h - PANEL_INPUT_HEIGHT - REVIEW_ACTIONS_HEIGHT,
                panel_w,
                alpha,
            );
        }

        // Input bar drawn on top of scroll view + gradients
        if is_typing {
            let input_y = py + panel_h - PANEL_INPUT_HEIGHT;
            cr.set_source_rgba(1.0, 1.0, 1.0, 0.1 * alpha);
            cr.set_line_width(1.0);
            cr.move_to(panel_x + PANEL_CONTENT_SIDE_INSET, input_y);
            cr.line_to(panel_x + panel_w - PANEL_CONTENT_SIDE_INSET, input_y);
            let _ = cr.stroke();

            // Send button
            let send_btn_size = 28.0;
            let send_x = panel_x + panel_w - PANEL_CONTENT_SIDE_INSET - send_btn_size;
            let send_y = input_y + (PANEL_INPUT_HEIGHT - send_btn_size) / 2.0;
            let has_text = !state.entry_text.borrow().trim().is_empty();
            let text_alpha = if has_text { 0.82 } else { 0.2 };

            cr.set_source_rgba(1.0, 1.0, 1.0, text_alpha * alpha);
            let cx = send_x + send_btn_size / 2.0;
            let cy = send_y + send_btn_size / 2.0;
            cr.set_line_width(1.5);
            cr.set_line_cap(cairo::LineCap::Round);
            cr.set_line_join(cairo::LineJoin::Round);
            cr.move_to(cx - 5.0, cy + 5.0);
            cr.line_to(cx + 5.0, cy);
            cr.line_to(cx - 5.0, cy - 5.0);
            let _ = cr.stroke();
            cr.move_to(cx - 5.0, cy);
            cr.line_to(cx + 5.0, cy);
            let _ = cr.stroke();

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

    // Close button drawn last so it's always on top of gradients
    draw_panel_button(
        cr,
        panel_x + PANEL_HEADER_OFFSET_LEFT,
        py + PANEL_HEADER_OFFSET_TOP,
        HEADER_BUTTON_SIZE,
        alpha,
        ButtonIcon::Close,
    );
    state
        .click_regions_staging
        .borrow_mut()
        .push(ClickRegion::rect(
            panel_x + PANEL_HEADER_OFFSET_LEFT,
            py + PANEL_HEADER_OFFSET_TOP,
            HEADER_BUTTON_SIZE,
            HEADER_BUTTON_SIZE,
            ClickAction::AssistantClose {
                review: state.pending_review_id(),
            },
        ));
}

#[allow(clippy::too_many_arguments)]
fn draw_compact_content(
    cr: &cairo::Context,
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
    cr.set_source_rgba(1.0, 1.0, 1.0, text_alpha * alpha);
    cr.select_font_face(
        "Satoshi",
        cairo::FontSlant::Normal,
        cairo::FontWeight::Normal,
    );
    cr.set_font_size(18.0);
    let Ok(extents) = cr.text_extents(text) else {
        return;
    };
    let tx = panel_x + (panel_w - extents.width()) / 2.0 - extents.x_bearing();
    let ty = panel_y + (content_height - extents.height()) / 2.0 - extents.y_bearing();
    cr.move_to(tx, ty);
    let _ = cr.show_text(text);
}

fn draw_message_separator(
    cr: &cairo::Context,
    index: usize,
    area_x: f64,
    y: f64,
    alpha: f64,
) -> f64 {
    if index == 0 {
        return y;
    }
    let y = y + 16.0;
    cr.set_source_rgba(1.0, 1.0, 1.0, 0.45 * alpha);
    cr.set_line_width(1.0);
    cr.move_to(area_x, y);
    cr.line_to(area_x + 36.0, y);
    let _ = cr.stroke();
    y + 8.0
}

fn draw_tool_result_line(
    cr: &cairo::Context,
    msg: &PillMessage,
    area_x: f64,
    y: f64,
    alpha: f64,
) -> f64 {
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

    cr.set_source_rgba(1.0, 1.0, 1.0, 0.5 * alpha);
    cr.select_font_face(
        "Satoshi",
        cairo::FontSlant::Normal,
        cairo::FontWeight::Normal,
    );
    cr.set_font_size(12.0);

    draw_wrench_icon(cr, area_x, y + 2.0, 12.0, 0.5 * alpha);
    let text_x = area_x + 18.0;
    cr.move_to(text_x, y + 12.0);
    let _ = cr.show_text(&display);
    y + 18.0
}

fn draw_message_text(
    cr: &cairo::Context,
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

    cr.set_source_rgba(r, g, b, color_alpha * alpha);
    cr.select_font_face(
        "Satoshi",
        cairo::FontSlant::Normal,
        cairo::FontWeight::Normal,
    );
    cr.set_font_size(14.0);

    let mut y = y;
    for line in &wrap_text(cr, content, area_w) {
        cr.move_to(area_x, y + 20.0 * 0.75);
        let _ = cr.show_text(line);
        y += 20.0;
    }
    y
}

#[allow(clippy::too_many_arguments)]
fn draw_transcript(
    cr: &cairo::Context,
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

    cr.save().ok();
    cr.rectangle(area_x, area_y, area_w, area_h);
    cr.clip();

    // Everything drawn from here on scrolls, so its click regions have to be
    // checked against the visible band before they are handed to the input
    // layer. See the filter at the end of this function.
    let region_start = state.click_regions_staging.borrow().len();

    let scroll = state.scroll_offset.get();
    let mut y = area_y + top_pad - scroll;

    cr.select_font_face(
        "Satoshi",
        cairo::FontSlant::Normal,
        cairo::FontWeight::Normal,
    );
    cr.set_font_size(14.0);

    for (i, msg) in messages.iter().enumerate() {
        y = draw_message_separator(cr, i, area_x, y, alpha);

        if let Some(ref stream) = *streaming {
            if stream.message_id == msg.id {
                y = draw_streaming_activity(cr, stream, area_x, y, area_w, alpha);
            }
        }

        if msg.is_tool_result {
            y = draw_tool_result_line(cr, msg, area_x, y, alpha);
        } else if let Some(ref content) = msg.content {
            y = draw_message_text(cr, content, msg.is_error, area_x, y, area_w, alpha);
        } else {
            y = draw_thinking_text(cr, area_x, y, alpha, state);
        }
    }

    for perm in permissions.iter() {
        y += 12.0;
        y = draw_permission_card(cr, state, perm, area_x, y, area_w, alpha);
    }

    if review.is_some() {
        if !messages.is_empty() || !permissions.is_empty() {
            y += 12.0;
        }
        y = draw_review_text(cr, state, area_x, y, area_w, alpha);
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

    cr.restore().ok();
}

fn draw_streaming_activity(
    cr: &cairo::Context,
    streaming: &PillStreaming,
    x: f64,
    mut y: f64,
    _w: f64,
    alpha: f64,
) -> f64 {
    cr.select_font_face(
        "Satoshi",
        cairo::FontSlant::Italic,
        cairo::FontWeight::Normal,
    );
    cr.set_font_size(12.0);
    cr.set_source_rgba(1.0, 1.0, 1.0, 0.5 * alpha);

    for tc in &streaming.tool_calls {
        let text = if tc.done {
            format!("Used {}", tc.name)
        } else {
            format!("Using {}…", tc.name)
        };
        cr.move_to(x, y + 12.0);
        let _ = cr.show_text(&text);
        y += 16.0;
    }

    if !streaming.reasoning.is_empty() {
        let label = if streaming.is_streaming {
            "Thinking…"
        } else {
            "Thought process"
        };
        cr.move_to(x, y + 12.0);
        let _ = cr.show_text(label);
        y += 16.0;
    }

    y
}

fn draw_thinking_text(cr: &cairo::Context, x: f64, y: f64, alpha: f64, state: &PillState) -> f64 {
    let text = "Thinking";
    cr.select_font_face(
        "Satoshi",
        cairo::FontSlant::Normal,
        cairo::FontWeight::Normal,
    );
    cr.set_font_size(14.0);
    // The returned height is what the caller lays out after, and the caller
    // assigns it to the panel's cursor, so this cannot answer with a number
    // nothing was drawn at: zero would move every later message, permission and
    // review card back to the top of the panel. A font that cannot be measured
    // leaves the cursor where it was, which is where the label would have gone.
    let Ok(extents) = cr.text_extents(text) else {
        return y;
    };

    let shimmer = state.shimmer_phase.get();
    let text_y = y + 14.0;

    cr.save().ok();
    cr.rectangle(x, y, extents.width() + 4.0, 20.0);
    cr.clip();

    let grad_offset = shimmer * extents.width() * 4.0 - extents.width();
    let gradient = cairo::LinearGradient::new(
        x + grad_offset,
        0.0,
        x + grad_offset + extents.width() * 2.0,
        0.0,
    );
    gradient.add_color_stop_rgba(0.0, 1.0, 1.0, 1.0, 0.34 * alpha);
    gradient.add_color_stop_rgba(0.5, 1.0, 1.0, 1.0, 0.92 * alpha);
    gradient.add_color_stop_rgba(1.0, 1.0, 1.0, 1.0, 0.34 * alpha);
    cr.set_source(&gradient).ok();
    cr.move_to(x, text_y);
    let _ = cr.show_text(text);

    cr.restore().ok();
    y + 20.0
}

/// The transcript under review, drawn in the panel body like an assistant
/// message. The text comes from the entry, which is loaded with the transcript
/// when the review arrives, so what is shown here is exactly what will be
/// inserted, edits included. It scrolls with the rest of the panel, so there is
/// no cap on its length.
fn draw_review_text(
    cr: &cairo::Context,
    state: &PillState,
    x: f64,
    y: f64,
    w: f64,
    alpha: f64,
) -> f64 {
    cr.set_source_rgba(1.0, 1.0, 1.0, 0.5 * alpha);
    cr.select_font_face("Satoshi", cairo::FontSlant::Normal, cairo::FontWeight::Bold);
    cr.set_font_size(11.0);
    cr.move_to(x, y + 12.0);
    let _ = cr.show_text("REVIEW TRANSCRIPT");

    let mut text_y = y + REVIEW_TITLE_HEIGHT;

    cr.select_font_face(
        "Satoshi",
        cairo::FontSlant::Normal,
        cairo::FontWeight::Normal,
    );
    cr.set_font_size(14.0);
    cr.set_source_rgba(1.0, 1.0, 1.0, 0.92 * alpha);
    let text = state.entry_text.borrow();
    let (preview, _) = rust_pill_shared::bound_review_preview_text(&text);
    for line in wrap_text(cr, preview.as_str(), w)
        .into_iter()
        .take(rust_pill_shared::MAX_REVIEW_PREVIEW_LINES)
    {
        cr.move_to(x, text_y + REVIEW_LINE_HEIGHT * 0.75);
        let _ = cr.show_text(&line);
        text_y += REVIEW_LINE_HEIGHT;
    }

    text_y
}

/// The decisions the user can take on the transcript. Drawn as a fixed row
/// above the input bar, so a long transcript can scroll behind it without ever
/// taking the buttons with it.
fn draw_review_actions(
    cr: &cairo::Context,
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
    // Measure at the size the labels are actually drawn at, which is 11px Normal
    // (see the set_font_size further down, just before `show_text`). Nothing in
    // this function set a font before this point, so `text_extents` was measuring
    // against whatever the previous call left behind -- 14px from
    // `draw_review_text`, against 11px at the draw site, so about a quarter wider
    // per label. Because `row_width` is the sum of those widths, the hint
    // was budgeted less room than it actually had and elided further than the
    // overlap this measuring exists to prevent.
    cr.select_font_face(
        "Satoshi",
        cairo::FontSlant::Normal,
        cairo::FontWeight::Normal,
    );
    cr.set_font_size(11.0);
    let btn_widths: Vec<f64> = buttons
        .iter()
        .map(|(label, _, _)| {
            let text_width = cr.text_extents(label).map(|ext| ext.width()).unwrap_or(0.0);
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
        cr.text_extents(s).map(|ext| ext.width()).unwrap_or(0.0)
    });
    if !hint.is_empty() {
        cr.set_source_rgba(1.0, 1.0, 1.0, 0.45 * alpha);
        cr.select_font_face(
            "Satoshi",
            cairo::FontSlant::Normal,
            cairo::FontWeight::Normal,
        );
        cr.set_font_size(11.0);
        cr.move_to(hint_x, y + REVIEW_ACTIONS_HEIGHT / 2.0 + 4.0);
        let _ = cr.show_text(&hint);
    }

    let btn_y = y + (REVIEW_ACTIONS_HEIGHT - PERM_BUTTON_HEIGHT) / 2.0;
    let mut btn_x = panel_x + panel_w - PANEL_CONTENT_SIDE_INSET;

    for ((label, action, text_alpha), btn_w) in buttons.into_iter().zip(btn_widths) {
        btn_x -= btn_w;

        rounded_rect(cr, btn_x, btn_y, btn_w, PERM_BUTTON_HEIGHT, 6.0);
        cr.set_source_rgba(1.0, 1.0, 1.0, 0.08 * alpha);
        let _ = cr.fill();

        rounded_rect(
            cr,
            btn_x + 0.5,
            btn_y + 0.5,
            btn_w - 1.0,
            PERM_BUTTON_HEIGHT - 1.0,
            5.5,
        );
        cr.set_source_rgba(1.0, 1.0, 1.0, 0.15 * alpha);
        cr.set_line_width(1.0);
        let _ = cr.stroke();

        cr.set_source_rgba(1.0, 1.0, 1.0, text_alpha * alpha);
        cr.select_font_face(
            "Satoshi",
            cairo::FontSlant::Normal,
            cairo::FontWeight::Normal,
        );
        cr.set_font_size(11.0);
        // Cairo only fails to measure when the font backend is in an error
        // state. Draw the label at a sane offset rather than dropping it.
        let (label_x, label_y) = match cr.text_extents(label) {
            Ok(ext) => (
                btn_x + (btn_w - ext.width()) / 2.0 - ext.x_bearing(),
                btn_y + (PERM_BUTTON_HEIGHT - ext.height()) / 2.0 - ext.y_bearing(),
            ),
            Err(_) => (btn_x + 8.0, btn_y + PERM_BUTTON_HEIGHT * 0.7),
        };
        cr.move_to(label_x, label_y);
        let _ = cr.show_text(label);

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

#[allow(clippy::too_many_arguments)]
fn draw_permission_card(
    cr: &cairo::Context,
    state: &PillState,
    perm: &PillPermission,
    x: f64,
    y: f64,
    w: f64,
    alpha: f64,
) -> f64 {
    let card_h = PERM_CARD_HEIGHT;

    rounded_rect(cr, x, y, w, card_h, 12.0);
    cr.set_source_rgba(1.0, 1.0, 1.0, 0.06 * alpha);
    let _ = cr.fill();

    rounded_rect(cr, x + 0.5, y + 0.5, w - 1.0, card_h - 1.0, 11.5);
    cr.set_source_rgba(1.0, 1.0, 1.0, 0.12 * alpha);
    cr.set_line_width(1.0);
    let _ = cr.stroke();

    let tool_label = perm.description.as_deref().unwrap_or(&perm.tool_name);
    cr.set_source_rgba(1.0, 1.0, 1.0, 0.82 * alpha);
    cr.select_font_face("Satoshi", cairo::FontSlant::Normal, cairo::FontWeight::Bold);
    cr.set_font_size(12.0);
    cr.move_to(x + 12.0, y + 18.0);
    let _ = cr.show_text(tool_label);

    if let Some(ref reason) = perm.reason {
        cr.set_source_rgba(1.0, 1.0, 1.0, 0.5 * alpha);
        cr.select_font_face(
            "Satoshi",
            cairo::FontSlant::Normal,
            cairo::FontWeight::Normal,
        );
        cr.set_font_size(11.0);
        cr.move_to(x + 12.0, y + 32.0);
        let _ = cr.show_text(reason);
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

        rounded_rect(cr, btn_x, btn_y, btn_w, PERM_BUTTON_HEIGHT, 6.0);
        cr.set_source_rgba(1.0, 1.0, 1.0, 0.08 * alpha);
        let _ = cr.fill();

        rounded_rect(
            cr,
            btn_x + 0.5,
            btn_y + 0.5,
            btn_w - 1.0,
            PERM_BUTTON_HEIGHT - 1.0,
            5.5,
        );
        cr.set_source_rgba(1.0, 1.0, 1.0, 0.15 * alpha);
        cr.set_line_width(1.0);
        let _ = cr.stroke();

        cr.set_source_rgba(1.0, 1.0, 1.0, text_alpha * alpha);
        cr.select_font_face(
            "Satoshi",
            cairo::FontSlant::Normal,
            cairo::FontWeight::Normal,
        );
        cr.set_font_size(11.0);
        // The label is skipped rather than unwrapped, but the button is still
        // registered as a click region: a font that cannot be measured leaves the
        // geometry correct and denying or allowing must keep working.
        if let Ok(ext) = cr.text_extents(label) {
            cr.move_to(
                btn_x + (btn_w - ext.width()) / 2.0 - ext.x_bearing(),
                btn_y + (PERM_BUTTON_HEIGHT - ext.height()) / 2.0 - ext.y_bearing(),
            );
            let _ = cr.show_text(label);
        }

        let (region, next_x) = permission_button(
            &perm.id,
            2 - i,
            btn_x,
            btn_y,
            btn_w,
            PERM_BUTTON_HEIGHT,
            PERM_BUTTON_GAP,
        );
        state.click_regions_staging.borrow_mut().push(region);
        btn_x = next_x;
    }

    y + card_h
}

fn draw_user_prompt_preview(
    cr: &cairo::Context,
    panel_x: f64,
    panel_y: f64,
    panel_w: f64,
    prompt: &str,
    alpha: f64,
) {
    cr.set_source_rgba(1.0, 1.0, 1.0, 0.5 * alpha);
    cr.select_font_face(
        "Satoshi",
        cairo::FontSlant::Normal,
        cairo::FontWeight::Normal,
    );
    cr.set_font_size(14.0);

    let max_w = panel_w * 0.5;
    let display = rust_pill_shared::ellipsize_to_fit(
        prompt,
        |candidate| matches!(cr.text_extents(candidate), Ok(ext) if ext.width() <= max_w),
    );

    let Ok(ext) = cr.text_extents(&display) else {
        return;
    };
    let tx = panel_x + panel_w - PANEL_HEADER_OFFSET_RIGHT - ext.width() - ext.x_bearing();
    let ty = panel_y + PANEL_HEADER_OFFSET_TOP + HEADER_BUTTON_SIZE / 2.0
        - ext.height() / 2.0
        - ext.y_bearing();
    cr.move_to(tx, ty);
    let _ = cr.show_text(&display);
}

#[derive(Debug, Clone, Copy)]
enum ButtonIcon {
    Close,
    OpenInNew,
}

fn draw_panel_button(cr: &cairo::Context, x: f64, y: f64, size: f64, alpha: f64, icon: ButtonIcon) {
    rounded_rect(cr, x, y, size, size, size / 4.0);
    cr.set_source_rgba(1.0, 1.0, 1.0, 0.06 * alpha);
    let _ = cr.fill();

    let cx = x + size / 2.0;
    let cy = y + size / 2.0;
    let icon_size = 7.0;

    cr.set_source_rgba(1.0, 1.0, 1.0, 0.82 * alpha);
    cr.set_line_width(1.5);
    cr.set_line_cap(cairo::LineCap::Round);

    match icon {
        ButtonIcon::Close => {
            cr.move_to(cx - icon_size / 2.0, cy - icon_size / 2.0);
            cr.line_to(cx + icon_size / 2.0, cy + icon_size / 2.0);
            let _ = cr.stroke();
            cr.move_to(cx + icon_size / 2.0, cy - icon_size / 2.0);
            cr.line_to(cx - icon_size / 2.0, cy + icon_size / 2.0);
            let _ = cr.stroke();
        }
        ButtonIcon::OpenInNew => {
            let s = icon_size * 0.5;
            cr.move_to(cx - s, cy + s);
            cr.line_to(cx + s, cy - s);
            let _ = cr.stroke();
            cr.move_to(cx, cy - s);
            cr.line_to(cx + s, cy - s);
            cr.line_to(cx + s, cy);
            let _ = cr.stroke();
            cr.move_to(cx - s, cy - s * 0.3);
            cr.line_to(cx - s, cy + s);
            cr.line_to(cx + s * 0.3, cy + s);
            let _ = cr.stroke();
        }
    }
}

fn draw_keyboard_button(cr: &cairo::Context, state: &PillState, ww: f64, wh: f64) {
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

    cr.save().ok();
    cr.translate(btn_x + KB_BUTTON_SIZE / 2.0, btn_y + KB_BUTTON_SIZE / 2.0);
    cr.scale(scale, scale);
    cr.translate(-(KB_BUTTON_SIZE / 2.0), -(KB_BUTTON_SIZE / 2.0));

    cr.arc(
        KB_BUTTON_SIZE / 2.0,
        KB_BUTTON_SIZE / 2.0,
        KB_BUTTON_SIZE / 2.0,
        0.0,
        TAU,
    );
    cr.set_source_rgba(0.0, 0.0, 0.0, 0.92 * alpha);
    let _ = cr.fill();

    cr.arc(
        KB_BUTTON_SIZE / 2.0,
        KB_BUTTON_SIZE / 2.0,
        KB_BUTTON_SIZE / 2.0 - 0.5,
        0.0,
        TAU,
    );
    cr.set_source_rgba(1.0, 1.0, 1.0, BORDER_ALPHA * alpha);
    cr.set_line_width(1.0);
    let _ = cr.stroke();

    let cx = KB_BUTTON_SIZE / 2.0;
    let cy = KB_BUTTON_SIZE / 2.0;
    let kw = 12.0;
    let kh = 8.0;
    let kx = cx - kw / 2.0;
    let ky = cy - kh / 2.0;

    rounded_rect(cr, kx, ky, kw, kh, 1.5);
    cr.set_source_rgba(1.0, 1.0, 1.0, 0.7 * alpha);
    cr.set_line_width(1.0);
    let _ = cr.stroke();

    cr.set_source_rgba(1.0, 1.0, 1.0, 0.7 * alpha);
    for row in 0..2 {
        let dots = if row == 0 { 3 } else { 2 };
        let row_y = ky + 2.5 + row as f64 * 3.5;
        let total_w = (dots - 1) as f64 * 3.0;
        let start_x = cx - total_w / 2.0;
        for d in 0..dots {
            let dx = start_x + d as f64 * 3.0;
            cr.rectangle(dx - 0.5, row_y - 0.5, 1.0, 1.0);
            let _ = cr.fill();
        }
    }

    cr.restore().ok();

    if kb_t > 0.5 {
        state.click_regions_staging.borrow_mut().push({
            let (x, y, w, h) = painted_hit_rect(btn_x, btn_y, KB_BUTTON_SIZE, scale);
            ClickRegion::rect(x, y, w, h, ClickAction::KeyboardButton)
        });
    }
}

/// The click target of a button painted at `scale` about its centre.
///
/// The buttons shrink in on their entrance, so a full-size target would accept clicks
/// on the transparent margin around a button that is still growing. The target shrinks
/// with the paint, centred on the same point.
fn painted_hit_rect(x: f64, y: f64, size: f64, scale: f64) -> (f64, f64, f64, f64) {
    let side = size * scale;
    let inset = (size - side) / 2.0;
    (x + inset, y + inset, side, side)
}

/// Fill and press scale for a side control, from the live pointer sample.
fn control_paint(state: &PillState, x: f64, y: f64) -> rust_pill_shared::controls::ControlPaint {
    rust_pill_shared::controls::control_paint(
        state.hover_intent.borrow().pointer(),
        state.content_offset(),
        x,
        y,
        CONTROL_SIZE,
        rust_pill_shared::controls::ControlInput {
            button_held: state.button_held.get(),
            reduced_motion: crate::pill::reduced_motion(),
        },
    )
}

fn draw_cancel_button(cr: &cairo::Context, state: &PillState, ww: f64, wh: f64) {
    let t = state.cancel_t.get();
    if t < 0.01 {
        return;
    }

    let (pill_x, pill_y, pill_w, pill_h) = pill_position(state, ww, wh);
    // Cancel on the RIGHT side, fully clear of the pill body.
    let (btn_x, btn_y) =
        rust_pill_shared::controls::cancel_origin(pill_x, pill_y, pill_w, pill_h, CONTROL_SIZE);
    let cx = btn_x + CONTROL_SIZE / 2.0;
    let cy = btn_y + CONTROL_SIZE / 2.0;

    let paint = control_paint(state, btn_x, btn_y);
    let scale = (0.5 + 0.5 * t) * paint.scale;
    let glyph = rust_pill_shared::controls::control_glyph(CONTROL_SIZE);
    cr.save().ok();
    cr.translate(cx, cy);
    cr.scale(scale, scale);
    cr.translate(-cx, -cy);

    let radius = rust_pill_shared::controls::disc_radius(CONTROL_SIZE);
    cr.arc(cx, cy, radius, 0.0, TAU);
    // The controls sit outside the capsule, so their backdrop is the desktop,
    // which can be light. A grey fill keeps the disc and its white glyph apart
    // on any wallpaper; white at an alpha would vanish on a pale one.
    cr.set_source_rgba(paint.alpha, paint.alpha, paint.alpha, t);
    let _ = cr.fill();

    // The rim is the disc's own edge, drawn the way the keyboard disc beside the
    // pill draws it: a hairline a half pixel inside the fill, brightening under
    // the pointer.
    cr.arc(cx, cy, radius - 0.5, 0.0, TAU);
    cr.set_source_rgba(1.0, 1.0, 1.0, paint.border * t);
    cr.set_line_width(1.0);
    let _ = cr.stroke();

    let s = glyph.cross_arm;
    cr.set_source_rgba(1.0, 1.0, 1.0, t);
    cr.set_line_width(glyph.cross_stroke);
    cr.set_line_cap(cairo::LineCap::Round);
    cr.move_to(cx - s, cy - s);
    cr.line_to(cx + s, cy + s);
    let _ = cr.stroke();
    cr.move_to(cx + s, cy - s);
    cr.line_to(cx - s, cy + s);
    let _ = cr.stroke();

    cr.restore().ok();

    if t > 0.5 {
        state.click_regions_staging.borrow_mut().push({
            let (x, y, w, h) = painted_hit_rect(btn_x, btn_y, CONTROL_SIZE, scale);
            ClickRegion::rect(x, y, w, h, ClickAction::CancelDictation)
        });
    }
}

fn draw_pause_resume_button(cr: &cairo::Context, state: &PillState, ww: f64, wh: f64) {
    let t = state.cancel_t.get();
    if t < 0.01 {
        return;
    }

    let (pill_x, pill_y, _pill_w, pill_h) = pill_position(state, ww, wh);
    // Pause / resume on the LEFT side, fully clear of the pill body.
    let (pause_x, pause_y) =
        rust_pill_shared::controls::pause_origin(pill_x, pill_y, pill_h, CONTROL_SIZE);
    let pause_cx = pause_x + CONTROL_SIZE / 2.0;
    let pause_cy = pause_y + CONTROL_SIZE / 2.0;

    let paint = control_paint(state, pause_x, pause_y);
    let scale = (0.5 + 0.5 * t) * paint.scale;
    let paused = state.phase.get() == Phase::Paused;
    let glyph = rust_pill_shared::controls::control_glyph(CONTROL_SIZE);

    cr.save().ok();
    cr.translate(pause_cx, pause_cy);
    cr.scale(scale, scale);
    cr.translate(-pause_cx, -pause_cy);

    let radius = rust_pill_shared::controls::disc_radius(CONTROL_SIZE);
    cr.arc(pause_cx, pause_cy, radius, 0.0, TAU);
    cr.set_source_rgba(paint.alpha, paint.alpha, paint.alpha, t);
    let _ = cr.fill();

    cr.arc(pause_cx, pause_cy, radius - 0.5, 0.0, TAU);
    cr.set_source_rgba(1.0, 1.0, 1.0, paint.border * t);
    cr.set_line_width(1.0);
    let _ = cr.stroke();

    cr.set_source_rgba(1.0, 1.0, 1.0, t);
    cr.set_line_cap(cairo::LineCap::Round);
    if paused {
        // Resume: a closed play triangle, the same shape Windows draws. An open
        // chevron read as "next" rather than "play" at this size.
        cr.set_line_width(glyph.play_stroke);
        let s = glyph.play_half_height;
        cr.move_to(pause_cx + glyph.play_back_x, pause_cy - s);
        cr.line_to(pause_cx + glyph.play_tip_x, pause_cy);
        cr.line_to(pause_cx + glyph.play_back_x, pause_cy + s);
        cr.close_path();
        let _ = cr.stroke();
    } else {
        // Pause: two bars proportional to the control, matching the other
        // platforms so the glyph reads the same everywhere. The context is
        // already scaled above, so the bars use unscaled proportions.
        let bw = glyph.bar_half_width * 2.0;
        let bh = glyph.bar_half_height * 2.0;
        cr.rectangle(
            pause_cx - glyph.bar_offset - bw / 2.0,
            pause_cy - bh / 2.0,
            bw,
            bh,
        );
        cr.rectangle(
            pause_cx + glyph.bar_offset - bw / 2.0,
            pause_cy - bh / 2.0,
            bw,
            bh,
        );
        let _ = cr.fill();
    }

    cr.restore().ok();

    if t > 0.5 {
        let action = if paused {
            ClickAction::ResumeDictation
        } else {
            ClickAction::PauseDictation
        };
        state.click_regions_staging.borrow_mut().push({
            let (x, y, w, h) = painted_hit_rect(pause_x, pause_y, CONTROL_SIZE, scale);
            ClickRegion::rect(x, y, w, h, action)
        });
    }
}

fn draw_wrench_icon(cr: &cairo::Context, x: f64, y: f64, size: f64, alpha: f64) {
    cr.set_source_rgba(1.0, 1.0, 1.0, alpha);
    cr.set_line_width(1.0);
    cr.set_line_cap(cairo::LineCap::Round);
    let cx = x + size / 2.0;
    let cy = y + size / 2.0;
    let r = size * 0.35;
    cr.arc(cx, cy, r, 0.0, TAU);
    let _ = cr.stroke();
    cr.move_to(cx + r * 0.7, cy + r * 0.7);
    cr.line_to(cx + size * 0.4, cy + size * 0.4);
    let _ = cr.stroke();
}

// ── Text wrapping ─────────────────────────────────────────────────

fn wrap_text(cr: &cairo::Context, text: &str, max_width: f64) -> Vec<String> {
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
            if let Ok(extents) = cr.text_extents(&test) {
                if extents.width() > max_width && !current_line.is_empty() {
                    lines.push(current_line);
                    current_line = word.to_string();
                } else {
                    current_line = test;
                }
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

// ── Utility ───────────────────────────────────────────────────────

/// Walk a shared contour into the current cairo path.
///
/// The contour arrives already sampled in the layout's space, so this is the only
/// place the GTK renderer decides how a pill is shaped; it no longer calls
/// `rounded_rect` for the body at all.
fn trace_contour(cr: &cairo::Context, outline: &rust_pill_shared::contour::Contour) {
    let points = outline.points();
    let Some((first, rest)) = points.split_first() else {
        return;
    };
    cr.new_sub_path();
    cr.move_to(first.0, first.1);
    for (x, y) in rest {
        cr.line_to(*x, *y);
    }
    cr.close_path();
}

/// The same silhouette pulled in by `inset` toward the point it encloses.
///
/// Used for the border and the contact ring, which are drawn inside the body rather
/// than around it. A uniform inset along each sample's own radial direction is the
/// same construction the fill uses, so a dented outline stays dented at the same
/// place instead of the inset filling the dent back in.
fn inset_outline(
    outline: &rust_pill_shared::contour::Contour,
    inset: f64,
) -> rust_pill_shared::contour::Contour {
    outline.inset(inset)
}

fn rounded_rect(cr: &cairo::Context, x: f64, y: f64, w: f64, h: f64, r: f64) {
    let r = r.min(w / 2.0).min(h / 2.0);
    cr.new_sub_path();
    cr.arc(x + w - r, y + r, r, -PI / 2.0, 0.0);
    cr.arc(x + w - r, y + h - r, r, 0.0, PI / 2.0);
    cr.arc(x + r, y + h - r, r, PI / 2.0, PI);
    cr.arc(x + r, y + r, r, PI, 3.0 * PI / 2.0);
    cr.close_path();
}

/// Linear interpolation helper.
fn lerp(a: f64, b: f64, t: f64) -> f64 {
    a + (b - a) * t
}

// ── Flash blue border ────────────────────────────────────────────

/// Draws the fading blue border + glow after a successful action flash,
/// driven by `flash_blue_elapsed`.
fn draw_flash_blue(
    cr: &cairo::Context,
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
    let alpha = (t * PI).sin().max(0.0);
    if alpha < 0.01 {
        return;
    }

    if let Some(outline) = outline {
        let (gr, gg, gb) = FLASH_BLUE_GLOW_COLOR;
        trace_contour(cr, &outline.outset(FLASH_BLUE_INSET + 1.5));
        cr.set_source_rgba(gr, gg, gb, 0.35 * alpha);
        cr.set_line_width(FLASH_BLUE_BORDER_WIDTH + 2.0);
        let _ = cr.stroke();
        let (r, g, b) = FLASH_BLUE_COLOR;
        trace_contour(cr, &outline.outset(FLASH_BLUE_INSET));
        cr.set_source_rgba(r, g, b, alpha);
        cr.set_line_width(FLASH_BLUE_BORDER_WIDTH);
        let _ = cr.stroke();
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
    rounded_rect(cr, rx - 1.5, ry - 1.5, rw + 3.0, rh + 3.0, radius + 1.5);
    cr.set_source_rgba(gr, gg, gb, 0.35 * alpha);
    cr.set_line_width(FLASH_BLUE_BORDER_WIDTH + 2.0);
    let _ = cr.stroke();

    let (r, g, b) = FLASH_BLUE_COLOR;
    rounded_rect(cr, rx, ry, rw, rh, radius);
    cr.set_source_rgba(r, g, b, alpha);
    cr.set_line_width(FLASH_BLUE_BORDER_WIDTH);
    let _ = cr.stroke();
}

// ── Broadcast transcript ─────────────────────────────────────────

fn draw_broadcast_transcript(cr: &cairo::Context, state: &PillState, ww: f64, wh: f64) {
    let alpha = state.transcript_opacity.get();
    if alpha < 0.01 {
        return;
    }
    let text = state.transcript_text.borrow();
    if text.is_empty() {
        return;
    }

    cr.select_font_face(
        "Satoshi",
        cairo::FontSlant::Normal,
        cairo::FontWeight::Normal,
    );
    cr.set_font_size(TRANSCRIPT_FONT_SIZE);
    let extents = match cr.text_extents(&text) {
        Ok(e) => e,
        Err(_) => return,
    };
    let text_w = extents.width();
    let box_w = (text_w + TRANSCRIPT_PADDING_H * 2.0).min(TRANSCRIPT_MAX_WIDTH);

    let (_, pill_y, _, _) = pill_position(state, ww, wh);
    let box_x = (ww - box_w) / 2.0;
    let rise = (1.0 - alpha) * 6.0;
    let box_y = pill_y - TRANSCRIPT_GAP - TRANSCRIPT_HEIGHT + rise;

    rounded_rect(
        cr,
        box_x,
        box_y,
        box_w,
        TRANSCRIPT_HEIGHT,
        TRANSCRIPT_RADIUS,
    );
    cr.set_source_rgba(0.0, 0.0, 0.0, alpha);
    let _ = cr.fill();

    rounded_rect(
        cr,
        box_x + 0.5,
        box_y + 0.5,
        box_w - 1.0,
        TRANSCRIPT_HEIGHT - 1.0,
        TRANSCRIPT_RADIUS - 0.5,
    );
    cr.set_source_rgba(0.45, 0.75, 1.0, 0.35 * alpha);
    cr.set_line_width(1.0);
    let _ = cr.stroke();

    let tx = box_x + (box_w - text_w) / 2.0 - extents.x_bearing();
    let ty = box_y + (TRANSCRIPT_HEIGHT - extents.height()) / 2.0 - extents.y_bearing();
    cr.move_to(tx, ty);
    cr.set_source_rgba(1.0, 1.0, 1.0, 0.95 * alpha);
    let _ = cr.show_text(&text);
}

#[cfg(test)]
mod painted_hit_rect_tests {
    use super::painted_hit_rect;

    #[test]
    fn a_settled_button_keeps_its_full_target() {
        assert_eq!(
            painted_hit_rect(10.0, 20.0, 30.0, 1.0),
            (10.0, 20.0, 30.0, 30.0)
        );
    }

    #[test]
    fn a_growing_button_takes_clicks_only_on_its_painted_extent() {
        // Half size during the entrance: the target is centred on the same point, so
        // the margin the button has not reached is not clickable.
        let (x, y, w, h) = painted_hit_rect(10.0, 20.0, 30.0, 0.5);
        assert_eq!((x, y, w, h), (17.5, 27.5, 15.0, 15.0));
        assert_eq!(x + w / 2.0, 10.0 + 15.0);
        assert_eq!(y + h / 2.0, 20.0 + 15.0);
    }
}

#[cfg(test)]
mod press_dip_tests {
    use super::*;

    /// The dip is anticipation on the *painted* extent. It must never reach
    /// `pill_hit_box`, which shares this geometry: the rectangle it returns is what
    /// `input.rs` uses for `is_on_pill_at` and for the compositor's input shape, so a
    /// dip applied there shrinks the area that accepts a click. A press landing on the
    /// bottom row and released near the edge would then be outside the clickable shape
    /// and the release would not register at all.
    ///
    /// The mutation this catches: passing `dip` through to the hit box.
    #[test]
    fn the_press_dip_shrinks_the_painted_pill_but_not_the_hit_box() {
        let expand = 0.0;
        let inflate = 0.0;
        let dip = rust_pill_shared::PRESS_DIP;
        let painted = pill_extent(expand, inflate, dip);
        let hit = pill_extent(expand, inflate, 0.0);
        assert!(
            painted.0 < hit.0 && painted.1 < hit.1,
            "the dip has to be visible in the painted extent: {painted:?} vs {hit:?}"
        );
        // How much it gives up, from the constants rather than a guess. At the expanded
        // 120x32 size the dip takes 3% off the 32px short axis: 0.48px a side. At the
        // idle 48px width it takes 0.72px a side on the width, which is the number the
        // assert below measures. Both are sub-pixel, but the click that the dip must not
        // lose is the one on the final row, and a sub-pixel shrink is exactly what moves
        // that row outside the shape the compositor routed the click through.
        let lost = (hit.0 - painted.0) / 2.0;
        assert!(
            lost > 0.5,
            "the dip gives up {lost:.2}px a side, which is too fine to be the bug this \
             test is about -- if the constant changed, say so here"
        );
        // With no press there is nothing to give up, so the two agree exactly and the
        // idle pill's clickable area is unchanged from before this distinction existed.
        assert_eq!(pill_extent(expand, inflate, 0.0), hit);
    }
}

#[cfg(test)]
mod review_preview_tests {
    #[test]
    fn long_transcript_review_bounds_text() {
        let long_transcript = "Transcription word ".repeat(4000);
        let (preview, truncated) = rust_pill_shared::bound_review_preview_text(&long_transcript);
        assert!(truncated);
        assert!(preview.len() <= rust_pill_shared::MAX_REVIEW_PREVIEW_CHARS + 60);
    }
}
