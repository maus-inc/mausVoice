use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{sync_channel, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::platform::AudioTap;
use crate::voice_activation::boundary::keep_before;
use crate::voice_activation::client::Transcriber;
use crate::voice_activation::phrase::{
    normalize_phrase, phrase_detected, phrase_span_fraction, Sensitivity,
};
use crate::voice_activation::resample::resample_linear;
use crate::voice_activation::state::{
    Effect, UnavailableReason, VaEvent, VaState, VoiceActivationMachine,
};
use crate::voice_activation::vad::{Segmenter, SpeechSegment};

pub const ACTIVATION_EVENT: &str = "voice-activation://event";
pub const TARGET_RATE: u32 = 16_000;

/// Consecutive transcription failures before the worker reports itself
/// unavailable. A crashed or disconnected sidecar then surfaces to the UI
/// instead of leaving the state machine armed with no working audio path.
const MAX_CONSECUTIVE_TRANSCRIPTION_FAILURES: u32 = 3;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivationEvent {
    pub kind: String,
    pub state: String,
    pub phrase_start_sample: u64,
    pub phrase_end_sample: u64,
    pub cue: Option<String>,
}

#[derive(Clone)]
pub struct WorkerConfig {
    pub start_phrase: String,
    pub stop_phrase: String,
    pub sensitivity: Sensitivity,
}

pub struct WorkerHandle {
    stop: Arc<AtomicBool>,
    join: Option<JoinHandle<()>>,
    state: Arc<Mutex<VaState>>,
}

impl WorkerHandle {
    pub fn state(&self) -> VaState {
        *self.state.lock().unwrap()
    }

    /// Stops the worker. The caller releases the audio tap first, so the
    /// receiver disconnects. This sets the stop flag and detaches the join so a
    /// disable never blocks on an in-flight transcription. The thread also checks
    /// the flag every 200 ms, so it exits even if the tap is still attached, at
    /// worst after one receive timeout plus any transcription already running.
    pub fn stop(mut self) {
        self.stop.store(true, Ordering::SeqCst);
        let _ = self.join.take();
    }
}

pub fn spawn(
    config: WorkerConfig,
    sample_rate: u32,
    transcriber: Arc<dyn Transcriber>,
    recorder: Arc<dyn crate::platform::Recorder>,
    app: AppHandle,
) -> Result<(WorkerHandle, AudioTap), String> {
    let start_phrase = normalize_phrase(&config.start_phrase);
    let stop_phrase = normalize_phrase(&config.stop_phrase);
    if start_phrase.is_empty() || stop_phrase.is_empty() {
        return Err("voice activation phrases must not be empty".to_owned());
    }
    // Deep enough to absorb several seconds of audio while a transcription is in
    // flight, so a slow segment does not drop the detection audio the stop
    // phrase needs. The recording itself is native and unaffected by this tap.
    let (sender, receiver) = sync_channel::<(Vec<f32>, u64)>(256);
    let tap: AudioTap = Arc::new(move |samples, offset| {
        let _ = sender.try_send((samples.to_vec(), offset));
    });
    let stop = Arc::new(AtomicBool::new(false));
    let state = Arc::new(Mutex::new(VaState::Initialising));
    let thread_state = Arc::clone(&state);
    let thread_stop = Arc::clone(&stop);
    let join = thread::Builder::new()
        .name("voice-activation".to_owned())
        .spawn(move || {
            run(
                config.sensitivity,
                start_phrase,
                stop_phrase,
                sample_rate.max(1),
                transcriber,
                app,
                receiver,
                thread_stop,
                thread_state,
                recorder,
            );
        })
        .map_err(|error| format!("failed to start the voice activation worker: {error}"))?;
    Ok((
        WorkerHandle {
            stop,
            join: Some(join),
            state,
        },
        tap,
    ))
}

#[allow(clippy::too_many_arguments)]
fn run(
    sensitivity: Sensitivity,
    start_phrase: String,
    stop_phrase: String,
    sample_rate: u32,
    transcriber: Arc<dyn Transcriber>,
    app: AppHandle,
    receiver: std::sync::mpsc::Receiver<(Vec<f32>, u64)>,
    stop: Arc<AtomicBool>,
    state: Arc<Mutex<VaState>>,
    recorder: Arc<dyn crate::platform::Recorder>,
) {
    let mut machine = VoiceActivationMachine::new(sensitivity);
    // The segmenter runs at the capture rate, not 16 kHz, so a delivered block
    // stays contiguous on the timeline it was measured on. Resampling each block
    // before the detector let the floored offset and the rounded resample length
    // drift apart, which the contiguity check read as a dropped block and used to
    // wipe the in-flight window for common device block sizes.
    let mut segmenter = Segmenter::new(sample_rate, sensitivity);
    let guard_samples =
        (sensitivity.profile().guard.as_millis() as u64) * u64::from(sample_rate) / 1000;
    let mut consecutive_failures = 0u32;
    let mut wake_since: Option<Instant> = None;
    publish(&app, &state, &mut machine, VaEvent::Enable);
    publish(&app, &state, &mut machine, VaEvent::Ready);

    while !stop.load(Ordering::SeqCst) {
        match receiver.recv_timeout(Duration::from_millis(200)) {
            Ok((samples, offset)) => {
                // A manual recording already owns the microphone; detecting a
                // wake or stop on its audio would toggle the user's own take.
                // Reset the segmenter while it runs so a segment cannot span the
                // manual take and fire once it stops.
                let manual_recording = machine.state() == VaState::Armed && recorder.is_recording();
                let segments = if manual_recording {
                    segmenter.reset();
                    Vec::new()
                } else {
                    segmenter.push(&samples, offset)
                };
                if !manual_recording {
                    for segment in segments {
                        if stop.load(Ordering::SeqCst) {
                            break;
                        }
                        let segment_start = segment.start_sample;
                        let voiced_start = segment.voiced_start;
                        let voiced_len = (segment.samples.len() as u64)
                            .saturating_sub(voiced_start)
                            .saturating_sub(segment.trailing_silence);
                        let audio = resample_linear(&segment.samples, sample_rate, TARGET_RATE);
                        match transcriber.transcribe(&audio, TARGET_RATE) {
                            Ok(text) => {
                                // A stop landed while this transcription was in
                                // flight; discard the result so a disable cannot
                                // act on stale audio.
                                if stop.load(Ordering::SeqCst) {
                                    break;
                                }
                                // A success after a failure run means the sidecar is
                                // back, so leave Unavailable instead of staying stuck
                                // until the user toggles the feature.
                                if machine.state() == VaState::Unavailable {
                                    publish(&app, &state, &mut machine, VaEvent::Recover);
                                    publish(&app, &state, &mut machine, VaEvent::Ready);
                                }
                                consecutive_failures = 0;
                                let normalized = normalize_phrase(&text);
                                if normalized.is_empty() {
                                    continue;
                                }
                                let current = machine.state();
                                if current == VaState::Armed
                                    && phrase_detected(&normalized, &start_phrase)
                                {
                                    // End the wake boundary at the end of the start
                                    // phrase, not the segment, so dictation spoken in
                                    // the same breath as the wake phrase is kept.
                                    let phrase_end =
                                        phrase_span_fraction(&normalized, &start_phrase)
                                            .map(|(_, end)| {
                                                segment_start
                                                    + voiced_start
                                                    + (end * voiced_len as f64) as u64
                                            })
                                            .unwrap_or(segment_start + voiced_start + voiced_len);
                                    let seed = wake_seed_samples(&segment, phrase_end);
                                    if !seed.is_empty() {
                                        recorder.set_wake_seed(phrase_end, seed);
                                    }
                                    publish(
                                        &app,
                                        &state,
                                        &mut machine,
                                        VaEvent::WakeDetected {
                                            phrase_end_sample: phrase_end,
                                            confidence: 1.0,
                                        },
                                    );
                                    // The machine enters Dictating only once the
                                    // recorder reports a real recording (see
                                    // reconcile_recording), not on this emit.
                                } else if current == VaState::Dictating
                                    && phrase_detected(&normalized, &stop_phrase)
                                {
                                    // Cut at the start of the stop phrase, not the
                                    // segment, so dictation before it in the same
                                    // breath is kept. Record the boundary before the
                                    // event reaches the renderer, so the recording is
                                    // already told where to end by the time it stops.
                                    let phrase_start =
                                        phrase_span_fraction(&normalized, &stop_phrase)
                                            .map(|(start, _)| {
                                                segment_start
                                                    + voiced_start
                                                    + (start * voiced_len as f64) as u64
                                            })
                                            .unwrap_or(segment_start + voiced_start);
                                    // Drop the silence margin and the stop phrase, and
                                    // keep everything before it, so the phrase never
                                    // reaches transcription.
                                    let stop_boundary =
                                        keep_before(phrase_start, guard_samples, 0, u64::MAX);
                                    crate::platform::audio::set_pending_stop_boundary(
                                        stop_boundary,
                                    );
                                    publish(
                                        &app,
                                        &state,
                                        &mut machine,
                                        VaEvent::StopDetected {
                                            phrase_start_sample: stop_boundary,
                                            confidence: 1.0,
                                        },
                                    );
                                    // Finalised is published by reconcile_recording
                                    // once the recorder has actually stopped, so the
                                    // lifecycle and status do not advance on the emit.
                                }
                            }
                            Err(error) => {
                                consecutive_failures += 1;
                                log::warn!(
                                "voice activation transcription failed ({consecutive_failures}/{MAX_CONSECUTIVE_TRANSCRIPTION_FAILURES}): {error}"
                            );
                                if consecutive_failures >= MAX_CONSECUTIVE_TRANSCRIPTION_FAILURES
                                    && machine.state() != VaState::Unavailable
                                {
                                    consecutive_failures = 0;
                                    publish(
                                        &app,
                                        &state,
                                        &mut machine,
                                        VaEvent::Failed(UnavailableReason::Worker),
                                    );
                                }
                            }
                        }
                    }
                }
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break,
        }

        // Advance the lifecycle from the recorder's real state, not from the
        // event that asked the renderer to start or stop. A start that never
        // became a recording fails instead of leaving the machine dictating.
        reconcile_recording(
            &app,
            &state,
            &mut machine,
            recorder.as_ref(),
            &mut wake_since,
        );
    }

    publish(&app, &state, &mut machine, VaEvent::Disable);
}

/// How long the machine waits for a confirmed recording before giving up.
const START_CONFIRM_TIMEOUT: Duration = Duration::from_secs(5);

/// Reconciles the lifecycle with the recorder's actual state.
///
/// The wake and stop events ask the renderer to act; they are not proof that it
/// did. This polls the recorder so `Dictating` is entered only once a recording
/// is real, and `Armed` is restored only once the recording has actually
/// stopped. A start that never lands times out into `Unavailable`, which the UI
/// already surfaces, instead of silently ignoring every later wake phrase.
fn reconcile_recording(
    app: &AppHandle,
    state: &Arc<Mutex<VaState>>,
    machine: &mut VoiceActivationMachine,
    recorder: &dyn crate::platform::Recorder,
    wake_since: &mut Option<Instant>,
) {
    match machine.state() {
        VaState::WakeDetected => {
            let since = *wake_since.get_or_insert_with(Instant::now);
            if recorder.is_recording() {
                *wake_since = None;
                publish(app, state, machine, VaEvent::Started);
            } else if since.elapsed() >= START_CONFIRM_TIMEOUT {
                *wake_since = None;
                publish(
                    app,
                    state,
                    machine,
                    VaEvent::Failed(UnavailableReason::Microphone),
                );
            }
        }
        VaState::StopDetected => {
            *wake_since = None;
            if !recorder.is_recording() {
                publish(app, state, machine, VaEvent::Finalised);
            }
        }
        VaState::Dictating => {
            *wake_since = None;
            // The recorder stopped without a stop phrase (device fault or a
            // manual stop). Surface it instead of staying dictating with no
            // active recording and ignoring every later wake phrase.
            if !recorder.is_recording() {
                publish(
                    app,
                    state,
                    machine,
                    VaEvent::Failed(UnavailableReason::Worker),
                );
            }
        }
        _ => {
            *wake_since = None;
        }
    }
}

/// Stops a voice take that the renderer owns when the worker is detached
/// mid-take. Disabling the feature must not leave the recorder running without
/// the worker that would detect the stop phrase.
pub fn emit_stop(app: &AppHandle) {
    let payload = ActivationEvent {
        kind: "stop".to_owned(),
        state: format!("{:?}", VaState::Disabled),
        phrase_start_sample: 0,
        phrase_end_sample: 0,
        cue: Some("stop".to_owned()),
    };
    if let Err(error) = app.emit(ACTIVATION_EVENT, payload) {
        log::error!("failed to emit voice activation stop: {error}");
    }
}

fn publish(
    app: &AppHandle,
    state: &Arc<Mutex<VaState>>,
    machine: &mut VoiceActivationMachine,
    event: VaEvent,
) {
    let effects = machine.reduce(event, Instant::now());
    *state.lock().unwrap() = machine.state();
    for effect in effects {
        let payload = match effect {
            Effect::StartDictation { keep_from_sample } => ActivationEvent {
                kind: "start".to_owned(),
                state: format!("{:?}", machine.state()),
                phrase_start_sample: keep_from_sample,
                phrase_end_sample: keep_from_sample,
                cue: Some("start".to_owned()),
            },
            Effect::StopDictation { keep_to_sample } => ActivationEvent {
                kind: "stop".to_owned(),
                state: format!("{:?}", machine.state()),
                phrase_start_sample: keep_to_sample,
                phrase_end_sample: keep_to_sample,
                cue: Some("stop".to_owned()),
            },
            Effect::StatusChanged => ActivationEvent {
                kind: "status".to_owned(),
                state: format!("{:?}", machine.state()),
                phrase_start_sample: 0,
                phrase_end_sample: 0,
                cue: None,
            },
            Effect::Recover => ActivationEvent {
                kind: "recover".to_owned(),
                state: format!("{:?}", machine.state()),
                phrase_start_sample: 0,
                phrase_end_sample: 0,
                cue: None,
            },
        };
        if let Err(error) = app.emit(ACTIVATION_EVENT, payload) {
            log::error!("failed to emit voice activation event: {error}");
        }
    }
}

/// The part of a detected segment after the wake phrase, in capture-rate
/// samples. The recorder seeds from this instead of the shorter warm pre-roll,
/// so a phrase spoken in one breath keeps the words that follow it.
fn wake_seed_samples(segment: &SpeechSegment, phrase_end: u64) -> Vec<f32> {
    let start = phrase_end.saturating_sub(segment.start_sample) as usize;
    segment
        .samples
        .get(start..)
        .map(<[f32]>::to_vec)
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn segment() -> SpeechSegment {
        SpeechSegment {
            start_sample: 100,
            samples: vec![0.0, 1.0, 2.0, 3.0],
            voiced_start: 0,
            trailing_silence: 0,
        }
    }

    #[test]
    fn the_wake_seed_starts_at_the_phrase_boundary() {
        assert_eq!(wake_seed_samples(&segment(), 102), vec![2.0, 3.0]);
    }

    #[test]
    fn the_wake_seed_keeps_the_whole_segment_before_the_boundary() {
        assert_eq!(wake_seed_samples(&segment(), 99), vec![0.0, 1.0, 2.0, 3.0]);
    }

    #[test]
    fn the_wake_seed_is_empty_past_the_segment() {
        assert!(wake_seed_samples(&segment(), 104).is_empty());
    }
}
