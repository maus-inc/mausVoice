//! The surface-recovery state shared by the pill renderers.
//!
//! A pill presents into an offscreen target that can be lost and rebuilt: Direct2D
//! gives up its device on a driver reset or a display change, and the window's own
//! size can change while there is no target to resize. The two requests meet in the
//! same place, and every mistake in this area so far has been an ordering one -- a
//! request that outlived the frame that spent it, or a loss that outlived the resize
//! that ended it -- so the state lives here, where it can be driven without a device.
//!
//! The recovery state is used by Windows; semantic frame ownership is also used by
//! macOS. The shared policy can run in tests without either native window system.
//!
//! Three facts are held separately:
//!
//! - the **pending size** is a request the last presentation could not apply, because
//!   there was no target to resize;
//! - the **lost size** is a target the last frame could not draw into, kept rather than
//!   dropped because the draw block is skipped entirely while the slot is empty and
//!   nothing else would ever ask again;
//! - the **applied scale** is what the next frame maps the pointer through, mirrored
//!   rather than assumed, so a refused resize leaves the state describing the surface
//!   that still exists.
//!
//! The invariant is that no request survives the frame that satisfied it: a rebuild
//! that took the pending size retires it. A bitmap resize alone cannot repair a lost
//! Direct2D target; only a successful rebuild retires the loss.

/// Coordinate mapping staged with a frame's hit regions and published with it.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct HitMapping {
    scale: f64,
    offset: (f64, f64),
}

impl HitMapping {
    pub fn new(scale: f64, offset: (f64, f64)) -> Self {
        Self {
            scale: if scale.is_finite() && scale > 0.0 {
                scale
            } else {
                1.0
            },
            offset,
        }
    }

    pub fn canvas_point(self, x: f64, y: f64) -> (f64, f64) {
        (x / self.scale, y / self.scale)
    }

    pub fn offset(self) -> (f64, f64) {
        self.offset
    }

    /// The scale this mapping divides window pixels by. A press records it so a
    /// later scale change can be converted against the scale the press was measured at.
    pub fn scale(self) -> f64 {
        self.scale
    }
}

impl Default for HitMapping {
    fn default() -> Self {
        Self::new(1.0, (0.0, 0.0))
    }
}

/// A failed upload keeps the old pixels, regions, and coordinate mapping together.
#[derive(Debug, Clone, Copy, Default)]
pub struct PresentedHitMapping {
    staged: HitMapping,
    presented: HitMapping,
}

impl PresentedHitMapping {
    pub fn stage(&mut self, mapping: HitMapping) {
        self.staged = mapping;
    }
    pub fn publish(&mut self) {
        self.presented = self.staged;
    }
    pub fn presented(&self) -> HitMapping {
        self.presented
    }
}

/// Tracks which semantic owner produced the last accepted frame.
///
/// A reused review/session identifier can leave and later return, so comparing
/// identifiers alone is insufficient. Increment on each owner transition, stage
/// with a draw and publish only when that draw reaches the surface.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct PresentedOwner {
    current: u64,
    staged: Option<u64>,
    presented: Option<u64>,
}

impl PresentedOwner {
    pub fn changed(&mut self) {
        self.current = self.current.wrapping_add(1);
    }

    pub fn stage(&mut self) {
        self.staged = Some(self.current);
    }

    pub fn publish(&mut self) {
        self.presented = self.staged;
    }

    pub fn is_current(&self) -> bool {
        self.presented == Some(self.current)
    }

    pub fn presented(&self) -> Option<u64> {
        self.presented
    }

    /// An editor can accept input only when its loaded text and the visible
    /// frame both belong to the current owner and the editor is applicable.
    pub fn owns_editor(&self, typing: bool, editor_generation: Option<u64>) -> bool {
        typing && self.is_current() && editor_generation == self.presented
    }
}

/// What the frame loop does next, given where the surface stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RecoveryStep {
    /// Nothing is owed: present normally.
    Present,
    /// A target must be built at this size before anything can be drawn.
    Rebuild((i32, i32)),
    /// There is a target, and this size still has to be applied to it.
    Resize((i32, i32)),
}

/// The sizes and the scale the recovery paths need, without a device.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SurfaceRecovery {
    pending: Option<(i32, i32)>,
    lost: Option<(i32, i32)>,
    scale: f64,
    has_target: bool,
}

