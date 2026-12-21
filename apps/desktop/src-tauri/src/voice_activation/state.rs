use std::time::{Duration, Instant};

use crate::voice_activation::boundary::KEEP_ALL;
use crate::voice_activation::phrase::{Sensitivity, SensitivityProfile};

/// Where voice activation is in its lifecycle.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum VaState {
    Disabled,
    Initialising,
    Armed,
    /// A start phrase was confirmed and the handoff to dictation is in flight.
    WakeDetected,
    Starting,
    Dictating,
    /// A stop phrase was confirmed and the recording is being sealed.
    StopDetected,
    Finalising,
    Unavailable,
    Recovering,
}

impl VaState {
    pub fn is_enabled(self) -> bool {
        !matches!(self, Self::Disabled)
    }

    pub fn is_armed(self) -> bool {
        matches!(self, Self::Armed)
    }

    pub fn is_dictating(self) -> bool {
        matches!(self, Self::Dictating)
    }

    /// Whether the worker still owns a dictation take. Disabling from one of
    /// these must close the take, because no stop-phrase detector survives the
    /// worker. `StopDetected` is owned until the recorder confirms the stop: a
    /// stop phrase detected but not yet sealed still needs closing if the worker
    /// retires first.
    pub fn owns_take(self) -> bool {
        matches!(
            self,
            Self::Dictating | Self::Starting | Self::WakeDetected | Self::StopDetected
        )
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UnavailableReason {
    Microphone,
    Permission,
    Model,
    Worker,
    /// The recorder did not release after a stop phrase. Unlike `Worker`, the
    /// sidecar is healthy, so the worker can re-arm once the take releases.
    StopTimeout,
    Shutdown,
}

/// What a stopped worker reports: the lifecycle state it held before shutdown
/// and whether it still owned a dictation take.
///
/// Ownership is not a function of the state. A failure moves the worker to
/// `Unavailable` while the recorder can still be running, and that take needs
/// closing on disable even though no state in the lifecycle says so.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RetiredWorker {
    pub state: VaState,
    pub owns_take: bool,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum VaEvent {
    Enable,
    Disable,
    Ready,
    /// The start phrase was confirmed. `phrase_end_sample` is absolute.
    WakeDetected {
        phrase_end_sample: u64,
    },
    StartConfirmed,
    Started,
    /// The stop phrase was confirmed. `phrase_start_sample` is absolute.
    StopDetected {
        phrase_start_sample: u64,
    },
    StopConfirmed,
    Finalised,
    /// The renderer rejected the wake because its own controller already owns
    /// the take. Return to armed without touching the recorder.
    Decline,
    Failed(UnavailableReason),
    Recover,
    /// The recorder released the take this worker started. Ownership ends
    /// without a state change, because a failed worker can own a take while
    /// `Unavailable`.
    TakeReleased,
    Reset,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Effect {
    /// Start dictation, dropping audio before this absolute sample.
    StartDictation {
        keep_from_sample: u64,
    },
    /// Stop dictation, dropping audio at or after this absolute sample.
    StopDictation {
        keep_to_sample: u64,
    },
    /// Stop dictation because the worker is retiring, not because a stop phrase
    /// was recognized. The recorder must stop, but the take is not an accepted
    /// voice stop, so its transcript must not have the stop phrase trimmed.
    HaltDictation {
        keep_to_sample: u64,
    },
    StatusChanged,
    Recover,
}

/// The lifecycle machine.
///
/// It owns no audio and no threads. Every decision is a function of the current
/// state, the event, the clock, and the sensitivity profile, which is what makes
/// duplicate detections, cooldowns, and out-of-order confirmations testable
/// without a device or a model.
pub struct VoiceActivationMachine {
    state: VaState,
    profile: SensitivityProfile,
    last_wake: Option<Instant>,
    last_stop: Option<Instant>,
    last_reason: Option<UnavailableReason>,
    /// The stop boundary already published for the current take. A stop that
    /// never reaches the recorder is re-emitted with this value, not
    /// [`KEEP_ALL`], so the audio before the phrase is kept.
    stop_boundary: Option<u64>,
    /// True while a take this worker started may still be recording, including
    /// through `Unavailable`. `VaState` cannot answer this on its own.
    owns_take: bool,
}

impl VoiceActivationMachine {
    pub fn new(sensitivity: Sensitivity) -> Self {
        Self {
            state: VaState::Disabled,
            profile: sensitivity.profile(),
            last_wake: None,
            last_stop: None,
            last_reason: None,
            stop_boundary: None,
            owns_take: false,
        }
    }

    pub fn state(&self) -> VaState {
        self.state
    }

    pub fn last_reason(&self) -> Option<UnavailableReason> {
        self.last_reason
    }

    /// Whether a take this worker started may still be recording. Survives
    /// `Unavailable`, because a halt may not have reached the recorder.
    pub fn owns_take(&self) -> bool {
        self.owns_take
    }

    /// What a retiring worker reports. Read it before `Disable`, which clears
    /// ownership, so a stop during a take still closes the take this worker
    /// started instead of leaving the renderer listening with nothing to end
    /// it.
    pub fn snapshot(&self) -> RetiredWorker {
        RetiredWorker {
            state: self.state,
            owns_take: self.owns_take,
        }
    }

    pub fn set_sensitivity(&mut self, sensitivity: Sensitivity) {
        self.profile = sensitivity.profile();
    }

    /// Applies one event and returns the effects the caller must perform.
    pub fn reduce(&mut self, event: VaEvent, now: Instant) -> Vec<Effect> {
        let previous = self.state;
        let mut effects = Vec::new();
        self.apply(event, now, &mut effects);
        if self.state != previous {
            effects.push(Effect::StatusChanged);
        }
        effects
    }

    fn apply(&mut self, event: VaEvent, now: Instant, effects: &mut Vec<Effect>) {
        match event {
            VaEvent::Disable | VaEvent::Reset => self.reset(),
            VaEvent::Enable => self.enable(),
            VaEvent::Ready => self.ready(),
            VaEvent::WakeDetected { phrase_end_sample } => {
                self.wake(phrase_end_sample, now, effects);
            }
            VaEvent::StartConfirmed => self.start_confirmed(),
            VaEvent::Started => self.started(),
            VaEvent::StopDetected {
                phrase_start_sample,
            } => self.stop(phrase_start_sample, now, effects),
            VaEvent::StopConfirmed => self.stop_confirmed(),
            VaEvent::Finalised => self.finalised(),
            VaEvent::Decline => self.decline(),
            VaEvent::Failed(reason) => self.fail(reason, effects),
            VaEvent::Recover => self.recover(effects),
            // Ownership may only drop when no take this worker started is
            // dictating. While `Dictating` the renderer is recording a voice
            // take whose only stop phrase detector is this worker, so clearing
            // here would leave it recording with nothing to end it.
            VaEvent::TakeReleased => {
                if self.state != VaState::Dictating {
                    self.owns_take = false;
                }
            }
        }
    }

    fn reset(&mut self) {
        self.state = VaState::Disabled;
        self.last_wake = None;
        self.last_stop = None;
        self.last_reason = None;
        self.stop_boundary = None;
        self.owns_take = false;
    }

    fn enable(&mut self) {
        if matches!(
            self.state,
            VaState::Disabled | VaState::Unavailable | VaState::Recovering
        ) {
            self.state = VaState::Initialising;
        }
    }

    fn ready(&mut self) {
        if matches!(self.state, VaState::Initialising | VaState::Recovering) {
            self.state = VaState::Armed;
            self.last_wake = None;
            self.last_stop = None;
            self.stop_boundary = None;
            self.owns_take = false;
        }
    }

    fn wake(&mut self, phrase_end_sample: u64, now: Instant, effects: &mut Vec<Effect>) {
        if self.state == VaState::Armed
            && cooldown_elapsed(self.last_wake, now, self.profile.wake_cooldown)
        {
            self.last_wake = Some(now);
            self.stop_boundary = None;
            self.owns_take = true;
            self.state = VaState::WakeDetected;
            effects.push(Effect::StartDictation {
                keep_from_sample: phrase_end_sample,
            });
        }
    }

    fn start_confirmed(&mut self) {
        if self.state == VaState::WakeDetected {
            self.state = VaState::Starting;
        }
    }

    fn started(&mut self) {
        if matches!(self.state, VaState::WakeDetected | VaState::Starting) {
            self.state = VaState::Dictating;
        }
    }

    fn stop(&mut self, phrase_start_sample: u64, now: Instant, effects: &mut Vec<Effect>) {
        if self.state == VaState::Dictating
            && cooldown_elapsed(self.last_stop, now, self.profile.stop_cooldown)
        {
            self.last_stop = Some(now);
            self.stop_boundary = Some(phrase_start_sample);
            self.state = VaState::StopDetected;
            effects.push(Effect::StopDictation {
                keep_to_sample: phrase_start_sample,
            });
        }
    }

    fn stop_confirmed(&mut self) {
        if self.state == VaState::StopDetected {
            self.state = VaState::Finalising;
        }
    }

    fn finalised(&mut self) {
        // A take that ended without a stop phrase, such as a manual stop from the
        // pill or hotkey, re-arms rather than sticking in `Unavailable`, so the
        // next wake still works.
        if matches!(
            self.state,
            VaState::Finalising | VaState::StopDetected | VaState::Dictating
        ) {
            self.state = VaState::Armed;
            self.stop_boundary = None;
            self.owns_take = false;
        }
    }

    /// A rejected wake returns to armed without stopping the recorder: the take
    /// belongs to the renderer's own controller, not to the worker.
    fn decline(&mut self) {
        if matches!(
            self.state,
            VaState::WakeDetected | VaState::Starting | VaState::Dictating
        ) {
            self.state = VaState::Armed;
            self.stop_boundary = None;
            self.owns_take = false;
        }
    }

    fn fail(&mut self, reason: UnavailableReason, effects: &mut Vec<Effect>) {
        if self.state == VaState::Disabled {
            return;
        }
        // A take that is recording, or still starting, must stop, or the
        // microphone keeps recording with no worker left to stop it. This is a
        // halt, not an accepted stop phrase, so the transcript keeps its words.
        if matches!(
            self.state,
            VaState::WakeDetected | VaState::Starting | VaState::Dictating
        ) {
            effects.push(Effect::HaltDictation {
                keep_to_sample: KEEP_ALL,
            });
        } else if self.state == VaState::StopDetected {
            effects.push(Effect::HaltDictation {
                keep_to_sample: self.stop_boundary.unwrap_or(KEEP_ALL),
            });
        }
        self.last_reason = Some(reason);
        self.state = VaState::Unavailable;
    }

    fn recover(&mut self, effects: &mut Vec<Effect>) {
        if self.state == VaState::Unavailable {
            self.state = VaState::Recovering;
            effects.push(Effect::Recover);
        }
    }
}

fn cooldown_elapsed(last: Option<Instant>, now: Instant, cooldown: Duration) -> bool {
    last.is_none_or(|last| now.saturating_duration_since(last) >= cooldown)
}

#[cfg(test)]
mod tests {
    use super::{Effect, UnavailableReason, VaEvent, VaState, VoiceActivationMachine};
    use crate::voice_activation::boundary::KEEP_ALL;
    use crate::voice_activation::phrase::Sensitivity;
    use std::time::{Duration, Instant};

    fn machine() -> VoiceActivationMachine {
        let mut machine = VoiceActivationMachine::new(Sensitivity::Balanced);
        let now = Instant::now();
        machine.reduce(VaEvent::Enable, now);
        machine.reduce(VaEvent::Ready, now);
        assert_eq!(machine.state(), VaState::Armed);
        machine
    }

    #[test]
    fn a_retiring_take_reports_ownership_before_disable_clears_it() {
        // `voice_activation_stop` emits the stop only when the retired worker
        // still owns the take, so this ordering is what ends the renderer's
        // take. Snapshot after `Disable` and the UI keeps listening with
        // nothing left to end it.
        let mut machine = machine();
        let now = Instant::now();
        machine.reduce(
            VaEvent::WakeDetected {
                phrase_end_sample: 0,
            },
            now,
        );
        machine.reduce(VaEvent::Started, now);
        assert_eq!(machine.state(), VaState::Dictating);

        let retired = machine.snapshot();
        machine.reduce(VaEvent::Disable, now);

        assert!(
            retired.owns_take,
            "a stop during a take must still close it"
        );
        assert_eq!(retired.state, VaState::Dictating);
        assert_eq!(machine.state(), VaState::Disabled);
        assert!(!machine.owns_take(), "disable clears ownership");
    }

    #[test]
    fn enable_initialises_then_arms() {
        let mut machine = VoiceActivationMachine::new(Sensitivity::Balanced);
        let now = Instant::now();
        machine.reduce(VaEvent::Enable, now);
        assert_eq!(machine.state(), VaState::Initialising);
        machine.reduce(VaEvent::Ready, now);
        assert_eq!(machine.state(), VaState::Armed);
    }

    #[test]
    fn decline_returns_to_armed_without_stopping_the_take() {
        let mut machine = machine();
        let now = Instant::now();
        machine.reduce(
            VaEvent::WakeDetected {
                phrase_end_sample: 1_600,
            },
            now,
        );
        machine.reduce(VaEvent::Started, now);
        assert_eq!(machine.state(), VaState::Dictating);
        let effects = machine.reduce(VaEvent::Decline, now);
        assert_eq!(machine.state(), VaState::Armed);
        // Only the status change. A halt would also stop the renderer's take,
        // which is the failure this test exists to catch.
        assert_eq!(effects, vec![Effect::StatusChanged]);
    }

    #[test]
    fn wake_emits_a_start_and_moves_out_of_armed() {
        let mut machine = machine();
        let now = Instant::now();
        let effects = machine.reduce(
            VaEvent::WakeDetected {
                phrase_end_sample: 1_600,
            },
            now,
        );
        assert!(effects.contains(&Effect::StartDictation {
            keep_from_sample: 1_600
        }));
        assert_eq!(machine.state(), VaState::WakeDetected);
    }

    #[test]
    fn a_second_wake_is_ignored_while_handing_off() {
        let mut machine = machine();
        let now = Instant::now();
        machine.reduce(
            VaEvent::WakeDetected {
                phrase_end_sample: 1_600,
            },
            now,
        );
        let effects = machine.reduce(
            VaEvent::WakeDetected {
                phrase_end_sample: 3_200,
            },
            now,
        );
        assert!(effects.is_empty());
    }

    #[test]
    fn wake_cooldown_suppresses_a_repeat_after_re_arming() {
        let mut machine = machine();
        let start = Instant::now();
        machine.reduce(
            VaEvent::WakeDetected {
                phrase_end_sample: 1_600,
            },
            start,
        );
        machine.reduce(VaEvent::Started, start);
        machine.reduce(
            VaEvent::StopDetected {
                phrase_start_sample: 8_000,
            },
            start,
        );
        machine.reduce(VaEvent::Finalised, start);
        assert_eq!(machine.state(), VaState::Armed);

        let too_soon = start + Duration::from_millis(200);
        assert!(machine
            .reduce(
                VaEvent::WakeDetected {
                    phrase_end_sample: 1_600,
                },
                too_soon,
            )
            .is_empty());

        let after = start + Duration::from_millis(2_000);
        assert!(!machine
            .reduce(
                VaEvent::WakeDetected {
                    phrase_end_sample: 1_600,
                },
                after,
            )
            .is_empty());
    }

    #[test]
    fn stop_only_applies_while_dictating_and_only_once() {
        let mut machine = machine();
        let now = Instant::now();
        assert!(machine
            .reduce(
                VaEvent::StopDetected {
                    phrase_start_sample: 8_000,
                },
                now,
            )
            .is_empty());

        machine.reduce(
            VaEvent::WakeDetected {
                phrase_end_sample: 1_600,
            },
            now,
        );
        machine.reduce(VaEvent::Started, now);
        assert_eq!(machine.state(), VaState::Dictating);
        let effects = machine.reduce(
            VaEvent::StopDetected {
                phrase_start_sample: 8_000,
            },
            now,
        );
        assert!(effects.contains(&Effect::StopDictation {
            keep_to_sample: 8_000
        }));
        assert_eq!(machine.state(), VaState::StopDetected);
        assert!(machine
            .reduce(
                VaEvent::StopDetected {
                    phrase_start_sample: 9_000,
                },
                now,
            )
            .is_empty());
    }

    #[test]
    fn stop_during_start_is_ignored() {
        let mut machine = machine();
        let now = Instant::now();
        machine.reduce(
            VaEvent::WakeDetected {
                phrase_end_sample: 1_600,
            },
            now,
        );
        machine.reduce(VaEvent::StartConfirmed, now);
        assert_eq!(machine.state(), VaState::Starting);
        assert!(machine
            .reduce(
                VaEvent::StopDetected {
                    phrase_start_sample: 3_000,
                },
                now,
            )
            .is_empty());
    }

    #[test]
    fn finalised_rearms() {
        let mut machine = machine();
        let now = Instant::now();
        machine.reduce(
            VaEvent::WakeDetected {
                phrase_end_sample: 1_600,
            },
            now,
        );
        machine.reduce(VaEvent::Started, now);
        machine.reduce(
            VaEvent::StopDetected {
                phrase_start_sample: 8_000,
            },
            now,
        );
        machine.reduce(VaEvent::StopConfirmed, now);
        assert_eq!(machine.state(), VaState::Finalising);
        machine.reduce(VaEvent::Finalised, now);
        assert_eq!(machine.state(), VaState::Armed);
    }

    #[test]
    fn finalised_rearms_from_dictating_after_a_manual_stop() {
        let mut machine = machine();
        let now = Instant::now();
        machine.reduce(
            VaEvent::WakeDetected {
                phrase_end_sample: 1_600,
            },
            now,
        );
        machine.reduce(VaEvent::Started, now);
        assert_eq!(machine.state(), VaState::Dictating);
        // A manual stop from the pill or hotkey ends the take with no stop
        // phrase. The worker must re-arm, not stick in Unavailable.
        machine.reduce(VaEvent::Finalised, now);
        assert_eq!(machine.state(), VaState::Armed);
    }

    #[test]
    fn a_take_stays_owned_through_a_stop_timeout() {
        let mut machine = machine();
        let now = Instant::now();
        machine.reduce(
            VaEvent::WakeDetected {
                phrase_end_sample: 1_600,
            },
            now,
        );
        machine.reduce(VaEvent::Started, now);
        machine.reduce(
            VaEvent::StopDetected {
                phrase_start_sample: 3_200,
            },
            now,
        );
        assert!(machine.owns_take());
        machine.reduce(VaEvent::Failed(UnavailableReason::StopTimeout), now);
        assert_eq!(machine.state(), VaState::Unavailable);
        // The take may still be recording, so a disable must still close it.
        assert!(machine.owns_take());
    }

    #[test]
    fn a_released_take_ends_ownership_without_a_state_change() {
        let mut machine = machine();
        let now = Instant::now();
        machine.reduce(
            VaEvent::WakeDetected {
                phrase_end_sample: 1_600,
            },
            now,
        );
        machine.reduce(VaEvent::Failed(UnavailableReason::Worker), now);
        assert_eq!(machine.state(), VaState::Unavailable);
        assert!(machine.owns_take());
        let effects = machine.reduce(VaEvent::TakeReleased, now);
        assert!(effects.is_empty(), "ownership is not a status change");
        assert!(!machine.owns_take());
        assert_eq!(machine.state(), VaState::Unavailable);
    }

    #[test]
    fn take_released_while_dictating_keeps_ownership() {
        // The renderer is recording a voice take here, and this worker is the
        // only thing that can end it. Dropping ownership now would leave that
        // take recording with no stop phrase detector, which is the stranded
        // listening state this guard exists to prevent.
        let mut machine = machine();
        let now = Instant::now();
        machine.reduce(
            VaEvent::WakeDetected {
                phrase_end_sample: 1_600,
            },
            now,
        );
        machine.reduce(VaEvent::Started, now);
        assert_eq!(machine.state(), VaState::Dictating);
        let effects = machine.reduce(VaEvent::TakeReleased, now);
        assert!(effects.is_empty());
        assert!(machine.owns_take());
        assert_eq!(machine.state(), VaState::Dictating);
    }

    #[test]
    fn arming_again_ends_ownership() {
        let mut machine = machine();
        let now = Instant::now();
        machine.reduce(
            VaEvent::WakeDetected {
                phrase_end_sample: 1_600,
            },
            now,
        );
        machine.reduce(VaEvent::Failed(UnavailableReason::StopTimeout), now);
        machine.reduce(VaEvent::Recover, now);
        machine.reduce(VaEvent::Ready, now);
        assert_eq!(machine.state(), VaState::Armed);
        assert!(!machine.owns_take());
    }

    #[test]
    fn failure_and_recovery_are_distinct_states() {
        let mut machine = machine();
        let now = Instant::now();
        machine.reduce(VaEvent::Failed(UnavailableReason::Model), now);
        assert_eq!(machine.state(), VaState::Unavailable);
        assert_eq!(machine.last_reason(), Some(UnavailableReason::Model));
        machine.reduce(VaEvent::Recover, now);
        assert_eq!(machine.state(), VaState::Recovering);
        machine.reduce(VaEvent::Ready, now);
        assert_eq!(machine.state(), VaState::Armed);
    }

    #[test]
    fn failure_while_dictating_stops_the_take() {
        let mut machine = machine();
        let now = Instant::now();
        machine.reduce(
            VaEvent::WakeDetected {
                phrase_end_sample: 1_600,
            },
            now,
        );
        machine.reduce(VaEvent::Started, now);
        assert_eq!(machine.state(), VaState::Dictating);
        let effects = machine.reduce(VaEvent::Failed(UnavailableReason::Worker), now);
        assert!(effects.contains(&Effect::HaltDictation {
            keep_to_sample: KEEP_ALL
        }));
        assert_eq!(machine.state(), VaState::Unavailable);
    }

    #[test]
    fn failure_while_starting_stops_the_take() {
        let mut machine = machine();
        let now = Instant::now();
        machine.reduce(
            VaEvent::WakeDetected {
                phrase_end_sample: 1_600,
            },
            now,
        );
        assert_eq!(machine.state(), VaState::WakeDetected);
        let effects = machine.reduce(VaEvent::Failed(UnavailableReason::Worker), now);
        assert!(effects.contains(&Effect::HaltDictation {
            keep_to_sample: KEEP_ALL
        }));
        assert_eq!(machine.state(), VaState::Unavailable);
    }

    #[test]
    fn failure_while_stopping_reemits_the_stop_boundary() {
        let mut machine = machine();
        let now = Instant::now();
        machine.reduce(
            VaEvent::WakeDetected {
                phrase_end_sample: 1_600,
            },
            now,
        );
        machine.reduce(VaEvent::Started, now);
        machine.reduce(
            VaEvent::StopDetected {
                phrase_start_sample: 8_000,
            },
            now,
        );
        let effects = machine.reduce(VaEvent::Failed(UnavailableReason::Worker), now);
        assert!(effects.contains(&Effect::HaltDictation {
            keep_to_sample: 8_000
        }));
        assert_eq!(machine.state(), VaState::Unavailable);
    }

    #[test]
    fn disable_from_any_state_clears_and_stops() {
        let mut machine = machine();
        let now = Instant::now();
        machine.reduce(
            VaEvent::WakeDetected {
                phrase_end_sample: 1_600,
            },
            now,
        );
        machine.reduce(VaEvent::Disable, now);
        assert_eq!(machine.state(), VaState::Disabled);
        assert!(machine
            .reduce(
                VaEvent::WakeDetected {
                    phrase_end_sample: 1_600,
                },
                now,
            )
            .is_empty());
    }

    #[test]
    fn wake_is_ignored_while_dictating() {
        let mut machine = machine();
        let now = Instant::now();
        machine.reduce(
            VaEvent::WakeDetected {
                phrase_end_sample: 1_600,
            },
            now,
        );
        machine.reduce(VaEvent::Started, now);
        assert!(machine
            .reduce(
                VaEvent::WakeDetected {
                    phrase_end_sample: 4_000,
                },
                now,
            )
            .is_empty());
    }

    #[test]
    fn a_take_owner_state_needs_a_stop() {
        // StopDetected is owned too: a stop phrase detected but not yet sealed
        // must still be closed if the worker retires first.
        for state in [
            VaState::Dictating,
            VaState::Starting,
            VaState::WakeDetected,
            VaState::StopDetected,
        ] {
            assert!(state.owns_take(), "{state:?} owns a take");
        }
        for state in [
            VaState::Disabled,
            VaState::Initialising,
            VaState::Armed,
            VaState::Finalising,
            VaState::Unavailable,
            VaState::Recovering,
        ] {
            assert!(!state.owns_take(), "{state:?} does not own a take");
        }
    }
}
