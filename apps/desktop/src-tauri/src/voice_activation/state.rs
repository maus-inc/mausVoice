use std::time::{Duration, Instant};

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
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UnavailableReason {
    Microphone,
    Permission,
    Model,
    Worker,
    Shutdown,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum VaEvent {
    Enable,
    Disable,
    Ready,
    /// The start phrase was confirmed. `phrase_end_sample` is absolute.
    WakeDetected {
        phrase_end_sample: u64,
        confidence: f32,
    },
    StartConfirmed,
    Started,
    /// The stop phrase was confirmed. `phrase_start_sample` is absolute.
    StopDetected {
        phrase_start_sample: u64,
        confidence: f32,
    },
    StopConfirmed,
    Finalised,
    Failed(UnavailableReason),
    Recover,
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
}

impl VoiceActivationMachine {
    pub fn new(sensitivity: Sensitivity) -> Self {
        Self {
            state: VaState::Disabled,
            profile: sensitivity.profile(),
            last_wake: None,
            last_stop: None,
            last_reason: None,
        }
    }

    pub fn state(&self) -> VaState {
        self.state
    }

    pub fn last_reason(&self) -> Option<UnavailableReason> {
        self.last_reason
    }

    pub fn set_sensitivity(&mut self, sensitivity: Sensitivity) {
        self.profile = sensitivity.profile();
    }

    /// Applies one event and returns the effects the caller must perform.
    pub fn reduce(&mut self, event: VaEvent, now: Instant) -> Vec<Effect> {
        let previous = self.state;
        let mut effects = Vec::new();

        match event {
            VaEvent::Disable | VaEvent::Reset => {
                self.state = VaState::Disabled;
                self.last_wake = None;
                self.last_stop = None;
                self.last_reason = None;
            }
            VaEvent::Enable => {
                if matches!(
                    self.state,
                    VaState::Disabled | VaState::Unavailable | VaState::Recovering
                ) {
                    self.state = VaState::Initialising;
                }
            }
            VaEvent::Ready => {
                if matches!(self.state, VaState::Initialising | VaState::Recovering) {
                    self.state = VaState::Armed;
                    self.last_wake = None;
                    self.last_stop = None;
                }
            }
            VaEvent::WakeDetected {
                phrase_end_sample,
                confidence,
            } => {
                if self.state == VaState::Armed
                    && confidence >= self.profile.min_confidence
                    && cooldown_elapsed(self.last_wake, now, self.profile.wake_cooldown)
                {
                    self.last_wake = Some(now);
                    self.state = VaState::WakeDetected;
                    effects.push(Effect::StartDictation {
                        keep_from_sample: phrase_end_sample,
                    });
                }
            }
            VaEvent::StartConfirmed => {
                if self.state == VaState::WakeDetected {
                    self.state = VaState::Starting;
                }
            }
            VaEvent::Started => {
                if matches!(self.state, VaState::WakeDetected | VaState::Starting) {
                    self.state = VaState::Dictating;
                }
            }
            VaEvent::StopDetected {
                phrase_start_sample,
                confidence,
            } => {
                if self.state == VaState::Dictating
                    && confidence >= self.profile.min_confidence
                    && cooldown_elapsed(self.last_stop, now, self.profile.stop_cooldown)
                {
                    self.last_stop = Some(now);
                    self.state = VaState::StopDetected;
                    effects.push(Effect::StopDictation {
                        keep_to_sample: phrase_start_sample,
                    });
                }
            }
            VaEvent::StopConfirmed => {
                if self.state == VaState::StopDetected {
                    self.state = VaState::Finalising;
                }
            }
            VaEvent::Finalised => {
                if matches!(self.state, VaState::Finalising | VaState::StopDetected) {
                    self.state = VaState::Armed;
                }
            }
            VaEvent::Failed(reason) => {
                if self.state != VaState::Disabled {
                    // A failure while a take is recording must stop it, or the
                    // microphone keeps recording with no worker left to stop it.
                    if self.state == VaState::Dictating {
                        effects.push(Effect::StopDictation {
                            keep_to_sample: u64::MAX,
                        });
                    }
                    self.last_reason = Some(reason);
                    self.state = VaState::Unavailable;
                }
            }
            VaEvent::Recover => {
                if self.state == VaState::Unavailable {
                    self.state = VaState::Recovering;
                    effects.push(Effect::Recover);
                }
            }
        }

        if self.state != previous {
            effects.push(Effect::StatusChanged);
        }
        effects
    }
}

/// The states in which the worker still owns a dictation take. Disabling from
/// one of these must close the take, because no stop-phrase detector survives
/// the worker.
pub fn status_owns_take(status: &str) -> bool {
    matches!(status, "Dictating" | "Starting" | "WakeDetected")
}

fn cooldown_elapsed(last: Option<Instant>, now: Instant, cooldown: Duration) -> bool {
    last.is_none_or(|last| now.saturating_duration_since(last) >= cooldown)
}

#[cfg(test)]
mod tests {
    use super::{
        status_owns_take, Effect, UnavailableReason, VaEvent, VaState, VoiceActivationMachine,
    };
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
    fn enable_initialises_then_arms() {
        let mut machine = VoiceActivationMachine::new(Sensitivity::Balanced);
        let now = Instant::now();
        machine.reduce(VaEvent::Enable, now);
        assert_eq!(machine.state(), VaState::Initialising);
        machine.reduce(VaEvent::Ready, now);
        assert_eq!(machine.state(), VaState::Armed);
    }

    #[test]
    fn wake_emits_a_start_and_moves_out_of_armed() {
        let mut machine = machine();
        let now = Instant::now();
        let effects = machine.reduce(
            VaEvent::WakeDetected {
                phrase_end_sample: 1_600,
                confidence: 0.9,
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
                confidence: 0.9,
            },
            now,
        );
        let effects = machine.reduce(
            VaEvent::WakeDetected {
                phrase_end_sample: 3_200,
                confidence: 0.9,
            },
            now,
        );
        assert!(effects.is_empty());
    }

    #[test]
    fn low_confidence_wake_is_ignored() {
        let mut machine = machine();
        let now = Instant::now();
        let effects = machine.reduce(
            VaEvent::WakeDetected {
                phrase_end_sample: 1_600,
                confidence: 0.1,
            },
            now,
        );
        assert!(effects.is_empty());
        assert_eq!(machine.state(), VaState::Armed);
    }

    #[test]
    fn wake_cooldown_suppresses_a_repeat_after_re_arming() {
        let mut machine = machine();
        let start = Instant::now();
        machine.reduce(
            VaEvent::WakeDetected {
                phrase_end_sample: 1_600,
                confidence: 0.9,
            },
            start,
        );
        machine.reduce(VaEvent::Started, start);
        machine.reduce(
            VaEvent::StopDetected {
                phrase_start_sample: 8_000,
                confidence: 0.9,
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
                    confidence: 0.9,
                },
                too_soon,
            )
            .is_empty());

        let after = start + Duration::from_millis(2_000);
        assert!(!machine
            .reduce(
                VaEvent::WakeDetected {
                    phrase_end_sample: 1_600,
                    confidence: 0.9,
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
                    confidence: 0.9,
                },
                now,
            )
            .is_empty());

        machine.reduce(
            VaEvent::WakeDetected {
                phrase_end_sample: 1_600,
                confidence: 0.9,
            },
            now,
        );
        machine.reduce(VaEvent::Started, now);
        assert_eq!(machine.state(), VaState::Dictating);
        let effects = machine.reduce(
            VaEvent::StopDetected {
                phrase_start_sample: 8_000,
                confidence: 0.9,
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
                    confidence: 0.9,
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
                confidence: 0.9,
            },
            now,
        );
        machine.reduce(VaEvent::StartConfirmed, now);
        assert_eq!(machine.state(), VaState::Starting);
        assert!(machine
            .reduce(
                VaEvent::StopDetected {
                    phrase_start_sample: 3_000,
                    confidence: 0.9,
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
                confidence: 0.9,
            },
            now,
        );
        machine.reduce(VaEvent::Started, now);
        machine.reduce(
            VaEvent::StopDetected {
                phrase_start_sample: 8_000,
                confidence: 0.9,
            },
            now,
        );
        machine.reduce(VaEvent::StopConfirmed, now);
        assert_eq!(machine.state(), VaState::Finalising);
        machine.reduce(VaEvent::Finalised, now);
        assert_eq!(machine.state(), VaState::Armed);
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
                confidence: 0.9,
            },
            now,
        );
        machine.reduce(VaEvent::Started, now);
        assert_eq!(machine.state(), VaState::Dictating);
        let effects = machine.reduce(VaEvent::Failed(UnavailableReason::Worker), now);
        assert!(effects.contains(&Effect::StopDictation {
            keep_to_sample: u64::MAX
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
                confidence: 0.9,
            },
            now,
        );
        machine.reduce(VaEvent::Disable, now);
        assert_eq!(machine.state(), VaState::Disabled);
        assert!(machine
            .reduce(
                VaEvent::WakeDetected {
                    phrase_end_sample: 1_600,
                    confidence: 0.9,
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
                confidence: 0.9,
            },
            now,
        );
        machine.reduce(VaEvent::Started, now);
        assert!(machine
            .reduce(
                VaEvent::WakeDetected {
                    phrase_end_sample: 4_000,
                    confidence: 0.9,
                },
                now,
            )
            .is_empty());
    }

    #[test]
    fn a_take_owner_status_needs_a_stop() {
        for status in ["Dictating", "Starting", "WakeDetected"] {
            assert!(status_owns_take(status), "{status} owns a take");
        }
        for status in [
            "Disabled",
            "Initialising",
            "Armed",
            "StopDetected",
            "Finalising",
            "Unavailable",
            "Recovering",
        ] {
            assert!(!status_owns_take(status), "{status} does not own a take");
        }
    }
}
