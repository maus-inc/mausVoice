use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{sync_channel, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::platform::AudioTap;
use crate::voice_activation::boundary::keep_before;
use crate::voice_activation::client::{VoiceActivationClient, VoiceActivationSegment};
use crate::voice_activation::phrase::{
    normalize_phrase, phrase_detected, phrase_span_fraction, phrase_span_tokens, Sensitivity,
};
use crate::voice_activation::resample::resample_linear;
use crate::voice_activation::ring::DetectionRing;
use crate::voice_activation::state::{
    Effect, UnavailableReason, VaEvent, VaState, VoiceActivationMachine,
};

pub const ACTIVATION_EVENT: &str = "voice-activation://event";
pub const TARGET_RATE: u32 = 16_000;

/// Consecutive sidecar failures before the worker reports itself unavailable. A
/// crashed or disconnected sidecar then surfaces to the UI instead of leaving
/// the state machine armed with no working audio path.
const MAX_CONSECUTIVE_TRANSCRIPTION_FAILURES: u32 = 3;
/// 100 ms at 16 kHz. Batching keeps the loopback request rate low without
/// adding a perceptible delay to a segment that already waits for VAD silence.
const APPEND_BATCH_SAMPLES: usize = 1_600;
/// How much capture-rate audio the detection ring retains. Longer than the
/// sidecar's maximum speech segment so the same-breath seed is always present.
const DETECTION_RING_SECONDS: f32 = 12.0;
/// How much of the sidecar timeline the chunk map keeps.
const MAP_HISTORY_SECONDS: u64 = 30;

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
    /// disable never blocks on an in-flight request. The thread also checks the
    /// flag every 200 ms, so it exits even if the tap is still attached, at worst
    /// after one receive timeout plus any request already running.
    pub fn stop(mut self) {
        self.stop.store(true, Ordering::SeqCst);
        let _ = self.join.take();
    }
}

/// Create the sidecar stream before the thread starts, so a missing model or a
/// failed detector surfaces as a start error rather than an unavailable worker.
pub fn spawn(
    config: WorkerConfig,
    sample_rate: u32,
    client: VoiceActivationClient,
    recorder: Arc<dyn crate::platform::Recorder>,
    app: AppHandle,
) -> Result<(WorkerHandle, AudioTap), String> {
    let start_phrase = normalize_phrase(&config.start_phrase);
    let stop_phrase = normalize_phrase(&config.stop_phrase);
    if start_phrase.is_empty() || stop_phrase.is_empty() {
        return Err("voice activation phrases must not be empty".to_owned());
    }
    let session_id = client.create_stream(config.sensitivity)?;

    // Deep enough to absorb several seconds of audio while a request is in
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
                client,
                session_id,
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

/// One batch of audio sent to the sidecar, with the capture-rate range it
/// represents. The sidecar reports segment indices at 16 kHz, and the recording
/// timeline is at the capture rate, so a segment index has to be mapped through
/// the chunk that carried it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct ChunkMap {
    sidecar_start: u64,
    sidecar_len: u64,
    device_start: u64,
    device_len: u64,
}

fn map_device(sample: u64, maps: &[ChunkMap]) -> Option<u64> {
    let map = maps
        .iter()
        .find(|map| sample >= map.sidecar_start && sample < map.sidecar_start + map.sidecar_len)
        .or_else(|| maps.iter().rev().find(|map| sample >= map.sidecar_start))?;
    let offset = sample
        .saturating_sub(map.sidecar_start)
        .min(map.sidecar_len);
    let device_offset = if map.sidecar_len == 0 {
        0
    } else {
        (offset as f64 * map.device_len as f64 / map.sidecar_len as f64).round() as u64
    };
    Some(map.device_start + device_offset.min(map.device_len))
}

fn prune_maps(maps: &mut Vec<ChunkMap>, sidecar_samples: u64) {
    let keep = u64::from(TARGET_RATE) * MAP_HISTORY_SECONDS;
    let minimum = sidecar_samples.saturating_sub(keep);
    maps.retain(|map| map.sidecar_start + map.sidecar_len > minimum);
}