impl Default for SurfaceRecovery {
    /// A target that exists at the default scale, with nothing owed.
    fn default() -> Self {
        Self {
            pending: None,
            lost: None,
            scale: 1.0,
            has_target: true,
        }
    }
}

impl SurfaceRecovery {
    /// The frame loop's next move.
    ///
    /// A rebuild outranks a resize: there is nothing to resize until a target exists,
    /// and the pending size is what the rebuild should take, because it is the newer
    /// request. That ordering is the whole reason both slots exist rather than being
    /// collapsed into one.
    pub fn step(&self) -> RecoveryStep {
        if let Some(lost) = self.lost {
            return RecoveryStep::Rebuild(self.rebuild_size(lost));
        }
        match self.pending {
            Some(size) if self.has_target => RecoveryStep::Resize(size),
            _ => RecoveryStep::Present,
        }
    }

    /// The size a rebuild should take.
    ///
    /// The pending size wins when there is one: it is the newer request, and a DPI
    /// change or a layout change that arrived while the rebuild was failing landed
    /// there. Rebuilding at the lost size instead would hand back a target for a window
    /// that no longer exists, and the frames until the pending resize applied would be
    /// drawn at the old scale.
    pub fn rebuild_size(&self, lost: (i32, i32)) -> (i32, i32) {
        self.pending.unwrap_or(lost)
    }

    /// A resize was refused: the window is the new size and the surface the old one.
    pub fn resize_refused(&mut self, size: (i32, i32)) {
        self.pending = Some(size);
    }

    /// Use a polled client size only when no explicit resize is already owed.
    pub fn resize_refused_if_none(&mut self, size: (i32, i32)) {
        if self.pending.is_none() {
            self.pending = Some(size);
        }
    }

    /// A resize was applied.
    ///
    /// A resize says nothing about the render target. `Gfx::resize` swaps the DIB and
    /// the device context it is selected into; it never touches `self.rt`. For a
    /// `CreateDCRenderTarget` Microsoft requires the target and its device-dependent
    /// resources to be recreated once `EndDraw` has returned `D2DERR_RECREATE_TARGET`,
    /// and `BindDC` is documented as binding a DC, not as repairing a lost target -- so
    /// there is no state in which a successful bitmap resize has made a lost target
    /// good. Clearing the loss here marked a target live that was not.
    ///
    /// The loss therefore stands, and the size goes into the request instead. That is
    /// the part a bare `return` would get wrong: leaving `lost` at the size recorded
    /// when the target failed would rebuild a fresh target for a window that has since
    /// changed size, on every tick, until something else corrected it. Writing the new
    /// size into `lost` keeps both facts -- the target is still lost, and it is owed at
    /// the size the resize just proved the window has.
    pub fn resize_applied(&mut self, size: (i32, i32), scale: f64) {
        self.pending = None;
        if self.lost.is_some() {
            // The rebuild has not happened, so the size the resize applied is the size
            // the rebuild must take. `rebuild_size` prefers `pending`, which is now
            // `None`, so this is the value it will answer.
            self.lost = Some(size);
        }
        self.has_target = self.lost.is_none();
        self.adopt_scale(scale);
    }

    /// A frame could not draw into the target.
    pub fn target_lost(&mut self, size: (i32, i32)) {
        self.lost = Some(size);
        self.has_target = false;
    }

    /// A rebuild succeeded at `size`.
    ///
    /// Only the pending size the rebuild actually used is retired. A request that
    /// arrived after the rebuild started is newer than the target and still owed.
    pub fn rebuild_succeeded(&mut self, size: (i32, i32), scale: f64) {
        self.lost = None;
        self.has_target = true;
        if self.pending == Some(size) {
            self.pending = None;
        }
        self.adopt_scale(scale);
    }

    /// A rebuild failed: the loss is kept rather than dropped.
    ///
    /// Dropping it would strand the pill: the draw block only runs while a target
    /// exists, so nothing would ever ask for another attempt.
    pub fn rebuild_failed(&mut self) {
        self.has_target = false;
    }

    /// The scale the next frame maps the pointer through.
    pub fn scale(&self) -> f64 {
        self.scale
    }

    /// The size of a target that has to be rebuilt, if one was lost.
    pub fn lost_size(&self) -> Option<(i32, i32)> {
        self.lost
    }

