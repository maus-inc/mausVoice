use std::ffi::c_void;
use std::mem::ManuallyDrop;

use windows::core::*;
use windows::Win32::Foundation::*;
use windows::Win32::Graphics::Direct2D::Common::*;
use windows::Win32::Graphics::Direct2D::*;
use windows::Win32::Graphics::DirectWrite::*;
use windows::Win32::Graphics::Dxgi::Common::*;
use windows::Win32::Graphics::Gdi::*;
use windows_numerics::{Matrix3x2, Vector2};

use crate::constants::{TOOLTIP_HEIGHT, WINDOW_H_TYPING, WINDOW_W_TYPING};

/// What `EndDraw` reported for a completed frame.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum FrameResult {
    /// Direct2D drew the frame; it is safe to upload and record.
    Presented,
    /// An ordinary failure: the frame did not draw, but the target is still good.
    Failed,
    /// `D2DERR_RECREATE_TARGET`: the device was lost and the target must be
    /// rebuilt before another frame can draw.
    Lost,
}

/// `D2DERR_RECREATE_TARGET`, the `EndDraw` result that asks for a new target.
const RECREATE_TARGET: i32 = 0x8899_000C_u32 as i32;

/// How much a `save` scope still owes the frame's tally when it closes.
///
/// A `restore` must not subtract from `frame_incomplete`: the tally says the frame
/// left something out, and closing the clip does not draw what was missing. It used
/// to pass `SaveState::clip_count` here, which counted only the clips that *were*
/// applied -- so a scope holding one applied clip and one skipped clip subtracted the
/// applied one and lost the skip with it, and the frame reported `Presented`.
fn released_tally(_clips_applied: usize) -> usize {
    0
}

/// What a frame is worth to its caller, given how it ended and what it left out.
///
/// `Failed` is the answer for a frame that reached `EndDraw` but is known to be
/// missing something -- a clip it could not apply, or a contour it could not build.
/// Calling that `Presented` would mark the boundary painted and leave the next
/// frame to an unrelated event, so the omission is decided here rather than by
/// `EndDraw` alone, which never hears about a factory failure.
fn frame_outcome(incomplete: bool, end: std::result::Result<(), i32>) -> FrameResult {
    match end {
        Err(code) if code == RECREATE_TARGET => FrameResult::Lost,
        _ if incomplete => FrameResult::Failed,
        Ok(()) => FrameResult::Presented,
        Err(_) => FrameResult::Failed,
    }
}

/// The frame's tally of paints that were skipped.
///
/// Every creation failure in the draw pass -- a clip, a contour, a brush, a gradient --
/// is a paint that did not happen, and the only way `end_frame` can tell the surface is
/// not worth presenting is this count. It is a type rather than a bare `Cell` so the
/// rule is testable without a Direct2D device: failure injection needs a live target,
/// but "a skip is counted once and an unskipped paint is not" does not.
#[derive(Debug, Default)]
struct FrameTally(std::cell::Cell<usize>);

impl FrameTally {
    /// Record one paint that was skipped. Answers nothing on purpose: a caller that
    /// could branch on the count would be deciding whether the frame matters, which is
    /// `frame_outcome`'s job at `end_frame` and nowhere else.
    fn skip(&self) {
        self.0.set(self.0.get() + 1);
    }

    /// How many paints this frame skipped. Read by the test that proves the
    /// counting rule; production reads [`Self::any`].
    #[cfg_attr(not(test), allow(dead_code))]
    fn count(&self) -> usize {
        self.0.get()
    }

    /// Clear at the start of a frame.
    fn reset(&self) {
        self.0.set(0);
    }

    /// Give back what a `restore` had counted: see `released_tally`.
    fn release(&self, released: usize) {
        self.0.set(self.0.get() - released);
    }

    fn any(&self) -> bool {
        self.0.get() > 0
    }
}

/// How the fixed drawing canvas maps onto a surface of this size.
///
/// The renderer lays out on a fixed canvas, so a surface that is not canvas-sized
/// has to be mapped rather than drawn into directly. Windows sizes the suggested
/// rect by the new scale against the old one, so the surface's ratio to the canvas
/// is the factor that keeps the pill the same size in points on screen, and it is
/// read from the bitmap the target built, so the mapping and the surface cannot
/// disagree. Both dimensions carry the same factor; the smaller absorbs rounding.
fn surface_scale(width: i32, height: i32) -> f64 {
    if width <= 0 || height <= 0 {
        return 1.0;
    }
    let scale = (width as f64 / CANVAS_W as f64).min(height as f64 / CANVAS_H as f64);
    if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    }
}

/// The canvas every draw call, click region and hit test is laid out on. The
/// window is this tall plus the below-selector slot, and a scale change shrinks
/// the surface below it, so the mapping in `begin_frame` is what keeps the
/// renderer and the surface describing the same pixels.
pub(crate) const CANVAS_W: i32 = WINDOW_W_TYPING;
pub(crate) const CANVAS_H: i32 =
    WINDOW_H_TYPING + rust_pill_shared::placement::below_slot_extra(TOOLTIP_HEIGHT) as i32;

enum ClipKind {
    AxisAligned,
    Layer,
    /// A clip the frame asked for that could not be applied: the geometry or its
    /// cast failed, so nothing was pushed. Popping it must do nothing, because
    /// pushing a layer without a matching pop would leave the frame clipped to a
    /// mask that is never released.
    Skipped,
}

struct SaveState {
    transform: Matrix3x2,
    clip_count: usize,
}

pub(crate) struct Gfx {
    factory: ID2D1Factory,
    rt: ID2D1DCRenderTarget,
    dw_factory: IDWriteFactory,
    pub(crate) hdc: HDC,
    bitmap: HBITMAP,
    /// The DC's original stock bitmap, restored before teardown.
    original_bitmap: HGDIOBJ,
    pub(crate) width: i32,
    pub(crate) height: i32,
    /// Maps the fixed logical canvas onto the surface. It is 1.0 until a scale
    /// change resizes the surface, so an unchanged window draws exactly as before.
    content_scale: f64,
    save_stack: Vec<SaveState>,
    clip_kinds: Vec<ClipKind>,
    /// Masks handed to `PushLayer`, which borrows a geometry for the lifetime of
    /// the layer rather than taking a reference of its own. Pushed and popped in
    /// lockstep with `clip_kinds`, so `layer_masks.last()` is the mask belonging to
    /// the `ClipKind::Layer` at the same depth.
    layer_masks: Vec<ID2D1Geometry>,
    current_transform: Matrix3x2,
    /// How much this frame left out: a clip that could not be applied, or a body
    /// contour that could not be built.
    ///
    /// A skipped clip is not a no-op for the *content*: the caller goes on painting
    /// into it, and `draw_edge_gradient` paints full-height rectangles, so their corner
    /// pixels land outside the rounded body. Continuing without the requested clip is
    /// how ink escapes the silhouette.
    /// A refused contour is worse, because the body itself is missing while the rest
    /// of the frame draws over it.
    ///
    /// Painting is therefore suppressed while this is non-zero, and the frame is
    /// reported as failed at `end_frame` -- a frame that never drew is owed another,
    /// which is the same rule an `EndDraw` failure follows. Suppressing rather than
    /// rejecting outright keeps the save/pop bookkeeping balanced, which is what the
    /// `ClipKind::Skipped` pop exists for.
    ///
    /// It is a per-frame tally, not a depth: `end_frame` clears it and no `restore`
    /// or `pop` subtracts from it, so a frame cannot talk itself back into looking
    /// complete by closing the clip that failed.
    frame_incomplete: FrameTally,
}

