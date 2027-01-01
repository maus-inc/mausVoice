use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{sync_channel, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter};
use tokio::sync::watch;

use crate::platform::AudioTap;
use crate::voice_activation::boundary::{keep_before, KEEP_ALL};
use crate::voice_activation::client::{VoiceActivationClient, VoiceActivationSegment};
use crate::voice_activation::lock_or_recover;
use crate::voice_activation::phrase::{
    normalize_phrase, phrase_detected, phrase_span_fraction, phrase_span_tokens, Sensitivity,
};
use crate::voice_activation::resample::resample_band_limited;
use crate::voice_activation::ring::DetectionRing;
use crate::voice_activation::state::{
    Effect, RetiredWorker, UnavailableReason, VaEvent, VaState, VoiceActivationMachine,
};

pub const ACTIVATION_EVENT: &str = "voice-activation://event";
pub const TARGET_RATE: u32 = 16_000;

/// Consecutive sidecar failures before the worker reports itself unavailable. A
/// crashed or disconnected sidecar then surfaces to the UI instead of leaving
/// the state machine armed with no working audio path.
const MAX_CONSECUTIVE_TRANSCRIPTION_FAILURES: u32 = 3;

/// How long an armed worker waits without a capture block before it reports the
/// microphone as unavailable. A silent microphone still delivers blocks, so a
/// gap this long means the stream stopped delivering rather than that the room
/// went quiet. Without this the worker keeps reporting `Armed` while it cannot
/// hear anything.
const CAPTURE_QUIET_LIMIT: Duration = Duration::from_secs(5);

/// How often the quiet path asks for a block before it reads the health again.
const QUIET_RECEIVE_TICK_MS: u64 = 200;

/// How many unanswered health queries in a row blame the microphone. The
/// budget is 3 s, which outlasts the 400 ms a resume holds the capture worker
/// while it proves the reopened stream delivers.
const QUIET_UNANSWERED_LIMIT: usize = 15;

/// Consecutive sidecar failures. The count is cleared only by a successful
/// request, so a worker that reached the threshold recovers on the next good
/// request instead of staying unavailable.
#[derive(Default)]
struct FailureCounter {
    consecutive: u32,
}

impl FailureCounter {
    fn record(&mut self) -> bool {
        self.consecutive += 1;
        self.consecutive >= MAX_CONSECUTIVE_TRANSCRIPTION_FAILURES
    }

    fn succeeded(&mut self) -> bool {
        let was_failing = self.consecutive > 0;
        self.consecutive = 0;
        was_failing
    }

    fn next_attempt(&self) -> u32 {
        self.consecutive.saturating_add(1)
    }
}

/// A successful request takes the worker out of `Unavailable` only when the
/// last failure was the sidecar itself. A microphone or model failure needs
/// the user to restart the feature.
fn should_recover(
    failures: &mut FailureCounter,
    state: VaState,
    reason: Option<UnavailableReason>,
) -> bool {
    failures.succeeded()
        && state == VaState::Unavailable
        && reason == Some(UnavailableReason::Worker)
}

/// What a quiet capture stream means once it has been quiet long enough to
/// look at. The capture layer decides the rest: an open stream that is still
/// delivering is an idle device, and only a stream that faulted, went away, or
/// stopped delivering is a stop.
#[derive(Debug, PartialEq, Eq)]
enum QuietCapture {
    /// Quiet, but the stream is open and still delivering: an idle or suspended
    /// device.
    Idle,
    /// Quiet, and the stream is open but has stopped delivering audio. The host
    /// reported nothing, so this is the silent-death case: reporting it as idle
    /// would leave voice start unavailable until something else reopened the
    /// microphone.
    Stalled,
    /// Quiet and the stream is gone or faulted.
    Stopped,
    /// Quiet and the capture layer could not answer in time.
    ///
    /// A resume holds the capture worker while it proves the reopened stream
    /// delivers, so a query that lands in that window times out. A timeout is not
    /// evidence that the device is gone, so this is retried rather than reported.
    Unanswered,
}

/// Whether a proven capture recovery re-arms a worker that reported the
/// microphone unavailable.
///
/// Only a microphone failure is cleared. A sidecar failure has its own recovery
/// path, and a take that is still recording must stay unavailable so
/// reconciliation keeps re-emitting the halt.
fn capture_recovery_rearms(
    state: VaState,
    reason: Option<UnavailableReason>,
    recording: bool,
) -> bool {
    state == VaState::Unavailable && reason == Some(UnavailableReason::Microphone) && !recording
}

/// Whether a newly seen recovery generation has to stay pending instead of being
/// consumed.
///
/// Only a take that is still recording delays it: the machine is already in the
/// one state a proof can clear, and the proof has to re-arm activation once the
/// take ends. Every other state consumes the count as it happens, so an older
/// proof can never clear a failure recorded after it.
fn capture_recovery_waits(
    state: VaState,
    reason: Option<UnavailableReason>,
    recording: bool,
) -> bool {
    recording && capture_recovery_rearms(state, reason, false)
}

/// Whether a quiet stream is worth asking the capture layer about. Unavailable
/// already reports the fault, and a disabled worker is not listening, so both
/// are excluded.
fn quiet_candidate(state: VaState, quiet_for: Duration) -> bool {
    !matches!(state, VaState::Disabled | VaState::Unavailable) && quiet_for >= CAPTURE_QUIET_LIMIT
}

fn classify_quiet(health: &crate::platform::CaptureHealth) -> QuietCapture {
    match health {
        crate::platform::CaptureHealth::Live => QuietCapture::Idle,
        crate::platform::CaptureHealth::Stalled => QuietCapture::Stalled,
        crate::platform::CaptureHealth::Faulted(_) | crate::platform::CaptureHealth::Absent => {
            QuietCapture::Stopped
        }
        crate::platform::CaptureHealth::Unknown => QuietCapture::Unanswered,
    }
}

/// Whether a capture block belongs to a manual recording rather than voice
/// activation. Audio captured while a recording was subscribed is that
/// recording's, so sending it to the sidecar would let a queued manual block
/// trigger a wake after the manual take ends. The voice take is the exception:
/// its own blocks must reach the sidecar so the stop phrase is detected.
fn capture_is_excluded(recording: bool, voice_take: bool) -> bool {
    recording && !voice_take
}

/// Whether a capture block belongs to this wake's own take.
///
/// The first block of a wake take can arrive while the worker still reports
/// `WakeDetected`, because the recording is confirmed a tick later. Treating that
/// block as manual audio resets recognition and drops the stop phrase spoken
/// after the wake, so the take then records until another stop. The take's
/// identity is the recorder's wake origin, which a competing manual take does not
/// have. `StopDetected` is excluded: that take has ended, and feeding its tail
/// back could re-detect the phrase that ended it.
fn block_belongs_to_voice_take(state: VaState, wake_origin: Option<u64>) -> bool {
    wake_origin.is_some()
        && matches!(
            state,
            VaState::WakeDetected | VaState::Starting | VaState::Dictating
        )
}

/// What to do with a gap between the expected next capture offset and the block
/// that arrived. A short gap is filled with silence so the recognizer cannot
/// match speech across it. A gap longer than the cap is a capture outage, and
/// the recognition stream is reset rather than padded with a long silence.
#[derive(Debug, PartialEq, Eq)]
enum GapPlan {
    None,
    Silence(u64),
    Reset,
}

fn plan_gap(gap: u64, sample_rate: u32) -> GapPlan {
    if gap == 0 {
        GapPlan::None
    } else if gap > u64::from(sample_rate) * MAX_GAP_SECONDS {
        GapPlan::Reset
    } else {
        GapPlan::Silence(gap)
    }
}

/// 100 ms at 16 kHz. Batching keeps the loopback request rate low without
/// adding a perceptible delay to a segment that already waits for VAD silence.
const APPEND_BATCH_SAMPLES: usize = 1_600;
/// The sidecar rejects a body above `32_000` f32 samples, and a gap fill can
/// push one batch past it (two seconds of silence plus the current block).
const MAX_SIDECAR_CHUNK_SAMPLES: usize = 32_000;
/// How much capture-rate audio the detection ring retains. Longer than the
/// sidecar's maximum speech segment so the same-breath seed is always present.
const DETECTION_RING_SECONDS: f32 = crate::voice_activation::SIDECAR_HARD_MAX_SEGMENT_SECONDS + 4.0;
/// How much of the sidecar timeline the chunk map keeps.
const MAP_HISTORY_SECONDS: u64 = 30;
/// The longest dropped-block gap filled with silence in the sidecar input. A
/// longer gap is a capture outage, and the recognition stream is reset instead.
const MAX_GAP_SECONDS: u64 = 2;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivationEvent {
    pub kind: String,
    pub state: String,
    pub phrase_start_sample: u64,
    pub phrase_end_sample: u64,
    pub cue: Option<String>,
    /// True only for a recognized start or stop command. A halt that stops a
    /// take because the worker is retiring is false, so the renderer closes the
    /// recording without trimming a stop phrase the user did not say.
    pub accepted: bool,
}

#[derive(Clone)]
pub struct WorkerConfig {
    pub start_phrase: String,
    pub stop_phrase: String,
    pub sensitivity: Sensitivity,
}

pub struct WorkerHandle {
    stop: Arc<AtomicBool>,
    decline: Arc<AtomicBool>,
    /// Set when retirement could not join the thread inside `RETIRE_GRACE`. The
    /// thread is still running, so it must not publish a start or stop for a
    /// take the service has already replaced.
    abandoned: Arc<AtomicBool>,
    stop_tx: watch::Sender<bool>,
    join: Option<JoinHandle<()>>,
    state: Arc<Mutex<VaState>>,
    /// The state the worker held just before `shutdown` reset it to Disabled.
    /// `stop` returns this so a disable during a take still reports the take it
    /// owned, instead of the post-reset Disabled.
    retired: Arc<Mutex<Option<RetiredWorker>>>,
    /// Authoritative take ownership, published with every transition. A worker
    /// that outlives its retirement grace never reaches `shutdown`, so the
    /// fallback in `stop` reads this instead of inferring it from the state.
    owns_take: Arc<AtomicBool>,
}

impl WorkerHandle {
    pub fn state(&self) -> VaState {
        *lock_or_recover(&self.state)
    }

    /// Ask the worker to release a wake the renderer rejected. It returns to
    /// armed without stopping the recorder, so a manual take keeps running.
    pub fn decline(&self) {
        self.decline.store(true, Ordering::SeqCst);
    }