    /// The size waiting to be applied, for the frame loop.
    pub fn pending(&self) -> Option<(i32, i32)> {
        self.pending
    }

    /// Whether a target exists.
    pub fn has_target(&self) -> bool {
        self.has_target
    }

    /// A live target with an unapplied resize must not publish its old dimensions.
    pub fn can_present(&self) -> bool {
        self.has_target && self.pending.is_none() && self.lost.is_none()
    }

    /// A scale of zero or a NaN cannot describe a pixel, so it is not adopted.
    fn adopt_scale(&mut self, scale: f64) {
        if scale.is_finite() && scale > 0.0 {
            self.scale = scale;
        }
    }
}

/// Emit the review-ownership methods every backend's `PillState` answers.
///
/// The three states hold these five fields under the same names and types, and
/// all three answered `pending_review_id`, `owns_panel`, `panel_identity` and
/// `effective_window_mode` with byte-identical bodies. A review that owns the
/// panel is the rule behind hit testing, hover and the clickable window region,
/// so the copy that drifts is the one that lets a click land on a button the
/// user cannot see.
#[macro_export]
macro_rules! impl_review_state {
    ($ty:ty) => {
        impl $ty {
            /// The transcript waiting for a review decision, if there is one.
            pub(crate) fn pending_review_id(
                &self,
            ) -> ::core::option::Option<::std::string::String> {
                self.assistant_review
                    .borrow()
                    .as_ref()
                    .map(|review| review.id.clone())
            }

            /// Whether the panel, rather than the bare pill, owns the window.
            ///
            /// The assistant owns it while it runs, and a transcript under review
            /// owns it too: the review draws its buttons in the panel area, so hit
            /// testing, hover and the clickable window region all have to cover the
            /// panel even when no assistant session is open.
            pub(crate) fn owns_panel(&self) -> bool {
                self.assistant_active.get() || self.assistant_review.borrow().is_some()
            }

            /// Session and mode that own the panel's controls and editor.
            pub(crate) fn panel_identity(
                &self,
            ) -> (
                bool,
                ::std::string::String,
                ::core::option::Option<::std::string::String>,
                ::core::option::Option<::std::string::String>,
            ) {
                (
                    self.assistant_active.get(),
                    self.assistant_input_mode.borrow().clone(),
                    self.assistant_conversation_id.borrow().clone(),
                    self.pending_review_id(),
                )
            }

            /// The window mode to lay the content out in.
            ///
            /// A transcript under review needs the panel and its entry whatever
            /// size the desktop last asked for. The review and the window size
            /// arrive as two independent messages, so the pill decides its own
            /// room rather than drawing a panel into a pill-sized box until the
            /// other message lands.
            pub(crate) fn effective_window_mode(&self) -> $crate::window::WindowMode {
                if self.assistant_review.borrow().is_some() {
                    $crate::window::WindowMode::AssistantTyping
                } else {
                    self.window_mode.get()
                }
            }
        }
    };
}

#[cfg(test)]
mod tests {
    #[test]
    fn presented_owner_refuses_stale_and_reused_sessions() {
        let mut owner = super::PresentedOwner::default();
        assert!(!owner.is_current(), "nothing was presented at startup");
        owner.stage();
        owner.publish();
        assert!(owner.is_current());
        let first = owner.presented().unwrap();
        owner.changed(); // review A is replaced by B
        owner.stage(); // B's frame is rejected
        assert!(!owner.is_current());
        assert_eq!(owner.presented(), Some(first));
        owner.changed(); // A returns; it is still a new owner generation
        assert!(!owner.is_current());
        owner.publish(); // even a delayed publication of B remains stale
        assert!(!owner.is_current());
        owner.stage();
        owner.publish();
        assert!(owner.is_current());
        assert_ne!(owner.presented(), Some(first));
    }