#[allow(clippy::too_many_arguments)]
fn run(
    sensitivity: Sensitivity,
    start_phrase: String,
    stop_phrase: String,
    sample_rate: u32,
    client: VoiceActivationClient,
    mut session_id: String,
    app: AppHandle,
    receiver: std::sync::mpsc::Receiver<(Vec<f32>, u64)>,
    stop: Arc<AtomicBool>,
    state: Arc<Mutex<VaState>>,
    recorder: Arc<dyn crate::platform::Recorder>,
) {
    let mut machine = VoiceActivationMachine::new(sensitivity);
    let guard_samples =
        (sensitivity.profile().guard.as_millis() as u64) * u64::from(sample_rate) / 1000;
    let mut ring = DetectionRing::new(sample_rate, DETECTION_RING_SECONDS);
    let mut pending: Vec<f32> = Vec::new();
    let mut maps: Vec<ChunkMap> = Vec::new();
    let mut sidecar_samples = 0u64;
    let mut consecutive_failures = 0u32;
    let mut wake_since: Option<Instant> = None;
    let mut was_manual = false;
    publish(&app, &state, &mut machine, VaEvent::Enable);
    publish(&app, &state, &mut machine, VaEvent::Ready);

    while !stop.load(Ordering::SeqCst) {
        let flush = match receiver.recv_timeout(Duration::from_millis(200)) {
            Ok((samples, offset)) => {
                // A manual recording owns the microphone. Stop feeding the
                // sidecar and start a fresh stream so the manual take cannot
                // produce a wake or stop segment, and resume on a clean timeline
                // when it ends.
                let manual = machine.state() == VaState::Armed && recorder.is_recording();
                if manual != was_manual {
                    if manual {
                        pending.clear();
                        maps.clear();
                        sidecar_samples = 0;
                        client.delete(&session_id);
                        match client.create_stream(sensitivity) {
                            Ok(created) => session_id = created,
                            Err(error) => {
                                log::warn!("voice activation stream reset failed: {error}");
                                consecutive_failures += 1;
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
                    was_manual = manual;
                }

                ring.push(&samples, offset);
                if !manual {
                    let resampled = resample_linear(&samples, sample_rate, TARGET_RATE);
                    if !resampled.is_empty() {
                        maps.push(ChunkMap {
                            sidecar_start: sidecar_samples,
                            sidecar_len: resampled.len() as u64,
                            device_start: offset,
                            device_len: samples.len() as u64,
                        });
                        sidecar_samples += resampled.len() as u64;
                        pending.extend_from_slice(&resampled);
                    }
                }
                pending.len() >= APPEND_BATCH_SAMPLES
            }
            Err(RecvTimeoutError::Timeout) => !pending.is_empty(),
            Err(RecvTimeoutError::Disconnected) => break,
        };

        if flush && !pending.is_empty() {
            let batch = std::mem::take(&mut pending);
            match client.append_chunk(&session_id, &batch) {
                Ok(segments) => {
                    if consecutive_failures > 0 && machine.state() == VaState::Unavailable {
                        publish(&app, &state, &mut machine, VaEvent::Recover);
                        publish(&app, &state, &mut machine, VaEvent::Ready);
                    }
                    consecutive_failures = 0;
                    for segment in &segments {
                        if stop.load(Ordering::SeqCst) {
                            break;
                        }
                        process_segment(
                            &app,
                            &state,
                            &mut machine,
                            recorder.as_ref(),
                            segment,
                            &maps,
                            &ring,
                            &start_phrase,
                            &stop_phrase,
                            guard_samples,
                        );
                    }
                }
                Err(error) => {
                    consecutive_failures += 1;
                    log::warn!(
                        "voice activation request failed ({consecutive_failures}/{MAX_CONSECUTIVE_TRANSCRIPTION_FAILURES}): {error}"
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

        prune_maps(&mut maps, sidecar_samples);
        reconcile_recording(
            &app,
            &state,
            &mut machine,
            recorder.as_ref(),
            &mut wake_since,
        );
    }

    // Best effort: a disable should not leave a detector and its audio buffer
    // alive in the sidecar until the idle sweeper catches it.
    let _ = client.finalize(&session_id);
    client.delete(&session_id);
    publish(&app, &state, &mut machine, VaEvent::Disable);
}

#[allow(clippy::too_many_arguments)]
fn process_segment(
    app: &AppHandle,
    state: &Arc<Mutex<VaState>>,
    machine: &mut VoiceActivationMachine,
    recorder: &dyn crate::platform::Recorder,
    segment: &VoiceActivationSegment,
    maps: &[ChunkMap],
    ring: &DetectionRing,
    start_phrase: &str,
    stop_phrase: &str,
    guard_samples: u64,
) {
    let normalized = normalize_phrase(&segment.text);
    if normalized.is_empty() {
        return;
    }
    match machine.state() {
        VaState::Armed if phrase_detected(&normalized, start_phrase) => {
            handle_wake(
                app,
                state,
                machine,
                recorder,
                segment,
                maps,
                ring,
                &normalized,
                start_phrase,
            );
        }
        VaState::Dictating if phrase_detected(&normalized, stop_phrase) => {
            handle_stop(
                app,
                state,
                machine,
                segment,
                maps,
                &normalized,
                stop_phrase,
                guard_samples,
            );
        }
        _ => {}
    }
}

/// Phrase position in seconds relative to the segment. Token timestamps are
/// exact where the recogniser reports them; the text fraction is the fallback
/// for engines that return text only.
fn phrase_span_seconds(
    segment: &VoiceActivationSegment,
    normalized: &str,
    phrase: &str,
) -> Option<(f64, f64)> {
    let duration =
        segment.end_sample.saturating_sub(segment.start_sample) as f64 / f64::from(TARGET_RATE);
    phrase_span_tokens(&segment.tokens, phrase)
        .map(|(start, end)| (f64::from(start), f64::from(end)))
        .or_else(|| {
            phrase_span_fraction(normalized, phrase)
                .map(|(start, end)| (start * duration, end * duration))
        })
}

fn span_to_sample(segment: &VoiceActivationSegment, seconds: f64) -> u64 {
    segment
        .start_sample
        .saturating_add((seconds * f64::from(TARGET_RATE)).round() as u64)
        .min(segment.end_sample)
}

#[allow(clippy::too_many_arguments)]
fn handle_wake(
    app: &AppHandle,
    state: &Arc<Mutex<VaState>>,
    machine: &mut VoiceActivationMachine,
    recorder: &dyn crate::platform::Recorder,
    segment: &VoiceActivationSegment,
    maps: &[ChunkMap],
    ring: &DetectionRing,
    normalized: &str,
    start_phrase: &str,
) {
    // A manual take that started while this request was in flight owns the
    // microphone. Acting on the stale wake would toggle the user's own take.
    if recorder.is_recording() {
        return;
    }
    let Some((_, end)) = phrase_span_seconds(segment, normalized, start_phrase) else {
        return;
    };
    let phrase_end_16k = span_to_sample(segment, end);
    let Some(phrase_end_device) = map_device(phrase_end_16k, maps) else {
        log::warn!("voice activation could not map the wake boundary to the capture timeline");
        return;
    };
    let segment_end_device = map_device(segment.end_sample, maps).unwrap_or(phrase_end_device);
    let seed = ring.slice(phrase_end_device, segment_end_device);
    if !seed.is_empty() {
        recorder.set_wake_seed(phrase_end_device, seed);
    }
    publish(
        app,
        state,
        machine,
        VaEvent::WakeDetected {
            phrase_end_sample: phrase_end_device,
        },
    );
    // The machine enters Dictating only once the recorder reports a real
    // recording (see reconcile_recording), not on this emit.
}

#[allow(clippy::too_many_arguments)]
fn handle_stop(
    app: &AppHandle,
    state: &Arc<Mutex<VaState>>,
    machine: &mut VoiceActivationMachine,
    segment: &VoiceActivationSegment,
    maps: &[ChunkMap],
    normalized: &str,
    stop_phrase: &str,
    guard_samples: u64,
) {
    let Some((start, _)) = phrase_span_seconds(segment, normalized, stop_phrase) else {
        return;
    };
    let phrase_start_16k = span_to_sample(segment, start);
    let Some(phrase_start_device) = map_device(phrase_start_16k, maps) else {
        log::warn!("voice activation could not map the stop boundary to the capture timeline");
        return;
    };
    // Drop the silence margin and the stop phrase, and keep everything before
    // it, so the phrase never reaches transcription.
    let stop_boundary = keep_before(phrase_start_device, guard_samples, 0, u64::MAX);
    crate::platform::audio::set_pending_stop_boundary(stop_boundary);
    publish(
        app,
        state,
        machine,
        VaEvent::StopDetected {
            phrase_start_sample: stop_boundary,
        },
    );
    // Finalised is published by reconcile_recording once the recorder has
    // actually stopped, so the lifecycle and status do not advance on the emit.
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

#[cfg(test)]
mod tests {
    use super::{map_device, prune_maps, ChunkMap};

    fn map(sidecar_start: u64, sidecar_len: u64, device_start: u64, device_len: u64) -> ChunkMap {
        ChunkMap {
            sidecar_start,
            sidecar_len,
            device_start,
            device_len,
        }
    }

    #[test]
    fn maps_a_sample_inside_a_chunk() {
        let maps = vec![map(0, 1_600, 1_000, 4_800)];
        assert_eq!(map_device(800, &maps), Some(3_400));
    }

    #[test]
    fn maps_the_end_of_the_last_chunk() {
        let maps = vec![map(0, 1_600, 1_000, 4_800)];
        assert_eq!(map_device(1_600, &maps), Some(5_800));
    }

    #[test]
    fn maps_across_chunks() {
        let maps = vec![map(0, 1_600, 1_000, 4_800), map(1_600, 1_600, 5_800, 4_800)];
        assert_eq!(map_device(1_600, &maps), Some(5_800));
        assert_eq!(map_device(2_400, &maps), Some(8_200));
    }

    #[test]
    fn a_sample_before_the_map_has_no_boundary() {
        assert_eq!(map_device(10, &[]), None);
    }

    #[test]
    fn old_chunks_are_pruned() {
        let mut maps = vec![map(0, 1_600, 0, 4_800), map(480_000, 1_600, 480_000, 4_800)];
        prune_maps(&mut maps, 481_600);
        assert_eq!(maps.len(), 1);
        assert_eq!(maps[0].sidecar_start, 480_000);
    }
}
