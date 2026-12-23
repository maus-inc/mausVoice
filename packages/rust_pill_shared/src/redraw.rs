//! The idle-redraw gate every pill renderer shares.
//!
//! Each platform ticks its animation clock on a fixed frame timer because the
//! springs and the pointer poll have to keep sampling. The paint that follows
//! is the expensive half, and it only has to happen while something is still
//! moving. Windows already gated it; this module holds the same predicate in
//! one place so Linux and macOS stop repainting a still surface sixty times a
//! second, and Windows shares the logic instead of keeping a copy.

use std::cell::Cell;

use crate::{pulse_is_running, RingState};

/// Every signal that means the next frame can differ from the last painted one.
#[derive(Clone, Copy)]
pub struct RedrawSignals<'a> {
    /// A discrete change a spring cannot report, such as an IPC message or a
    /// ring clear. Every platform sets it from its message and input paths.
    pub dirty: bool,
    pub phase_active: bool,
    /// The click's press clock, which decays on its own schedule with no
    /// spring velocity to report.
    pub press_active: bool,
    /// Every spring velocity that moves a painted value.
    pub spring_velocities: &'a [f64],
    pub selector_blend_velocity: f64,
    pub crossing_animating: bool,
    /// Any effect or broadcast painted over the base pill.
    pub effects_active: bool,
    pub ring: &'a RingState,
    pub long_press_active: bool,
    pub dragging: bool,
    pub assistant_active: bool,
    pub review_pending: bool,
}

/// Whether the next frame can differ from the last painted one.
#[must_use]
pub fn needs_redraw(signals: &RedrawSignals<'_>) -> bool {
    signals.dirty
        || signals.phase_active
        || signals.press_active
        || signals
            .spring_velocities
            .iter()
            .any(|velocity| *velocity != 0.0)
        || signals.selector_blend_velocity != 0.0
        || signals.crossing_animating
        || signals.effects_active
        || signals.long_press_active
        || signals.dragging
        || signals.assistant_active
        || signals.review_pending
        || signals.ring.locate_active()
        || signals.ring.alpha() > 0.0
        || pulse_is_running(signals.ring.arm_pulse())
        || signals.ring.arm_t() > 0.0
}

/// Paint while the surface is active, plus exactly one more frame after the
/// last active one.
///
/// Several animations end on a frame no velocity reports: the press restore
/// decays on its own clock, a cancel flash counts down to zero, and the ring
/// clears on the frame its alpha reaches zero. Without the extra frame the
/// last painted state would be the one still visible, so the latch paints the
/// settled state once and then goes quiet.
pub fn frame_needs_paint(signals: &RedrawSignals<'_>, settle: &Cell<bool>) -> bool {
    if needs_redraw(signals) {
        settle.set(true);
        true
    } else {
        settle.replace(false)
    }
}