    #[test]
    fn editor_accepts_only_its_drawn_owner_and_loaded_generation() {
        let mut owner = super::PresentedOwner::default();
        assert!(!owner.owns_editor(true, None));
        owner.stage();
        owner.publish();
        let first = owner.presented();
        assert!(!owner.owns_editor(false, first));
        assert!(!owner.owns_editor(true, None));
        assert!(owner.owns_editor(true, first));
        owner.changed(); // B arrives while A is visible.
        assert!(!owner.owns_editor(true, first));
        owner.stage(); // B draw is not yet published.
        assert!(!owner.owns_editor(true, first));
        owner.changed(); // A returns; identical ID is still a new generation.
        owner.publish(); // late publication of B must not authorize A.
        assert!(!owner.owns_editor(true, owner.presented()));
        owner.stage();
        owner.publish();
        assert!(!owner.owns_editor(true, first)); // field has not been reloaded.
        assert!(owner.owns_editor(true, owner.presented()));
    }

    #[test]
    fn rejected_frame_keeps_presented_hit_coordinates() {
        use super::{HitMapping, PresentedHitMapping};
        let mut mappings = PresentedHitMapping::default();
        let original = HitMapping::new(1.0, (20.0, 30.0));
        let next = HitMapping::new(0.5, (60.0, 80.0));
        mappings.stage(original);
        mappings.publish();
        mappings.stage(next); // the upload fails: no publication
        assert_eq!(
            mappings.presented().canvas_point(100.0, 120.0),
            (100.0, 120.0)
        );
        assert_eq!(mappings.presented().offset(), (20.0, 30.0));
        mappings.publish();
        assert_eq!(
            mappings.presented().canvas_point(100.0, 120.0),
            (200.0, 240.0)
        );
        assert_eq!(mappings.presented().offset(), (60.0, 80.0));
        assert_eq!(
            HitMapping::new(0.0, (0.0, 0.0)).canvas_point(100.0, 120.0),
            (100.0, 120.0)
        );
    }
    use super::*;

    /// A failed rebuild, then a successful resize of the parked surface, then the next
    /// tick.
    ///
    /// The resize must not end the loss. It swaps the bitmap and the device context,
    /// never the render target, and Microsoft requires the target to be recreated after
    /// `D2DERR_RECREATE_TARGET` -- `BindDC` binds a DC rather than repairing a lost
    /// target, so a successful bitmap resize is no evidence that the target came back.
    ///
    /// This test asserted the opposite for a while. The reasoning was that the resize
    /// had dealt with the size the target was lost at, so the loss was spent; that was
    /// true of the *size* and false of the *target*, and the size is what the second
    /// assertion below now pins.
    #[test]
    fn a_resize_does_not_end_a_loss_it_never_repaired() {
        let mut surface = SurfaceRecovery::default();
        surface.target_lost((600, 300));
        surface.rebuild_failed();
        assert_eq!(surface.step(), RecoveryStep::Rebuild((600, 300)));

        surface.resize_applied((800, 400), 1.5);
        assert_eq!(
            surface.step(),
            RecoveryStep::Rebuild((800, 400)),
            "the loss stands, and the rebuild is owed at the size the window now has"
        );
        assert_eq!(surface.scale(), 1.5);
    }

    /// A resize with no loss standing is just a request being spent.
    #[test]
    fn a_pending_resize_blocks_presentation_until_applied() {
        let mut surface = SurfaceRecovery::default();
        assert!(surface.can_present());
        surface.resize_refused((900, 600));
        assert!(surface.has_target());
        assert!(!surface.can_present());
        surface.resize_refused_if_none((600, 400));
        assert_eq!(
            surface.pending(),
            Some((900, 600)),
            "a poll cannot replace the explicit request"
        );
        surface.resize_applied((900, 600), 1.5);
        assert!(surface.can_present());
        surface.target_lost((900, 600));
        assert!(!surface.can_present());
        surface.resize_refused((1200, 800));
        surface.rebuild_succeeded((900, 600), 1.5);
        assert!(surface.has_target());
        assert!(
            !surface.can_present(),
            "newer pending size still blocks presentation"
        );
        surface.resize_applied((1200, 800), 2.0);
        assert!(surface.can_present());
    }

    #[test]
    fn a_resize_without_a_loss_leaves_the_target_live() {
        let mut surface = SurfaceRecovery::default();
        surface.resize_refused((800, 400));
        assert_eq!(surface.step(), RecoveryStep::Resize((800, 400)));

        surface.resize_applied((800, 400), 2.0);
        assert_eq!(surface.step(), RecoveryStep::Present);
        assert_eq!(surface.pending(), None);
        assert_eq!(surface.scale(), 2.0);
    }