    /// Stops the worker. The caller releases the audio tap first, so the
    /// receiver disconnects. The stop flag ends the receive loop, and the watch
    /// send cancels the request in flight, so a disable does not wait out the
    /// client timeout. The join waits for the thread to exit, so a disable
    /// completes only after the worker has published its final transition and
    /// can no longer write a wake seed or emit a start.
    /// Stops the worker and returns its final state, read after the join so a
    /// wake published during shutdown is reflected. `shutdown` captures the
    /// state it held before resetting to Disabled, so a disable during a take
    /// still reports the take it owned.
    pub fn stop(mut self) -> RetiredWorker {
        self.stop.store(true, Ordering::SeqCst);
        let _ = self.stop_tx.send(true);
        if let Some(join) = self.join.take() {
            if !join_within(join, RETIRE_GRACE) {
                // The thread is stuck in a device call that ignores the stop
                // signal. It is left to finish, but it stays silent: publishing
                // now would emit a start or stop for a take nobody owns.
                self.abandoned.store(true, Ordering::SeqCst);
                log::warn!(
                    "voice activation worker did not retire within {RETIRE_GRACE:?}; suppressing its events"
                );
            }
        }
        lock_or_recover(&self.retired).take().unwrap_or_else(|| {
            let state = *lock_or_recover(&self.state);
            RetiredWorker {
                state,
                owns_take: self.owns_take.load(Ordering::SeqCst),
            }
        })
    }
}

#[cfg(test)]
impl WorkerHandle {
    /// A handle with no thread behind it, so a test can exercise the service's
    /// ownership rules without a sidecar or a microphone.
    pub fn idle_for_test() -> Self {
        Self::for_test(VaState::Disabled)
    }

    /// The same handle, reporting the state a test needs it to hold.
    pub fn for_test(state: VaState) -> Self {
        Self {
            stop: Arc::new(AtomicBool::new(false)),
            decline: Arc::new(AtomicBool::new(false)),
            abandoned: Arc::new(AtomicBool::new(false)),
            stop_tx: watch::channel(false).0,
            join: None,
            state: Arc::new(Mutex::new(state)),
            retired: Arc::new(Mutex::new(None)),
            owns_take: Arc::new(AtomicBool::new(state.owns_take())),
        }
    }
}

/// Starts the worker thread and waits for it to create the sidecar stream, so a
/// missing model or a failed detector surfaces as a start error rather than an
/// unavailable worker.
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
    // Deep enough to absorb several seconds of audio while a request is in
    // flight, so a slow segment does not drop the detection audio the stop
    // phrase needs. The recording itself is native and unaffected by this tap.
    let (sender, receiver) = sync_channel::<(Vec<f32>, u64, u32, u64, bool)>(256);
    let tap: AudioTap = Arc::new(move |block: &crate::platform::AudioTapBlock| {
        let _ = sender.try_send((
            block.samples.to_vec(),
            block.offset,
            block.rate,
            block.generation,
            block.recording,
        ));
    });
    let stop = Arc::new(AtomicBool::new(false));
    let decline = Arc::new(AtomicBool::new(false));
    let abandoned = Arc::new(AtomicBool::new(false));
    let stop_tx = client.stop_handle();
    let state = Arc::new(Mutex::new(VaState::Initialising));
    let retired = Arc::new(Mutex::new(None));
    let owns_take = Arc::new(AtomicBool::new(false));
    let (start_tx, start_rx) = sync_channel(1);
    let thread_state = Arc::clone(&state);
    let thread_stop = Arc::clone(&stop);
    let thread_decline = Arc::clone(&decline);
    let thread_abandoned = Arc::clone(&abandoned);
    let thread_retired = Arc::clone(&retired);
    let thread_owns_take = Arc::clone(&owns_take);
    let join = thread::Builder::new()
        .name("voice-activation".to_owned())
        .spawn(move || {
            // The client owns a current-thread runtime, so the stream is
            // created here rather than on a Tauri command thread that may
            // already be inside another runtime.
            let session_id = match client.create_stream(config.sensitivity) {
                Ok(session_id) => session_id,
                Err(error) => {
                    let _ = start_tx.send(Err(error));
                    return;
                }
            };
            let _ = start_tx.send(Ok(()));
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
                thread_decline,
                thread_abandoned,
                thread_state,
                thread_retired,
                thread_owns_take,
                recorder,
            );
        })
        .map_err(|error| format!("failed to start the voice activation worker: {error}"))?;
    match start_rx.recv() {
        Ok(Ok(())) => Ok((
            WorkerHandle {
                stop,
                decline,
                abandoned,
                stop_tx,
                join: Some(join),
                state,
                retired,
                owns_take,
            },
            tap,
        )),
        Ok(Err(error)) => {
            let _ = join.join();
            Err(error)
        }
        Err(_) => {
            let _ = join.join();
            Err("voice activation worker exited before it started".to_owned())
        }
    }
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

/// The inverse of `map_device`: a device sample back to the sidecar sample it was
/// resampled from, used to express a device-space boundary in segment seconds.
fn map_sidecar(device: u64, maps: &[ChunkMap]) -> Option<u64> {
    let map = maps
        .iter()
        .find(|map| device >= map.device_start && device < map.device_start + map.device_len)
        .or_else(|| maps.iter().rev().find(|map| device >= map.device_start))?;
    let offset = device.saturating_sub(map.device_start).min(map.device_len);
    let sidecar_offset = if map.device_len == 0 {
        0
    } else {
        (offset as f64 * map.sidecar_len as f64 / map.device_len as f64).round() as u64
    };
    Some(map.sidecar_start + sidecar_offset.min(map.sidecar_len))
}

fn prune_maps(maps: &mut Vec<ChunkMap>, sidecar_samples: u64) {
    let keep = u64::from(TARGET_RATE) * MAP_HISTORY_SECONDS;
    let minimum = sidecar_samples.saturating_sub(keep);
    maps.retain(|map| map.sidecar_start + map.sidecar_len > minimum);
}

/// The capture timeline the worker reads blocks against: the device rate, the
/// guard window in samples, and the short ring of raw capture audio used to seed
/// a wake.
///
/// A capture device can be reopened under a long-lived tap. The warm stream is
/// refreshed when the device set changes, which builds a new sink that may
/// deliver at a different rate and restarts its sample offset at zero. Either
/// change invalidates the rate and the ring the worker was built with, so a
/// block that belongs to a new sink re-arms this timeline.
struct CaptureTimeline {
    sample_rate: u32,
    guard_samples: u64,
    ring: DetectionRing,
    /// End offset (exclusive) of the last block seen, or None before the first.
    /// A block that starts behind this value belongs to a reopened sink. A block
    /// ahead of it is a forward gap left by a dropped tap block, not a new sink.
    expected_next: Option<u64>,
    /// The sink generation the current timeline was built for. A change means a
    /// rebuilt device, even when the rate and offset look continuous.
    generation: u64,
}

impl CaptureTimeline {
    fn new(sample_rate: u32, guard: Duration) -> Self {
        let rate = sample_rate.max(1);
        Self {
            sample_rate: rate,
            guard_samples: guard_samples(rate, guard),
            ring: DetectionRing::new(rate, DETECTION_RING_SECONDS),
            expected_next: None,
            generation: 0,
        }
    }

    /// Adopt one capture block's generation, rate and offset. Returns true when
    /// the block belongs to a new sink, so the caller drops the sidecar timeline
    /// that was built at the old rate and against the old offset.
    ///
    /// The generation is authoritative: a rebuilt sink can restart at the same
    /// rate and the same offset, which rate and offset alone cannot detect. The
    /// first block adopts its generation without re-arming, because the worker
    /// starts a stream before any block arrives.
    fn observe(
        &mut self,
        offset: u64,
        len: usize,
        rate: u32,
        generation: u64,
        guard: Duration,
    ) -> bool {
        let generation_changed = self.generation != 0 && generation != self.generation;
        let rate_changed = rate != 0 && rate != self.sample_rate;
        // A reopen builds a fresh sink, whose offset restarts at zero, so the
        // block sits behind the expected next offset. A block ahead of it is a
        // gap from the bounded tap queue dropping audio, which the ring fills
        // with silence, so a forward jump must not re-arm.
        let restarted = self.expected_next.is_some_and(|next| offset < next);
        let rearmed = generation_changed || rate_changed || restarted;
        if rearmed {
            let adopted = if rate != 0 { rate } else { self.sample_rate };
            *self = Self::new(adopted, guard);
        }
        self.generation = generation;
        self.expected_next = Some(offset + len as u64);
        rearmed
    }
}

fn guard_samples(sample_rate: u32, guard: Duration) -> u64 {
    (guard.as_millis() as u64) * u64::from(sample_rate) / 1000
}

/// Mutable state for one worker thread, kept in a struct so `run` stays a
/// thin loop and each step reads as a single operation.
struct Worker {
    sensitivity: Sensitivity,
    timeline: CaptureTimeline,
    client: VoiceActivationClient,
    session_id: String,
    app: AppHandle,
    stop: Arc<AtomicBool>,
    /// See `WorkerHandle::abandoned`. A retired worker that outlived its grace
    /// stops publishing, because the service already installed a replacement.
    abandoned: Arc<AtomicBool>,
    decline: Arc<AtomicBool>,
    state: Arc<Mutex<VaState>>,
    retired: Arc<Mutex<Option<RetiredWorker>>>,
    owns_take: Arc<AtomicBool>,
    recorder: Arc<dyn crate::platform::Recorder>,
    start_phrase: String,
    stop_phrase: String,
    machine: VoiceActivationMachine,
    pending: Vec<f32>,
    maps: Vec<ChunkMap>,
    sidecar_samples: u64,
    failures: FailureCounter,
    wake_since: Option<Instant>,
    was_excluded: bool,
    /// The device sample just past the last captured block. The wake seed is
    /// extended to here so speech said during recognition is not lost.
    live_head: u64,
    /// A stop boundary found in the same segment as the wake, with the timeline
    /// generation it was measured against and the wake boundary that identifies
    /// its take, applied once that take is recording so a one-breath
    /// "start ... stop" still stops. The generation guards a rebuilt sink and
    /// the wake boundary stops a later manual take.
    pending_stop_after_wake: Option<(u64, u64, u64)>,
    /// The wake boundary of the take this worker started, or `None` when it owns
    /// no take. A stop recognized from an earlier take is applied only to the
    /// take that produced it.
    take_origin: Option<u64>,
    /// A successful sidecar request found the worker recoverable while a take
    /// was still recording. Recovery waits for the release, because re-arming
    /// then would report the detector as armed with the microphone open.
    pending_recovery: bool,
    /// The capture recovery count this worker has already acted on. Resume
    /// recovery proves the microphone works again, which voids a microphone
    /// failure the worker reported while the machine was suspended.
    capture_recovery_seen: u64,
}

impl Worker {
    fn publish(&mut self, event: VaEvent) {
        if self.abandoned.load(Ordering::SeqCst) {
            return;
        }
        publish(
            &self.app,
            &self.state,
            &self.owns_take,
            &mut self.machine,
            event,
        );
    }

