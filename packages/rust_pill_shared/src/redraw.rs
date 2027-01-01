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

/// How many spring velocities `needs_redraw_expr!` wires into
/// `RedrawSignals::spring_velocities`.
///
/// The macro builds a fixed-size array literal, so its length is checked
/// against this constant at compile time. Dropping or duplicating a velocity
/// then fails to compile instead of silently shrinking the idle gate.
pub const SPRING_VELOCITY_COUNT: usize = 11;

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
    /// Every spring velocity that moves a painted value, in the fixed order
    /// the macro wires. The fixed length makes a dropped or duplicated
    /// velocity a compile error rather than a silent shrink of the idle gate.
    pub spring_velocities: [f64; SPRING_VELOCITY_COUNT],
    pub selector_blend_velocity: f64,
    pub crossing_animating: bool,
    /// Motion the spring list cannot report: a boundary deformation settling or a
    /// reduced-motion selector jump that writes its target without a spring.
    pub motion_beyond_springs: bool,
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
        || signals.motion_beyond_springs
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

/// The idle-gate latch every renderer embeds, so the two `Cell<bool>` fields and
/// their lifecycle live in one place instead of three copies.
#[derive(Debug, Clone)]
pub struct RedrawLatch {
    /// Set by any discrete change a spring cannot report.
    pub dirty: Cell<bool>,
    /// One frame owed after the last active frame.
    pub settle_pending: Cell<bool>,
}

impl RedrawLatch {
    /// A latch whose first frame must paint.
    pub const fn dirty() -> Self {
        Self {
            dirty: Cell::new(true),
            settle_pending: Cell::new(false),
        }
    }
}

/// Expands to the shared idle-redraw expression for one state value.
///
/// The three renderers hold the same spring, effect and ring fields, so the
/// body lives here once instead of in three near-identical copies. The
/// invocation passes the state as `$state` from inside a method, because
/// `self` inside a macro body resolves at the call site and an item-position
/// invocation has no `self`. The phase comparison is the platform's own enum,
/// and the optional third argument is an effect only one platform paints.
#[macro_export]
macro_rules! needs_redraw_expr {
    ($state:expr, $phase_active:expr $(, $extra_effects:expr)?) => {
        $crate::frame_needs_paint(
            &$crate::RedrawSignals {
                dirty: $state.redraw.dirty.get(),
                phase_active: $phase_active,
                press_active: $state.press_feedback.dip(0.0) > 1e-5,
                spring_velocities: [
                    $state.expand_velocity.get(),
                    $state.tooltip_velocity.get(),
                    $state.panel_open_velocity.get(),
                    $state.kb_button_velocity.get(),
                    $state.draw_w_velocity.get(),
                    $state.draw_h_velocity.get(),
                    $state.flash_velocity.get(),
                    $state.cancel_velocity.get(),
                    $state.pause_velocity.get(),
                    $state.inflate_velocity.get(),
                    $state.drag_label_velocity.get(),
                ],
                selector_blend_velocity: $state.selector_placement.borrow().blend_velocity(),
                crossing_animating: $state.crossing.borrow().animating(),
                motion_beyond_springs: $state.boundary.borrow().needs_frame()
                    || $state.selector_placement.borrow().jumped(),
                effects_active: $state.fireworks_active.get()
                    || $state.flame_active.get()
                    || $state.flash_visible.get()
                    || $state.flash_blue_active.get()
                    || $state.transcript_has_message.get()
                    || $state.transcript_opacity.get() > 0.001
                    $(|| $extra_effects)?,
                ring: &$state.ring,
                long_press_active: $state.long_press_active.get(),
                dragging: $state.dragging.get(),
                assistant_active: $state.assistant_active.get(),
                review_pending: $state.assistant_review.borrow().is_some(),
            },
            &$state.redraw.settle_pending,
        )
    };
}