/// Generates the per-platform `needs_redraw` method.
///
/// The three renderers hold the same spring, effect and ring fields, so the
/// body lives here once instead of in three near-identical copies. The phase
/// comparison is the platform's own enum. The optional third argument is an
/// extra effect only one platform paints, such as GTK's cancel flash.
#[macro_export]
macro_rules! needs_redraw_method {
    ($phase_active:expr $(, $extra_effects:expr)?) => {
        /// Whether the next frame can differ from the last painted one.
        pub(crate) fn needs_redraw(&self) -> bool {
            $crate::frame_needs_paint(
                &$crate::RedrawSignals {
                    dirty: self.dirty.get(),
                    phase_active: $phase_active,
                    press_active: self.press_feedback.dip(0.0) > 1e-5,
                    spring_velocities: &[
                        self.expand_velocity.get(),
                        self.tooltip_velocity.get(),
                        self.panel_open_velocity.get(),
                        self.kb_button_velocity.get(),
                        self.draw_w_velocity.get(),
                        self.draw_h_velocity.get(),
                        self.flash_velocity.get(),
                        self.cancel_velocity.get(),
                        self.pause_velocity.get(),
                        self.inflate_velocity.get(),
                        self.drag_label_velocity.get(),
                    ],
                    selector_blend_velocity: self.selector_placement.borrow().blend_velocity(),
                    crossing_animating: self.crossing.borrow().animating(),
                    effects_active: self.fireworks_active.get()
                        || self.flame_active.get()
                        || self.flash_visible.get()
                        || self.flash_blue_active.get()
                        || self.transcript_has_message.get()
                        || self.transcript_opacity.get() > 0.001
                        $(|| $extra_effects)?,
                    ring: &self.ring,
                    long_press_active: self.long_press_active.get(),
                    dragging: self.dragging.get(),
                    assistant_active: self.assistant_active.get(),
                    review_pending: self.assistant_review.borrow().is_some(),
                },
                &self.settle_pending,
            )
        }
    };
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::RingState;

    const VELOCITY_COUNT: usize = 12;

    fn idle<'a>(ring: &'a RingState, velocities: &'a [f64]) -> RedrawSignals<'a> {
        RedrawSignals {
            dirty: false,
            phase_active: false,
            press_active: false,
            spring_velocities: velocities,
            selector_blend_velocity: 0.0,
            crossing_animating: false,
            effects_active: false,
            ring,
            long_press_active: false,
            dragging: false,
            assistant_active: false,
            review_pending: false,
        }
    }

    #[test]
    fn a_still_surface_needs_no_redraw() {
        let ring = RingState::new();
        let velocities = [0.0; VELOCITY_COUNT];
        assert!(!needs_redraw(&idle(&ring, &velocities)));
    }

    #[test]
    fn every_spring_velocity_keeps_the_surface_live() {
        let ring = RingState::new();
        for index in 0..VELOCITY_COUNT {
            let mut velocities = [0.0; VELOCITY_COUNT];
            velocities[index] = 0.5;
            assert!(needs_redraw(&idle(&ring, &velocities)), "velocity {index}");
        }
    }

    #[test]
    fn each_discrete_signal_keeps_the_surface_live() {
        let ring = RingState::new();
        let velocities = [0.0; VELOCITY_COUNT];
        let base = idle(&ring, &velocities);

        assert!(needs_redraw(&RedrawSignals {
            dirty: true,
            ..base
        }));
        assert!(needs_redraw(&RedrawSignals {
            phase_active: true,
            ..base
        }));
        assert!(needs_redraw(&RedrawSignals {
            press_active: true,
            ..base
        }));
        assert!(needs_redraw(&RedrawSignals {
            selector_blend_velocity: 0.1,
            ..base
        }));
        assert!(needs_redraw(&RedrawSignals {
            crossing_animating: true,
            ..base
        }));
        assert!(needs_redraw(&RedrawSignals {
            effects_active: true,
            ..base
        }));
        assert!(needs_redraw(&RedrawSignals {
            long_press_active: true,
            ..base
        }));
        assert!(needs_redraw(&RedrawSignals {
            dragging: true,
            ..base
        }));
        assert!(needs_redraw(&RedrawSignals {
            assistant_active: true,
            ..base
        }));
        assert!(needs_redraw(&RedrawSignals {
            review_pending: true,
            ..base
        }));
    }

    #[test]
    fn an_armed_ring_keeps_the_surface_live() {
        let ring = RingState::new();
        let velocities = [0.0; VELOCITY_COUNT];
        assert!(!needs_redraw(&idle(&ring, &velocities)));
        ring.arm();
        assert!(needs_redraw(&idle(&ring, &velocities)));
    }

    #[test]
    fn the_settle_latch_paints_one_final_frame() {
        let ring = RingState::new();
        let velocities = [0.0; VELOCITY_COUNT];
        let settle = Cell::new(false);
        let active = RedrawSignals {
            press_active: true,
            ..idle(&ring, &velocities)
        };

        assert!(frame_needs_paint(&active, &settle));
        // The activity stops, but the settled frame still paints once.
        assert!(frame_needs_paint(&idle(&ring, &velocities), &settle));
        assert!(!frame_needs_paint(&idle(&ring, &velocities), &settle));
    }
}