    /// Release a wake the renderer rejected: return to armed without stopping
    /// the recorder, and drop the seed so the manual take cannot inherit the
    /// wake boundary.
    fn decline_wake(&mut self) {
        if matches!(
            self.machine.state(),
            VaState::WakeDetected | VaState::Starting | VaState::Dictating
        ) {
            self.recorder.clear_wake_seed();
            self.wake_since = None;
            self.pending_stop_after_wake = None;
            self.take_origin = None;
            self.publish(VaEvent::Decline);
        }
    }

    /// Adds one capture chunk to the detection ring and the sidecar batch, and
    /// returns true when the batch is large enough to send.
    fn ingest(
        &mut self,
        samples: &[f32],
        offset: u64,
        rate: u32,
        generation: u64,
        recording: bool,
    ) -> bool {
        // A retired worker that outlived its join grace owns nothing any more.
        // A block that arrives while it is still draining must not reach the
        // sidecar or publish a take effect the replacement now owns.
        if self.abandoned.load(Ordering::SeqCst) {
            return false;
        }
        // Audio captured while a recording was subscribed belongs to that
        // recording. Excluding it by the capture-time tag, not the live recorder
        // state, stops a queued manual-recording block from triggering a wake
        // after the manual take ends. A voice take is the exception, including
        // its blocks that arrive before the start is confirmed: they must still
        // reach the sidecar so the stop phrase is detected.
        let voice_take =
            block_belongs_to_voice_take(self.machine.state(), self.recorder.wake_origin());
        let excluded = capture_is_excluded(recording, voice_take);
        if excluded != self.was_excluded {
            if excluded {
                self.reset_stream();
            }
            self.was_excluded = excluded;
        }

        let previous_next = self.timeline.expected_next;
        // A generation change reopens the stream even at the same rate and
        // offset. A forward offset gap within one generation is a dropped block,
        // handled below.
        if self.timeline.observe(
            offset,
            samples.len(),
            rate,
            generation,
            self.sensitivity.profile().guard,
        ) {
            log::info!(
                "capture stream reopened at {} Hz; re-arming detection",
                self.timeline.sample_rate
            );
            self.reset_stream();
        } else if !excluded {
            if let Some(next) = previous_next {
                if offset > next {
                    self.fill_gap(next, offset);
                }
            }
        }

        self.timeline.ring.push(samples, offset);
        self.live_head = offset.saturating_add(samples.len() as u64);
        if !excluded {
            self.push_sidecar(samples, offset);
        }
        self.pending.len() >= APPEND_BATCH_SAMPLES
    }

    /// Appends samples to the sidecar batch and records the sidecar-to-device
    /// map. Shared by live blocks and the silence that fills a dropped gap.
    fn push_sidecar(&mut self, samples: &[f32], offset: u64) {
        let resampled = resample_band_limited(samples, self.timeline.sample_rate, TARGET_RATE);
        if resampled.is_empty() {
            return;
        }
        self.maps.push(ChunkMap {
            sidecar_start: self.sidecar_samples,
            sidecar_len: resampled.len() as u64,
            device_start: offset,
            device_len: samples.len() as u64,
        });
        self.sidecar_samples += resampled.len() as u64;
        self.pending.extend_from_slice(&resampled);
    }

    /// Fills a dropped-block gap with silence in the sidecar input, so the
    /// recognizer cannot match speech across the gap. A gap longer than the cap
    /// is a capture outage, and the stream is reset instead of padding it.
    fn fill_gap(&mut self, next: u64, offset: u64) {
        let gap = offset.saturating_sub(next);
        match plan_gap(gap, self.timeline.sample_rate) {
            GapPlan::None => {}
            GapPlan::Reset => {
                log::warn!("capture gap of {gap} samples; restarting recognition");
                self.reset_stream();
            }
            GapPlan::Silence(gap) => {
                let silence = vec![0.0f32; gap as usize];
                self.push_sidecar(&silence, next);
            }
        }
    }

    fn reset_stream(&mut self) {
        self.pending.clear();
        self.maps.clear();
        self.sidecar_samples = 0;
        self.client.delete(&self.session_id);
        // The old session is gone, so its id must not be reused. Clearing it
        // forces the next append to create a live stream.
        self.session_id.clear();
        self.ensure_stream();
    }

    /// Creates a stream when none is live. A failed reset or an uncertain append
    /// clears the id, so the next append always targets a live session instead
    /// of reusing a deleted or idle-evicted one.
    fn ensure_stream(&mut self) {
        if !self.session_id.is_empty() || self.stop.load(Ordering::SeqCst) {
            return;
        }
        match self.client.create_stream(self.sensitivity) {
            Ok(created) => self.session_id = created,
            Err(error) => {
                // A stop cancels the request; that is not a sidecar failure.
                if self.stop.load(Ordering::SeqCst) {
                    return;
                }
                log::warn!("voice activation stream create failed: {error}");
                self.record_failure();
            }
        }
    }

    fn flush(&mut self) {
        // The same ownership rule as `ingest`: an abandoned worker must not
        // create a stream, append to one, or publish the segments it returns.
        if self.abandoned.load(Ordering::SeqCst) {
            return;
        }
        self.ensure_stream();
        if self.session_id.is_empty() {
            // No live stream took this batch, so it is dropped. The timeline
            // must be dropped with it: a stream created later starts at sample
            // zero, and the maps still pointing at the discarded audio would
            // map wake and stop boundaries to the wrong capture samples.
            self.pending.clear();
            self.maps.clear();
            self.sidecar_samples = 0;
            return;
        }
        let batch = std::mem::take(&mut self.pending);
        for chunk in batch.chunks(MAX_SIDECAR_CHUNK_SAMPLES) {
            match self.client.append_chunk(&self.session_id, chunk) {
                Ok(segments) => {
                    if should_recover(
                        &mut self.failures,
                        self.machine.state(),
                        self.machine.last_reason(),
                    ) {
                        // Defer the recovery until the recorder releases. Re-arming
                        // while a take is still recording would report the detector
                        // as armed with the microphone open, and reconciliation only
                        // re-emits the halt while the worker is unavailable.
                        self.pending_recovery = true;
                    }
                    self.process_segments(&segments);
                }
                Err(error) => {
                    // A stop cancels the request in flight; that is not a sidecar
                    // failure and must not flicker the state to unavailable.
                    if self.stop.load(Ordering::SeqCst) {
                        return;
                    }
                    // The sidecar may have consumed the batch before the response
                    // failed, so the timeline is uncertain. Start a fresh stream and
                    // timeline rather than replay the batch or subtract its length.
                    // The abandoned session still holds that audio, so delete it
                    // best effort instead of leaving it to the idle sweeper.
                    let abandoned = std::mem::take(&mut self.session_id);
                    self.pending.clear();
                    self.maps.clear();
                    self.sidecar_samples = 0;
                    log::warn!(
                        "voice activation request failed ({}/{MAX_CONSECUTIVE_TRANSCRIPTION_FAILURES}): {error}",
                        self.failures.next_attempt()
                    );
                    self.record_failure();
                    if !abandoned.is_empty() {
                        self.client.delete(&abandoned);
                    }
                    return;
                }
            }
        }
    }

    fn process_segments(&mut self, segments: &[VoiceActivationSegment]) {
        for segment in segments {
            if self.stop.load(Ordering::SeqCst) {
                break;
            }
            let effect = process_segment(
                &self.app,
                &self.state,
                &self.owns_take,
                &mut self.machine,
                self.recorder.as_ref(),
                self.timeline.sample_rate,
                self.timeline.generation,
                segment,
                &self.maps,
                &self.timeline.ring,
                &self.start_phrase,
                &self.stop_phrase,
                self.timeline.guard_samples,
                self.live_head,
                self.take_origin,
            );
            if let Some(origin) = effect.wake_origin {
                self.take_origin = Some(origin);
            }
            if let Some(stop) = effect.pending_stop {
                // Bind the stop to the take it was detected for. A later manual
                // take has no wake origin and must not inherit it. The first
                // detected stop wins: a second stop-bearing segment before the
                // take is confirmed would otherwise move the boundary past
                // speech the user already ended, and the take would keep it.
                if self.pending_stop_after_wake.is_none() {
                    if let Some(origin) = self.take_origin {
                        self.pending_stop_after_wake =
                            Some((stop, self.timeline.generation, origin));
                    }
                }
            }
        }
    }

    /// Counts one sidecar failure and reports the worker unavailable once the
    /// threshold is reached, so the UI never shows an armed detector with no
    /// working audio path.
    fn record_failure(&mut self) {
        // A success queued a recovery for when the recorder releases. A later
        // failure means the sidecar is down again, so that earlier success no
        // longer justifies publishing `Ready` once the take ends.
        self.pending_recovery = false;
        if self.failures.record() && self.machine.state() != VaState::Unavailable {
            self.publish(VaEvent::Failed(UnavailableReason::Worker));
        }
    }

    fn finish_iteration(&mut self) {
        // A retired worker that outlived its join grace must not touch take
        // state: reconciliation, the deferred stop and the trim slot all publish
        // to the same machine the replacement now owns.
        if self.abandoned.load(Ordering::SeqCst) {
            return;
        }
        prune_maps(&mut self.maps, self.sidecar_samples);
        let finalised = reconcile_recording(
            &self.app,
            &self.state,
            &self.owns_take,
            &mut self.machine,
            self.recorder.as_ref(),
            &mut self.wake_since,
        );
        if finalised {
            // The take that just ended had its audio admitted to this batch and
            // this sidecar session, because a voice take's blocks must reach the
            // detector so its stop phrase is found. Re-arming without dropping
            // them lets the completed take's wake phrase come back as a segment
            // now that the machine is Armed and the recorder idle, which starts a
            // take the user never spoke.
            self.reset_stream();
        }
        self.apply_pending_recovery();
        self.apply_capture_recovery();
        if !self.machine.owns_take() {
            self.take_origin = None;
        }
        // A stop phrase that shared the wake's segment is applied once the take
        // is actually recording and the machine is Dictating. If the take never
        // starts, drop it so a later manual take cannot inherit the boundary.
        match self.machine.state() {
            VaState::Dictating => {
                if let Some((boundary, generation, wake_origin)) =
                    self.pending_stop_after_wake.take()
                {
                    // Only stop the take this deferred stop was detected for. A
                    // manual take that started in the meantime has a different
                    // or absent wake origin and must not be stopped.
                    if self.recorder.wake_origin() == Some(wake_origin) {
                        // A rebuilt sink invalidates the stored offset, so stop
                        // the take without a trim instead of cutting wrong samples.
                        let keep = if generation == self.timeline.generation {
                            boundary
                        } else {
                            KEEP_ALL
                        };
                        let effects = reduce_event(
                            &self.state,
                            &self.owns_take,
                            &mut self.machine,
                            VaEvent::StopDetected {
                                phrase_start_sample: keep,
                            },
                        );
                        // Same rule as `handle_stop`: a stop the cooldown rejects
                        // must not leave a boundary a later manual stop would consume.
                        install_accepted_stop_boundary(&effects, keep, self.timeline.generation);
                        emit_effects(&self.app, &self.machine, &effects);
                    }
                }
            }
            VaState::WakeDetected | VaState::Starting => {}
            _ => self.pending_stop_after_wake = None,
        }
    }