impl Drop for Gfx {
    fn drop(&mut self) {
        unsafe {
            // A bitmap cannot be deleted while selected into a DC. Restore the
            // original; destroying the DC first is also safe if restoration fails.
            let _ = SelectObject(self.hdc, self.original_bitmap);
            let _ = DeleteDC(self.hdc);
            let _ = DeleteObject(HGDIOBJ(self.bitmap.0));
        }
    }
}

/// SelectObject returns a null handle on bitmap failure (and HGDI_ERROR for
/// region failures). Neither value identifies the displaced object.
fn selection_succeeded(previous: HGDIOBJ) -> bool {
    !previous.0.is_null() && previous.0 as isize != -1
}

fn selection_error() -> Error {
    Error::new(HRESULT(0x8000_4005_u32 as i32), "SelectObject failed")
}

fn color(r: f64, g: f64, b: f64, a: f64) -> D2D1_COLOR_F {
    D2D1_COLOR_F {
        r: r as f32,
        g: g as f32,
        b: b as f32,
        a: a as f32,
    }
}

fn d2d_stops(stops: &[(f64, [f64; 4])]) -> Vec<D2D1_GRADIENT_STOP> {
    stops
        .iter()
        .map(|(pos, c)| D2D1_GRADIENT_STOP {
            position: *pos as f32,
            color: color(c[0], c[1], c[2], c[3]),
        })
        .collect()
}

fn centered_scale(current: Matrix3x2, cx: f64, cy: f64, sx: f64, sy: f64) -> Matrix3x2 {
    Matrix3x2::scale_around(sx as f32, sy as f32, vec2(cx, cy)) * current
}

fn vec2(x: f64, y: f64) -> Vector2 {
    Vector2 {
        X: x as f32,
        Y: y as f32,
    }
}

