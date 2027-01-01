//! Dictation presentation state shared by the native pills. Platform code owns
//! its window and queries reduced-motion preferences only when entering loading.

use crate::{should_clear_stage_text_on_phase, StyleTooltipGate};
use std::cell::{Cell, RefCell};

/// The native IPC enums keep their serde wire format outside this std-only crate.
/// Other states (in particular Paused) are neither a new take nor loading.
pub trait RecordingPhase: Copy + Eq {
    const IDLE: Self;
    const RECORDING: Self;
    const LOADING: Self;
}

/// Binds a platform's IPC phase enum to the indicator's three named phases.
///
/// Every renderer names its variants `Idle`, `Recording` and `Loading`, so the
/// mapping is written once here rather than three times beside the enums.
#[macro_export]
macro_rules! impl_recording_phase {
    ($phase:ty) => {
        impl $crate::indicator::RecordingPhase for $phase {
            const IDLE: Self = Self::Idle;
            const RECORDING: Self = Self::Recording;
            const LOADING: Self = Self::Loading;
        }
    };
}

#[derive(Debug, Clone)]
pub struct DictationIndicator<P: RecordingPhase> {
    last_sequence: Cell<u64>,
    pub phase: Cell<P>,
    pub expand_t: Cell<f64>,
    pub expand_velocity: Cell<f64>,
    pub hovered: Cell<bool>,
    pub wave_phase: Cell<f64>,
    pub current_level: Cell<f64>,
    pub target_level: Cell<f64>,
    pub loading_offset: Cell<f64>,
    /// Angle of the circular loading arc, in turns. Reset with `loading_offset`.
    pub loading_turn: Cell<f64>,
    /// Which loading indicator the user chose. Set by the desktop side, and
    /// read by every loading draw, so a change applies on the next frame.
    pub loading_style: Cell<crate::loading_arc::LoadingIndicatorStyle>,
    pub pending_levels: RefCell<Vec<f32>>,
    pub stage_text: RefCell<Option<String>>,
    pub style_count: Cell<u32>,
    pub style_name: RefCell<String>,
    pub tooltip_t: Cell<f64>,
    pub tooltip_velocity: Cell<f64>,
    pub tooltip_width: Cell<f64>,
    pub style_tooltip_gate: StyleTooltipGate,
    /// Where the flash banner's centre was on the frame it was last painted.
    ///
    /// The paint is the only place that knows how the message wrapped, so it
    /// records the centre here and the celebration reads it back. `None` until
    /// the banner first paints.
    pub banner_center: Cell<Option<(f64, f64)>>,
    /// Lines the flash banner painted last frame.
    ///
    /// The celebration's tick runs before the paint that wraps the text, so the
    /// painter caches the count here for the next tick to launch from. It lives
    /// on the shared indicator rather than on each pill's own state because the
    /// banner is shared: three declarations of the same field, initialised with
    /// the same literal, was three chances for the count to mean two things.
    pub banner_lines: Cell<usize>,
    /// Whether the banner on screen keeps the strip above the pill.
    ///
    /// The strip is shared with the style tooltip, and a revealed tooltip wins
    /// it over an informational banner. A terminal outcome is the only report
    /// of whether the take was kept, so it must not lose the strip to a hover
    /// and expire unseen; a toast with a button keeps it for the same reason.
    pub keeps_strip: Cell<bool>,
    /// The last terminal-outcome sequence the pill applied.
    ///
    /// The desktop numbers outcomes in the order it publishes them, so a late
    /// message from an older recording cannot replace the outcome of a newer
    /// one. A zero means the sender does not number its outcomes, and every
    /// zero is accepted for compatibility with older desktops.
    pub outcome_sequence: Cell<u64>,
    /// The idle gate's dirty flag and settle latch.
    ///
    /// It lives on the shared indicator rather than on each pill's own state
    /// because three declarations of the same field, initialised with the same
    /// literal, was three chances for the gate to drift apart.
    pub redraw: crate::redraw::RedrawLatch,
}

impl<P: RecordingPhase> Default for DictationIndicator<P> {
    fn default() -> Self {
        Self {
            phase: Cell::new(P::IDLE),
            last_sequence: Cell::default(),
            expand_t: Cell::default(),
            expand_velocity: Cell::default(),
            hovered: Cell::default(),
            wave_phase: Cell::default(),
            current_level: Cell::default(),
            target_level: Cell::default(),
            loading_offset: Cell::default(),
            loading_turn: Cell::default(),
            loading_style: Cell::default(),
            pending_levels: RefCell::default(),
            stage_text: RefCell::default(),
            style_count: Cell::default(),
            style_name: RefCell::default(),
            tooltip_t: Cell::default(),
            tooltip_velocity: Cell::default(),
            tooltip_width: Cell::default(),
            style_tooltip_gate: StyleTooltipGate::default(),
            banner_center: Cell::new(None),
            banner_lines: Cell::new(crate::flash_banner::BANNER_LINES_AT_REST),
            keeps_strip: Cell::default(),
            outcome_sequence: Cell::default(),
            redraw: crate::redraw::RedrawLatch::dirty(),
        }
    }
}