/// Expands to the `needs_redraw` method every renderer exposes, so the wrapper
/// exists once instead of once per crate. A renderer whose frame also advances a
/// field of its own passes that field name.
#[macro_export]
macro_rules! needs_redraw_method {
    () => {
        pub(crate) fn needs_redraw(&self) -> bool {
            // The boundary rig's own motion (and the reduced-motion selector jump)
            // move the canvas without a spring velocity, so `visible_motion_is_running`
            // is the superset that keeps the shared spring gate from missing them.
            $crate::needs_redraw_expr!(self, self.phase.get() != Phase::Idle)
                || $crate::visible_motion_is_running(self)
        }
    };
    ($extra_field:ident) => {
        pub(crate) fn needs_redraw(&self) -> bool {
            $crate::needs_redraw_expr!(
                self,
                self.phase.get() != Phase::Idle,
                self.$extra_field.get() > 0.0
            ) || $crate::visible_motion_is_running(self)
        }
    };
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::RingState;

    fn idle(ring: &RingState, velocities: [f64; SPRING_VELOCITY_COUNT]) -> RedrawSignals<'_> {
        RedrawSignals {
            dirty: false,
            phase_active: false,
            press_active: false,
            spring_velocities: velocities,
            selector_blend_velocity: 0.0,
            crossing_animating: false,
            motion_beyond_springs: false,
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
        let velocities = [0.0; SPRING_VELOCITY_COUNT];
        assert!(!needs_redraw(&idle(&ring, velocities)));
    }

    #[test]
    fn every_spring_velocity_keeps_the_surface_live() {
        let ring = RingState::new();
        for index in 0..SPRING_VELOCITY_COUNT {
            let mut velocities = [0.0; SPRING_VELOCITY_COUNT];
            velocities[index] = 0.5;
            assert!(needs_redraw(&idle(&ring, velocities)), "velocity {index}");
        }
    }

    #[test]
    fn motion_beyond_the_springs_keeps_the_surface_live() {
        // A settling boundary deformation, or a reduced-motion selector jump, moves the
        // painted surface while every spring velocity is zero. Without this term the gate
        // reports a still surface and the last deformed frame lingers. The mutation
        // `|| false && signals.motion_beyond_springs` disables the term and fails here.
        let ring = RingState::new();
        let base = idle(&ring, [0.0; SPRING_VELOCITY_COUNT]);
        assert!(!needs_redraw(&base), "the idle baseline must be still");
        assert!(needs_redraw(&RedrawSignals {
            motion_beyond_springs: true,
            ..base
        }));
    }

    #[test]
    fn each_discrete_signal_keeps_the_surface_live() {
        let ring = RingState::new();
        let velocities = [0.0; SPRING_VELOCITY_COUNT];
        let base = idle(&ring, velocities);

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
        let velocities = [0.0; SPRING_VELOCITY_COUNT];
        assert!(!needs_redraw(&idle(&ring, velocities)));
        ring.arm();
        assert!(needs_redraw(&idle(&ring, velocities)));
    }

    #[test]
    fn the_settle_latch_paints_one_final_frame() {
        let ring = RingState::new();
        let velocities = [0.0; SPRING_VELOCITY_COUNT];
        let settle = Cell::new(false);
        let active = RedrawSignals {
            press_active: true,
            ..idle(&ring, velocities)
        };

        assert!(frame_needs_paint(&active, &settle));
        // The activity stops, but the settled frame still paints once.
        assert!(frame_needs_paint(&idle(&ring, velocities), &settle));
        assert!(!frame_needs_paint(&idle(&ring, velocities), &settle));
    }

    #[test]
    fn the_redraw_latch_starts_dirty_with_no_settle_owed() {
        let latch = RedrawLatch::dirty();
        assert!(latch.dirty.get());
        assert!(!latch.settle_pending.get());
        latch.dirty.set(false);
        assert!(!latch.dirty.get());
    }
}
