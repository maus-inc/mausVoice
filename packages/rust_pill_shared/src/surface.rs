//! The surface-recovery state shared by the pill renderers.
//!
//! A pill presents into an offscreen target that can be lost and rebuilt: Direct2D
//! gives up its device on a driver reset or a display change, and the window's own
//! size can change while there is no target to resize. The two requests meet in the
//! same place, and every mistake in this area so far has been an ordering one -- a
//! request that outlived the frame that spent it, or a loss that outlived the resize
//! that ended it -- so the state lives here, where it can be driven without a device.
//!
//! Only Windows uses this today. It lives in the shared crate rather than in the
//! Windows renderer because that crate cannot build its test binary off Windows (the
//! MSVC toolchain links it), so anything that has to run in a test has to live where a
//! test binary can run.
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
//! that took the pending size retires it, and a resize of the parked target ends the
//! loss.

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

    /// A resize was applied.
    ///
    /// The request is spent, and so is any loss of the target it applied to: the size
    /// the earlier frame reported lost has now been dealt with, so leaving the loss
    /// standing would have the next tick rebuild at the size recorded when the target
    /// was lost and replace the resized one.
    pub fn resize_applied(&mut self, scale: f64) {
        self.pending = None;
        self.lost = None;
        self.has_target = true;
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

    /// A scale of zero or a NaN cannot describe a pixel, so it is not adopted.
    fn adopt_scale(&mut self, scale: f64) {
        if scale.is_finite() && scale > 0.0 {
            self.scale = scale;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The reported sequence: a failed rebuild, then a successful resize of the parked
    /// target, then the next tick.
    ///
    /// Before the fix the resize did not clear the loss, so the next tick rebuilt at the
    /// lost size and replaced the target the resize had just made good.
    #[test]
    fn a_resize_of_the_parked_target_ends_the_loss() {
        let mut surface = SurfaceRecovery::default();
        surface.target_lost((600, 300));
        surface.rebuild_failed();
        assert_eq!(surface.step(), RecoveryStep::Rebuild((600, 300)));

        surface.resize_applied(1.5);
        assert_eq!(
            surface.step(),
            RecoveryStep::Present,
            "the loss outlived the resize that dealt with it"
        );
        assert_eq!(surface.scale(), 1.5);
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

    /// A request that arrives after the rebuild started is newer than the target.
    #[test]
    fn a_rebuild_does_not_retire_a_newer_request() {
        let mut surface = SurfaceRecovery::default();
        surface.target_lost((600, 300));
        surface.rebuild_succeeded((600, 300), 1.0);
        surface.resize_refused((900, 500));
        assert_eq!(surface.step(), RecoveryStep::Resize((900, 500)));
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
        surface.resize_applied(0.0);
        assert_eq!(surface.scale(), 1.0);
        surface.rebuild_succeeded((800, 400), f64::NAN);
        assert_eq!(surface.scale(), 1.0);
    }
}