impl<P: RecordingPhase> DictationIndicator<P> {
    /// Apply a phase to this pill, not a previous window on the same UI thread.
    /// Equal sequence numbers are valid: older senders use zero throughout.
    ///
    /// Answers whether the phase actually moved, which is the only signal a renderer
    /// has that the frame it is showing is out of date. It is not enough to ask the
    /// springs: a `Loading` to `Idle` swap settles every offset back to zero on the
    /// spot, so a pill whose springs are already at rest -- hovered, settled, no
    /// motion -- reports no work to do and keeps the old loading frame on screen until
    /// something unrelated asks for a repaint. The answered flag is what the caller
    /// turns into a dirty bit.
    pub fn apply_phase(
        &self,
        phase: P,
        seq: u64,
        reduced_motion: impl FnOnce() -> bool,
        clear_banner: impl FnOnce(),
    ) -> bool {
        if seq < self.last_sequence.get() {
            return false;
        }
        self.last_sequence.set(seq);
        let prev = self.phase.replace(phase);
        self.style_tooltip_gate
            .set_take_running(phase == P::RECORDING);
        if phase == P::RECORDING && (prev == P::IDLE || prev == P::LOADING) {
            clear_banner();
        }
        if should_clear_stage_text_on_phase(
            prev == P::LOADING,
            phase == P::IDLE,
            phase == P::LOADING,
        ) {
            self.stage_text.take();
        }
        if phase == P::LOADING && prev != P::LOADING {
            self.loading_offset
                .set(if reduced_motion() { 0.5 } else { 0.0 });
            // The arc starts at the top of its track. Under reduced motion it
            // stays there, because `advance_circular_turn` returns the same
            // turn (0.0) whatever the frame time.
            self.loading_turn.set(0.0);
        }
        if phase == P::IDLE && prev != P::IDLE {
            self.pending_levels.borrow_mut().clear();
            self.target_level.set(0.0);
            self.current_level.set(0.0);
            self.wave_phase.set(0.0);
            self.loading_offset.set(0.0);
            self.loading_turn.set(0.0);
        }
        // Answer the *last* phase, which is the one the frame has to show.
        phase != prev
    }

    /// Applies the user's loading indicator choice from the desktop side.
    ///
    /// Takes the wire string so each renderer's message handler stays a single
    /// line, and unknown values fall back to `Verbatim`.
    pub fn apply_loading_style(&self, wire: &str) {
        self.loading_style
            .set(crate::loading_arc::LoadingIndicatorStyle::from_wire(wire));
    }