impl Gfx {
    pub(crate) fn new(width: i32, height: i32) -> Result<Self> {
        unsafe {
            let factory: ID2D1Factory = D2D1CreateFactory(D2D1_FACTORY_TYPE_SINGLE_THREADED, None)?;

            let props = D2D1_RENDER_TARGET_PROPERTIES {
                r#type: D2D1_RENDER_TARGET_TYPE_DEFAULT,
                pixelFormat: D2D1_PIXEL_FORMAT {
                    format: DXGI_FORMAT_B8G8R8A8_UNORM,
                    alphaMode: D2D1_ALPHA_MODE_PREMULTIPLIED,
                },
                dpiX: 0.0,
                dpiY: 0.0,
                usage: D2D1_RENDER_TARGET_USAGE_NONE,
                minLevel: D2D1_FEATURE_LEVEL_DEFAULT,
            };
            let rt = factory.CreateDCRenderTarget(&props)?;
            rt.SetAntialiasMode(D2D1_ANTIALIAS_MODE_PER_PRIMITIVE);
            rt.SetTextAntialiasMode(D2D1_TEXT_ANTIALIAS_MODE_GRAYSCALE);

            crate::font::install_embedded_satoshi();
            let dw_factory: IDWriteFactory = DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED)?;

            let screen_dc = GetDC(None);
            let hdc = CreateCompatibleDC(Some(screen_dc));
            ReleaseDC(None, screen_dc);

            // The DC is released by hand on the failure path, because nothing owns
            // it until the `Gfx` below is built: an early return here would leak
            // one device context per attempt. That matters more than it used to --
            // a lost target is rebuilt on every tick until it succeeds, so a
            // persistent DIB failure would leak at frame rate.
            let bitmap = match create_dib(hdc, width, height) {
                Ok(bitmap) => bitmap,
                Err(error) => {
                    let _ = DeleteDC(hdc);
                    return Err(error);
                }
            };

            let original_bitmap = SelectObject(hdc, HGDIOBJ(bitmap.0));
            if !selection_succeeded(original_bitmap) {
                let _ = DeleteDC(hdc);
                let _ = DeleteObject(HGDIOBJ(bitmap.0));
                return Err(selection_error());
            }

            Ok(Self {
                factory,
                rt,
                dw_factory,
                hdc,
                bitmap,
                original_bitmap,
                width,
                height,
                // Read from the surface, not assumed: a window created at a
                // display's own scale starts out larger than the canvas, and every
                // caller that converts canvas units into window pixels has to know
                // that from the first frame.
                content_scale: surface_scale(width, height),
                save_stack: Vec::new(),
                clip_kinds: Vec::new(),
                layer_masks: Vec::new(),
                current_transform: Matrix3x2::identity(),
                frame_incomplete: FrameTally::default(),
            })
        }
    }

    /// Rebuild the drawing surface at a new size.
    ///
    /// A per-monitor scale change hands the window a suggested rect whose size
    /// follows the new scale. The surface has to follow it, because every frame
    /// presents exactly `width` by `height` pixels through
    /// `UpdateLayeredWindow`: leaving the surface at its old size silently resizes
    /// the window back on the next frame, which undoes the suggestion, throws away
    /// the DPI handling, and leaves the pill rendered at the wrong scale until the
    /// next resize. Growing and shrinking are both real, so both take effect.
    pub(crate) fn resize(&mut self, width: i32, height: i32) -> Result<()> {
        if width == self.width && height == self.height {
            return Ok(());
        }
        if width <= 0 || height <= 0 {
            // Nothing to rebuild at a degenerate size, and the caller keeps the
            // surface it already has rather than binding an empty one.
            return Ok(());
        }
        unsafe {
            let bitmap = create_dib(self.hdc, width, height)?;
            let previous = SelectObject(self.hdc, HGDIOBJ(bitmap.0));
            if !selection_succeeded(previous) {
                let _ = DeleteObject(HGDIOBJ(bitmap.0));
                return Err(selection_error());
            }
            // The old bitmap is released only after the replacement is selected,
            // so the device context is never left pointing at a deleted object.
            let _ = DeleteObject(HGDIOBJ(self.bitmap.0));
            self.bitmap = bitmap;
        }
        self.width = width;
        self.height = height;
        self.content_scale = surface_scale(width, height);
        Ok(())
    }

    /// How the canvas maps onto the surface this target actually holds. Read
    /// rather than assumed, so a caller that publishes geometry cannot describe a
    /// surface the target does not have.
    pub(crate) fn content_scale(&self) -> f64 {
        self.content_scale
    }

    /// Bind the current bitmap before drawing. A failed bind means there is no
    /// frame to end or upload; preserve target-loss errors for the rebuild path.
    pub(crate) fn begin_frame(&mut self) -> std::result::Result<(), FrameResult> {
        self.save_stack.clear();
        self.clip_kinds.clear();
        self.layer_masks.clear();
        self.current_transform = Matrix3x2::identity();
        self.frame_incomplete.reset();
        unsafe {
            let rect = RECT {
                left: 0,
                top: 0,
                right: self.width,
                bottom: self.height,
            };
            self.rt
                .BindDC(self.hdc, &rect)
                .map_err(|error| frame_outcome(false, Err(error.code().0)))?;
            self.rt.BeginDraw();
            // A surface that followed a scale change is smaller than the canvas
            // the renderer lays out on, so the canvas is mapped onto it. Nothing
            // else knows the surface moved: every draw call, click region and hit
            // test works in canvas coordinates, which is what keeps the pill on
            // screen when the window lands on a lower-scale display.
            self.current_transform =
                Matrix3x2::scale(self.content_scale as f32, self.content_scale as f32);
            self.rt.SetTransform(&self.current_transform);
        }
        Ok(())
    }

    /// Ends the layer the clip stack names and releases the mask D2D borrowed for
    /// it. The mask has to outlive the `PushLayer` that took it and must die no
    /// earlier than the matching `PopLayer`, which is why it is released here
    /// rather than where it was created.
    fn pop_layer(&mut self) {
        // SAFETY: `clip_rounded_rect` pushes one `ClipKind::Layer` and exactly one
        // mask for each `PushLayer` it makes, and nothing else touches either
        // stack, so the two are always the same depth and this pop matches a push.
        unsafe {
            self.rt.PopLayer();
            drop(self.layer_masks.pop());
        }
    }

    /// Close the frame and report whether Direct2D drew it.
    ///
    /// `EndDraw` is where Direct2D reports the failures that happened anywhere in
    /// the frame, so discarding its result let a frame that never rendered count
    /// as a successful one. The caller then uploaded the bitmap and recorded the
    /// intended shape as painted, which is exactly the state that leaves a stale
    /// body on screen with nothing left asking for a retry.
    ///
    /// `D2DERR_RECREATE_TARGET` (`0x8899000C`) means the device was lost and the
    /// target has to be rebuilt before the next frame. That is reported
    /// separately from an ordinary failure so the caller can tell "this frame did
    /// not draw" from "nothing will draw until the target is rebuilt".
    pub(crate) fn end_frame(&mut self) -> FrameResult {
        while let Some(kind) = self.clip_kinds.pop() {
            unsafe {
                match kind {
                    ClipKind::AxisAligned => self.rt.PopAxisAlignedClip(),
                    ClipKind::Layer => self.pop_layer(),
                    ClipKind::Skipped => {}
                }
            }
        }
        self.save_stack.clear();
        // A clip that could not be applied means the frame is missing whatever that
        // clip was holding back, so it is not a frame that reached the screen. Reported
        // after `EndDraw` has run, so a lost target is still told apart from an ordinary
        // failure.
        let suppressed = self.frame_incomplete.any();
        self.frame_incomplete.reset();
        // A lost target still outranks an incomplete frame: retrying against it
        // draws nothing at all, so the caller has to rebuild first either way.
        let end = unsafe { self.rt.EndDraw(None, None) }.map_err(|error| error.code().0);
        frame_outcome(suppressed, end)
    }

    pub(crate) fn clear(&self) {
        unsafe {
            self.rt.Clear(Some(&color(0.0, 0.0, 0.0, 0.0)));
        }
    }

    pub(crate) fn save(&mut self) {
        self.save_stack.push(SaveState {
            transform: self.current_transform,
            clip_count: 0,
        });
    }

    pub(crate) fn restore(&mut self) {
        if let Some(state) = self.save_stack.pop() {
            for _ in 0..state.clip_count {
                if let Some(kind) = self.clip_kinds.pop() {
                    unsafe {
                        match kind {
                            ClipKind::AxisAligned => self.rt.PopAxisAlignedClip(),
                            ClipKind::Layer => self.pop_layer(),
                            ClipKind::Skipped => {}
                        }
                    }
                }
            }
            self.current_transform = state.transform;
            self.flush_transform();
            // Closing a clip releases what this frame left out: nothing. Routed
            // through a function so the rule has one statement rather than an absence
            // here, because the absence is what regressed -- subtracting
            // `state.clip_count` looked like bookkeeping and quietly counted only the
            // clips that *were* applied, so a scope with one applied and one skipped
            // clip lost the skip on exit and the frame reported `Presented`.
            self.frame_incomplete
                .release(released_tally(state.clip_count));
        }
    }

    /// Push `current_transform` to the target.
    ///
    /// Every transform change in this file ends here, because the target keeps its
    /// own copy: updating the Rust field alone would leave Direct2D drawing with the
    /// previous matrix. One statement rather than four keeps that true.
    fn flush_transform(&self) {
        unsafe {
            self.rt.SetTransform(&self.current_transform);
        }
    }

    pub(crate) fn translate(&mut self, dx: f64, dy: f64) {
        self.current_transform =
            Matrix3x2::translation(dx as f32, dy as f32) * self.current_transform;
        self.flush_transform();
    }

    pub(crate) fn scale(&mut self, sx: f64, sy: f64) {
        self.current_transform = Matrix3x2::scale(sx as f32, sy as f32) * self.current_transform;
        self.flush_transform();
    }

    pub(crate) fn scale_around(&mut self, cx: f64, cy: f64, sx: f64, sy: f64) {
        self.current_transform = centered_scale(self.current_transform, cx, cy, sx, sy);
        self.flush_transform();
    }

    pub(crate) fn clip_rect(&mut self, x: f64, y: f64, w: f64, h: f64) {
        unsafe {
            self.rt.PushAxisAlignedClip(
                &D2D_RECT_F {
                    left: x as f32,
                    top: y as f32,
                    right: (x + w) as f32,
                    bottom: (y + h) as f32,
                },
                D2D1_ANTIALIAS_MODE_PER_PRIMITIVE,
            );
        }
        self.clip_kinds.push(ClipKind::AxisAligned);
        if let Some(s) = self.save_stack.last_mut() {
            s.clip_count += 1;
        }
    }

    /// Clip everything drawn until the matching [`Self::restore`] to a contour.
    ///
    /// The interior of the pill is laid out against an axis-aligned box, but the
    /// silhouette is a sheared contour: on a diagonal lean the two disagree by about
    /// two pixels at the corners, and a gradient painted to the box would put ink
    /// outside the body. The GTK renderer clips its interior to the contour for this
    /// reason; this is the same clip, expressed as a Direct2D geometric layer because
    /// the geometry is a path rather than a rounded rectangle.
    ///
    /// A geometry that cannot be built records a skipped clip, exactly as
    /// `clip_rounded_rect` does. The matching restore stays balanced, and the
    /// incomplete frame is rejected after `EndDraw` rather than presented unclipped.
    pub(crate) fn clip_contour(&mut self, outline: &rust_pill_shared::contour::Contour) {
        let points = outline.points();
        if points.len() < 3 {
            self.skip_clip();
            return;
        }
        unsafe {
            let Ok(geom) = self.factory.CreatePathGeometry() else {
                self.skip_clip();
                return;
            };
            let Ok(sink) = geom.Open() else {
                self.skip_clip();
                return;
            };
            sink.BeginFigure(vec2(points[0].0, points[0].1), D2D1_FIGURE_BEGIN_FILLED);
            for (x, y) in &points[1..] {
                sink.AddLine(vec2(*x, *y));
            }
            // Closed, not open: the layer mask is built from the filled area, and an
            // open figure would leave the last edge unclipped.
            sink.EndFigure(D2D1_FIGURE_END_CLOSED);
            if sink.Close().is_err() {
                self.skip_clip();
                return;
            }
            let Ok(geom_id2d1) = geom.cast::<ID2D1Geometry>() else {
                self.skip_clip();
                return;
            };
            // Same ownership rule as `clip_rounded_rect`: `layer_masks` owns the mask
            // for as long as the layer borrows it, and `pop_layer` releases it.
            self.layer_masks.push(geom_id2d1);
            let mut params = D2D1_LAYER_PARAMETERS {
                contentBounds: D2D_RECT_F {
                    left: f32::MIN,
                    top: f32::MIN,
                    right: f32::MAX,
                    bottom: f32::MAX,
                },
                // Two references, and they need different lifetimes. This one is
                // handed *to* `PushLayer`, which borrows it rather than taking it, so
                // the caller still owns it and has to release it -- after the call,
                // because the parameters must stay valid through it. `layer_masks`
                // holds the other, and `pop_layer` releases that one when the layer
                // stops borrowing.
                geometricMask: ManuallyDrop::new(self.layer_masks.last().cloned()),
                maskAntialiasMode: D2D1_ANTIALIAS_MODE_PER_PRIMITIVE,
                maskTransform: Matrix3x2::identity(),
                opacity: 1.0,
                opacityBrush: ManuallyDrop::new(None),
                layerOptions: D2D1_LAYER_OPTIONS_NONE,
            };
            self.rt.PushLayer(&params, None);
            // The parameters' own reference, released now that `PushLayer` has
            // returned. Leaving it to `ManuallyDrop` was the leak: it stops Rust from
            // releasing the clone, and nothing else does, so every layer leaked one
            // native geometry and the draw pass opens five a frame.
            ManuallyDrop::drop(&mut params.geometricMask);
        }
        self.clip_kinds.push(ClipKind::Layer);
        if let Some(s) = self.save_stack.last_mut() {
            s.clip_count += 1;
        }
    }

    pub(crate) fn clip_rounded_rect(&mut self, x: f64, y: f64, w: f64, h: f64, r: f64) {
        unsafe {
            let Ok(geom) = self
                .factory
                .CreateRoundedRectangleGeometry(&D2D1_ROUNDED_RECT {
                    rect: D2D_RECT_F {
                        left: x as f32,
                        top: y as f32,
                        right: (x + w) as f32,
                        bottom: (y + h) as f32,
                    },
                    radiusX: r as f32,
                    radiusY: r as f32,
                })
            else {
                // Nothing was pushed, so the pop for this clip must be a no-op.
                self.skip_clip();
                return;
            };

            let Ok(geom_id2d1) = geom.cast::<ID2D1Geometry>() else {
                self.skip_clip();
                return;
            };
            // `PushLayer` borrows this geometry until the matching `PopLayer`, so
            // something has to own it for that long: `layer_masks` does, and
            // `pop_layer` releases it when the borrow ends.
            //
            // The parameters get their own reference. `ManuallyDrop` is not there to
            // leak it: it holds the value still while `PushLayer` borrows it, and the
            // explicit drop below releases it. What must not happen is handing over
            // the reference `cast()` took: nothing would release that one, so each
            // layer leaked one native geometry per frame, and the draw pass opens five
            // a frame.
            self.layer_masks.push(geom_id2d1);
            let mut params = D2D1_LAYER_PARAMETERS {
                contentBounds: D2D_RECT_F {
                    left: f32::MIN,
                    top: f32::MIN,
                    right: f32::MAX,
                    bottom: f32::MAX,
                },
                geometricMask: ManuallyDrop::new(self.layer_masks.last().cloned()),
                maskAntialiasMode: D2D1_ANTIALIAS_MODE_PER_PRIMITIVE,
                maskTransform: Matrix3x2::identity(),
                opacity: 1.0,
                opacityBrush: ManuallyDrop::new(None),
                layerOptions: D2D1_LAYER_OPTIONS_NONE,
            };
            self.rt.PushLayer(&params, None);
            // The parameters' own reference, released now that `PushLayer` has
            // returned; see `clip_contour`.
            ManuallyDrop::drop(&mut params.geometricMask);
        }
        self.clip_kinds.push(ClipKind::Layer);
        if let Some(s) = self.save_stack.last_mut() {
            s.clip_count += 1;
        }
    }

    /// Record that a clip the frame asked for could not be applied.
    ///
    /// The pop still has to be balanced: `ClipKind::Skipped` is pushed so the
    /// matching `restore` pops something and pushes no layer, and the frame's tally
    /// goes up so the frame is not passed off as whole. Seven call sites had this
    /// three-line sequence written out; one function keeps them from drifting.
    fn skip_clip(&mut self) {
        self.clip_kinds.push(ClipKind::Skipped);
        self.frame_incomplete.skip();
        // Counted in the *current* save scope, like the two clips that really apply.
        // `restore` pops `clip_count` entries, so a skipped clip left uncounted stays
        // on `clip_kinds` past its own scope: an inner scope that skipped one entry
        // then made the *outer* restore pop that entry instead of its own, and the
        // outer clip was never popped at all. The tally and the stack have to move
        // together, which is the whole reason this is one function.
        if let Some(state) = self.save_stack.last_mut() {
            state.clip_count += 1;
        }
    }

    /// A solid brush, or `None` when it cannot be created.
    ///
    /// Every painter in this file runs at frame rate, and creation fails for real
    /// reasons on that cadence: device loss, resource exhaustion, a render target
    /// being recreated underneath the frame. A missing shape for one frame is
    /// invisible beside taking the overlay down mid-session, so no path here
    /// unwraps. There used to be a panicking `brush()` beside this one, and the
    /// outline painters used this while the rounded rectangles, lines and text used
    /// that -- so the pill body survived a lost device and its own buttons did not.
    fn try_brush(&self, rgba: [f64; 4]) -> Option<ID2D1SolidColorBrush> {
        // Every solid painter goes through here, so this is the one place painting can
        // be held back for a clip that was never applied. A suppressed frame reports
        // `Failed` at `end_frame`, and the caller keeps the frame owed until a retry
        // draws it with the clip back in place.
        if self.frame_incomplete.any() {
            return None;
        }
        // A creation failure is reported by the creating call and never reaches
        // `EndDraw`. Left untallied, a body whose brush could not be made was skipped,
        // the rest of the frame drew over it, and `frame_outcome` heard `Ok(())` and
        // answered `Presented` -- so the boundary was recorded painted and nothing
        // asked for the frame again. The tally is a `Cell` for exactly this: every
        // painter takes `&self`, so the record cannot need a mutable borrow.
        match unsafe {
            self.rt
                .CreateSolidColorBrush(&color(rgba[0], rgba[1], rgba[2], rgba[3]), None)
        } {
            Ok(brush) => Some(brush),
            Err(_) => {
                self.frame_incomplete.skip();
                None
            }
        }
    }

    /// Build the outline's path and hand it to `paint`, answering whether it drew.
    ///
    /// The pill body is a shared contour rather than a rounded rectangle, so the two
    /// primitives that draw it are geometry-based: a fill and a stroke along the same
    /// sampled path the GTK and macOS renderers walk. Creation can fail for real
    /// reasons (device loss, resource exhaustion) on a call that runs every frame, so a
    /// failure skips the paint instead of panicking.
    ///
    /// `false` means a native creation failed and nothing was painted. Direct2D does
    /// *not* report a factory failure from `EndDraw`, so a caller that ignores this
    /// would let a body-less frame be called `Presented` -- the boundary marked painted,
    /// and no retry ever asked for. The callers record it in `frame_incomplete`.
    fn with_contour_geometry(
        &self,
        outline: &rust_pill_shared::contour::Contour,
        paint: impl FnOnce(&ID2D1PathGeometry),
    ) -> bool {
        let points = outline.points();
        if points.len() < 3 {
            return false;
        }
        unsafe {
            let Ok(geom) = self.factory.CreatePathGeometry() else {
                return false;
            };
            let Ok(sink) = geom.Open() else { return false };
            // `vec2` takes f64 and narrows inside, which is the one place this module
            // converts: casting at the call site as well produces `f32` arguments for a
            // signature that wants f64.
            sink.BeginFigure(vec2(points[0].0, points[0].1), D2D1_FIGURE_BEGIN_FILLED);
            for (x, y) in &points[1..] {
                sink.AddLine(vec2(*x, *y));
            }
            // Closed, not open: the fill rule treats an open figure as implicitly
            // closed but a stroke does not, so an open one would leave a gap at the
            // point the contour started from.
            sink.EndFigure(D2D1_FIGURE_END_CLOSED);
            if sink.Close().is_err() {
                return false;
            }
            paint(&geom);
        }
        true
    }

    pub(crate) fn fill_contour(
        &mut self,
        outline: &rust_pill_shared::contour::Contour,
        rgba: [f64; 4],
    ) {
        // Skipped, not fatal, for the same reason the geometry is: both run every
        // frame and both can fail for reasons the pill cannot act on.
        let Some(brush) = self.try_brush(rgba) else {
            return;
        };
        // The target is read out before the call because `&mut self` is what records a
        // failed creation, and a closure holding `&self` would borrow it twice.
        let rt = self.rt.clone();
        if !self.with_contour_geometry(outline, |geom| unsafe {
            rt.FillGeometry(geom, &brush, None);
        }) {
            self.frame_incomplete.skip();
        }
    }

    pub(crate) fn stroke_contour(
        &mut self,
        outline: &rust_pill_shared::contour::Contour,
        rgba: [f64; 4],
        width: f64,
    ) {
        let Some(brush) = self.try_brush(rgba) else {
            return;
        };
        let rt = self.rt.clone();
        let style = self.round_stroke_style();
        if !self.with_contour_geometry(outline, |geom| unsafe {
            rt.DrawGeometry(geom, &brush, width as f32, style.as_ref());
        }) {
            self.frame_incomplete.skip();
        }
    }

    pub(crate) fn fill_rounded_rect(&self, x: f64, y: f64, w: f64, h: f64, r: f64, rgba: [f64; 4]) {
        let r = r.min(w / 2.0).min(h / 2.0);
        // Skipped, not fatal: brush creation fails on device loss and resource
        // exhaustion, and a missing shape for one frame is invisible beside taking the
        // overlay down mid-session. Same rule the contour painters already follow.
        let Some(brush) = self.try_brush(rgba) else {
            return;
        };
        unsafe {
            self.rt.FillRoundedRectangle(
                &D2D1_ROUNDED_RECT {
                    rect: D2D_RECT_F {
                        left: x as f32,
                        top: y as f32,
                        right: (x + w) as f32,
                        bottom: (y + h) as f32,
                    },
                    radiusX: r as f32,
                    radiusY: r as f32,
                },
                &brush,
            );
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn stroke_rounded_rect(
        &self,
        x: f64,
        y: f64,
        w: f64,
        h: f64,
        r: f64,
        rgba: [f64; 4],
        width: f64,
    ) {
        let r = r.min(w / 2.0).min(h / 2.0);
        // Skipped, not fatal: brush creation fails on device loss and resource
        // exhaustion, and a missing shape for one frame is invisible beside taking the
        // overlay down mid-session. Same rule the contour painters already follow.
        let Some(brush) = self.try_brush(rgba) else {
            return;
        };
        unsafe {
            self.rt.DrawRoundedRectangle(
                &D2D1_ROUNDED_RECT {
                    rect: D2D_RECT_F {
                        left: x as f32,
                        top: y as f32,
                        right: (x + w) as f32,
                        bottom: (y + h) as f32,
                    },
                    radiusX: r as f32,
                    radiusY: r as f32,
                },
                &brush,
                width as f32,
                None,
            );
        }
    }

    pub(crate) fn fill_rect(&self, x: f64, y: f64, w: f64, h: f64, rgba: [f64; 4]) {
        // Skipped, not fatal: brush creation fails on device loss and resource
        // exhaustion, and a missing shape for one frame is invisible beside taking the
        // overlay down mid-session. Same rule the contour painters already follow.
        let Some(brush) = self.try_brush(rgba) else {
            return;
        };
        unsafe {
            self.rt.FillRectangle(
                &D2D_RECT_F {
                    left: x as f32,
                    top: y as f32,
                    right: (x + w) as f32,
                    bottom: (y + h) as f32,
                },
                &brush,
            );
        }
    }

    /// Round-cap, round-join stroke style shared by every line draw.
    ///
    /// A failure here is cosmetic. `None` is the default stroke that every caller
    /// already passes through `style.as_ref()`, so the frame is not tallied as
    /// incomplete: tallying it would suppress every later brush in the frame and make
    /// a persistent failure reject, and redraw, every frame.
    fn round_stroke_style(&self) -> Option<ID2D1StrokeStyle> {
        unsafe {
            self.factory
                .CreateStrokeStyle(
                    &D2D1_STROKE_STYLE_PROPERTIES {
                        startCap: D2D1_CAP_STYLE_ROUND,
                        endCap: D2D1_CAP_STYLE_ROUND,
                        lineJoin: D2D1_LINE_JOIN_ROUND,
                        ..Default::default()
                    },
                    None,
                )
                .ok()
        }
    }

    pub(crate) fn draw_line(&self, x1: f64, y1: f64, x2: f64, y2: f64, rgba: [f64; 4], width: f64) {
        // Skipped, not fatal: brush creation fails on device loss and resource
        // exhaustion, and a missing shape for one frame is invisible beside taking the
        // overlay down mid-session. Same rule the contour painters already follow.
        let Some(brush) = self.try_brush(rgba) else {
            return;
        };
        let style = self.round_stroke_style();
        unsafe {
            self.rt.DrawLine(
                vec2(x1, y1),
                vec2(x2, y2),
                &brush,
                width as f32,
                style.as_ref(),
            );
        }
    }

    /// Draw many segments that each carry their own colour and width.
    ///
    /// Used by the long-press ring, where every segment has a different alpha.
    /// The brush and stroke style are COM objects, so creating a pair per
    /// segment would mean hundreds of allocations per frame; instead both are
    /// created once and the brush colour is mutated in place.
    pub(crate) fn draw_line_shaded<I: IntoIterator<Item = rust_pill_shared::RingSegment>>(
        &self,
        segments: I,
    ) {
        let mut segments = segments.into_iter();
        // An empty frame must not pay for the brush, and a lazy iterator cannot
        // be asked for its length up front.
        let Some(first) = segments.next() else {
            return;
        };
        // Skipped, not fatal: brush creation fails on device loss and resource
        // exhaustion, and a missing shape for one frame is invisible beside taking the
        // overlay down mid-session. Same rule the contour painters already follow.
        let Some(brush) = self.try_brush([1.0, 1.0, 1.0, 1.0]) else {
            return;
        };
        let style = self.round_stroke_style();
        unsafe {
            for seg in std::iter::once(first).chain(segments) {
                let [r, g, b, a] = seg.rgba;
                brush.SetColor(&color(r, g, b, a));
                self.rt.DrawLine(
                    vec2(seg.x1, seg.y1),
                    vec2(seg.x2, seg.y2),
                    &brush,
                    seg.width as f32,
                    style.as_ref(),
                );
            }
        }
    }

    /// Stroke an open polyline as a single path, in one colour and width.
    ///
    /// Accepts the `(x, y, dist)` triples produced by `resample_perimeter` so
    /// callers can pass a sub-range without reallocating. Used by the
    /// long-press ring shadow, where each of the layered passes shares one
    /// colour and width: a single `DrawGeometry` per pass is far cheaper than
    /// per-segment `DrawLine` calls.
    ///
    /// Degenerate input is a no-op: fewer than two points has no line to
    /// stroke, and a non-positive width is backend-defined in D2D rather than
    /// reliably invisible, so it is rejected here instead of being handed to
    /// `DrawGeometry`.
    pub(crate) fn stroke_polyline(&self, points: &[(f64, f64, f64)], rgba: [f64; 4], width: f64) {
        if points.len() < 2 || width <= 0.0 {
            return;
        }
        unsafe {
            // Geometry creation talks to the D2D factory and the sink must be
            // closed before the geometry can be drawn. Both can fail for real
            // reasons (device loss, resource exhaustion) on a path that runs
            // every frame while the ring is held. A failed pass is counted so
            // the incomplete frame is retried rather than presented as complete.
            let Ok(geom) = self.factory.CreatePathGeometry() else {
                self.frame_incomplete.skip();
                return;
            };
            let Ok(sink) = geom.Open() else {
                self.frame_incomplete.skip();
                return;
            };
            sink.BeginFigure(vec2(points[0].0, points[0].1), D2D1_FIGURE_BEGIN_HOLLOW);
            for &(x, y, _) in &points[1..] {
                sink.AddLine(vec2(x, y));
            }
            sink.EndFigure(D2D1_FIGURE_END_OPEN);
            if sink.Close().is_err() {
                // An unclosed sink leaves the geometry unusable — drawing it
                // would be a no-op at best.
                self.frame_incomplete.skip();
                return;
            }
            // Skipped, not fatal: brush creation fails on device loss and resource
            // exhaustion, and a missing shape for one frame is invisible beside taking the
            // overlay down mid-session. Same rule the contour painters already follow.
            let Some(brush) = self.try_brush(rgba) else {
                return;
            };
            self.rt.DrawGeometry(
                &geom,
                &brush,
                width as f32,
                self.round_stroke_style().as_ref(),
            );
        }
    }

    pub(crate) fn fill_circle(&self, cx: f64, cy: f64, r: f64, rgba: [f64; 4]) {
        // Skipped, not fatal: brush creation fails on device loss and resource
        // exhaustion, and a missing shape for one frame is invisible beside taking the
        // overlay down mid-session. Same rule the contour painters already follow.
        let Some(brush) = self.try_brush(rgba) else {
            return;
        };
        unsafe {
            self.rt.FillEllipse(
                &D2D1_ELLIPSE {
                    point: vec2(cx, cy),
                    radiusX: r as f32,
                    radiusY: r as f32,
                },
                &brush,
            );
        }
    }

    pub(crate) fn stroke_circle(&self, cx: f64, cy: f64, r: f64, rgba: [f64; 4], width: f64) {
        // Skipped, not fatal: brush creation fails on device loss and resource
        // exhaustion, and a missing shape for one frame is invisible beside taking the
        // overlay down mid-session. Same rule the contour painters already follow.
        let Some(brush) = self.try_brush(rgba) else {
            return;
        };
        unsafe {
            self.rt.DrawEllipse(
                &D2D1_ELLIPSE {
                    point: vec2(cx, cy),
                    radiusX: r as f32,
                    radiusY: r as f32,
                },
                &brush,
                width as f32,
                None,
            );
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn fill_gradient_rect(
        &self,
        x: f64,
        y: f64,
        w: f64,
        h: f64,
        sx: f64,
        sy: f64,
        ex: f64,
        ey: f64,
        stops: &[(f64, [f64; 4])],
    ) {
        let d2d_stops = d2d_stops(stops);
        unsafe {
            // A gradient is paint, so its failure must not take the frame down -- but
            // it must still be *counted*. These paths used to `return` silently, unlike
            // `try_brush`, so the frame was called `Presented` with the gradient
            // missing and nothing asked for it again. Tallying it makes `end_frame`
            // report `Failed`, which is what keeps the frame owed.
            let Ok(stop_col) = self.rt.CreateGradientStopCollection(
                &d2d_stops,
                D2D1_GAMMA_2_2,
                D2D1_EXTEND_MODE_CLAMP,
            ) else {
                self.frame_incomplete.skip();
                return;
            };
            let Ok(brush) = self.rt.CreateLinearGradientBrush(
                &D2D1_LINEAR_GRADIENT_BRUSH_PROPERTIES {
                    startPoint: vec2(sx, sy),
                    endPoint: vec2(ex, ey),
                },
                None,
                &stop_col,
            ) else {
                // Same rule as the stop collection above: a gradient is paint, so the
                // frame is not worth taking down for it, but it is worth counting, or the
                // frame presents without the gradient and nothing asks again.
                self.frame_incomplete.skip();
                return;
            };
            self.rt.FillRectangle(
                &D2D_RECT_F {
                    left: x as f32,
                    top: y as f32,
                    right: (x + w) as f32,
                    bottom: (y + h) as f32,
                },
                &brush,
            );
        }
    }

    pub(crate) fn fill_flame_tongue(
        &self,
        cx: f64,
        base_y: f64,
        h: f64,
        hw: f64,
        sway: f64,
        stops: &[(f64, f64, f64, f64, f64)],
    ) {
        if h < 0.5 || hw < 0.5 {
            return;
        }
        let tip_x = cx + sway;
        let tip_y = base_y - h;
        let base_r = hw.min(h * 0.15);

        unsafe {
            // Skipped, not fatal, as everywhere else in this file: the flame runs
            // every frame and geometry creation can fail on a lost device.
            //
            // But *recorded*, because a skipped paint is not a complete frame. Both
            // of these returned without touching the tally, so a frame whose flame
            // never got built reported `Presented` as long as `EndDraw` succeeded --
            // and `frame_outcome`'s own doc names "a contour it could not build" as
            // exactly the case that has to read `Failed`, or the boundary is marked
            // painted with part of the pill missing and nothing asks for a retry.
            let Ok(geom) = self.factory.CreatePathGeometry() else {
                self.frame_incomplete.skip();
                return;
            };
            let Ok(sink) = geom.Open() else {
                self.frame_incomplete.skip();
                return;
            };

            sink.BeginFigure(vec2(cx - hw, base_y - base_r), D2D1_FIGURE_BEGIN_FILLED);

            // Left edge bezier to tip
            sink.AddBezier(&D2D1_BEZIER_SEGMENT {
                point1: vec2(cx - hw * 1.15, base_y - h * 0.35),
                point2: vec2(cx - hw * 0.12 + sway * 0.3, base_y - h * 0.72),
                point3: vec2(tip_x, tip_y),
            });

            // Right edge bezier from tip back down
            sink.AddBezier(&D2D1_BEZIER_SEGMENT {
                point1: vec2(cx + hw * 0.12 + sway * 0.3, base_y - h * 0.72),
                point2: vec2(cx + hw * 1.15, base_y - h * 0.35),
                point3: vec2(cx + hw, base_y - base_r),
            });

            // Rounded bottom arc from right to left
            sink.AddArc(&D2D1_ARC_SEGMENT {
                point: vec2(cx - hw, base_y - base_r),
                size: D2D_SIZE_F {
                    width: hw as f32,
                    height: hw as f32,
                },
                rotationAngle: 0.0,
                sweepDirection: D2D1_SWEEP_DIRECTION_CLOCKWISE,
                arcSize: D2D1_ARC_SIZE_SMALL,
            });

            sink.EndFigure(D2D1_FIGURE_END_CLOSED);
            if sink.Close().is_err() {
                self.frame_incomplete.skip();
                return;
            }

            let d2d_stops: Vec<D2D1_GRADIENT_STOP> = stops
                .iter()
                .map(|(pos, r, g, b, a)| D2D1_GRADIENT_STOP {
                    position: *pos as f32,
                    color: color(*r, *g, *b, *a),
                })
                .collect();

            // A gradient is paint, so its failure must not take the frame down -- but
            // it must still be *counted*. These paths used to `return` silently, unlike
            // `try_brush`, so the frame was called `Presented` with the gradient
            // missing and nothing asked for it again. Tallying it makes `end_frame`
            // report `Failed`, which is what keeps the frame owed.
            let Ok(stop_col) = self.rt.CreateGradientStopCollection(
                &d2d_stops,
                D2D1_GAMMA_2_2,
                D2D1_EXTEND_MODE_CLAMP,
            ) else {
                self.frame_incomplete.skip();
                return;
            };
            let Ok(brush) = self.rt.CreateLinearGradientBrush(
                &D2D1_LINEAR_GRADIENT_BRUSH_PROPERTIES {
                    startPoint: vec2(cx, base_y),
                    endPoint: vec2(cx, tip_y),
                },
                None,
                &stop_col,
            ) else {
                // Same rule as the stop collection above: a gradient is paint, so the
                // frame is not worth taking down for it, but it is worth counting, or the
                // frame presents without the gradient and nothing asks again.
                self.frame_incomplete.skip();
                return;
            };

            self.rt.FillGeometry(&geom, &brush, None);
        }
    }

    /// Paints the loading stage-text scrim: a black radial gradient, flat
    /// at the centre and fading out to the ellipse radii.
    pub(crate) fn fill_loading_scrim(&self, scrim: &rust_pill_shared::LoadingStageScrim) {
        let (cx, cy, radius_x, radius_y) = (
            scrim.center_x,
            scrim.center_y,
            scrim.radius_x,
            scrim.radius_y,
        );
        if !(radius_x > 0.0 && radius_y > 0.0 && radius_x.is_finite() && radius_y.is_finite()) {
            return;
        }
        let stops: Vec<(f64, [f64; 4])> = scrim
            .stops()
            .iter()
            .map(|(off, a)| (*off, [0.0, 0.0, 0.0, *a]))
            .collect();
        let d2d_stops = d2d_stops(&stops);
        unsafe {
            // A gradient is paint, so its failure must not take the frame down -- but
            // it must still be *counted*. These paths used to `return` silently, unlike
            // `try_brush`, so the frame was called `Presented` with the gradient
            // missing and nothing asked for it again. Tallying it makes `end_frame`
            // report `Failed`, which is what keeps the frame owed.
            let Ok(stop_col) = self.rt.CreateGradientStopCollection(
                &d2d_stops,
                D2D1_GAMMA_2_2,
                D2D1_EXTEND_MODE_CLAMP,
            ) else {
                self.frame_incomplete.skip();
                return;
            };
            let Ok(brush) = self.rt.CreateRadialGradientBrush(
                &D2D1_RADIAL_GRADIENT_BRUSH_PROPERTIES {
                    center: vec2(cx, cy),
                    gradientOriginOffset: vec2(0.0, 0.0),
                    radiusX: radius_x as f32,
                    radiusY: radius_y as f32,
                },
                None,
                &stop_col,
            ) else {
                // Same rule as the stop collection above: a gradient is paint, so the
                // frame is not worth taking down for it, but it is worth counting, or the
                // frame presents without the gradient and nothing asks again.
                self.frame_incomplete.skip();
                return;
            };
            self.rt.FillEllipse(
                &D2D1_ELLIPSE {
                    point: vec2(cx, cy),
                    radiusX: radius_x as f32,
                    radiusY: radius_y as f32,
                },
                &brush,
            );
        }
    }

    fn text_format(&self, size: f64, bold: bool, italic: bool) -> IDWriteTextFormat {
        crate::font::create_text_format(&self.dw_factory, size as f32, bold, italic)
    }

    pub(crate) fn measure_text(&self, text: &str, size: f64, bold: bool) -> (f64, f64) {
        let format = self.text_format(size, bold, false);
        let wide: Vec<u16> = text.encode_utf16().collect();
        unsafe {
            // A layout that cannot be created has no measurement to report, and there is
            // no honest zero to answer with: the callers do *not* read `(0.0, 0.0)` as
            // "no text". They feed it straight into label layout and button widths, so a
            // failed layout silently produces a frame with a collapsible label and
            // buttons sized to nothing -- a wrong frame, not an empty one. The old
            // comment claimed the callers skipped zero and that was simply untrue.
            //
            // So the failure is tallied, exactly as a skipped clip is. `end_frame` reads
            // the tally and refuses to present an incomplete frame, which is the same
            // treatment every other failed draw operation in this file gets, and the next
            // frame tries again. The zero is still returned, because a measurement has to
            // answer something and the caller is mid-layout by then.
            let Ok(layout) = self
                .dw_factory
                .CreateTextLayout(&wide, &format, 10000.0, 1000.0)
            else {
                self.frame_incomplete.skip();
                return (0.0, 0.0);
            };
            let mut metrics = DWRITE_TEXT_METRICS::default();
            if layout.GetMetrics(&mut metrics).is_err() {
                // An unreadable measurement is no more reliable than a failed
                // layout. Do not present a frame laid out with default zeros.
                self.frame_incomplete.skip();
                return (0.0, 0.0);
            }
            (
                metrics.widthIncludingTrailingWhitespace as f64,
                metrics.height as f64,
            )
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn draw_text_top_left(
        &self,
        text: &str,
        x: f64,
        y: f64,
        size: f64,
        bold: bool,
        italic: bool,
        rgba: [f64; 4],
    ) {
        // Skipped, not fatal: brush creation fails on device loss and resource
        // exhaustion, and a missing shape for one frame is invisible beside taking the
        // overlay down mid-session. Same rule the contour painters already follow.
        let Some(brush) = self.try_brush(rgba) else {
            return;
        };
        let format = self.text_format(size, bold, italic);
        let wide: Vec<u16> = text.encode_utf16().collect();
        unsafe {
            self.rt.DrawText(
                &wide,
                &format,
                &D2D_RECT_F {
                    left: x as f32,
                    top: y as f32,
                    right: (x + 2000.0) as f32,
                    bottom: (y + 2000.0) as f32,
                },
                &brush,
                D2D1_DRAW_TEXT_OPTIONS_NONE,
                DWRITE_MEASURING_MODE_NATURAL,
            );
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn draw_text_centered(
        &self,
        text: &str,
        x: f64,
        y: f64,
        w: f64,
        h: f64,
        size: f64,
        bold: bool,
        rgba: [f64; 4],
    ) {
        let (tw, th) = self.measure_text(text, size, bold);
        let tx = x + (w - tw) / 2.0;
        let ty = y + (h - th) / 2.0;
        self.draw_text_top_left(text, tx, ty, size, bold, false, rgba);
    }
}

unsafe fn create_dib(hdc: HDC, width: i32, height: i32) -> Result<HBITMAP> {
    let bmi = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: width,
            biHeight: -height,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        },
        ..Default::default()
    };
    let mut bits: *mut c_void = std::ptr::null_mut();
    CreateDIBSection(Some(hdc), &bmi, DIB_RGB_COLORS, &mut bits, None, 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn transformed_point(matrix: &Matrix3x2, x: f32, y: f32) -> (f32, f32) {
        (
            x * matrix.M11 + y * matrix.M21 + matrix.M31,
            x * matrix.M12 + y * matrix.M22 + matrix.M32,
        )
    }

    #[test]
    fn selected_object_must_be_a_real_handle() {
        assert!(!selection_succeeded(HGDIOBJ(std::ptr::null_mut())));
        assert!(!selection_succeeded(HGDIOBJ((-1_isize) as *mut c_void)));
        assert!(selection_succeeded(HGDIOBJ(std::ptr::dangling_mut())));
    }

    #[test]
    fn a_canvas_sized_surface_maps_one_to_one() {
        assert_eq!(surface_scale(CANVAS_W, CANVAS_H), 1.0);
    }

    #[test]
    fn a_smaller_surface_maps_the_canvas_onto_itself() {
        // Windows hands a lower-scale display a proportionally smaller rect, so
        // the ratio is what keeps the pill the same size in points.
        assert!((surface_scale(CANVAS_W / 2, CANVAS_H / 2) - 0.5).abs() < 1e-9);
        assert!((surface_scale(CANVAS_W * 3 / 2, CANVAS_H * 3 / 2) - 1.5).abs() < 1e-9);
    }

    #[test]
    fn a_degenerate_surface_leaves_the_mapping_alone() {
        // The resize refuses a non-positive size and keeps the old surface, so the
        // mapping must stay usable rather than become zero or NaN.
        assert_eq!(surface_scale(0, CANVAS_H), 1.0);
        assert_eq!(surface_scale(CANVAS_W, -1), 1.0);
    }

    #[test]
    fn a_non_uniform_surface_takes_the_smaller_ratio() {
        // Rounding can make one dimension a pixel off the other. Taking the
        // smaller keeps the whole canvas inside the bitmap, so nothing is clipped.
        let scale = surface_scale(CANVAS_W / 2, CANVAS_H);
        assert!((scale - 0.5).abs() < 1e-9);
    }

    #[test]
    fn closing_a_clip_does_not_clear_the_omission() {
        // The mutation this test exists for: `released_tally` answering the applied
        // clip count. A save that opened two clips, one applied and one skipped,
        // would then subtract one from the skip on exit and report the frame whole.
        assert_eq!(released_tally(0), 0);
        assert_eq!(released_tally(1), 0);
        assert_eq!(released_tally(5), 0);
    }

    #[test]
    fn a_skipped_paint_is_counted_and_an_unskipped_one_is_not() {
        // The mutation this guards: a creation failure that returns without tallying.
        // Three gradient paths did exactly that -- they were the only painters left
        // that could fail silently -- so the frame reported `Presented` with the
        // gradient missing and nothing asked for it again. Failure injection needs a
        // live Direct2D target; the rule that a skip is counted does not.
        let tally = FrameTally::default();
        assert_eq!(tally.count(), 0);
        assert!(!tally.any(), "a fresh frame is complete");
        tally.skip();
        assert_eq!(tally.count(), 1);
        assert!(
            tally.any(),
            "one skipped paint is enough to withhold the frame"
        );
        tally.skip();
        assert_eq!(tally.count(), 2);
        // A restored clip gives its own skip back and must not take another's.
        tally.release(1);
        assert_eq!(tally.count(), 1);
        // And the next frame starts clean rather than inheriting this one.
        tally.reset();
        assert_eq!(tally.count(), 0);
        assert!(!tally.any());
    }

    #[test]
    fn an_incomplete_frame_is_never_reported_as_presented() {
        // The mutation this test exists for: `frame_outcome` answering `Presented`
        // for an incomplete frame. `EndDraw` reported success in that case too --
        // a contour the factory refused never reaches it -- so the omission is the
        // only thing that can say the frame is not worth uploading.
        assert!(matches!(frame_outcome(true, Ok(())), FrameResult::Failed));
        assert!(matches!(
            frame_outcome(false, Ok(())),
            FrameResult::Presented
        ));
        // A lost target still wins, because a retry against it draws nothing.
        assert!(matches!(
            frame_outcome(true, Err(RECREATE_TARGET)),
            FrameResult::Lost
        ));
        assert!(matches!(frame_outcome(false, Err(1)), FrameResult::Failed));
    }

    #[test]
    fn centered_scale_keeps_the_pivot_and_parent_translation() {
        for (sx, sy) in [(0.92, 1.04), (1.0, 1.0), (0.5, 0.5)] {
            let parent = Matrix3x2::translation(40.0, 80.0);
            let matrix = centered_scale(parent, 120.0, 180.0, sx, sy);
            let pivot = transformed_point(&matrix, 120.0, 180.0);
            assert!((pivot.0 - 160.0).abs() < 0.001);
            assert!((pivot.1 - 260.0).abs() < 0.001);
            let point = transformed_point(&matrix, 130.0, 170.0);
            assert!((point.0 - (160.0 + 10.0 * sx as f32)).abs() < 0.001);
            assert!((point.1 - (260.0 - 10.0 * sy as f32)).abs() < 0.001);
        }
    }
}