    /// A rebuild at the size the resize recorded makes the target good.
    #[test]
    fn a_rebuild_after_a_resize_ends_the_loss_at_the_new_size() {
        let mut surface = SurfaceRecovery::default();
        surface.target_lost((600, 300));
        surface.rebuild_failed();
        surface.resize_applied((800, 400), 1.5);
        assert_eq!(surface.step(), RecoveryStep::Rebuild((800, 400)));

        surface.rebuild_succeeded((800, 400), 1.5);
        assert_eq!(surface.step(), RecoveryStep::Present);
    }

    /// A rebuild that took the pending size retires it.
    ///
    /// Before the fix the request survived, so the next tick resized the fresh target to
    /// the size it already had.
    #[test]
    fn a_rebuild_retires_the_pending_size_it_used() {
        let mut surface = SurfaceRecovery::default();
        surface.resize_refused((800, 400));
        surface.target_lost((600, 300));
        assert_eq!(
            surface.step(),
            RecoveryStep::Rebuild((800, 400)),
            "the rebuild takes the newer request"
        );

        surface.rebuild_succeeded((800, 400), 2.0);
        assert_eq!(surface.pending(), None, "the request was spent");
        assert_eq!(surface.step(), RecoveryStep::Present);
        assert_eq!(surface.scale(), 2.0);
    }

    /// A request that arrives while the rebuild is in flight is newer than it.
    ///
    /// The order here is the whole test. Queuing the 900x500 resize *after*
    /// `rebuild_succeeded` returned measured nothing: the rebuild had already retired
    /// everything it was going to, so the assertion passed just as happily against a
    /// `rebuild_succeeded` that cleared every pending request unconditionally. The
    /// resize has to be in flight when the rebuild completes, at the size the rebuild
    /// actually took, and the survivor has to be the one asked for next.
    #[test]
    fn a_rebuild_does_not_retire_a_newer_request() {
        let mut surface = SurfaceRecovery::default();
        surface.target_lost((600, 300));
        // The size the rebuild is for, captured before a newer request lands -- the
        // rebuild applied *this* size, and retiring a request it never used is the bug.
        let rebuilding_at = (600, 300);
        surface.resize_refused((900, 500));
        surface.rebuild_succeeded(rebuilding_at, 1.0);
        assert_eq!(
            surface.step(),
            RecoveryStep::Resize((900, 500)),
            "the rebuild retired a request that arrived after it started"
        );
    }

    /// A failed rebuild keeps the loss, or the pill is stranded with no target.
    #[test]
    fn a_failed_rebuild_keeps_asking() {
        let mut surface = SurfaceRecovery::default();
        surface.target_lost((600, 300));
        surface.rebuild_failed();
        surface.rebuild_failed();
        assert_eq!(surface.step(), RecoveryStep::Rebuild((600, 300)));
        assert!(!surface.has_target());
    }

    /// The pending size is preferred over the lost one, because it is newer.
    #[test]
    fn a_rebuild_prefers_the_newer_pending_size() {
        let mut surface = SurfaceRecovery::default();
        surface.target_lost((600, 300));
        surface.resize_refused((800, 400));
        assert_eq!(surface.step(), RecoveryStep::Rebuild((800, 400)));
        assert_eq!(surface.rebuild_size((600, 300)), (800, 400));

        let mut bare = SurfaceRecovery::default();
        bare.target_lost((600, 300));
        assert_eq!(bare.rebuild_size((600, 300)), (600, 300));
    }

    /// A refused resize is not applied, so nothing about the target changed.
    #[test]
    fn a_refused_resize_does_not_touch_the_scale() {
        let mut surface = SurfaceRecovery::default();
        surface.resize_refused((800, 400));
        assert_eq!(surface.scale(), 1.0);
        assert!(surface.has_target());
        assert_eq!(surface.step(), RecoveryStep::Resize((800, 400)));
    }

    /// A scale of zero or a NaN cannot describe a pixel, so it is not mirrored.
    #[test]
    fn an_impossible_scale_is_not_adopted() {
        let mut surface = SurfaceRecovery::default();
        surface.resize_applied((800, 400), 0.0);
        assert_eq!(surface.scale(), 1.0);
        surface.rebuild_succeeded((800, 400), f64::NAN);
        assert_eq!(surface.scale(), 1.0);
    }
}