    /// Advances the loading bar sweep and the circular arc by one frame.
    ///
    /// Each renderer calls this only while its own loading gate holds, so the
    /// gate stays with the caller. Both offsets step from their current value,
    /// in the order the renderers always used.
    pub fn advance_loading_frame(&self, speed: f64, dt: f64, reduced_motion: bool) {
        self.loading_offset.set(crate::advance_loading_offset(
            self.loading_offset.get(),
            speed,
            dt,
            reduced_motion,
        ));
        self.loading_turn
            .set(crate::loading_arc::advance_circular_turn(
                self.loading_turn.get(),
                dt,
                reduced_motion,
            ));
    }
}
#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    enum Wire {
        Idle,
        Recording,
        Paused,
        Loading,
    }
    impl RecordingPhase for Wire {
        const IDLE: Self = Self::Idle;
        const RECORDING: Self = Self::Recording;
        const LOADING: Self = Self::Loading;
    }

    #[test]
    fn advance_loading_frame_steps_offset_and_turn_like_the_renderers() {
        let indicator: DictationIndicator<Wire> = DictationIndicator::default();
        let (speed, dt) = (0.015, 1.0 / 60.0);
        let (mut offset, mut turn) = (0.2, 0.7);
        indicator.loading_offset.set(offset);
        indicator.loading_turn.set(turn);
        for _ in 0..90 {
            indicator.advance_loading_frame(speed, dt, false);
            offset = crate::advance_loading_offset(offset, speed, dt, false);
            turn = crate::loading_arc::advance_circular_turn(turn, dt, false);
            assert_eq!(indicator.loading_offset.get(), offset);
            assert_eq!(indicator.loading_turn.get(), turn);
        }

        indicator.advance_loading_frame(speed, dt, true);
        assert_eq!(indicator.loading_offset.get(), 0.5);
        assert_eq!(
            indicator.loading_turn.get(),
            crate::loading_arc::CIRCULAR_REDUCED_MOTION_TURN
        );
    }

    #[test]
    fn ignores_older_messages_but_accepts_equal_and_legacy_zero() {
        let pill = DictationIndicator::<Wire>::default();
        let clears = Cell::new(0);
        let clear = || clears.set(clears.get() + 1);
        pill.apply_phase(Wire::Recording, 0, || false, clear);
        assert_eq!(clears.get(), 1);
        pill.apply_phase(Wire::Paused, 7, || false, clear);
        pill.apply_phase(Wire::Loading, 6, || panic!("stale motion query"), clear);
        assert_eq!(pill.phase.get(), Wire::Paused);
        pill.apply_phase(Wire::Recording, 7, || false, clear);
        assert_eq!(pill.phase.get(), Wire::Recording);
        assert!(pill.style_tooltip_gate.is_suppressed(true));
        assert_eq!(clears.get(), 1, "resuming a take must preserve its banner");
    }

    /// The answer to `apply_phase` is the renderer's only signal that the frame it
    /// holds is out of date. A `Loading` to `Idle` swap zeroes every offset in place,
    /// so the motion predicate reports nothing to draw and a settled pill would keep
    /// the old loading frame on screen. Answering "unchanged" for that transition --
    /// or for any real change -- reintroduces the stale frame.
    #[test]
    fn a_phase_that_moves_asks_for_a_frame_and_one_that_does_not_does_not() {
        let pill = DictationIndicator::<Wire>::default();
        assert!(
            pill.apply_phase(Wire::Loading, 1, || false, || ()),
            "Idle to Loading is a change"
        );
        assert!(
            !pill.apply_phase(Wire::Loading, 2, || false, || ()),
            "Loading to Loading is not"
        );
        // The transition the finding names: all springs settle on the spot, so only
        // this flag can ask for the frame that removes the loading draw.
        assert!(
            pill.apply_phase(Wire::Idle, 3, || false, || ()),
            "Loading to Idle owes a frame even with every spring settled"
        );
        assert!(
            !pill.apply_phase(Wire::Idle, 4, || false, || ()),
            "Idle to Idle is not a change"
        );
        // A stale sequence is dropped, so it must not claim a change either.
        assert!(
            !pill.apply_phase(Wire::Recording, 2, || false, || ()),
            "a superseded sequence changes nothing"
        );
        assert_eq!(pill.phase.get(), Wire::Idle);
    }

    #[test]
    fn enters_loading_once_and_clears_stage_and_meter_on_exit() {
        for (reduce, offset) in [(true, 0.5), (false, 0.0)] {
            let pill = DictationIndicator::<Wire>::default();
            *pill.stage_text.borrow_mut() = Some("queued".into());
            pill.apply_phase(Wire::Loading, 2, || reduce, || ());
            assert_eq!(pill.stage_text.borrow().as_deref(), Some("queued"));
            assert_eq!(pill.loading_offset.get(), offset);
            pill.loading_offset.set(0.7);
            pill.apply_phase(Wire::Loading, 3, || panic!("duplicate loading"), || ());
            assert_eq!(pill.loading_offset.get(), 0.7);
            pill.pending_levels.borrow_mut().push(0.75);
            pill.target_level.set(0.5);
            pill.current_level.set(0.25);
            pill.wave_phase.set(1.0);
            pill.apply_phase(Wire::Idle, 4, || reduce, || ());
            assert!(pill.stage_text.borrow().is_none());
            assert!(pill.pending_levels.borrow().is_empty());
            assert_eq!(
                (
                    pill.target_level.get(),
                    pill.current_level.get(),
                    pill.wave_phase.get(),
                    pill.loading_offset.get()
                ),
                (0.0, 0.0, 0.0, 0.0)
            );
        }
    }

    #[test]
    fn loading_turn_restarts_on_entry_holds_within_loading_and_clears_on_idle() {
        let pill = DictationIndicator::<Wire>::default();
        pill.loading_turn.set(0.6);
        pill.apply_phase(Wire::Loading, 1, || false, || ());
        assert_eq!(
            pill.loading_turn.get(),
            0.0,
            "entering loading starts the arc at the top"
        );

        pill.loading_turn.set(0.4);
        pill.apply_phase(Wire::Loading, 2, || false, || ());
        assert_eq!(
            pill.loading_turn.get(),
            0.4,
            "a repeated loading phase must not restart the arc"
        );

        pill.apply_phase(Wire::Idle, 3, || false, || ());
        assert_eq!(pill.loading_turn.get(), 0.0, "idle clears the arc");

        pill.loading_turn.set(0.3);
        pill.apply_phase(Wire::Recording, 4, || false, || ());
        assert_eq!(
            pill.loading_turn.get(),
            0.3,
            "leaving loading for a new take does not touch the arc"
        );
    }

    #[test]
    fn new_take_after_loading_sweeps_the_banner_and_stage_not_the_wave() {
        let pill = DictationIndicator::<Wire>::default();
        pill.apply_phase(Wire::Loading, 1, || false, || ());
        *pill.stage_text.borrow_mut() = Some("transcribing".into());
        pill.current_level.set(0.25);
        let banner = Cell::new(true);
        pill.apply_phase(Wire::Recording, 2, || false, || banner.set(false));
        assert!(!banner.get());
        assert!(pill.stage_text.borrow().is_none());
        assert_eq!(pill.current_level.get(), 0.25);
    }
}