    /// Clears a microphone failure once the capture layer has proven the device
    /// works again.
    ///
    /// A microphone failure is otherwise permanent: the worker only re-arms
    /// itself after a sidecar failure, and a quiet worker stops asking. Resume
    /// recovery reopens or confirms the held stream and only counts when it
    /// delivers, so its count is the evidence that the earlier verdict is void.
    fn apply_capture_recovery(&mut self) {
        // Asked on every iteration, not only while unavailable, because the
        // count has to be consumed as it happens. A recovery recorded while the
        // worker was armed, then a real microphone failure after it, would
        // otherwise look like a fresh recovery and clear a genuine failure.
        let generation = self.recorder.capture_recovery_generation();
        if generation == self.capture_recovery_seen {
            return;
        }
        let state = self.machine.state();
        let reason = self.machine.last_reason();
        let recording = self.recorder.is_recording();
        if capture_recovery_waits(state, reason, recording) {
            // Left pending on purpose. A take that is still recording keeps the
            // worker unavailable for reconciliation, so consuming the proof here
            // would drop the only evidence that clears the microphone failure
            // and leave the worker unavailable for the rest of the launch.
            return;
        }
        self.capture_recovery_seen = generation;
        if !capture_recovery_rearms(state, reason, recording) {
            return;
        }
        log::info!("resume recovery proved the microphone works again; re-arming voice activation");
        self.publish(VaEvent::Recover);
        self.publish(VaEvent::Ready);
    }

    /// Recovers a failed worker once the recorder has released. The successful
    /// request that cleared the failure count is remembered, because a take
    /// still recording must keep the worker unavailable so reconciliation can
    /// keep re-emitting the halt.
    fn apply_pending_recovery(&mut self) {
        if !self.pending_recovery {
            return;
        }
        if self.machine.state() != VaState::Unavailable
            || self.machine.last_reason() != Some(UnavailableReason::Worker)
        {
            self.pending_recovery = false;
            return;
        }
        if self.recorder.is_recording() {
            return;
        }
        self.pending_recovery = false;
        self.publish(VaEvent::Recover);
        self.publish(VaEvent::Ready);
    }

    fn shutdown(&mut self) {
        // Best effort: a disable should not leave a detector and its audio
        // buffer alive in the sidecar until the idle sweeper catches it. A
        // stopped worker skips the finalize because its result is discarded,
        // and the delete runs on a short budget instead of the request timeout.
        if !self.stop.load(Ordering::SeqCst) {
            let _ = self.client.finalize(&self.session_id);
        }
        self.client.delete(&self.session_id);
        // Capture the ownership before `Disable` resets the machine, so a
        // disable during a take reports the take it owned and the caller still
        // closes it. An abandoned worker skips it: the handle already took the
        // snapshot, and a stale one must not replace it.
        if !self.abandoned.load(Ordering::SeqCst) {
            *lock_or_recover(&self.retired) = Some(self.machine.snapshot());
        }
        self.publish(VaEvent::Disable);
    }
}

#[allow(clippy::too_many_arguments)]
fn run(
    sensitivity: Sensitivity,
    start_phrase: String,
    stop_phrase: String,
    sample_rate: u32,
    client: VoiceActivationClient,
    session_id: String,
    app: AppHandle,
    receiver: std::sync::mpsc::Receiver<(Vec<f32>, u64, u32, u64, bool)>,
    stop: Arc<AtomicBool>,
    decline: Arc<AtomicBool>,
    abandoned: Arc<AtomicBool>,
    state: Arc<Mutex<VaState>>,
    retired: Arc<Mutex<Option<RetiredWorker>>>,
    owns_take: Arc<AtomicBool>,
    recorder: Arc<dyn crate::platform::Recorder>,
) {
    let mut worker = Worker {
        sensitivity,
        timeline: CaptureTimeline::new(sample_rate, sensitivity.profile().guard),
        client,
        session_id,
        app,
        stop,
        decline,
        abandoned,
        state,
        retired,
        owns_take,
        recorder,
        start_phrase,
        stop_phrase,
        machine: VoiceActivationMachine::new(sensitivity),
        pending: Vec::new(),
        maps: Vec::new(),
        sidecar_samples: 0,
        failures: FailureCounter::default(),
        wake_since: None,
        was_excluded: false,
        live_head: 0,
        pending_stop_after_wake: None,
        take_origin: None,
        pending_recovery: false,
        capture_recovery_seen: 0,
    };
    worker.publish(VaEvent::Enable);
    worker.publish(VaEvent::Ready);

    let mut last_block = Instant::now();
    let mut idle_reported = false;
    let mut unanswered = 0usize;
    while !worker.stop.load(Ordering::SeqCst) {
        if worker.decline.swap(false, Ordering::SeqCst) {
            worker.decline_wake();
        }
        let flush = match receiver.recv_timeout(Duration::from_millis(QUIET_RECEIVE_TICK_MS)) {
            Ok((samples, offset, rate, generation, recording)) => {
                last_block = Instant::now();
                idle_reported = false;
                unanswered = 0;
                worker.ingest(&samples, offset, rate, generation, recording)
            }
            Err(RecvTimeoutError::Timeout) => {
                if quiet_candidate(worker.machine.state(), last_block.elapsed()) {
                    match classify_quiet(&worker.recorder.capture_health()) {
                        // An open stream with no fault is an idle device, not a
                        // dead microphone. Stay armed so the next block is
                        // recognised, and say so once per quiet window.
                        QuietCapture::Idle => {
                            unanswered = 0;
                            if !idle_reported {
                                idle_reported = true;
                                log::info!(
                                    "voice activation received no audio for {:?}; the capture stream is open, so it is idle rather than stopped",
                                    last_block.elapsed()
                                );
                            }
                        }
                        QuietCapture::Stalled => {
                            log::warn!(
                                "voice activation received no audio for {:?}; the capture stream is open but has stopped delivering, reporting the microphone as unavailable",
                                last_block.elapsed()
                            );
                            worker.publish(VaEvent::Failed(UnavailableReason::Microphone));
                        }
                        QuietCapture::Stopped => {
                            log::warn!(
                                "voice activation received no audio for {:?}; the capture stream is gone or faulted, reporting the microphone as unavailable",
                                last_block.elapsed()
                            );
                            worker.publish(VaEvent::Failed(UnavailableReason::Microphone));
                        }
                        QuietCapture::Unanswered => {
                            // One unanswered query is a busy capture worker, not a
                            // dead device. Only a capture layer that stays
                            // unresponsive past the resume proof window is a stop.
                            unanswered += 1;
                            if unanswered >= QUIET_UNANSWERED_LIMIT {
                                unanswered = 0;
                                log::warn!(
                                    "voice activation received no audio for {:?} and the capture layer did not answer {QUIET_UNANSWERED_LIMIT} health queries, reporting the microphone as unavailable",
                                    last_block.elapsed()
                                );
                                worker.publish(VaEvent::Failed(UnavailableReason::Microphone));
                            }
                        }
                    }
                }
                !worker.pending.is_empty()
            }
            Err(RecvTimeoutError::Disconnected) => break,
        };
        if flush {
            worker.flush();
        }
        worker.finish_iteration();
        // A retired worker that outlived its join grace stops here instead of
        // waiting for the capture stream to disconnect. Every take effect it
        // could publish belongs to the replacement now.
        if worker.abandoned.load(Ordering::SeqCst) {
            log::info!("voice activation worker was abandoned; ending its receive loop");
            break;
        }
    }

    worker.shutdown();
}

/// What a processed segment asks the worker to do once its take is recording.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct SegmentEffect {
    /// A stop phrase to apply once the pending wake records.
    pending_stop: Option<u64>,
    /// The wake boundary of the take this segment started, if any.
    wake_origin: Option<u64>,
}

#[allow(clippy::too_many_arguments)]
fn process_segment<R: tauri::Runtime>(
    app: &AppHandle<R>,
    state: &Arc<Mutex<VaState>>,
    owns_take: &Arc<AtomicBool>,
    machine: &mut VoiceActivationMachine,
    recorder: &dyn crate::platform::Recorder,
    sample_rate: u32,
    generation: u64,
    segment: &VoiceActivationSegment,
    maps: &[ChunkMap],
    ring: &DetectionRing,
    start_phrase: &str,
    stop_phrase: &str,
    guard_samples: u64,
    live_head: u64,
    take_origin: Option<u64>,
) -> SegmentEffect {
    let normalized = normalize_phrase(&segment.text);
    if normalized.is_empty() {
        return SegmentEffect::default();
    }
    match machine.state() {
        VaState::Armed if phrase_detected(&normalized, start_phrase) => handle_wake(
            app,
            state,
            owns_take,
            machine,
            recorder,
            sample_rate,
            generation,
            segment,
            maps,
            ring,
            &normalized,
            start_phrase,
            stop_phrase,
            guard_samples,
            live_head,
        ),
        // A stop said before the recorder opened can arrive in a later segment
        // than the wake. Retain it for the pending take instead of dropping it;
        // it is applied only once that take is confirmed and recording.
        VaState::WakeDetected | VaState::Starting if phrase_detected(&normalized, stop_phrase) => {
            SegmentEffect {
                pending_stop: stop_boundary_in_segment(
                    segment,
                    &normalized,
                    stop_phrase,
                    maps,
                    ring,
                    guard_samples,
                ),
                wake_origin: None,
            }
        }
        VaState::Dictating if phrase_detected(&normalized, stop_phrase) => {
            handle_stop(
                app,
                state,
                owns_take,
                machine,
                recorder,
                segment,
                maps,
                ring,
                &normalized,
                stop_phrase,
                guard_samples,
                generation,
                take_origin,
            );
            SegmentEffect::default()
        }
        _ => SegmentEffect::default(),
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
    if let Some((start, end)) = phrase_span_tokens(&segment.tokens, phrase) {
        return Some((f64::from(start), f64::from(end)));
    }
    // Only a segment with no timings at all may place its boundary from the
    // character fraction. When timed tokens exist but do not match the phrase,
    // refuse the boundary: trimming dictated audio from a text guess can cut the
    // user's speech, so the wake or stop is simply not taken.
    if !segment.tokens.is_empty() {
        return None;
    }
    let duration =
        segment.end_sample.saturating_sub(segment.start_sample) as f64 / f64::from(TARGET_RATE);
    phrase_span_fraction(normalized, phrase).map(|(start, end)| (start * duration, end * duration))
}

/// Like `phrase_span_seconds`, but returns the first span that starts at or after
/// `min_start_seconds`, so a stop after the wake is found even when an earlier
/// stop shares the segment.
fn phrase_span_seconds_after(
    segment: &VoiceActivationSegment,
    normalized: &str,
    phrase: &str,
    min_start_seconds: f32,
) -> Option<(f64, f64)> {
    if let Some((start, end)) = crate::voice_activation::phrase::phrase_span_tokens_after(
        &segment.tokens,
        phrase,
        min_start_seconds,
    ) {
        return Some((f64::from(start), f64::from(end)));
    }
    if !segment.tokens.is_empty() {
        return None;
    }
    let duration =
        segment.end_sample.saturating_sub(segment.start_sample) as f64 / f64::from(TARGET_RATE);
    phrase_span_fraction(normalized, phrase)
        .map(|(start, end)| (start * duration, end * duration))
        .filter(|(start, _)| *start >= f64::from(min_start_seconds))
}

fn span_to_sample(segment: &VoiceActivationSegment, seconds: f64) -> u64 {
    segment
        .start_sample
        .saturating_add((seconds * f64::from(TARGET_RATE)).round() as u64)
        .min(segment.end_sample)
}

#[allow(clippy::too_many_arguments)]
fn handle_wake<R: tauri::Runtime>(
    app: &AppHandle<R>,
    state: &Arc<Mutex<VaState>>,
    owns_take: &Arc<AtomicBool>,
    machine: &mut VoiceActivationMachine,
    recorder: &dyn crate::platform::Recorder,
    sample_rate: u32,
    generation: u64,
    segment: &VoiceActivationSegment,
    maps: &[ChunkMap],
    ring: &DetectionRing,
    normalized: &str,
    start_phrase: &str,
    stop_phrase: &str,
    guard_samples: u64,
    live_head: u64,
) -> SegmentEffect {
    // A manual take that started while this request was in flight owns the
    // microphone. Acting on the stale wake would toggle the user's own take.
    if recorder.is_recording() {
        return SegmentEffect::default();
    }
    let Some((_, end)) = phrase_span_seconds(segment, normalized, start_phrase) else {
        return SegmentEffect::default();
    };
    let phrase_end_16k = span_to_sample(segment, end);
    let Some(phrase_end_device) = map_device(phrase_end_16k, maps) else {
        log::warn!("voice activation could not map the wake boundary to the capture timeline");
        return SegmentEffect::default();
    };
    let segment_end_device = map_device(segment.end_sample, maps).unwrap_or(phrase_end_device);
    // Extend the seed to the live head, not only the recognized segment, so
    // speech said while the recognizer finished is not lost at the handoff.
    let seed_end = live_head.max(segment_end_device);
    let seed = ring.slice(phrase_end_device, seed_end);
    let effects = reduce_event(
        state,
        owns_take,
        machine,
        VaEvent::WakeDetected {
            phrase_end_sample: phrase_end_device,
        },
    );
    let accepted = effects
        .iter()
        .any(|effect| matches!(effect, Effect::StartDictation { .. }));
    // Only an accepted wake installs the seed. A wake the reducer rejects (a
    // cooldown, or a state that is no longer armed) must not leave a boundary
    // the next take inherits, and an accepted wake with no post-phrase audio
    // clears any seed left from an earlier take.
    if accepted {
        if seed.is_empty() {
            recorder.clear_wake_seed();
        } else {
            recorder.set_wake_seed(phrase_end_device, sample_rate, generation, seed);
        }
    }
    emit_effects(app, machine, &effects);
    // The machine enters Dictating only once the recorder reports a real
    // recording (see reconcile_recording), not on this emit.
    if !accepted {
        return SegmentEffect::default();
    }
    SegmentEffect {
        pending_stop: pending_stop_in_segment(
            segment,
            normalized,
            stop_phrase,
            phrase_end_device,
            maps,
            ring,
            guard_samples,
        ),
        wake_origin: Some(phrase_end_device),
    }
}

/// The stop boundary for a stop phrase that shares the wake's segment, or `None`
/// when the segment has no stop phrase after the wake. Applied once the take is
/// recording, so a one-breath "start ... stop" still stops. The boundary moves
/// back over a silent guard the same way `handle_stop` does.
fn pending_stop_in_segment(
    segment: &VoiceActivationSegment,
    normalized: &str,
    stop_phrase: &str,
    wake_end_device: u64,
    maps: &[ChunkMap],
    ring: &DetectionRing,
    guard_samples: u64,
) -> Option<u64> {
    if !phrase_detected(normalized, stop_phrase) {
        return None;
    }
    // The stop must follow the wake. An earlier stop in the same segment (a
    // "stop listening, hey maus, ..." one-breath) must not hide a later one.
    let wake_end_sidecar = map_sidecar(wake_end_device, maps)?;
    let min_start_seconds =
        wake_end_sidecar.saturating_sub(segment.start_sample) as f32 / TARGET_RATE as f32;
    let (start, _) =
        phrase_span_seconds_after(segment, normalized, stop_phrase, min_start_seconds)?;
    let phrase_start_device = map_device(span_to_sample(segment, start), maps)?;
    // A stop that precedes the wake is not this take's. A stop that lands on the
    // wake boundary is kept: a synthesized token end can place it on the same
    // sample, and the boundary then stays at the wake end rather than being
    // dropped.
    if phrase_start_device < wake_end_device {
        return None;
    }
    Some(trimmed_stop_boundary(ring, phrase_start_device, guard_samples).max(wake_end_device))
}

/// The stop boundary for the first stop phrase in a segment, with the silence
/// margin removed only when the window before it is silent. A dictated word can
/// end right before a correctly timed phrase, and subtracting the margin would
/// then cut that word, so the phrase start is the boundary in that case.
fn stop_boundary_in_segment(
    segment: &VoiceActivationSegment,
    normalized: &str,
    stop_phrase: &str,
    maps: &[ChunkMap],
    ring: &DetectionRing,
    guard_samples: u64,
) -> Option<u64> {
    let (start, _) = phrase_span_seconds(segment, normalized, stop_phrase)?;
    let Some(phrase_start_device) = map_device(span_to_sample(segment, start), maps) else {
        log::warn!("voice activation could not map the stop boundary to the capture timeline");
        return None;
    };
    Some(trimmed_stop_boundary(
        ring,
        phrase_start_device,
        guard_samples,
    ))
}

fn trimmed_stop_boundary(ring: &DetectionRing, phrase_start: u64, guard_samples: u64) -> u64 {
    if guard_window_is_silent(ring, phrase_start, guard_samples) {
        keep_before(phrase_start, guard_samples, 0, u64::MAX)
    } else {
        phrase_start
    }
}

#[allow(clippy::too_many_arguments)]
fn handle_stop<R: tauri::Runtime>(
    app: &AppHandle<R>,
    state: &Arc<Mutex<VaState>>,
    owns_take: &Arc<AtomicBool>,
    machine: &mut VoiceActivationMachine,
    recorder: &dyn crate::platform::Recorder,
    segment: &VoiceActivationSegment,
    maps: &[ChunkMap],
    ring: &DetectionRing,
    normalized: &str,
    stop_phrase: &str,
    guard_samples: u64,
    generation: u64,
    take_origin: Option<u64>,
) {
    // A stop recognized from an earlier take must not end the take recording
    // now. The wake boundary identifies the take the phrase belongs to, and a
    // manual take has no wake origin at all.
    let Some(take_origin) = take_origin else {
        return;
    };
    if recorder.wake_origin() != Some(take_origin) {
        return;
    }
    let Some(stop_boundary) =
        stop_boundary_in_segment(segment, normalized, stop_phrase, maps, ring, guard_samples)
    else {
        return;
    };
    let effects = reduce_event(
        state,
        owns_take,
        machine,
        VaEvent::StopDetected {
            phrase_start_sample: stop_boundary,
        },
    );
    // Install the native trim only when the reducer accepts this stop. A stop
    // rejected by the cooldown must not leave a boundary that a later manual
    // stop would consume and cut speech with.
    install_accepted_stop_boundary(&effects, stop_boundary, generation);
    emit_effects(app, machine, &effects);
    // Finalised is published by reconcile_recording once the recorder has
    // actually stopped, so the lifecycle and status do not advance on the emit.
}

/// Installs the native stop boundary only when the reducer accepted the stop
/// (it produced a `StopDictation` effect). A rejected stop leaves no boundary,
/// so a later manual stop cannot be trimmed at a stale position.
fn accepted_stop_boundary(effects: &[Effect], boundary: u64) -> Option<u64> {
    effects
        .iter()
        .any(|effect| matches!(effect, Effect::StopDictation { .. }))
        .then_some(boundary)
}

/// Publishes the accepted stop boundary to the native recorder, if any.
fn install_accepted_stop_boundary(effects: &[Effect], boundary: u64, generation: u64) {
    if let Some(boundary) = accepted_stop_boundary(effects, boundary) {
        crate::platform::audio::set_pending_stop_boundary(boundary, generation);
    }
}

/// Root-mean-square below which the guard window counts as silence. Normalised
/// capture keeps speech well above this and room tone below it.
const SILENCE_RMS: f32 = 0.01;

/// Whether the guard window before the stop phrase is silent enough that
/// trimming it cannot remove dictated speech. A window that is not fully
/// retained answers false, so the phrase start is used instead. Padding for a
/// dropped tap block is not recorded silence, so coverage is checked before the
/// energy is measured.
fn guard_window_is_silent(ring: &DetectionRing, phrase_start: u64, guard: u64) -> bool {
    if guard == 0 || phrase_start < guard {
        return false;
    }
    let start = phrase_start - guard;
    if !ring.covered(start, phrase_start) {
        return false;
    }
    let window = ring.slice(start, phrase_start);
    if window.len() as u64 != guard {
        return false;
    }
    let energy = window.iter().map(|sample| sample * sample).sum::<f32>() / window.len() as f32;
    energy.sqrt() < SILENCE_RMS
}

/// How long a retirement waits for the worker thread before leaving it to
/// finish on its own. Requests in flight are cancelled by the stop signal, so
/// this only has to cover a device call that is already running.
const RETIRE_GRACE: Duration = Duration::from_secs(5);

/// How long the machine waits for a confirmed recording before giving up.
const START_CONFIRM_TIMEOUT: Duration = Duration::from_secs(5);
/// How long the machine waits for the recorder to stop after a stop phrase. A
/// missed stop event must not leave the worker stuck in `StopDetected`.
const STOP_CONFIRM_TIMEOUT: Duration = Duration::from_secs(5);

/// Reconciles the lifecycle with the recorder's actual state.
///
/// The wake and stop events ask the renderer to act; they are not proof that it
/// did. This polls the recorder so `Dictating` is entered only once a recording
/// is real, and `Armed` is restored only once the recording has actually
/// stopped. A start that never lands times out into `Unavailable`, which the UI
/// already surfaces, instead of silently ignoring every later wake phrase. A
/// stop that never reaches the recorder times out the same way and re-emits
/// the boundary, so the take ends instead of hanging in `StopDetected`.
fn reconcile_recording<R: tauri::Runtime>(
    app: &AppHandle<R>,
    state: &Arc<Mutex<VaState>>,
    owns_take: &Arc<AtomicBool>,
    machine: &mut VoiceActivationMachine,
    recorder: &dyn crate::platform::Recorder,
    wake_since: &mut Option<Instant>,
) -> bool {
    let mut finalised = false;
    match machine.state() {
        VaState::WakeDetected => {
            let since = *wake_since.get_or_insert_with(Instant::now);
            if recorder.is_take_confirmed() {
                *wake_since = None;
                publish(app, state, owns_take, machine, VaEvent::Started);
            } else if since.elapsed() >= START_CONFIRM_TIMEOUT {
                *wake_since = None;
                publish(
                    app,
                    state,
                    owns_take,
                    machine,
                    VaEvent::Failed(UnavailableReason::Microphone),
                );
            }
        }
        VaState::StopDetected => {
            let since = *wake_since.get_or_insert_with(Instant::now);
            if !recorder.is_recording() {
                *wake_since = None;
                publish(app, state, owns_take, machine, VaEvent::Finalised);
                finalised = true;
            } else if since.elapsed() >= STOP_CONFIRM_TIMEOUT {
                // The stop event was lost or the recorder refused to stop.
                // `fail` re-emits the stop with the boundary already published.
                // This is a recorder timeout, not a sidecar failure, so it must
                // not share the reason `should_recover` treats as recoverable on
                // a successful request.
                *wake_since = None;
                publish(
                    app,
                    state,
                    owns_take,
                    machine,
                    VaEvent::Failed(UnavailableReason::StopTimeout),
                );
            }
        }
        VaState::Dictating => {
            *wake_since = None;
            // The recorder stopped without a stop phrase, which is a manual stop
            // from the pill or hotkey. Re-arm so the next wake works instead of
            // sticking in `Unavailable`. A device fault still surfaces through
            // the renderer's recording result, which carries `capture_failed`.
            if !recorder.is_recording() {
                publish(app, state, owns_take, machine, VaEvent::Finalised);
                finalised = true;
            }
        }
        VaState::Unavailable
            if machine.last_reason() == Some(UnavailableReason::StopTimeout)
                && !recorder.is_recording() =>
        {
            // A stop that timed out left the take running. Once it releases, the
            // worker can serve the next wake again instead of staying terminal.
            // Only a stop timeout recovers this way: a sidecar failure must stay
            // unavailable until a successful request recovers it through
            // `should_recover`, or the UI would show an armed detector with a
            // dead sidecar and flap between states.
            *wake_since = None;
            publish(app, state, owns_take, machine, VaEvent::Recover);
            publish(app, state, owns_take, machine, VaEvent::Ready);
        }
        VaState::Unavailable if recorder.is_recording() => {
            // Only a take this activation started is halted. A manual recording
            // that replaced it belongs to the user, and a halt event would
            // toggle it. The recorder's wake origin is the ownership signal for
            // the take that is active right now.
            if recorder.wake_origin().is_none() {
                *wake_since = None;
                if machine.owns_take() {
                    publish(app, state, owns_take, machine, VaEvent::TakeReleased);
                }
                return finalised;
            }
            // The halt was emitted but the take is still recording, so the event
            // was lost. Re-emit it on a timer until the take releases.
            let due = wake_since.is_none_or(|since| since.elapsed() >= STOP_CONFIRM_TIMEOUT);
            if due {
                *wake_since = Some(Instant::now());
                emit_effects(
                    app,
                    machine,
                    &[Effect::HaltDictation {
                        keep_to_sample: KEEP_ALL,
                    }],
                );
            }
        }
        VaState::Unavailable => {
            // The halted take has released, so the worker no longer owns it.
            *wake_since = None;
            if machine.owns_take() {
                publish(app, state, owns_take, machine, VaEvent::TakeReleased);
            }
        }
        _ => {
            *wake_since = None;
        }
    }
    finalised
}

/// Joins `join`, answering whether the thread finished within `grace`.
///
/// `JoinHandle::join` has no deadline, and a worker wedged in a device call
/// would otherwise block a wipe or a restart for as long as the call hangs. The
/// join moves to a watcher thread so the caller can move on; a join that misses
/// the grace is reported, and the caller silences the abandoned worker.
fn join_within(join: JoinHandle<()>, grace: Duration) -> bool {
    let (done, finished) = std::sync::mpsc::sync_channel(1);
    let watcher = thread::Builder::new()
        .name("voice-activation-retire".to_owned())
        .spawn(move || {
            let _ = join.join();
            let _ = done.send(());
        });
    match watcher {
        Ok(_) => finished.recv_timeout(grace).is_ok(),
        Err(error) => {
            log::warn!("could not start the retirement watcher: {error}");
            false
        }
    }
}

/// Stops a voice take that the renderer owns when the worker is detached
/// mid-take. Disabling the feature must not leave the recorder running without
/// the worker that would detect the stop phrase.
/// One line per emitted activation event, so a hardware acceptance run can prove
/// which event started and ended a take from the log instead of from the UI.
fn log_event(payload: &ActivationEvent) {
    log::info!(
        "voice activation event: kind={} state={} cue={} accepted={} sample={}",
        payload.kind,
        payload.state,
        payload.cue.as_deref().unwrap_or("none"),
        payload.accepted,
        payload.phrase_end_sample,
    );
}

pub fn emit_stop(app: &AppHandle) {
    let payload = ActivationEvent {
        kind: "stop".to_owned(),
        state: format!("{:?}", VaState::Disabled),
        phrase_start_sample: 0,
        phrase_end_sample: 0,
        cue: Some("stop".to_owned()),
        accepted: false,
    };
    log_event(&payload);
    if let Err(error) = app.emit(ACTIVATION_EVENT, payload) {
        log::error!("failed to emit voice activation stop: {error}");
    }
}

/// Applies one event and stores the resulting state, returning the effects so a
/// caller can act on them (install the wake seed or the stop boundary) before
/// they are emitted. A rejected event yields no effects and changes nothing.
fn reduce_event(
    state: &Arc<Mutex<VaState>>,
    owns_take: &Arc<AtomicBool>,
    machine: &mut VoiceActivationMachine,
    event: VaEvent,
) -> Vec<Effect> {
    let effects = machine.reduce(event, Instant::now());
    *lock_or_recover(state) = machine.state();
    owns_take.store(machine.owns_take(), Ordering::SeqCst);
    effects
}

/// Emits the renderer events for a set of effects.
fn emit_effects<R: tauri::Runtime>(
    app: &AppHandle<R>,
    machine: &VoiceActivationMachine,
    effects: &[Effect],
) {
    for &effect in effects {
        let payload = match effect {
            Effect::StartDictation { keep_from_sample } => ActivationEvent {
                kind: "start".to_owned(),
                state: format!("{:?}", machine.state()),
                phrase_start_sample: keep_from_sample,
                phrase_end_sample: keep_from_sample,
                cue: Some("start".to_owned()),
                accepted: true,
            },
            Effect::StopDictation { keep_to_sample } => ActivationEvent {
                kind: "stop".to_owned(),
                state: format!("{:?}", machine.state()),
                phrase_start_sample: keep_to_sample,
                phrase_end_sample: keep_to_sample,
                cue: Some("stop".to_owned()),
                accepted: true,
            },
            Effect::HaltDictation { keep_to_sample } => ActivationEvent {
                kind: "stop".to_owned(),
                state: format!("{:?}", machine.state()),
                phrase_start_sample: keep_to_sample,
                phrase_end_sample: keep_to_sample,
                cue: None,
                accepted: false,
            },
            Effect::StatusChanged => ActivationEvent {
                kind: "status".to_owned(),
                state: format!("{:?}", machine.state()),
                phrase_start_sample: 0,
                phrase_end_sample: 0,
                cue: None,
                accepted: false,
            },
            Effect::Recover => ActivationEvent {
                kind: "recover".to_owned(),
                state: format!("{:?}", machine.state()),
                phrase_start_sample: 0,
                phrase_end_sample: 0,
                cue: None,
                accepted: false,
            },
        };
        log_event(&payload);
        if let Err(error) = app.emit(ACTIVATION_EVENT, payload) {
            log::error!("failed to emit voice activation event: {error}");
        }
    }
}

fn publish<R: tauri::Runtime>(
    app: &AppHandle<R>,
    state: &Arc<Mutex<VaState>>,
    owns_take: &Arc<AtomicBool>,
    machine: &mut VoiceActivationMachine,
    event: VaEvent,
) {
    let effects = reduce_event(state, owns_take, machine, event);
    emit_effects(app, machine, &effects);
}

#[cfg(test)]
mod tests {
    use super::{
        accepted_stop_boundary, block_belongs_to_voice_take, capture_is_excluded,
        capture_recovery_rearms, capture_recovery_waits, classify_quiet, guard_window_is_silent,
        map_device, phrase_span_seconds, plan_gap, process_segment, prune_maps, quiet_candidate,
        reconcile_recording, should_recover, CaptureTimeline, ChunkMap, Effect, FailureCounter,
        GapPlan, QuietCapture, Sensitivity, UnavailableReason, VaEvent, VaState,
        VoiceActivationMachine, VoiceActivationSegment, WorkerHandle, APPEND_BATCH_SAMPLES,
        MAX_SIDECAR_CHUNK_SAMPLES, QUIET_RECEIVE_TICK_MS, QUIET_UNANSWERED_LIMIT, TARGET_RATE,
    };
    use crate::voice_activation::client::VoiceActivationToken;
    use crate::voice_activation::ring::DetectionRing;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};

    fn guard() -> Duration {
        Duration::from_millis(400)
    }

    #[test]
    fn a_retirement_fallback_keeps_the_take_the_worker_owned() {
        // An unavailable worker can still hold a running take. If retirement
        // times out, the fallback must report that ownership instead of reading
        // it off `Unavailable`, which says false.
        let handle = WorkerHandle::for_test(VaState::Unavailable);
        handle.owns_take.store(true, Ordering::SeqCst);
        assert!(handle.stop().owns_take);
    }

    #[test]
    fn an_idle_worker_retires_without_owning_a_take() {
        let handle = WorkerHandle::for_test(VaState::Disabled);
        assert!(!handle.stop().owns_take);
    }

    #[test]
    fn the_guard_window_counts_as_silent_only_when_quiet_and_covered() {
        let mut quiet = DetectionRing::new(1_000, 1.0);
        quiet.push(&[0.0_f32; 400], 0);
        assert!(guard_window_is_silent(&quiet, 400, 400));

        let mut loud = DetectionRing::new(1_000, 1.0);
        let speech: Vec<f32> = (0..400)
            .map(|index| (index as f32 * 0.5).sin() * 0.5)
            .collect();
        loud.push(&speech, 0);
        assert!(!guard_window_is_silent(&loud, 400, 400));

        assert!(!guard_window_is_silent(&quiet, 400, 0));
        assert!(!guard_window_is_silent(&quiet, 100, 400));

        let mut holed = DetectionRing::new(1_000, 1.0);
        holed.push(&[0.0_f32; 100], 0);
        holed.push(&[0.0_f32; 100], 300);
        assert!(!guard_window_is_silent(&holed, 400, 400));
    }

    #[test]
    fn a_stop_inside_the_cooldown_installs_no_boundary() {
        // Regression: a deferred stop used to install its native trim boundary
        // before the reducer decided. The reducer rejects a stop inside the
        // stop cooldown, so the boundary must not be produced for it, or a
        // later manual stop would be trimmed at this stale position.
        let origin = Instant::now();
        let at = |ms: u64| origin + Duration::from_millis(ms);
        let mut machine = VoiceActivationMachine::new(Sensitivity::Balanced);
        machine.reduce(VaEvent::Enable, origin);
        machine.reduce(VaEvent::Ready, origin);

        // Take one: wake at 0 s, stop accepted at 2.6 s.
        machine.reduce(
            VaEvent::WakeDetected {
                phrase_end_sample: 1_600,
            },
            at(0),
        );
        machine.reduce(VaEvent::Started, at(0));
        let first = machine.reduce(
            VaEvent::StopDetected {
                phrase_start_sample: 8_000,
            },
            at(2_600),
        );
        assert_eq!(accepted_stop_boundary(&first, 8_000), Some(8_000));
        machine.reduce(VaEvent::Finalised, at(2_600));

        // Take two: wake at 2.7 s (past the wake cooldown), stop at 3.0 s,
        // which is 400 ms after the last stop and inside the 2 s stop cooldown.
        machine.reduce(
            VaEvent::WakeDetected {
                phrase_end_sample: 1_600,
            },
            at(2_700),
        );
        machine.reduce(VaEvent::Started, at(2_700));
        let second = machine.reduce(
            VaEvent::StopDetected {
                phrase_start_sample: 9_000,
            },
            at(3_000),
        );
        assert!(
            !second
                .iter()
                .any(|effect| matches!(effect, Effect::StopDictation { .. })),
            "the cooldown must reject the second stop"
        );
        assert_eq!(accepted_stop_boundary(&second, 9_000), None);
        assert_eq!(machine.state(), VaState::Dictating);
    }

    #[test]
    fn a_finalised_take_tells_the_worker_to_reset_recognition() {
        // The take's audio is in this batch and this sidecar session, so the
        // completed wake phrase can come back as a segment once the machine is
        // Armed again. `finish_iteration` resets the stream on this signal, and
        // it only fires for the finalise transition.
        let app = tauri::test::mock_app();
        let handle = app.handle().clone();
        let origin = Instant::now();
        let mut machine = VoiceActivationMachine::new(Sensitivity::Balanced);
        machine.reduce(VaEvent::Enable, origin);
        machine.reduce(VaEvent::Ready, origin);
        let state = Arc::new(Mutex::new(VaState::Armed));
        let owns_take = Arc::new(AtomicBool::new(false));
        let mut wake_since = None;
        let idle = RecordingState::idle();
        assert!(
            !reconcile_recording(
                &handle,
                &state,
                &owns_take,
                &mut machine,
                &idle,
                &mut wake_since
            ),
            "an armed worker finalises nothing"
        );

        machine.reduce(
            VaEvent::WakeDetected {
                phrase_end_sample: 1_600,
            },
            origin,
        );
        machine.reduce(VaEvent::Started, origin);
        let recording = RecordingState::recording();
        assert!(
            !reconcile_recording(
                &handle,
                &state,
                &owns_take,
                &mut machine,
                &recording,
                &mut wake_since
            ),
            "a take that is still recording is not finalised"
        );
        assert!(
            reconcile_recording(
                &handle,
                &state,
                &owns_take,
                &mut machine,
                &idle,
                &mut wake_since
            ),
            "the released take finalises"
        );
        assert_eq!(machine.state(), VaState::Armed);
    }

    #[test]
    fn a_start_that_only_opened_the_device_is_not_confirmed() {
        // `is_recording` is true from the moment a start is requested, so it
        // cannot prove a take exists. Entering `Dictating` on it would clear the
        // start deadline while the device was still opening, and a start that
        // then failed would leave the worker dictating with no recording.
        let app = tauri::test::mock_app();
        let handle = app.handle().clone();
        let origin = Instant::now();
        let mut machine = VoiceActivationMachine::new(Sensitivity::Balanced);
        machine.reduce(VaEvent::Enable, origin);
        machine.reduce(VaEvent::Ready, origin);
        machine.reduce(
            VaEvent::WakeDetected {
                phrase_end_sample: 1_600,
            },
            origin,
        );
        let state = Arc::new(Mutex::new(VaState::WakeDetected));
        let owns_take = Arc::new(AtomicBool::new(false));
        let mut wake_since = None;

        let opening = RecordingState::opening();
        assert!(!reconcile_recording(
            &handle,
            &state,
            &owns_take,
            &mut machine,
            &opening,
            &mut wake_since
        ));
        assert_eq!(machine.state(), VaState::WakeDetected);
        assert!(
            wake_since.is_some(),
            "a device that is still opening must keep the start deadline running"
        );

        let recording = RecordingState::recording();
        assert!(!reconcile_recording(
            &handle,
            &state,
            &owns_take,
            &mut machine,
            &recording,
            &mut wake_since
        ));
        assert_eq!(machine.state(), VaState::Dictating);
        assert!(wake_since.is_none());
    }

    #[test]
    fn capture_timeline_computes_guard_and_ring_from_the_rate() {
        let timeline = CaptureTimeline::new(48_000, guard());
        assert_eq!(timeline.sample_rate, 48_000);
        assert_eq!(timeline.guard_samples, 48_000 * 400 / 1000);
    }

    #[test]
    fn capture_timeline_keeps_a_contiguous_block_at_the_same_rate() {
        let mut timeline = CaptureTimeline::new(48_000, guard());
        assert!(!timeline.observe(0, 480, 48_000, 1, guard()));
        assert!(!timeline.observe(480, 480, 48_000, 1, guard()));
        assert_eq!(timeline.sample_rate, 48_000);
    }

    #[test]
    fn capture_timeline_rearms_when_the_rate_changes() {
        let mut timeline = CaptureTimeline::new(48_000, guard());
        assert!(!timeline.observe(0, 480, 48_000, 1, guard()));
        assert!(timeline.observe(0, 441, 44_100, 1, guard()));
        assert_eq!(timeline.sample_rate, 44_100);
        assert_eq!(timeline.guard_samples, 44_100 * 400 / 1000);
    }

    #[test]
    fn capture_timeline_rearms_when_the_offset_restarts_at_the_same_rate() {
        let mut timeline = CaptureTimeline::new(48_000, guard());
        assert!(!timeline.observe(0, 480, 48_000, 1, guard()));
        assert!(timeline.observe(0, 480, 48_000, 1, guard()));
    }

    #[test]
    fn capture_timeline_rearms_when_the_generation_changes_at_the_same_rate() {
        let mut timeline = CaptureTimeline::new(48_000, guard());
        assert!(!timeline.observe(0, 480, 48_000, 1, guard()));
        // A rebuilt sink can continue at the same rate and offset, so only the
        // generation proves the block came from a different stream.
        assert!(timeline.observe(480, 480, 48_000, 2, guard()));
        assert_eq!(timeline.generation, 2);
    }

    #[test]
    fn capture_timeline_tolerates_a_forward_gap_from_a_dropped_block() {
        let mut timeline = CaptureTimeline::new(48_000, guard());
        assert!(!timeline.observe(0, 480, 48_000, 1, guard()));
        // A block was dropped by the bounded tap queue: the offset jumps ahead.
        // The ring fills the hole with silence, so the timeline must not re-arm.
        assert!(!timeline.observe(960, 480, 48_000, 1, guard()));
        assert_eq!(timeline.sample_rate, 48_000);
    }

    #[test]
    fn capture_timeline_ignores_a_zero_rate() {
        let mut timeline = CaptureTimeline::new(48_000, guard());
        assert!(!timeline.observe(0, 480, 0, 1, guard()));
        assert_eq!(timeline.sample_rate, 48_000);
        assert!(!timeline.observe(480, 480, 48_000, 1, guard()));
    }

    #[test]
    fn manual_recording_audio_is_excluded_but_a_voice_take_is_not() {
        // A manual take owns its blocks, so they must not reach the sidecar and
        // trigger a wake after it ends.
        assert!(capture_is_excluded(true, false));
        // A voice take's blocks must reach the sidecar so the stop phrase is
        // detected.
        assert!(!capture_is_excluded(true, true));
        // Audio captured with no recording subscribed is activation audio.
        assert!(!capture_is_excluded(false, false));
        assert!(!capture_is_excluded(false, true));
    }

    #[test]
    fn a_block_belongs_to_the_voice_take_before_its_start_is_confirmed() {
        // The first block of a wake take can arrive while the worker still
        // reports `WakeDetected`. Treating it as manual audio reset recognition
        // and dropped a stop phrase spoken after the wake.
        assert!(block_belongs_to_voice_take(
            VaState::WakeDetected,
            Some(4_800)
        ));
        assert!(block_belongs_to_voice_take(VaState::Starting, Some(4_800)));
        assert!(block_belongs_to_voice_take(VaState::Dictating, Some(4_800)));
        // A competing manual take carries no wake origin.
        assert!(!block_belongs_to_voice_take(VaState::Dictating, None));
        // The take has ended, so its tail must not re-seed the detector.
        assert!(!block_belongs_to_voice_take(
            VaState::StopDetected,
            Some(4_800)
        ));
        assert!(!block_belongs_to_voice_take(VaState::Armed, Some(4_800)));
    }

    #[test]
    fn a_gap_filled_batch_is_split_under_the_sidecar_limit() {
        let batch = vec![0.0f32; MAX_SIDECAR_CHUNK_SAMPLES + APPEND_BATCH_SAMPLES];
        let sizes: Vec<usize> = batch
            .chunks(MAX_SIDECAR_CHUNK_SAMPLES)
            .map(<[f32]>::len)
            .collect();
        assert_eq!(sizes, vec![MAX_SIDECAR_CHUNK_SAMPLES, APPEND_BATCH_SAMPLES]);
    }

    #[test]
    fn a_short_gap_is_padded_and_a_long_gap_resets() {
        // No gap: nothing to do.
        assert_eq!(plan_gap(0, 48_000), GapPlan::None);
        // A dropped block within the cap is padded with silence so speech cannot
        // match across it.
        assert_eq!(plan_gap(1_000, 48_000), GapPlan::Silence(1_000));
        // Exactly the cap is still padded.
        assert_eq!(plan_gap(96_000, 48_000), GapPlan::Silence(96_000));
        // One sample past the cap is an outage: reset rather than pad.
        assert_eq!(plan_gap(96_001, 48_000), GapPlan::Reset);
    }

    #[test]
    fn phrase_span_seconds_refuses_a_fraction_when_timed_tokens_do_not_match() {
        use crate::voice_activation::client::VoiceActivationToken;
        let segment = VoiceActivationSegment {
            start_sample: 0,
            end_sample: 32_000,
            text: "hey maus write notes".to_string(),
            tokens: vec![VoiceActivationToken {
                text: "unrelated".to_string(),
                start: 0.0,
                end: 0.5,
            }],
        };
        // Timed tokens exist but do not match, so no destructive boundary may be
        // placed from the character fraction.
        assert_eq!(
            phrase_span_seconds(&segment, "hey maus write notes", "hey maus"),
            None
        );
    }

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
    fn a_quiet_stream_is_idle_while_it_is_open_and_stopped_when_it_is_gone() {
        // A silent room still delivers blocks, so only a gap this long is worth
        // asking the capture layer about.
        assert!(quiet_candidate(VaState::Armed, Duration::from_secs(5)));
        assert!(quiet_candidate(VaState::Dictating, Duration::from_secs(5)));
        assert!(!quiet_candidate(
            VaState::Armed,
            Duration::from_millis(4_999)
        ));
        // Already reported, or not listening at all: nothing to add.
        assert!(!quiet_candidate(
            VaState::Unavailable,
            Duration::from_secs(60)
        ));
        assert!(!quiet_candidate(VaState::Disabled, Duration::from_secs(60)));

        // An open stream with no fault is an idle device. Reporting it as a
        // dead microphone is what made a suspended laptop look like a broken
        // one, so the worker stays armed and the next block is recognised.
        assert_eq!(
            classify_quiet(&crate::platform::CaptureHealth::Live),
            QuietCapture::Idle
        );
        // A stream that faulted or went away is a stop.
        assert_eq!(
            classify_quiet(&crate::platform::CaptureHealth::Faulted(
                "device invalidated".to_owned()
            )),
            QuietCapture::Stopped
        );
        assert_eq!(
            classify_quiet(&crate::platform::CaptureHealth::Absent),
            QuietCapture::Stopped
        );
        // A query that timed out is retried, because a resume holds the capture
        // worker while it proves the reopened stream delivers.
        assert_eq!(
            classify_quiet(&crate::platform::CaptureHealth::Unknown),
            QuietCapture::Unanswered
        );
        // An open stream that stopped delivering is not an idle one: the worker
        // reports the microphone as unavailable instead of staying armed on a
        // stream that will never hand it another block.
        assert_eq!(
            classify_quiet(&crate::platform::CaptureHealth::Stalled),
            QuietCapture::Stalled
        );
    }

    #[test]
    fn a_stream_that_resumes_after_the_quiet_window_resets_recognition() {
        // The worker never left Armed while the stream was open, so the resumed
        // block goes straight to ingest. The gap is longer than the silence cap,
        // so the recognizer starts a new stream instead of matching speech
        // across the quiet window.
        assert_eq!(plan_gap(16_000 * 30, 16_000), GapPlan::Reset);
        // A short pause is still padded, so the reset is the long-gap path and
        // not every gap.
        assert_eq!(plan_gap(16_000, 16_000), GapPlan::Silence(16_000));
    }

    #[test]
    fn recovery_needs_a_worker_failure_and_a_success() {
        let mut failures = FailureCounter::default();
        assert!(!failures.record());
        assert!(!failures.record());
        assert!(failures.record());
        assert!(should_recover(
            &mut failures,
            VaState::Unavailable,
            Some(UnavailableReason::Worker)
        ));
        assert!(!should_recover(
            &mut failures,
            VaState::Unavailable,
            Some(UnavailableReason::Worker)
        ));
    }

    #[test]
    fn a_proven_capture_recovery_rearms_a_microphone_failure() {
        // The resume proof only counts when the stream delivers, so it is
        // evidence the earlier microphone verdict is void.
        assert!(capture_recovery_rearms(
            VaState::Unavailable,
            Some(UnavailableReason::Microphone),
            false
        ));
        // A take that is still recording keeps the worker unavailable, and a
        // sidecar failure has its own recovery path.
        assert!(!capture_recovery_rearms(
            VaState::Unavailable,
            Some(UnavailableReason::Microphone),
            true
        ));
        assert!(!capture_recovery_rearms(
            VaState::Unavailable,
            Some(UnavailableReason::Worker),
            false
        ));
        assert!(!capture_recovery_rearms(VaState::Armed, None, false));
    }

    #[test]
    fn a_recovery_that_arrives_during_a_take_waits_for_it_to_end() {
        // A take still recording is the one case where the proof is kept
        // pending: consuming it would leave the worker unavailable for the rest
        // of the launch, because only a new recovery re-arms it.
        assert!(capture_recovery_waits(
            VaState::Unavailable,
            Some(UnavailableReason::Microphone),
            true
        ));
        // Everywhere else the count is consumed as it happens, so an older
        // proof cannot clear a failure recorded after it.
        assert!(!capture_recovery_waits(
            VaState::Unavailable,
            Some(UnavailableReason::Microphone),
            false
        ));
        assert!(!capture_recovery_waits(
            VaState::Unavailable,
            Some(UnavailableReason::Worker),
            true
        ));
        assert!(!capture_recovery_waits(VaState::Armed, None, true));
    }

    #[test]
    fn an_unanswered_health_query_is_retried_before_the_microphone_is_blamed() {
        // One timed-out query is a busy capture worker: a resume holds it for up
        // to 400 ms while it proves the reopened stream delivers.
        assert_eq!(
            classify_quiet(&crate::platform::CaptureHealth::Unknown),
            QuietCapture::Unanswered
        );
        // The budget has to outlast the 2 s a resume may hold the capture worker
        // for, so a resume's own repair cannot be mistaken for a dead device.
        const { assert!(QUIET_UNANSWERED_LIMIT as u64 * QUIET_RECEIVE_TICK_MS >= 3_000) };
    }

    #[test]
    fn a_non_worker_failure_does_not_recover_on_success() {
        let mut failures = FailureCounter::default();
        failures.record();
        assert!(!should_recover(
            &mut failures,
            VaState::Unavailable,
            Some(UnavailableReason::Microphone)
        ));
    }

    #[test]
    fn old_chunks_are_pruned() {
        let mut maps = vec![map(0, 1_600, 0, 4_800), map(480_000, 1_600, 480_000, 4_800)];
        prune_maps(&mut maps, 481_600);
        assert_eq!(maps.len(), 1);
        assert_eq!(maps[0].sidecar_start, 480_000);
    }

    /// A recorder that reports a fixed recording state and nothing else.
    ///
    /// `opening` models the window where a start is requested but the device has
    /// not produced a rate yet, which is the state `is_recording` reports as true
    /// and `is_take_confirmed` must reject.
    struct RecordingState {
        recording: bool,
        rate: Option<u32>,
    }

    impl RecordingState {
        fn idle() -> Self {
            Self {
                recording: false,
                rate: None,
            }
        }

        fn recording() -> Self {
            Self {
                recording: true,
                rate: Some(16_000),
            }
        }

        fn opening() -> Self {
            Self {
                recording: true,
                rate: None,
            }
        }
    }

    impl crate::platform::Recorder for RecordingState {
        fn start(
            &self,
            _: Option<crate::platform::LevelCallback>,
            _: Option<crate::platform::ChunkCallback>,
        ) -> Result<(), Box<dyn std::error::Error>> {
            Ok(())
        }
        fn stop(&self) -> Result<crate::domain::RecordingResult, Box<dyn std::error::Error>> {
            Err("not used".into())
        }
        fn pause(&self) -> Result<(), Box<dyn std::error::Error>> {
            Ok(())
        }
        fn resume(&self) -> Result<(), Box<dyn std::error::Error>> {
            Ok(())
        }
        fn is_recording(&self) -> bool {
            self.recording
        }
        fn current_sample_rate(&self) -> Option<u32> {
            self.rate
        }
    }

    /// Runs one wake-bearing segment through `process_segment` and returns the
    /// machine state before and after, so a test can see whether the wake was
    /// applied.
    fn run_wake_segment(recording: bool) -> (VaState, VaState) {
        let app = tauri::test::mock_app();
        let handle = app.handle().clone();
        let origin = Instant::now();
        let mut machine = VoiceActivationMachine::new(Sensitivity::Balanced);
        machine.reduce(VaEvent::Enable, origin);
        machine.reduce(VaEvent::Ready, origin);
        let before = machine.state();
        let state = Arc::new(Mutex::new(before));
        let owns_take = Arc::new(AtomicBool::new(false));
        let segment = VoiceActivationSegment {
            start_sample: 0,
            end_sample: 16_000,
            text: "hey maus".to_owned(),
            tokens: vec![
                VoiceActivationToken {
                    text: "\u{2581}hey".to_owned(),
                    start: 0.0,
                    end: 0.4,
                },
                VoiceActivationToken {
                    text: "\u{2581}maus".to_owned(),
                    start: 0.4,
                    end: 0.8,
                },
            ],
        };
        let maps = vec![ChunkMap {
            sidecar_start: 0,
            sidecar_len: 16_000,
            device_start: 0,
            device_len: 16_000,
        }];
        let ring = DetectionRing::new(TARGET_RATE, 2.0);
        let recorder = if recording {
            RecordingState::recording()
        } else {
            RecordingState::idle()
        };
        process_segment(
            &handle,
            &state,
            &owns_take,
            &mut machine,
            &recorder,
            TARGET_RATE,
            1,
            &segment,
            &maps,
            &ring,
            "hey maus",
            "stop listening",
            0,
            16_000,
            None,
        );
        (before, machine.state())
    }

    #[test]
    fn a_wake_is_ignored_while_a_manual_take_records() {
        // A transcription that started before a manual take must not toggle
        // the user's own recording. The control below shows the same segment
        // does wake when nothing is recording, so the guard is what stops it.
        let (before, after) = run_wake_segment(true);
        assert_eq!(after, before, "a manual take must not be disturbed");
    }

    #[test]
    fn the_same_wake_is_applied_when_nothing_is_recording() {
        let (before, after) = run_wake_segment(false);
        assert_ne!(
            after, before,
            "control: the segment must wake when idle, before={before:?} after={after:?}"
        );
    }
}
